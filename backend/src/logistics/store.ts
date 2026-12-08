import type {
  DeliveryRecord,
  Incident,
  InventoryRow,
  Plan,
  PriorityAssessment,
  ReliefRequest,
  RequestLine,
  RoadNetwork,
  Supplier,
  SupplyOrder,
  Trip,
  Vehicle,
} from '../domain/logistics.ts';
import { requireProduct } from './catalog.ts';
import type { Scenario } from './scenario.ts';

export interface SiteStatus {
  power: 'on' | 'outage';
  operational: boolean;
}

export type BlockedReason = 'supplier_offline' | 'no_cold_storage' | 'power_outage' | null;

export interface Availability {
  supplier_id: string;
  item_id: string;
  on_hand: number;
  reserved: number;
  /** Units that can be promised right now. */
  usable: number;
  blocked: BlockedReason;
}

export type ReserveResult =
  | { ok: true; replayed: boolean; order_lines: { item_id: string; quantity: number; unit_cost: number }[] }
  | { ok: false; shortfalls: { item_id: string; wanted: number; usable: number; blocked: BlockedReason }[] };

const MAX_PLANS = 30;
const MAX_DELIVERIES = 400;

export const outstanding = (line: RequestLine) => Math.max(0, line.requested - line.delivered - line.allocated - line.requeued);

/**
 * Operational state for one region and scenario: the "shared state" every
 * agent reads. Only command methods mutate it; each mutation bumps
 * `version`, which agents echo back so the coordinator can reject a plan
 * built on stale data. Single-threaded, so each method is atomic.
 */
export class LogisticsStore {
  readonly region_id: string;
  readonly network: RoadNetwork;
  readonly suppliers = new Map<string, Supplier>();
  readonly vehicles = new Map<string, Vehicle>();
  readonly requests = new Map<string, ReliefRequest>();
  readonly priorities = new Map<string, PriorityAssessment>();
  readonly trips = new Map<string, Trip>();
  readonly orders = new Map<string, SupplyOrder>();
  readonly incidents = new Map<string, Incident>();
  /** Power and operational state of monitored sites (infrastructure incidents). */
  readonly siteStatus = new Map<string, SiteStatus>();
  plans: Plan[] = [];
  deliveries: DeliveryRecord[] = [];
  #inventory = new Map<string, InventoryRow>();
  #edgeIndex: Map<string, RoadNetwork['edges'][number]>;
  #nodeIndex: Map<string, RoadNetwork['nodes'][number]>;
  #ordersByKey = new Map<string, string>();
  #seq = new Map<string, number>();
  #version = 0;

  constructor(regionId: string, scenario: Scenario) {
    this.region_id = regionId;
    this.network = scenario.network;
    this.#edgeIndex = new Map(scenario.network.edges.map((e) => [e.edge_id, e]));
    this.#nodeIndex = new Map(scenario.network.nodes.map((n) => [n.node_id, n]));
    for (const s of scenario.suppliers) this.suppliers.set(s.supplier_id, s);
    for (const row of scenario.inventory) this.#inventory.set(invKey(row.supplier_id, row.item_id), row);
    for (const v of scenario.vehicles) this.vehicles.set(v.vehicle_id, v);
    for (const r of scenario.requests) this.requests.set(r.request_id, r);
    this.#seq.set('REQ', scenario.requests.length);
  }

  get version(): number {
    return this.#version;
  }

  /** Records that state changed (agents call this after a command). */
  touch(): number {
    return ++this.#version;
  }

  nextId(prefix: 'REQ' | 'PLN' | 'TRP' | 'ORD' | 'DLV' | 'INC' | 'STP'): string {
    const next = (this.#seq.get(prefix) ?? 0) + 1;
    this.#seq.set(prefix, next);
    return `${prefix}-${String(next).padStart(4, '0')}`;
  }

  /* ───────── Inventory ───────── */

  inventory(): InventoryRow[] {
    return [...this.#inventory.values()];
  }

  row(supplierId: string, itemId: string): InventoryRow | undefined {
    return this.#inventory.get(invKey(supplierId, itemId));
  }

  /** What can be promised from a supplier, honouring status, power and cold storage. */
  availability(supplierId: string, itemId: string): Availability {
    const row = this.row(supplierId, itemId);
    const supplier = this.suppliers.get(supplierId);
    const onHand = row?.on_hand ?? 0;
    const reserved = row?.reserved ?? 0;
    let blocked: BlockedReason = null;
    if (!supplier || supplier.status !== 'active') blocked = 'supplier_offline';
    else if (requireProduct(itemId).cold_chain) {
      if (!supplier.cold_storage) blocked = 'no_cold_storage';
      else if (supplier.power === 'outage') blocked = 'power_outage';
    }
    return { supplier_id: supplierId, item_id: itemId, on_hand: onHand, reserved, usable: blocked ? 0 : Math.max(0, onHand - reserved), blocked };
  }

  /**
   * Reserves every line or none (blueprint §5 step 8). Replaying the same
   * idempotency key returns the original result without reserving twice.
   */
  reserve(idempotencyKey: string, supplierId: string, lines: { item_id: string; quantity: number }[], now: Date): ReserveResult {
    if (this.#ordersByKey.has(idempotencyKey)) {
      const order = this.orders.get(this.#ordersByKey.get(idempotencyKey) as string);
      return { ok: true, replayed: true, order_lines: order?.lines.map((l) => ({ item_id: l.item_id, quantity: l.quantity, unit_cost: l.unit_cost })) ?? [] };
    }
    const needed = new Map<string, number>();
    for (const l of lines) if (l.quantity > 0) needed.set(l.item_id, (needed.get(l.item_id) ?? 0) + l.quantity);
    const shortfalls = [...needed.entries()]
      .map(([itemId, wanted]) => ({ wanted, ...this.availability(supplierId, itemId) }))
      .filter((a) => a.usable < a.wanted)
      .map((a) => ({ item_id: a.item_id, wanted: a.wanted, usable: a.usable, blocked: a.blocked }));
    if (shortfalls.length > 0) return { ok: false, shortfalls };

    const iso = now.toISOString();
    const orderLines = [...needed.entries()].map(([itemId, quantity]) => {
      const row = this.row(supplierId, itemId) as InventoryRow;
      row.reserved += quantity;
      row.updated_at = iso;
      return { item_id: itemId, quantity, unit_cost: row.unit_cost };
    });
    this.touch();
    return { ok: true, replayed: false, order_lines: orderLines };
  }

  /** Remembers which order an idempotency key produced. */
  bindOrder(idempotencyKey: string, order: SupplyOrder): void {
    this.#ordersByKey.set(idempotencyKey, order.order_id);
    this.orders.set(order.order_id, order);
  }

  orderByKey(idempotencyKey: string): SupplyOrder | undefined {
    const id = this.#ordersByKey.get(idempotencyKey);
    return id ? this.orders.get(id) : undefined;
  }

  /** Returns unpicked reserved units to the shelf (cancellation, reassignment). */
  release(supplierId: string, lines: { item_id: string; quantity: number }[], now: Date): void {
    for (const l of lines) {
      const row = this.row(supplierId, l.item_id);
      if (!row) continue;
      row.reserved = Math.max(0, row.reserved - l.quantity);
      row.updated_at = now.toISOString();
    }
    this.touch();
  }

  /** Goods leave the warehouse: both on-hand and reserved fall. */
  pickup(supplierId: string, lines: { item_id: string; quantity: number }[], now: Date): void {
    for (const l of lines) {
      const row = this.row(supplierId, l.item_id);
      if (!row) continue;
      row.on_hand = Math.max(0, row.on_hand - l.quantity);
      row.reserved = Math.max(0, row.reserved - l.quantity);
      row.updated_at = now.toISOString();
    }
    this.touch();
  }

  /** Operator/supplier stock update (e.g. a delivery into the warehouse or a count). */
  adjustStock(supplierId: string, itemId: string, onHand: number, now: Date): InventoryRow {
    const supplier = this.suppliers.get(supplierId);
    if (!supplier) throw new Error(`Unknown supplier ${supplierId}`);
    const product = requireProduct(itemId);
    if (product.cold_chain && !supplier.cold_storage) throw new Error(`${supplier.name} has no cold storage for ${product.name}`);
    const key = invKey(supplierId, itemId);
    const row = this.#inventory.get(key) ?? {
      supplier_id: supplierId,
      item_id: itemId,
      on_hand: 0,
      reserved: 0,
      unit_cost: 100,
      updated_at: now.toISOString(),
    };
    row.on_hand = Math.max(row.reserved, Math.round(onHand));
    row.updated_at = now.toISOString();
    this.#inventory.set(key, row);
    this.touch();
    return row;
  }

  siteState(siteId: string): SiteStatus {
    return this.siteStatus.get(siteId) ?? { power: 'on', operational: true };
  }

  /* ───────── Records ───────── */

  addPlan(plan: Plan): void {
    this.plans = [plan, ...this.plans].slice(0, MAX_PLANS);
    this.touch();
  }

  addDelivery(record: DeliveryRecord): void {
    this.deliveries = [record, ...this.deliveries].slice(0, MAX_DELIVERIES);
    this.touch();
  }

  edge(edgeId: string) {
    return this.#edgeIndex.get(edgeId);
  }

  node(nodeId: string) {
    return this.#nodeIndex.get(nodeId);
  }
}

function invKey(supplierId: string, itemId: string): string {
  return `${supplierId}:${itemId}`;
}

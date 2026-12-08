import { createHash } from 'node:crypto';
import type { AgentLog } from '../../core/agentLog.ts';
import { DomainError } from '../../core/errors.ts';
import type { EventBus } from '../../core/eventBus.ts';
import { createEvent } from '../../core/events.ts';
import type { DeliveryRecord, ReliefRequest, Stop, SupplyOrder, Trip } from '../../domain/logistics.ts';
import { requireProduct } from '../../logistics/catalog.ts';
import type { LogisticsStore } from '../../logistics/store.ts';
import { refreshRequestStatus, type DemandAgent } from '../demand/demandAgent.ts';

export const PROCUREMENT_AGENT = 'procurement';

export class ProcurementError extends DomainError {}

/**
 * Agent 6 — Procurement & Delivery. Turns a planned trip into a supply order
 * (an idempotent, all-or-nothing stock reservation), loads and drops goods as
 * the vehicle reaches each stop, issues proof-of-delivery tokens, and sends
 * every shortfall back to the demand agent as a boosted follow-up request
 * (gap #2). Orders are dry-run: nothing is sent to a real supplier.
 */
export type ReserveResult = { ok: true; order: SupplyOrder } | { ok: false; reason: string };

export class ProcurementAgent {
  readonly #bus: EventBus;
  readonly #log: AgentLog;
  readonly #demand: DemandAgent;
  readonly #now: () => Date;

  constructor(options: { bus: EventBus; log: AgentLog; demand: DemandAgent; now?: () => Date }) {
    this.#bus = options.bus;
    this.#log = options.log;
    this.#demand = options.demand;
    this.#now = options.now ?? (() => new Date());
  }

  /**
   * Reserves the trip's goods at its supplier and earmarks them on the
   * requests. Safe to retry: the idempotency key is the trip + supplier, so a
   * repeated call returns the same order without reserving twice.
   */
  reserve(store: LogisticsStore, trip: Trip): ReserveResult {
    const pickup = trip.stops.find((s) => s.kind === 'pickup') as Stop;
    const supplier = store.suppliers.get(pickup.ref_id);
    const key = `${trip.trip_id}:${pickup.ref_id}`;
    return this.#log.run<ReserveResult>(
      PROCUREMENT_AGENT,
      { trigger: 'reserve', correlation_id: trip.trip_id, state_version: () => store.version, now: this.#now },
      () => {
        const existing = store.orderByKey(key);
        if (existing)
          return {
            value: { ok: true as const, order: existing },
            summary: `Order ${existing.order_id} already exists for ${trip.trip_id}; not reserved twice.`,
          };
        const lines = pickup.items.map((i) => ({ item_id: i.item_id, quantity: i.quantity }));
        const result = store.reserve(key, pickup.ref_id, lines, this.#now());
        if (!result.ok) {
          const reason = result.shortfalls
            .map((s) => `${requireProduct(s.item_id).name}: ${s.usable} of ${s.wanted} usable${s.blocked ? ` (${s.blocked.replace(/_/g, ' ')})` : ''}`)
            .join('; ');
          return {
            value: { ok: false as const, reason: `Stock changed before reservation — ${reason}.` },
            status: 'failed',
            summary: `Could not reserve stock for ${trip.trip_id}.`,
            facts: [reason],
          };
        }
        const now = this.#now().toISOString();
        const vehicle = store.vehicles.get(trip.vehicle_id);
        const orderLines = pickup.items.map((i) => ({
          item_id: i.item_id,
          quantity: i.quantity,
          request_id: i.request_id,
          unit_cost: store.row(pickup.ref_id, i.item_id)?.unit_cost ?? 0,
        }));
        const order: SupplyOrder = {
          order_id: store.nextId('ORD'),
          idempotency_key: key,
          trip_id: trip.trip_id,
          supplier_id: pickup.ref_id,
          lines: orderLines,
          status: 'reserved',
          total_cost: Math.round(orderLines.reduce((s, l) => s + l.quantity * l.unit_cost, 0)),
          created_at: now,
          updated_at: now,
          driver_instruction: driverInstruction(store, trip, vehicle?.call_sign ?? trip.vehicle_id, supplier?.name ?? pickup.ref_id),
          dry_run: true,
        };
        store.bindOrder(key, order);
        for (const item of pickup.items) {
          const line = store.requests.get(item.request_id)?.lines.find((l) => l.item_id === item.item_id);
          if (line) line.allocated += item.quantity;
        }
        for (const id of new Set(pickup.items.map((i) => i.request_id))) {
          const request = store.requests.get(id);
          if (request) refreshRequestStatus(request);
        }
        store.touch();
        const units = lines.reduce((s, l) => s + l.quantity, 0);
        this.#bus.publish(
          createEvent('order.reserved', {
            source: PROCUREMENT_AGENT,
            entity_id: order.order_id,
            correlation_id: trip.trip_id,
            payload: { order_id: order.order_id, trip_id: trip.trip_id, supplier_id: order.supplier_id, units, replayed: result.replayed },
            now: this.#now(),
          }),
        );
        return {
          value: { ok: true as const, order },
          summary: `Reserved ${units.toLocaleString('en-IN')} units at ${supplier?.name ?? pickup.ref_id} for ${trip.trip_id} (₹${order.total_cost.toLocaleString('en-IN')}, dry run).`,
        };
      },
    );
  }

  /** Sends the vehicle. Stop ETAs are rewritten for the simulation speed so the console shows real clock times. */
  dispatch(store: LogisticsStore, trip: Trip, timeline: { stop?: number; start: number }[], speedup: number): void {
    const vehicle = store.vehicles.get(trip.vehicle_id);
    if (!vehicle) throw new ProcurementError(404, 'Vehicle not found.');
    const now = this.#now();
    trip.status = 'dispatched';
    trip.dispatched_at = now.toISOString();
    for (const seg of timeline) {
      if (seg.stop === undefined) continue;
      const stop = trip.stops[seg.stop];
      if (stop) stop.eta = new Date(now.getTime() + (seg.start / speedup) * 1000).toISOString();
    }
    vehicle.status = 'en_route';
    vehicle.trip_id = trip.trip_id;
    vehicle.updated_at = now.toISOString();
    store.touch();
    this.#bus.publish(
      createEvent('delivery.dispatched', {
        source: PROCUREMENT_AGENT,
        entity_id: trip.trip_id,
        correlation_id: trip.trip_id,
        payload: { trip_id: trip.trip_id, vehicle_id: vehicle.vehicle_id, stops: trip.stops.length },
        now,
      }),
    );
  }

  /** The vehicle reached a stop: load at the supplier, or hand over at a facility. */
  arrive(store: LogisticsStore, trip: Trip, stopIndex: number): DeliveryRecord[] {
    const stop = trip.stops[stopIndex];
    if (!stop || stop.status !== 'pending') return [];
    const now = this.#now();
    stop.status = 'done';
    stop.completed_at = now.toISOString();
    trip.status = 'in_transit';
    if (stop.kind === 'pickup') {
      store.pickup(stop.ref_id, stop.items, now);
      const order = store.orderByKey(`${trip.trip_id}:${stop.ref_id}`);
      if (order) {
        order.status = 'picked_up';
        order.updated_at = now.toISOString();
      }
      this.#bus.publish(
        createEvent('delivery.picked_up', {
          source: PROCUREMENT_AGENT,
          entity_id: trip.trip_id,
          correlation_id: trip.trip_id,
          payload: { trip_id: trip.trip_id, supplier_id: stop.ref_id, units: stop.items.reduce((s, i) => s + i.quantity, 0) },
          now,
        }),
      );
      return [];
    }
    const records = stop.items.map((item) => this.#deliver(store, trip, stop, item, item.quantity, null));
    this.#publishDrop(trip, stop, records);
    return records;
  }

  /** Last stop done: free the vehicle where it is and close the order. */
  complete(store: LogisticsStore, trip: Trip): void {
    const now = this.#now();
    trip.status = 'completed';
    trip.completed_at = now.toISOString();
    const vehicle = store.vehicles.get(trip.vehicle_id);
    if (vehicle && vehicle.status !== 'broken_down') {
      vehicle.status = 'available';
      vehicle.trip_id = null;
      vehicle.updated_at = now.toISOString();
    }
    for (const order of store.orders.values()) {
      if (order.trip_id !== trip.trip_id || order.status === 'cancelled') continue;
      const records = store.deliveries.filter((d) => d.trip_id === trip.trip_id);
      order.status = records.some((d) => d.outcome !== 'delivered') ? 'partially_delivered' : 'delivered';
      order.updated_at = now.toISOString();
    }
    store.touch();
    this.#bus.publish(
      createEvent('trip.completed', {
        source: PROCUREMENT_AGENT,
        entity_id: trip.trip_id,
        correlation_id: trip.trip_id,
        payload: { trip_id: trip.trip_id, vehicle_id: trip.vehicle_id, distance_km: Math.round(trip.distance_m / 100) / 10 },
        now,
      }),
    );
  }

  /**
   * Ends a trip early (breakdown, cut-off road, operator cancel or rejection).
   * Goods still at the supplier go back on the shelf and simply return to the
   * queue. Goods already loaded did not arrive: each undelivered line becomes
   * a boosted follow-up request (gap #2).
   */
  abort(store: LogisticsStore, trip: Trip, reason: string, status: 'cancelled' | 'failed'): { requeued: ReliefRequest[] } {
    const now = this.#now();
    const pickup = trip.stops.find((s) => s.kind === 'pickup') as Stop;
    const loaded = pickup.status === 'done';
    const requeued: ReliefRequest[] = [];
    const order = store.orderByKey(`${trip.trip_id}:${pickup.ref_id}`);

    if (!loaded && order) store.release(pickup.ref_id, pickup.items, now);
    const byRequest = new Map<string, { item_id: string; quantity: number }[]>();
    for (const stop of trip.stops) {
      if (stop.kind !== 'drop' || stop.status !== 'pending') continue;
      stop.status = 'skipped';
      for (const item of stop.items) {
        const request = store.requests.get(item.request_id);
        const line = request?.lines.find((l) => l.item_id === item.item_id);
        if (!request || !line) continue;
        if (order) line.allocated = Math.max(0, line.allocated - item.quantity);
        if (loaded) {
          line.requeued += item.quantity;
          byRequest.set(request.request_id, [...(byRequest.get(request.request_id) ?? []), { item_id: item.item_id, quantity: item.quantity }]);
          store.addDelivery(this.#record(store, trip, stop, item, 0, reason));
        }
      }
    }
    for (const [requestId, lines] of byRequest) {
      const parent = store.requests.get(requestId) as ReliefRequest;
      const child = this.#demand.requeueDeficit(store, parent, lines, `${trip.trip_id}: ${reason}`);
      if (child) requeued.push(child);
      refreshRequestStatus(parent);
      const expected = lines.reduce((s, l) => s + l.quantity, 0);
      this.#bus.publish(
        createEvent('delivery.partial', {
          source: PROCUREMENT_AGENT,
          entity_id: trip.trip_id,
          correlation_id: trip.trip_id,
          payload: { trip_id: trip.trip_id, request_id: requestId, facility_id: parent.facility_id, delivered: 0, expected },
          now,
        }),
      );
    }
    for (const id of new Set(pickup.items.map((i) => i.request_id))) {
      const request = store.requests.get(id);
      if (request) refreshRequestStatus(request);
    }
    if (order && order.status !== 'delivered') {
      order.status = loaded ? 'partially_delivered' : 'cancelled';
      order.updated_at = now.toISOString();
      if (!loaded)
        this.#bus.publish(
          createEvent('order.cancelled', {
            source: PROCUREMENT_AGENT,
            entity_id: order.order_id,
            correlation_id: trip.trip_id,
            payload: { order_id: order.order_id, trip_id: trip.trip_id, reason },
            now,
          }),
        );
    }
    trip.status = status;
    trip.completed_at = now.toISOString();
    trip.notes.push(reason);
    const vehicle = store.vehicles.get(trip.vehicle_id);
    if (vehicle && vehicle.trip_id === trip.trip_id) {
      vehicle.trip_id = null;
      if (vehicle.status !== 'broken_down') vehicle.status = 'available';
      vehicle.updated_at = now.toISOString();
    }
    store.touch();
    this.#log.record({
      run_id: crypto.randomUUID(),
      agent: PROCUREMENT_AGENT,
      trigger: 'abort',
      correlation_id: trip.trip_id,
      started_at: now.toISOString(),
      duration_ms: 0,
      status: loaded ? 'partial' : 'ok',
      summary: loaded
        ? `${trip.trip_id} stopped with goods on board: ${requeued.length} follow-up request(s) raised.`
        : `${trip.trip_id} cancelled before loading; stock released.`,
      facts: [reason, ...requeued.map((r) => `${r.request_id} carries the shortfall of ${r.parent_request_id} (+${r.boost} priority).`)],
      state_version: store.version,
    });
    return { requeued };
  }

  /**
   * The receiver counted fewer units than were handed over (damage, theft,
   * miscount). The record is corrected and the gap re-queued (gap #2).
   */
  reportShortDelivery(store: LogisticsStore, deliveryId: string, received: number, note: string): { record: DeliveryRecord; requeued: ReliefRequest | null } {
    const record = store.deliveries.find((d) => d.delivery_id === deliveryId);
    if (!record) throw new ProcurementError(404, 'Delivery not found.');
    if (record.outcome !== 'delivered') throw new ProcurementError(409, 'Only a completed delivery can be corrected.');
    if (!Number.isInteger(received) || received < 0 || received >= record.delivered)
      throw new ProcurementError(422, `Received must be a whole number below the ${record.delivered} delivered.`);
    const request = store.requests.get(record.request_id);
    const line = request?.lines.find((l) => l.item_id === record.item_id);
    if (!request || !line) throw new ProcurementError(404, 'Request not found.');
    const gap = record.delivered - received;
    record.delivered = received;
    record.outcome = 'partial';
    record.note = note;
    line.delivered -= gap;
    line.requeued += gap;
    const child = this.#demand.requeueDeficit(
      store,
      request,
      [{ item_id: record.item_id, quantity: gap }],
      `Receiver at ${record.facility_id} counted ${received} of ${record.expected}: ${note}`,
    );
    refreshRequestStatus(request);
    store.touch();
    this.#bus.publish(
      createEvent('delivery.partial', {
        source: PROCUREMENT_AGENT,
        entity_id: record.trip_id,
        correlation_id: record.trip_id,
        payload: { trip_id: record.trip_id, request_id: record.request_id, facility_id: record.facility_id, delivered: received, expected: record.expected },
        now: this.#now(),
      }),
    );
    return { record, requeued: child };
  }

  #deliver(store: LogisticsStore, trip: Trip, stop: Stop, item: Stop['items'][number], quantity: number, note: string | null): DeliveryRecord {
    const request = store.requests.get(item.request_id);
    const line = request?.lines.find((l) => l.item_id === item.item_id);
    if (line) {
      line.allocated = Math.max(0, line.allocated - item.quantity);
      line.delivered += quantity;
    }
    if (request) refreshRequestStatus(request);
    const record = this.#record(store, trip, stop, item, quantity, note);
    store.addDelivery(record);
    return record;
  }

  #record(store: LogisticsStore, trip: Trip, stop: Stop, item: Stop['items'][number], delivered: number, note: string | null): DeliveryRecord {
    const id = store.nextId('DLV');
    const at = this.#now().toISOString();
    return {
      delivery_id: id,
      trip_id: trip.trip_id,
      request_id: item.request_id,
      facility_id: stop.site_id,
      item_id: item.item_id,
      expected: item.quantity,
      delivered,
      outcome: delivered >= item.quantity ? 'delivered' : delivered > 0 ? 'partial' : 'failed',
      // Proof of delivery: a short digest of what was handed over, where and when (shown to the receiver).
      proof_token: createHash('sha256').update(`${id}|${trip.trip_id}|${stop.site_id}|${item.item_id}|${delivered}|${at}`).digest('hex').slice(0, 12),
      at,
      note,
    };
  }

  #publishDrop(trip: Trip, stop: Stop, records: DeliveryRecord[]): void {
    for (const requestId of new Set(records.map((r) => r.request_id))) {
      const units = records.filter((r) => r.request_id === requestId).reduce((s, r) => s + r.delivered, 0);
      this.#bus.publish(
        createEvent('delivery.completed', {
          source: PROCUREMENT_AGENT,
          entity_id: trip.trip_id,
          correlation_id: trip.trip_id,
          payload: { trip_id: trip.trip_id, request_id: requestId, facility_id: stop.site_id, units },
          now: this.#now(),
        }),
      );
    }
  }
}

function driverInstruction(store: LogisticsStore, trip: Trip, callSign: string, supplierName: string): string {
  const names = (id: string) => store.node(id)?.label ?? id;
  const drops = trip.stops.filter((s) => s.kind === 'drop').map((s) => names(s.site_id));
  const cold = trip.cold_chain ? ' Keep the refrigeration unit on (2–8 °C) for the whole trip.' : '';
  const risk = trip.max_risk >= 5 ? ` Route passes roads rated ${trip.max_risk}/10 risk: drive with caution and report blockages.` : '';
  return `${callSign}: load at ${supplierName}, then deliver to ${drops.join(', then ')}.${cold}${risk} Collect a signature and the proof code at each drop.`;
}

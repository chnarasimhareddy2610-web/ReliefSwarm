import type { PriorityBand, UnmetLine } from '../../domain/logistics.ts';
import { requireProduct } from '../../logistics/catalog.ts';
import type { Availability } from '../../logistics/store.ts';

/** One outstanding request line, in the order the demand agent ranked it. */
export interface DemandLine {
  request_id: string;
  facility_id: string;
  /** Road-network node of the facility. */
  node_id: string;
  item_id: string;
  quantity: number;
  score: number;
  band: PriorityBand;
}

export interface SupplierOption {
  supplier_id: string;
  node_id: string;
  lead_time_min: number;
}

/** Units of one item, from one supplier, for one request line. */
export interface Allocation {
  request_id: string;
  facility_id: string;
  item_id: string;
  supplier_id: string;
  quantity: number;
  cold_chain: boolean;
  /** Estimated seconds from order to arrival (lead time + drive). */
  eta_s: number;
}

export interface RationNote {
  item_id: string;
  demand: number;
  supply: number;
  /** Fraction of non-P1 demand that could be met. */
  fill_rate: number;
}

export interface SourcingResult {
  allocations: Allocation[];
  unmet: UnmetLine[];
  rationed: RationNote[];
  /** Request lines served from more than one supplier. */
  split_lines: number;
}

export interface SourcingInput {
  lines: DemandLine[];
  suppliers: SupplierOption[];
  availability: (supplierId: string, itemId: string) => Availability;
  /** Drive time in seconds between two nodes, or null if unreachable. */
  travelTime: (fromNode: string, toNode: string) => number | null;
  /** Facilities reported damaged: deliveries are held. */
  facilityOperational: (siteId: string) => boolean;
}

/**
 * A supplier that can cover the whole line is preferred over splitting, as
 * long as it is at most this much slower than the fastest option.
 */
export const SINGLE_SOURCE_TOLERANCE = 1.25;

/** A split that would fetch less than this share of a line from a second stop is not worth the extra pickup. */
export const SMALL_SPLIT_SHARE = 0.15;

/**
 * Agent 3's allocation policy.
 *
 * 1. Quantity: when region-wide usable stock covers demand, every line gets
 *    what it asked for. Under shortage, P1 lines are served first in full
 *    (triage), and the remainder is shared across the other lines at a
 *    common fill rate weighted by priority score (no line gets more than it
 *    asked for, and nobody is starved outright).
 * 2. Source: each line is filled from the supplier with the shortest
 *    lead time + drive time that can still reach the facility; a single
 *    supplier is preferred to a split when it is not much slower.
 *
 * Blocked stock (offline supplier, cold item without power or cold store)
 * never counts as supply.
 */
export function planSourcing(input: SourcingInput): SourcingResult {
  const unmet: UnmetLine[] = [];
  const rationed: RationNote[] = [];
  const remaining = new Map<string, number>();
  const blockedReasons = new Map<string, Set<string>>();
  const key = (s: string, i: string) => `${s}:${i}`;

  const live: DemandLine[] = [];
  for (const line of input.lines) {
    if (line.quantity <= 0) continue;
    if (!input.facilityOperational(line.facility_id)) {
      unmet.push(unmetLine(line, line.quantity, 'facility_unreachable', 'Facility is reported damaged; deliveries are held until it is operational again.'));
      continue;
    }
    live.push(line);
  }

  // Usable supply per item across all suppliers.
  const items = [...new Set(live.map((l) => l.item_id))];
  const supplyByItem = new Map<string, number>();
  for (const itemId of items) {
    let total = 0;
    for (const s of input.suppliers) {
      const a = input.availability(s.supplier_id, itemId);
      remaining.set(key(s.supplier_id, itemId), a.usable);
      total += a.usable;
      if (a.blocked && a.on_hand - a.reserved > 0) {
        const reasons = blockedReasons.get(itemId) ?? new Set<string>();
        reasons.add(a.blocked);
        blockedReasons.set(itemId, reasons);
      }
    }
    supplyByItem.set(itemId, total);
  }

  // Step 1: how much each line may have.
  const target = new Map<DemandLine, number>();
  for (const itemId of items) {
    const lines = live.filter((l) => l.item_id === itemId);
    const demand = lines.reduce((s, l) => s + l.quantity, 0);
    const supply = supplyByItem.get(itemId) ?? 0;
    if (supply >= demand) {
      for (const l of lines) target.set(l, l.quantity);
      continue;
    }
    const p1 = lines.filter((l) => l.band === 'P1');
    const rest = lines.filter((l) => l.band !== 'P1');
    const p1Demand = p1.reduce((s, l) => s + l.quantity, 0);
    if (p1Demand > supply) {
      // Even P1 cannot be covered: share across P1 only.
      for (const [line, qty] of waterFill(p1, supply)) target.set(line, qty);
      for (const l of rest) target.set(l, 0);
    } else {
      for (const l of p1) target.set(l, l.quantity);
      for (const [line, qty] of waterFill(rest, supply - p1Demand)) target.set(line, qty);
    }
    const restDemand = rest.reduce((s, l) => s + l.quantity, 0);
    rationed.push({
      item_id: itemId,
      demand,
      supply,
      fill_rate: restDemand > 0 ? Math.max(0, supply - p1Demand) / restDemand : supply / Math.max(1, p1Demand),
    });
  }

  // Step 2: pick suppliers, highest priority first so they get the closest stock.
  const allocations: Allocation[] = [];
  let splitLines = 0;
  const ordered = [...live].sort((a, b) => b.score - a.score || a.request_id.localeCompare(b.request_id));
  for (const line of ordered) {
    const want = target.get(line) ?? 0;
    const product = requireProduct(line.item_id);
    const options = input.suppliers
      .map((s) => {
        const drive = input.travelTime(s.node_id, line.node_id);
        return { supplier: s, stock: remaining.get(key(s.supplier_id, line.item_id)) ?? 0, eta: drive === null ? null : s.lead_time_min * 60 + drive };
      })
      .filter((o): o is { supplier: SupplierOption; stock: number; eta: number } => o.eta !== null && o.stock > 0)
      .sort((a, b) => a.eta - b.eta || a.supplier.supplier_id.localeCompare(b.supplier.supplier_id));

    let need = want;
    const fastest = options[0];
    const whole = options.find((o) => o.stock >= need);
    // One source beats a split when it is not much slower, or when the split would only add a token remainder.
    const tokenSplit = fastest !== undefined && need > 0 && (need - fastest.stock) / need < SMALL_SPLIT_SHARE;
    if (fastest && whole && whole !== fastest && (whole.eta <= fastest.eta * SINGLE_SOURCE_TOLERANCE || tokenSplit)) {
      options.splice(options.indexOf(whole), 1);
      options.unshift(whole);
    }
    let sources = 0;
    for (const o of options) {
      if (need <= 0) break;
      const take = Math.min(need, o.stock);
      remaining.set(key(o.supplier.supplier_id, line.item_id), o.stock - take);
      allocations.push({
        request_id: line.request_id,
        facility_id: line.facility_id,
        item_id: line.item_id,
        supplier_id: o.supplier.supplier_id,
        quantity: take,
        cold_chain: product.cold_chain,
        eta_s: Math.round(o.eta),
      });
      need -= take;
      sources++;
    }
    if (sources > 1) splitLines++;

    const short = line.quantity - (want - need);
    if (short > 0) unmet.push(shortfall(line, short, want, need, supplyByItem.get(line.item_id) ?? 0, blockedReasons.get(line.item_id), options.length));
  }

  return { allocations, unmet, rationed, split_lines: splitLines };
}

/**
 * Weighted fair share: line i gets min(need_i, λ · need_i · w_i), where
 * w_i = score_i / mean score and λ is found by bisection so the shares use
 * all the supply. Fractions are rounded by largest remainder, so units are
 * conserved and small requests are not rounded down to nothing.
 */
export function waterFill(lines: DemandLine[], supply: number): Map<DemandLine, number> {
  const out = new Map<DemandLine, number>(lines.map((l) => [l, 0]));
  const open = lines.filter((l) => l.quantity > 0);
  const need = open.reduce((s, l) => s + l.quantity, 0);
  const budget = Math.max(0, Math.floor(supply));
  if (open.length === 0 || budget === 0) return out;
  if (budget >= need) {
    for (const l of open) out.set(l, l.quantity);
    return out;
  }
  const mean = open.reduce((s, l) => s + Math.max(1, l.score), 0) / open.length;
  const exact = (lambda: number) => open.map((l) => Math.min(l.quantity, lambda * l.quantity * (Math.max(1, l.score) / mean)));
  let lo = 0;
  let hi = 1;
  while (exact(hi).reduce((s, v) => s + v, 0) < budget) hi *= 2;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (exact(mid).reduce((s, v) => s + v, 0) < budget) lo = mid;
    else hi = mid;
  }
  const shares = exact(hi);
  const floors = shares.map(Math.floor);
  let left = budget - floors.reduce((s, v) => s + v, 0);
  const order = shares.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac || (open[b.i]?.score ?? 0) - (open[a.i]?.score ?? 0));
  for (const { i } of order) {
    if (left <= 0) break;
    const l = open[i] as DemandLine;
    if ((floors[i] ?? 0) < l.quantity) {
      floors[i] = (floors[i] ?? 0) + 1;
      left--;
    }
  }
  open.forEach((l, i) => out.set(l, floors[i] ?? 0));
  return out;
}

function shortfall(
  line: DemandLine,
  short: number,
  want: number,
  notFilled: number,
  supply: number,
  blocked: Set<string> | undefined,
  reachable: number,
): UnmetLine {
  const product = requireProduct(line.item_id);
  if (reachable === 0 && supply > 0) {
    return unmetLine(line, short, 'no_route', `No supplier holding ${product.name} can reach this facility on open roads.`);
  }
  if (supply === 0 && blocked?.size) {
    const why = [...blocked]
      .map((b) => (b === 'power_outage' ? 'cold stores without power' : b === 'no_cold_storage' ? 'no refrigerated storage' : 'supplier offline'))
      .join(', ');
    return unmetLine(line, short, product.cold_chain ? 'cold_chain_unavailable' : 'no_stock', `Stock exists but cannot be used: ${why}.`);
  }
  if (notFilled > 0) return unmetLine(line, short, 'no_stock', `Reachable suppliers ran out of ${product.name}.`);
  return unmetLine(
    line,
    short,
    'no_stock',
    `Only ${supply.toLocaleString('en-IN')} ${product.unit}s usable region-wide; shared by priority, this line gets ${want.toLocaleString('en-IN')}.`,
  );
}

function unmetLine(line: DemandLine, quantity: number, reason: UnmetLine['reason'], detail: string): UnmetLine {
  return { request_id: line.request_id, facility_id: line.facility_id, item_id: line.item_id, quantity, reason, detail };
}

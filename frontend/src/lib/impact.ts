import type { LogisticsSnapshot } from '../api/logistics';

export interface Impact {
  /** People at facilities whose requests have been fully or partly delivered. */
  peopleSupplied: number;
  /** Driving minutes the optimiser saved against a greedy nearest-stop dispatcher, over recent plans. */
  minutesSaved: number;
  /** Share of cold-chain units delivered intact; null until a cold-chain delivery happens. */
  coldChainPct: number | null;
  /** Average time from a trip being planned to leaving; null until a trip is dispatched. */
  avgDispatchS: number | null;
}

export function computeImpact(logistics: LogisticsSnapshot): Impact {
  const served = new Map<string, number>();
  for (const r of logistics.requests) {
    if (r.status === 'fulfilled' || r.status === 'partially_fulfilled' || r.lines.some((l) => l.delivered > 0)) {
      served.set(r.facility_id, Math.max(served.get(r.facility_id) ?? 0, r.population));
    }
  }
  const peopleSupplied = [...served.values()].reduce((a, b) => a + b, 0);

  const minutesSaved = Math.round(
    logistics.plans.reduce(
      (sum, p) => sum + (p.solver.baseline !== null && p.solver.objective !== null ? Math.max(0, p.solver.baseline - p.solver.objective) : 0),
      0,
    ) / 60,
  );

  const cold = new Set(logistics.catalog.filter((p) => p.cold_chain).map((p) => p.item_id));
  const coldRows = logistics.deliveries.filter((d) => cold.has(d.item_id));
  const expected = coldRows.reduce((a, d) => a + d.expected, 0);
  const coldChainPct = expected > 0 ? Math.round((coldRows.reduce((a, d) => a + d.delivered, 0) / expected) * 1000) / 10 : null;

  const waits = logistics.trips.filter((t) => t.dispatched_at).map((t) => (Date.parse(t.dispatched_at!) - Date.parse(t.created_at)) / 1000);
  const valid = waits.filter((w) => Number.isFinite(w) && w >= 0);
  const avgDispatchS = valid.length ? Math.round(valid.reduce((a, b) => a + b, 0) / valid.length) : null;

  return { peopleSupplied, minutesSaved, coldChainPct, avgDispatchS };
}

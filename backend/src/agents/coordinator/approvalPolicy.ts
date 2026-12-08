import type { ApprovalReason, Trip, UnmetLine } from '../../domain/logistics.ts';
import type { Site } from '../../domain/types.ts';
import { getProduct } from '../../logistics/catalog.ts';
import type { Contention } from '../fleet/fleetPlanner.ts';

export interface PolicyContext {
  /** Route risk (0–10) above which a person must approve (APPROVAL_RISK_THRESHOLD, default 7). */
  riskThreshold: number;
  sites: Map<string, Site>;
  /** Everything the plan could not cover (sourcing + fleet). */
  unmet: UnmetLine[];
  contention: Contention[];
  siteName: (id: string) => string;
  /** Every trip in the same plan, so a shortfall is put to the operator once, not on each trip. */
  planTrips?: readonly Trip[];
}

const units = (trip: Trip, facilityId: string, pick: (itemId: string, requestId: string) => boolean) =>
  trip.stops
    .filter((s) => s.kind === 'drop' && s.site_id === facilityId)
    .reduce((sum, s) => sum + s.items.filter((i) => pick(i.item_id, i.request_id)).reduce((a, i) => a + i.quantity, 0), 0);

/**
 * The trip that answers for a life-saving shortfall: one carrying the short
 * item if any does, otherwise the largest trip to that facility for the
 * request. Only that trip is held for approval.
 */
function ownsShortfall(trip: Trip, gap: UnmetLine, planTrips: readonly Trip[]): boolean {
  const carrying = planTrips.filter((t) => units(t, gap.facility_id, (item, req) => item === gap.item_id && req === gap.request_id) > 0);
  if (carrying.length > 0) return carrying.some((t) => t.trip_id === trip.trip_id);
  const forRequest = (t: Trip) => units(t, gap.facility_id, (_item, req) => req === gap.request_id);
  const owner = planTrips.filter((t) => forRequest(t) > 0).sort((a, b) => forRequest(b) - forRequest(a) || a.trip_id.localeCompare(b.trip_id))[0];
  return owner?.trip_id === trip.trip_id;
}

/**
 * Gap #4: the concrete rules that stop the swarm and ask a person. A trip is
 * held for approval when any rule fires; every other trip may go
 * automatically. Rules are evaluated per trip, so one risky trip does not
 * block the rest of the plan.
 *
 * 1. route_risk — the route crosses a road rated above the threshold.
 * 2. unverified_route — the route uses roads with no current hazard data.
 * 3. partial_life_critical — the trip serves a hospital request whose
 *    life-saving items can only be partly delivered: someone must accept
 *    the shortfall (and look for other sources). Raised once per shortfall,
 *    on the trip carrying that item (or the main trip for the request).
 * 4. vehicle_contention — two high-priority facilities needed the last
 *    suitable vehicle; the planner's choice must be confirmed.
 */
export function approvalReasons(trip: Trip, ctx: PolicyContext): ApprovalReason[] {
  const reasons: ApprovalReason[] = [];
  if (trip.max_risk > ctx.riskThreshold) {
    const worst = trip.legs.reduce((m, l) => Math.max(m, l.max_risk), 0);
    reasons.push({ rule: 'route_risk', detail: `Route crosses a road rated ${worst.toFixed(1)}/10, above the ${ctx.riskThreshold}/10 approval threshold.` });
  }
  if (trip.legs.some((l) => l.uses_unverified)) {
    reasons.push({ rule: 'unverified_route', detail: 'Route uses roads with no current hazard data; conditions are unknown.' });
  }

  const requestIds = new Set(trip.stops.filter((s) => s.kind === 'drop').flatMap((s) => s.items.map((i) => i.request_id)));
  for (const stop of trip.stops) {
    if (stop.kind !== 'drop' || ctx.sites.get(stop.site_id)?.kind !== 'hospital') continue;
    const planTrips = ctx.planTrips ?? [trip];
    const gaps = ctx.unmet.filter(
      (u) =>
        requestIds.has(u.request_id) &&
        u.facility_id === stop.site_id &&
        getProduct(u.item_id)?.criticality === 'life_saving' &&
        ownsShortfall(trip, u, planTrips),
    );
    if (gaps.length === 0) continue;
    const delivered = (itemId: string) => stop.items.filter((i) => i.item_id === itemId).reduce((s, i) => s + i.quantity, 0);
    const lines = gaps.map(
      (g) => `${getProduct(g.item_id)?.name ?? g.item_id}: ${g.quantity} short${delivered(g.item_id) ? ` (${delivered(g.item_id)} on this trip)` : ''}`,
    );
    reasons.push({
      rule: 'partial_life_critical',
      detail: `${ctx.siteName(stop.site_id)} can only be partly supplied with life-saving items — ${lines.join('; ')}.`,
    });
  }

  const contention = ctx.contention.find((c) => c.winner_trip_id === trip.trip_id);
  if (contention) {
    reasons.push({
      rule: 'vehicle_contention',
      detail: `Last suitable vehicle: ${contention.winner_facility_ids.map(ctx.siteName).join(', ')} chosen over ${contention.loser_facility_ids.map(ctx.siteName).join(', ')}. ${contention.detail}`,
    });
  }
  return reasons;
}

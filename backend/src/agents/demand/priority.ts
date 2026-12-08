import type { PriorityAssessment, PriorityBand, PriorityContribution, ReliefRequest } from '../../domain/logistics.ts';
import type { AssessmentLevel, Site } from '../../domain/types.ts';
import { loadOf, requireProduct } from '../../logistics/catalog.ts';
import { outstanding } from '../../logistics/store.ts';

/**
 * Weighted, explainable priority scoring (blueprint: "weighted priority
 * scoring"). Every point is attributed to a named factor so an operator
 * can see exactly why one request outranks another. Deterministic: the same
 * request, hazard picture and clock always give the same score.
 */
export const PRIORITY_POLICY = {
  /** Maximum points per factor; they sum to 100 before any re-queue boost. */
  max: { criticality: 30, facility: 15, hazard: 20, deadline: 20, population: 10, waiting: 5 },
  criticality: { life_saving: 30, essential: 18, support: 8 },
  facility: { hospital: 15, camp: 8, shelter: 8, warehouse: 0, depot: 0 } as Record<Site['kind'], number>,
  /** Unknown hazard data is scored as moderately dangerous, never as safe. */
  unknownHazardPoints: 10,
  /** Population at which the population factor saturates. */
  populationSaturation: 1500,
  /** Minutes of waiting per point of the waiting factor (prevents starvation). */
  minutesPerWaitingPoint: 30,
  /** Points carried by a deficit re-queued after a partial delivery (gap #2). */
  requeueBoost: 15,
  bands: { P1: 70, P2: 50, P3: 30 },
} as const;

export interface PriorityContext {
  facility: Site;
  hazard: { level: AssessmentLevel; score: number } | null;
  facilityPowerOutage: boolean;
  /** Largest vehicle capacity in the fleet, to express the need in vehicle loads. */
  largestVehicle: { capacity_kg: number; capacity_l: number } | null;
  now: Date;
}

export function bandFor(score: number): PriorityBand {
  const { bands } = PRIORITY_POLICY;
  return score >= bands.P1 ? 'P1' : score >= bands.P2 ? 'P2' : score >= bands.P3 ? 'P3' : 'P4';
}

/** Deadline points rise steeply in the last hours; overdue requests take the maximum. */
export function deadlinePoints(hoursLeft: number): number {
  if (hoursLeft <= 2) return 20;
  if (hoursLeft <= 4) return 16;
  if (hoursLeft <= 8) return 11;
  if (hoursLeft <= 12) return 7;
  if (hoursLeft <= 24) return 3;
  return 0;
}

export function scorePriority(request: ReliefRequest, ctx: PriorityContext): PriorityAssessment {
  const { max } = PRIORITY_POLICY;
  const open = request.lines.filter((l) => outstanding(l) > 0);
  const lines = open.length > 0 ? open : request.lines;
  const products = lines.map((l) => requireProduct(l.item_id));
  const contributions: PriorityContribution[] = [];
  const add = (c: PriorityContribution) => contributions.push({ ...c, points: Math.round(c.points * 10) / 10 });

  // 1. Criticality of the most critical outstanding item.
  const top = products.some((p) => p.criticality === 'life_saving')
    ? 'life_saving'
    : products.some((p) => p.criticality === 'essential')
      ? 'essential'
      : 'support';
  const lifeSaving = products.filter((p) => p.criticality === 'life_saving').map((p) => p.name);
  add({
    code: 'criticality',
    label: 'Item criticality',
    points: PRIORITY_POLICY.criticality[top],
    detail:
      top === 'life_saving'
        ? `Life-saving items outstanding: ${lifeSaving.join(', ')}.`
        : top === 'essential'
          ? 'Essential relief items outstanding.'
          : 'Support items only.',
  });

  // 2. Facility type, plus cold-chain exposure when the facility has lost power.
  const coldNeeded = products.some((p) => p.cold_chain);
  const facilityPoints = Math.min(max.facility, PRIORITY_POLICY.facility[ctx.facility.kind] + (ctx.facilityPowerOutage && coldNeeded ? 5 : 0));
  add({
    code: 'facility',
    label: 'Facility type',
    points: facilityPoints,
    detail: `${ctx.facility.name} is a ${ctx.facility.kind}${ctx.facilityPowerOutage && coldNeeded ? ' without power, holding cold-chain stock' : ''}.`,
  });

  // 3. Hazard at the facility from Agent 1.
  const hazard = ctx.hazard;
  const hazardPoints = !hazard || hazard.level === 'unknown' ? PRIORITY_POLICY.unknownHazardPoints : (hazard.score / 100) * max.hazard;
  add({
    code: 'hazard',
    label: 'Hazard at site',
    points: hazardPoints,
    detail:
      !hazard || hazard.level === 'unknown'
        ? 'No current hazard data for the site; treated as moderately exposed.'
        : `Weather & Hazard agent rates the site ${hazard.level} (score ${hazard.score}/100).`,
  });

  // 4. Deadline urgency.
  const hoursLeft = (Date.parse(request.deadline) - ctx.now.getTime()) / 3_600_000;
  add({
    code: 'deadline',
    label: 'Deadline',
    points: deadlinePoints(hoursLeft),
    detail: hoursLeft <= 0 ? `Overdue by ${formatHours(-hoursLeft)}.` : `Due in ${formatHours(hoursLeft)}.`,
  });

  // 5. People served.
  add({
    code: 'population',
    label: 'People served',
    points: Math.min(1, request.population / PRIORITY_POLICY.populationSaturation) * max.population,
    detail: request.population > 0 ? `${request.population.toLocaleString('en-IN')} people at the facility.` : 'Population not reported.',
  });

  // 6. Time already waited (ageing prevents starvation of low-score requests).
  const waitingMin = Math.max(0, (ctx.now.getTime() - Date.parse(request.created_at)) / 60_000);
  add({
    code: 'waiting',
    label: 'Time waiting',
    points: Math.min(max.waiting, waitingMin / PRIORITY_POLICY.minutesPerWaitingPoint),
    detail: `Open for ${formatHours(waitingMin / 60)}.`,
  });

  // 7. Re-queued deficit from a failed or partial delivery (gap #2).
  if (request.boost > 0) {
    add({
      code: 'requeue',
      label: 'Re-queued shortfall',
      points: request.boost,
      detail: `Remaining quantity from ${request.parent_request_id ?? 'an earlier request'} after a partial delivery.`,
    });
  }

  const score = Math.min(100, Math.round(contributions.reduce((sum, c) => sum + c.points, 0)));
  const items = open.map((l) => ({ item_id: l.item_id, quantity: outstanding(l) }));
  const load = loadOf(items);
  const vehicle = ctx.largestVehicle;
  return {
    request_id: request.request_id,
    score,
    band: bandFor(score),
    contributions,
    requirement: {
      weight_kg: load.weight_kg,
      volume_l: load.volume_l,
      cold_chain: load.cold_chain,
      life_saving: items.some((i) => requireProduct(i.item_id).criticality === 'life_saving'),
      vehicle_loads: vehicle
        ? Math.max(items.length > 0 ? 1 : 0, Math.ceil(Math.max(load.weight_kg / vehicle.capacity_kg, load.volume_l / vehicle.capacity_l)))
        : 0,
    },
    outstanding_units: items.reduce((sum, i) => sum + i.quantity, 0),
    assessed_at: ctx.now.toISOString(),
  };
}

function formatHours(hours: number): string {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  return `${Math.round(hours * 10) / 10} h`;
}

/** Highest score first; ties go to the earlier deadline, then the older request. */
export function comparePriority(a: { score: number; deadline: string; created_at: string; request_id: string }, b: typeof a): number {
  return (
    b.score - a.score ||
    Date.parse(a.deadline) - Date.parse(b.deadline) ||
    Date.parse(a.created_at) - Date.parse(b.created_at) ||
    a.request_id.localeCompare(b.request_id)
  );
}

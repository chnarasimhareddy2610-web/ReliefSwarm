import type {
  ApprovalReason,
  Escalation,
  PriorityBand,
  Product,
  ReliefRequest,
  RequestLine,
  RequestStatus,
  SupplyOrder,
  Trip,
  TripStatus,
  VehicleStatus,
  VehicleType,
} from '../api/logistics';

/** Units still to be planned: not delivered, not on a truck, not moved to a follow-up request. */
export const outstanding = (line: RequestLine) => Math.max(0, line.requested - line.delivered - line.allocated - line.requeued);

export const BAND_TONE: Record<PriorityBand, 'severe' | 'warning' | 'watch' | 'normal'> = { P1: 'severe', P2: 'warning', P3: 'watch', P4: 'normal' };

export const BAND_LABEL: Record<PriorityBand, string> = {
  P1: 'P1 · Immediate',
  P2: 'P2 · Urgent',
  P3: 'P3 · Priority',
  P4: 'P4 · Routine',
};

export const REQUEST_STATUS_LABEL: Record<RequestStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  fulfilled: 'Fulfilled',
  partially_fulfilled: 'Partly fulfilled',
  cancelled: 'Cancelled',
};

export const SOURCE_LABEL: Record<ReliefRequest['source'], string> = {
  seed: 'Scenario',
  operator: 'Operator',
  report: 'Field report',
  deficit: 'Shortfall re-queue',
};

export const TRIP_STATUS_LABEL: Record<TripStatus, string> = {
  proposed: 'Proposed',
  awaiting_approval: 'Needs approval',
  dispatched: 'Dispatched',
  in_transit: 'In transit',
  completed: 'Completed',
  held: 'Held',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

export const VEHICLE_TYPE_LABEL: Record<VehicleType, string> = {
  van: 'Cargo van',
  truck: 'Light truck',
  reefer_van: 'Refrigerated van',
  high_clearance: 'High-clearance truck',
};

export const VEHICLE_STATUS_LABEL: Record<VehicleStatus, string> = {
  available: 'Available',
  assigned: 'Assigned',
  en_route: 'En route',
  broken_down: 'Broken down',
  offline: 'Offline',
};

export function productIndex(catalog: Product[]): Map<string, Product> {
  return new Map(catalog.map((p) => [p.item_id, p]));
}

/** "1,200 × Water · 600 × Rations +2 more" — compact line summary for tables. */
export function summariseLines(lines: { item_id: string; quantity: number }[], products: Map<string, Product>, max = 2): string {
  const parts = lines.slice(0, max).map((l) => `${l.quantity.toLocaleString()} × ${products.get(l.item_id)?.name ?? l.item_id}`);
  const rest = lines.length - max;
  return rest > 0 ? `${parts.join(' · ')} +${rest} more` : parts.join(' · ');
}

/** Hours (may be negative) until an ISO time. */
export function hoursUntil(iso: string, now: number): number {
  return (Date.parse(iso) - now) / 3_600_000;
}

export function formatDue(iso: string, now: number): string {
  const h = hoursUntil(iso, now);
  if (h < 0) return `${formatHours(-h)} overdue`;
  return `in ${formatHours(h)}`;
}

function formatHours(h: number): string {
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${h < 10 ? h.toFixed(1).replace(/\.0$/, '') : Math.round(h)} h`;
  return `${Math.round(h / 24)} d`;
}

export function formatKm(metres: number): string {
  return `${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km`;
}

export function formatDuration(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export const ORDER_STATUS_LABEL: Record<SupplyOrder['status'], string> = {
  reserved: 'Reserved',
  picked_up: 'Picked up',
  delivered: 'Delivered',
  partially_delivered: 'Partly delivered',
  cancelled: 'Cancelled',
};

export const APPROVAL_RULE_LABEL: Record<ApprovalReason['rule'], string> = {
  route_risk: 'Risky route',
  unverified_route: 'Unverified roads',
  partial_life_critical: 'Life-saving shortfall',
  vehicle_contention: 'Last vehicle',
  no_route: 'No route',
};

export const ESCALATION_LABEL: Record<Escalation['rule'], string> = {
  approval_required: 'Approval needed',
  unmet_p1: 'P1 not covered',
  route_blocked: 'Route blocked',
  breakdown: 'Breakdown',
  stale_plan: 'Plan not applied',
};

export const TRIP_TONE: Record<TripStatus, 'severe' | 'warning' | 'watch' | 'normal' | 'info'> = {
  proposed: 'watch',
  awaiting_approval: 'warning',
  dispatched: 'info',
  in_transit: 'info',
  completed: 'normal',
  held: 'watch',
  cancelled: 'watch',
  failed: 'severe',
};

export const ACTIVE_TRIP: ReadonlySet<TripStatus> = new Set(['dispatched', 'in_transit']);
export const PENDING_TRIP: ReadonlySet<TripStatus> = new Set(['proposed', 'awaiting_approval']);

/** Share of a trip's drops completed (0–1). */
export function tripProgress(trip: Trip): number {
  const drops = trip.stops.filter((s) => s.kind === 'drop');
  return drops.length === 0 ? 0 : drops.filter((s) => s.status === 'done').length / drops.length;
}

/** The next stop not yet reached, if any. */
export const nextStop = (trip: Trip) => trip.stops.find((s) => s.status === 'pending') ?? null;

/** All units dropped by a trip, per item. */
export function tripItems(trip: Trip): { item_id: string; quantity: number }[] {
  const totals = new Map<string, number>();
  for (const stop of trip.stops) if (stop.kind === 'drop') for (const i of stop.items) totals.set(i.item_id, (totals.get(i.item_id) ?? 0) + i.quantity);
  return [...totals].map(([item_id, quantity]) => ({ item_id, quantity }));
}

/** Full node path of a trip (legs joined without repeating the shared junction). */
export function tripPath(trip: Trip): string[] {
  return trip.legs.flatMap((leg, i) => (i === 0 ? leg.node_path : leg.node_path.slice(1)));
}

export const formatInr = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`;

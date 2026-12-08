import type { AgentLog } from '../../core/agentLog.ts';
import { DomainError } from '../../core/errors.ts';
import type { EventBus } from '../../core/eventBus.ts';
import { createEvent } from '../../core/events.ts';
import type { Plan, Trip, UnmetLine } from '../../domain/logistics.ts';
import type { Region } from '../../domain/types.ts';
import { getProduct } from '../../logistics/catalog.ts';
import { outstanding, type LogisticsStore } from '../../logistics/store.ts';
import type { LlmRouter } from '../../providers/llm.ts';
import type { DemandAgent, HazardLookup, RankedDemand } from '../demand/demandAgent.ts';
import type { FleetAgent } from '../fleet/fleetAgent.ts';
import { edgeIndexAt } from '../fleet/fleetAgent.ts';
import type { RequestRank } from '../fleet/fleetPlanner.ts';
import type { ProcurementAgent } from '../procurement/procurementAgent.ts';
import type { RoutingAgent } from '../routing/routingAgent.ts';
import type { SupplierAgent } from '../supplier/supplierAgent.ts';
import { approvalReasons } from './approvalPolicy.ts';

export const COORDINATOR = 'coordinator';

export class CoordinatorError extends DomainError {}

export interface Escalation {
  escalation_id: string;
  rule: 'approval_required' | 'unmet_p1' | 'route_blocked' | 'breakdown' | 'stale_plan';
  detail: string;
  ref_id: string | null;
  at: string;
}

export interface CoordinatorSettings {
  simSpeedup: number;
  autoDispatch: boolean;
  approvalRiskThreshold: number;
}

/** How long a facility is left out of planning after the operator rejects a trip to it. */
const HOLD_MS = 10 * 60_000;
const MAX_ESCALATIONS = 40;
const MAX_ATTEMPTS = 3;

const ACTIVE: ReadonlySet<Trip['status']> = new Set(['dispatched', 'in_transit']);
const PENDING: ReadonlySet<Trip['status']> = new Set(['proposed', 'awaiting_approval']);

/**
 * Agent 7 — Coordinator. Runs the pipeline (demand → supply → routing →
 * fleet → procurement) as one plan, decides which trips may go on their own
 * and which need a person (gap #4), executes approvals and rejections,
 * advances the simulation clock, re-routes trips when roads change, and
 * recovers from breakdowns by re-queuing what did not arrive.
 *
 * Agents never call each other; this class is the only place that sequences
 * them, and every step is also published on the event bus.
 */
export class Coordinator {
  readonly #bus: EventBus;
  readonly #log: AgentLog;
  readonly #agents: { demand: DemandAgent; supplier: SupplierAgent; routing: RoutingAgent; fleet: FleetAgent; procurement: ProcurementAgent };
  readonly #settings: CoordinatorSettings;
  readonly #llm: LlmRouter | null;
  readonly #now: () => Date;
  readonly #holds = new Map<string, { until: number; reason: string }>();
  #escalations: Escalation[] = [];
  #escalationSeq = 0;
  #lastTick: number | null = null;
  #planning: Promise<Plan> | null = null;
  readonly #checkedGraph = new Map<string, number>();

  constructor(options: {
    bus: EventBus;
    log: AgentLog;
    agents: { demand: DemandAgent; supplier: SupplierAgent; routing: RoutingAgent; fleet: FleetAgent; procurement: ProcurementAgent };
    settings: CoordinatorSettings;
    llm?: LlmRouter | null;
    now?: () => Date;
  }) {
    this.#bus = options.bus;
    this.#log = options.log;
    this.#agents = options.agents;
    this.#settings = options.settings;
    this.#llm = options.llm ?? null;
    this.#now = options.now ?? (() => new Date());
  }

  get escalations(): readonly Escalation[] {
    return this.#escalations;
  }

  get holds(): { facility_id: string; until: string; reason: string }[] {
    const now = this.#now().getTime();
    return [...this.#holds.entries()]
      .filter(([, h]) => h.until > now)
      .map(([facility_id, h]) => ({ facility_id, until: new Date(h.until).toISOString(), reason: h.reason }));
  }

  /** One planning round. Concurrent calls share the round in progress. */
  plan(store: LogisticsStore, region: Region, hazardAt: HazardLookup, trigger: string): Promise<Plan> {
    this.#planning ??= this.#planRound(store, region, hazardAt, trigger).finally(() => {
      this.#planning = null;
    });
    return this.#planning;
  }

  async #planRound(store: LogisticsStore, region: Region, hazardAt: HazardLookup, trigger: string): Promise<Plan> {
    const started = performance.now();
    const { demand, supplier, routing, fleet, procurement } = this.#agents;
    const sites = new Map(region.sites.map((s) => [s.site_id, s]));
    const siteName = (id: string) => sites.get(id)?.name ?? id;

    this.#revalidatePending(store);
    for (let attempt = 1; ; attempt++) {
      const version = store.version;
      const now = this.#now();
      const ranked = demand.assess(store, region, hazardAt, trigger).filter((r) => r.priority.outstanding_units > 0);
      const { plannable, held } = this.#applyHolds(ranked, now.getTime());
      const sourcing = supplier.source(store, plannable, routing.travelTime(store, true), trigger);
      const ranks = new Map<string, RequestRank>(
        plannable.map((r) => [r.request.request_id, { score: r.priority.score, band: r.priority.band, deadline: r.request.deadline }]),
      );
      const planId = store.nextId('PLN');
      const fleetPlan = await fleet.plan(store, routing, sourcing.allocations, ranks, planId, trigger);

      // Another command changed the world while the solver ran: plan again on fresh data.
      if (store.version !== version) {
        if (attempt < MAX_ATTEMPTS) continue;
        this.#escalate('stale_plan', 'The situation kept changing during planning; the plan was not applied. It will run again shortly.', planId);
        throw new CoordinatorError(409, 'State changed during planning; try again.');
      }

      const unmet: UnmetLine[] = [...held, ...sourcing.unmet, ...fleetPlan.unmet];
      const committed: Trip[] = [];
      let awaiting = 0;
      for (const trip of fleetPlan.trips) {
        const reasons = approvalReasons(trip, {
          riskThreshold: this.#settings.approvalRiskThreshold,
          sites,
          unmet,
          contention: fleetPlan.contention,
          siteName,
          planTrips: fleetPlan.trips,
        });
        trip.approval.required = reasons.length > 0;
        trip.approval.reasons = reasons;
        trip.status = reasons.length > 0 ? 'awaiting_approval' : 'proposed';
        const reserved = procurement.reserve(store, trip);
        if (!reserved.ok) {
          trip.status = 'failed';
          trip.notes.push(reserved.reason);
          store.trips.set(trip.trip_id, trip);
          continue;
        }
        const vehicle = store.vehicles.get(trip.vehicle_id);
        if (vehicle) {
          vehicle.status = 'assigned';
          vehicle.trip_id = trip.trip_id;
        }
        store.trips.set(trip.trip_id, trip);
        committed.push(trip);
        if (trip.approval.required) {
          awaiting++;
          this.#escalate('approval_required', `${trip.trip_id} (${siteNames(trip, siteName)}): ${reasons.map((r) => r.detail).join(' ')}`, trip.trip_id);
        } else if (this.#settings.autoDispatch) {
          this.#dispatch(store, trip);
        }
      }

      const p1 = new Set(plannable.filter((r) => r.priority.band === 'P1').map((r) => r.request.request_id));
      for (const u of unmet.filter((x) => p1.has(x.request_id))) {
        this.#escalate(
          'unmet_p1',
          `${siteName(u.facility_id)} (${u.request_id}, P1): ${u.quantity} × ${getProduct(u.item_id)?.name ?? u.item_id} cannot be delivered — ${u.detail}`,
          u.request_id,
        );
      }

      const unmetUnits = unmet.reduce((s, u) => s + u.quantity, 0);
      const units = committed.reduce(
        (s, t) => s + t.stops.filter((x) => x.kind === 'drop').reduce((a, x) => a + x.items.reduce((b, i) => b + i.quantity, 0), 0),
        0,
      );
      const plan: Plan = {
        plan_id: planId,
        created_at: now.toISOString(),
        trigger,
        trip_ids: committed.map((t) => t.trip_id),
        unmet,
        solver: {
          name: fleetPlan.solver.name,
          status: committed.length === 0 ? 'empty' : fleetPlan.solver.status,
          runtime_ms: fleetPlan.solver.runtime_ms,
          objective: fleetPlan.solver.objective,
          baseline: fleetPlan.solver.baseline > 0 ? fleetPlan.solver.baseline : null,
          note:
            fleetPlan.solver.baseline > 0
              ? `Greedy baseline ${Math.round(fleetPlan.solver.baseline / 60)} min of driving; this plan ${Math.round(fleetPlan.solver.objective / 60)} min.`
              : fleetPlan.solver.note,
        },
        summary:
          committed.length === 0
            ? unmetUnits > 0
              ? `No trips possible; ${unmetUnits.toLocaleString('en-IN')} units cannot be delivered.`
              : 'Nothing to deliver.'
            : `${committed.length} trip${committed.length === 1 ? '' : 's'} carrying ${units.toLocaleString('en-IN')} units${awaiting ? `; ${awaiting} need${awaiting === 1 ? 's' : ''} approval` : ''}${unmetUnits ? `; ${unmetUnits.toLocaleString('en-IN')} units unmet` : ''}.`,
        explanation: null,
        explained_by: null,
      };
      plan.explanation = templateExplanation(plan, committed, siteName);
      plan.explained_by = 'template';
      // A round that changes nothing (no trips, same gaps as last time) is not worth a new entry in the history.
      const previous = store.plans[0];
      if (committed.length === 0 && previous && previous.trip_ids.length === 0 && unmetSignature(previous.unmet) === unmetSignature(unmet)) return previous;
      store.addPlan(plan);
      this.#bus.publish(
        createEvent('plan.proposed', {
          source: COORDINATOR,
          entity_id: planId,
          correlation_id: planId,
          payload: { plan_id: planId, trips: committed.length, awaiting_approval: awaiting, unmet_units: unmetUnits, solver: plan.solver.name },
          now,
        }),
      );
      this.#log.record({
        run_id: crypto.randomUUID(),
        agent: COORDINATOR,
        trigger,
        correlation_id: planId,
        started_at: now.toISOString(),
        duration_ms: Math.round((performance.now() - started) * 10) / 10,
        status: unmetUnits > 0 ? 'partial' : 'ok',
        summary: `${planId}: ${plan.summary}`,
        facts: [`Attempt ${attempt}; state version ${version}.`, ...(plan.solver.note ? [plan.solver.note] : [])],
        state_version: store.version,
      });
      if (trigger === 'operator' && this.#llm?.available && committed.length > 0) void this.#explain(plan, committed, siteName);
      return plan;
    }
  }

  approve(store: LogisticsStore, tripId: string, by: string): Trip {
    const trip = this.#pendingTrip(store, tripId);
    if (trip.status !== 'awaiting_approval') throw new CoordinatorError(409, `${tripId} does not need approval.`);
    trip.approval.decision = 'approved';
    trip.approval.decided_by = by;
    trip.approval.decided_at = this.#now().toISOString();
    this.#dispatch(store, trip);
    this.#bus.publish(
      createEvent('plan.approved', { source: 'operator', entity_id: tripId, correlation_id: tripId, payload: { trip_id: tripId, by }, now: this.#now() }),
    );
    return trip;
  }

  /** Manual dispatch of a trip that needed no approval (when AUTO_DISPATCH is off). */
  dispatch(store: LogisticsStore, tripId: string): Trip {
    const trip = this.#pendingTrip(store, tripId);
    if (trip.status !== 'proposed') throw new CoordinatorError(409, `${tripId} needs approval first.`);
    this.#dispatch(store, trip);
    return trip;
  }

  reject(store: LogisticsStore, tripId: string, by: string, reason: string): Trip {
    const trip = this.#pendingTrip(store, tripId);
    trip.approval.decision = 'rejected';
    trip.approval.decided_by = by;
    trip.approval.decided_at = this.#now().toISOString();
    this.#agents.procurement.abort(store, trip, `Rejected by ${by}: ${reason}`, 'cancelled');
    const until = this.#now().getTime() + HOLD_MS;
    for (const stop of trip.stops) if (stop.kind === 'drop') this.#holds.set(stop.site_id, { until, reason: `Operator rejected ${trip.trip_id}: ${reason}` });
    this.#bus.publish(
      createEvent('plan.rejected', {
        source: 'operator',
        entity_id: tripId,
        correlation_id: tripId,
        payload: { trip_id: tripId, by, reason },
        now: this.#now(),
      }),
    );
    return trip;
  }

  /** A vehicle broke down: stop its trip and send what did not arrive back to the queue. */
  breakdown(store: LogisticsStore, vehicleId: string): { trip: Trip | null; requeued: string[] } {
    const vehicle = this.#agents.fleet.breakdown(store, vehicleId);
    const trip = vehicle.trip_id ? (store.trips.get(vehicle.trip_id) ?? null) : null;
    if (!trip || !(ACTIVE.has(trip.status) || PENDING.has(trip.status))) return { trip: null, requeued: [] };
    const { requeued } = this.#agents.procurement.abort(store, trip, `${vehicle.call_sign} broke down`, 'failed');
    this.#escalate(
      'breakdown',
      `${vehicle.call_sign} broke down on ${trip.trip_id}; ${requeued.length ? `${requeued.length} follow-up request(s) raised with boosted priority` : 'goods were still at the supplier and return to the queue'}.`,
      trip.trip_id,
    );
    return { trip, requeued: requeued.map((r) => r.request_id) };
  }

  /**
   * Advances the simulation clock: moves every active trip, executes stops
   * reached, and re-routes around roads that closed since the last check.
   * Returns whether anything a planner cares about changed.
   */
  tick(store: LogisticsStore): { moved: boolean; freedVehicle: boolean } {
    const now = this.#now().getTime();
    const last = this.#lastTick ?? now;
    this.#lastTick = now;
    const dt = ((now - last) / 1000) * this.#settings.simSpeedup;
    let moved = false;
    let freed = false;
    const { fleet, procurement } = this.#agents;
    for (const trip of store.trips.values()) {
      if (!ACTIVE.has(trip.status)) continue;
      const vehicle = store.vehicles.get(trip.vehicle_id);
      if (!vehicle || vehicle.status === 'broken_down') continue;
      if (!this.#keepRouteSafe(store, trip)) continue;
      if (dt <= 0) continue;
      for (const index of fleet.advance(store, trip, dt)) procurement.arrive(store, trip, index);
      moved = true;
      if (fleet.finished(store, trip) && trip.stops.every((s) => s.status !== 'pending')) {
        procurement.complete(store, trip);
        this.#checkedGraph.delete(trip.trip_id);
        freed = true;
      }
    }
    return { moved, freedVehicle: freed };
  }

  #dispatch(store: LogisticsStore, trip: Trip): void {
    const timeline = this.#agents.fleet.timeline(store, trip).map((s) => (s.kind === 'stop' ? { stop: s.stop, start: s.start } : { start: s.start }));
    this.#agents.procurement.dispatch(store, trip, timeline, this.#settings.simSpeedup);
    this.#checkedGraph.set(trip.trip_id, store.network.graph_version);
  }

  /**
   * Checks the rest of an active trip against the current network. A closed
   * or newly dangerous road ahead triggers a re-route from the vehicle's
   * position; if no road is left, the trip stops and its goods are re-queued.
   */
  #keepRouteSafe(store: LogisticsStore, trip: Trip): boolean {
    if (this.#checkedGraph.get(trip.trip_id) === store.network.graph_version) return true;
    this.#checkedGraph.set(trip.trip_id, store.network.graph_version);
    const { routing, fleet, procurement } = this.#agents;
    const vehicle = store.vehicles.get(trip.vehicle_id);
    if (!vehicle) return false;
    const segments = fleet.timeline(store, trip);
    const current = segments.find((s) => trip.progress_s >= s.start && trip.progress_s < s.end) ?? segments.at(-1);
    if (!current) return true;
    const firstLeg =
      current.kind === 'drive' ? current.leg : (segments.find((s) => s.kind === 'drive' && s.start >= current.end) as { leg: number } | undefined)?.leg;
    if (firstLeg === undefined) return true;

    for (let i = firstLeg; i < trip.legs.length; i++) {
      const leg = trip.legs[i];
      if (!leg) continue;
      const seg = segments.find((s) => s.kind === 'drive' && s.leg === i) as { start: number; end: number } | undefined;
      const onThisLeg = current.kind === 'drive' && current.leg === i;
      const fraction = onThisLeg && seg ? (trip.progress_s - seg.start) / Math.max(1, seg.end - seg.start) : 0;
      const fromEdge = onThisLeg ? edgeIndexAt(store, leg, fraction) : 0;
      const status = routing.legStatus(store, leg, fromEdge, vehicle.flood_capable, this.#settings.approvalRiskThreshold);
      if (status === 'ok') continue;
      // Re-route from the end of the segment the vehicle is on (it cannot turn mid-road).
      const startNode = onThisLeg ? (store.edge(leg.edge_ids[fromEdge] ?? '')?.to ?? leg.to_node) : leg.from_node;
      const replacement = routing.leg(store, startNode, leg.to_node, vehicle.flood_capable);
      if (!replacement) {
        this.#bus.publish(
          createEvent('route.blocked', {
            source: 'routing',
            entity_id: trip.trip_id,
            correlation_id: trip.trip_id,
            payload: { trip_id: trip.trip_id, vehicle_id: vehicle.vehicle_id, reason: 'No open road to the next stop' },
            now: this.#now(),
          }),
        );
        procurement.abort(store, trip, `No open road left to ${store.node(leg.to_node)?.label ?? leg.to_node}`, 'failed');
        this.#escalate(
          'route_blocked',
          `${trip.trip_id} (${vehicle.call_sign}) is cut off from ${store.node(leg.to_node)?.label ?? leg.to_node}; undelivered goods re-queued.`,
          trip.trip_id,
        );
        return false;
      }
      const keep = onThisLeg ? leg.edge_ids.slice(0, fromEdge + 1) : [];
      const keptEdges = keep.map((id) => store.edge(id)).filter((e) => e !== undefined);
      const keptTime = keptEdges.reduce((s, e) => s + e.travel_time_s, 0);
      const keptDist = keptEdges.reduce((s, e) => s + e.distance_m, 0);
      const before = { risk: leg.max_risk, duration: leg.duration_s };
      trip.legs[i] = {
        ...replacement,
        from_node: leg.from_node,
        node_path: onThisLeg ? [...leg.node_path.slice(0, fromEdge + 1), ...replacement.node_path] : replacement.node_path,
        edge_ids: [...keep, ...replacement.edge_ids],
        distance_m: keptDist + replacement.distance_m,
        duration_s: (onThisLeg ? keptTime : 0) + replacement.duration_s,
        max_risk: Math.max(replacement.max_risk, ...keptEdges.map((e) => e.risk)),
      };
      trip.reroutes++;
      trip.max_risk = Math.max(...trip.legs.map((l) => l.max_risk));
      trip.distance_m = trip.legs.reduce((s, l) => s + l.distance_m, 0);
      trip.notes.push(`Re-routed around ${status === 'blocked' ? 'a closed or flooded road' : 'a road that became too risky'}.`);
      store.touch();
      this.#bus.publish(
        createEvent('route.rerouted', {
          source: 'routing',
          entity_id: trip.trip_id,
          correlation_id: trip.trip_id,
          payload: {
            trip_id: trip.trip_id,
            vehicle_id: vehicle.vehicle_id,
            reason: status === 'blocked' ? 'road closed or flooded' : 'risk above threshold',
            old_risk: before.risk,
            new_risk: trip.legs[i]?.max_risk ?? 0,
            delta_s: (trip.legs[i]?.duration_s ?? 0) - before.duration,
          },
          now: this.#now(),
        }),
      );
    }
    return true;
  }

  /**
   * Trips waiting for approval or dispatch hold stock and a vehicle. If a
   * road on their route has since closed or flooded, they are released so
   * this round can plan the goods again.
   */
  #revalidatePending(store: LogisticsStore): void {
    for (const trip of store.trips.values()) {
      if (!PENDING.has(trip.status)) continue;
      const vehicle = store.vehicles.get(trip.vehicle_id);
      const blocked = trip.legs.some((leg) => this.#agents.routing.legStatus(store, leg, 0, vehicle?.flood_capable ?? false, Infinity) === 'blocked');
      if (blocked) this.#agents.procurement.abort(store, trip, 'A road on the planned route closed before dispatch; re-planned.', 'cancelled');
    }
  }

  #pendingTrip(store: LogisticsStore, tripId: string): Trip {
    const trip = store.trips.get(tripId);
    if (!trip) throw new CoordinatorError(404, 'Trip not found.');
    if (!PENDING.has(trip.status))
      throw new CoordinatorError(409, `${tripId} is ${trip.status.replace('_', ' ')}; only planned trips can be approved, dispatched or rejected.`);
    return trip;
  }

  #applyHolds(ranked: RankedDemand[], now: number): { plannable: RankedDemand[]; held: UnmetLine[] } {
    const held: UnmetLine[] = [];
    const plannable = ranked.filter((r) => {
      const hold = this.#holds.get(r.request.facility_id);
      if (!hold || hold.until <= now) return true;
      for (const l of r.request.lines) {
        const qty = outstanding(l);
        if (qty > 0)
          held.push({
            request_id: r.request.request_id,
            facility_id: r.request.facility_id,
            item_id: l.item_id,
            quantity: qty,
            reason: 'operator_hold',
            detail: `${hold.reason} Held until ${new Date(hold.until).toISOString().slice(11, 16)} UTC.`,
          });
      }
      return false;
    });
    return { plannable, held };
  }

  #escalate(rule: Escalation['rule'], detail: string, refId: string | null): void {
    // Re-planning repeats the same problem: keep one entry per rule and subject, refreshed only when the facts change.
    const same = (e: Escalation) => e.rule === rule && e.ref_id === refId;
    if (refId !== null && this.#escalations.some((e) => same(e) && e.detail === detail)) return;
    const escalation: Escalation = {
      escalation_id: `ESC-${String(++this.#escalationSeq).padStart(4, '0')}`,
      rule,
      detail,
      ref_id: refId,
      at: this.#now().toISOString(),
    };
    this.#escalations = [escalation, ...this.#escalations.filter((e) => refId === null || !same(e))].slice(0, MAX_ESCALATIONS);
    this.#bus.publish(
      createEvent('coordinator.escalated', {
        source: COORDINATOR,
        entity_id: refId ?? 'plan',
        payload: { escalation_id: escalation.escalation_id, rule, detail },
        now: this.#now(),
      }),
    );
  }

  /** Optional plain-language summary from the language model; the template stays if it fails. */
  async #explain(plan: Plan, trips: Trip[], siteName: (id: string) => string): Promise<void> {
    try {
      const result = await (this.#llm as LlmRouter).json({
        system:
          'You brief a disaster-relief logistics operator. Using ONLY the facts provided, explain the delivery plan in at most 3 short sentences: what goes where first and why, and what still needs a decision. No new numbers, no speculation.',
        user: JSON.stringify({
          summary: plan.summary,
          trips: trips.map((t) => ({
            id: t.trip_id,
            to: t.stops.filter((s) => s.kind === 'drop').map((s) => siteName(s.site_id)),
            needs_approval: t.approval.reasons.map((r) => r.detail),
            max_risk: t.max_risk,
            cold_chain: t.cold_chain,
          })),
          unmet: plan.unmet
            .slice(0, 8)
            .map((u) => ({ facility: siteName(u.facility_id), item: getProduct(u.item_id)?.name, quantity: u.quantity, reason: u.detail })),
        }),
        schema: { type: 'object', properties: { explanation: { type: 'string' } }, required: ['explanation'] },
        maxTokens: 400,
      });
      const text = (result.json as { explanation?: unknown }).explanation;
      if (typeof text === 'string' && text.trim()) {
        plan.explanation = text.trim().slice(0, 600);
        plan.explained_by = result.provider;
      }
    } catch {
      // Template explanation remains; the LLM router already records the failure in source health.
    }
  }
}

function siteNames(trip: Trip, siteName: (id: string) => string): string {
  return trip.stops
    .filter((s) => s.kind === 'drop')
    .map((s) => siteName(s.site_id))
    .join(', ');
}

function templateExplanation(plan: Plan, trips: Trip[], siteName: (id: string) => string): string {
  if (trips.length === 0) return plan.summary;
  const first = trips[0] as Trip;
  const approvals = trips.filter((t) => t.approval.required);
  const parts = [`Highest priority first: ${first.trip_id} serves ${siteNames(first, siteName)}.`];
  if (approvals.length)
    parts.push(
      `${approvals.length} trip${approvals.length === 1 ? '' : 's'} wait for approval (${[...new Set(approvals.flatMap((t) => t.approval.reasons.map((r) => r.rule.replace(/_/g, ' '))))].join(', ')}).`,
    );
  if (plan.unmet.length)
    parts.push(`${plan.unmet.length} request line${plan.unmet.length === 1 ? '' : 's'} cannot be fully met; see the unmet list for the reason.`);
  return parts.join(' ');
}

const unmetSignature = (lines: UnmetLine[]) =>
  lines
    .map((u) => `${u.request_id}:${u.item_id}:${u.quantity}:${u.reason}`)
    .sort()
    .join('|');

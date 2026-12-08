import type { AgentLog } from '../../core/agentLog.ts';
import { DomainError } from '../../core/errors.ts';
import type { EventBus } from '../../core/eventBus.ts';
import { createEvent } from '../../core/events.ts';
import type { PriorityAssessment, ReliefRequest, RequestSource } from '../../domain/logistics.ts';
import type { AssessmentLevel, Region } from '../../domain/types.ts';
import { outstanding, type LogisticsStore } from '../../logistics/store.ts';
import type { LlmRouter } from '../../providers/llm.ts';
import { comparePriority, PRIORITY_POLICY, scorePriority } from './priority.ts';
import { parseReport, type ReportDraft } from './reportParser.ts';
import { mergeItems, RequestInputSchema, validateRequestInput, type RequestInput, type ValidationIssue } from './validation.ts';

export const DEMAND_AGENT = 'demand-priority';

export class DemandError extends DomainError {
  readonly issues: ValidationIssue[];
  constructor(status: number, message: string, issues: ValidationIssue[] = []) {
    super(status, message, { details: issues.length > 0 ? issues : undefined });
    this.issues = issues;
  }
}

export type HazardLookup = (siteId: string) => { level: AssessmentLevel; score: number } | null;

export interface RankedDemand {
  request: ReliefRequest;
  priority: PriorityAssessment;
}

/**
 * Agent 2 — Demand & Priority. Collects requests (operator form, parsed
 * field reports, re-queued shortfalls), validates them, scores urgency with
 * the weighted policy and keeps a ranked queue the planner consumes.
 */
export class DemandAgent {
  readonly #bus: EventBus;
  readonly #log: AgentLog;
  readonly #llm: LlmRouter | null;
  readonly #now: () => Date;

  constructor(options: { bus: EventBus; log: AgentLog; llm?: LlmRouter | null; now?: () => Date }) {
    this.#bus = options.bus;
    this.#log = options.log;
    this.#llm = options.llm ?? null;
    this.#now = options.now ?? (() => new Date());
  }

  /** Re-scores every open request and returns them ranked, highest priority first. */
  assess(store: LogisticsStore, region: Region, hazardAt: HazardLookup, trigger = 'plan'): RankedDemand[] {
    return this.#log.run(DEMAND_AGENT, { trigger, state_version: () => store.version, now: this.#now }, () => {
      const now = this.#now();
      const sites = new Map(region.sites.map((s) => [s.site_id, s]));
      const largest = [...store.vehicles.values()].reduce<{ capacity_kg: number; capacity_l: number } | null>(
        (best, v) => (!best || v.capacity_kg > best.capacity_kg ? { capacity_kg: v.capacity_kg, capacity_l: v.capacity_l } : best),
        null,
      );
      const ranked: RankedDemand[] = [];
      for (const request of store.requests.values()) {
        if (request.status === 'cancelled' || request.status === 'fulfilled' || request.status === 'partially_fulfilled') continue;
        const facility = sites.get(request.facility_id);
        if (!facility) continue;
        const priority = scorePriority(request, {
          facility,
          hazard: hazardAt(facility.site_id),
          facilityPowerOutage: store.siteState(facility.site_id).power === 'outage',
          largestVehicle: largest,
          now,
        });
        store.priorities.set(request.request_id, priority);
        ranked.push({ request, priority });
      }
      ranked.sort((a, b) => comparePriority({ ...a.request, score: a.priority.score }, { ...b.request, score: b.priority.score }));
      const withNeed = ranked.filter((r) => r.priority.outstanding_units > 0);
      const p1 = withNeed.filter((r) => r.priority.band === 'P1').length;
      const p2 = withNeed.filter((r) => r.priority.band === 'P2').length;
      this.#bus.publish(
        createEvent('demand.prioritised', {
          source: DEMAND_AGENT,
          entity_id: store.region_id,
          payload: { open_requests: withNeed.length, p1, p2, top_request_id: withNeed[0]?.request.request_id ?? null },
          now,
        }),
      );
      const top = withNeed[0];
      return {
        value: ranked,
        summary: withNeed.length === 0 ? 'No outstanding demand.' : `Ranked ${withNeed.length} open requests: ${p1} P1, ${p2} P2.`,
        facts: top
          ? [
              `Top: ${top.request.request_id} (${top.priority.band}, score ${top.priority.score}) — ${top.priority.contributions.sort((a, b) => b.points - a.points)[0]?.detail ?? ''}`,
            ]
          : [],
      };
    });
  }

  /** Validates and records a new request. Throws DemandError with every blocking issue. */
  createRequest(store: LogisticsStore, region: Region, raw: unknown, source: RequestSource): { request: ReliefRequest; warnings: ValidationIssue[] } {
    const parsed = RequestInputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DemandError(
        400,
        'Request failed validation.',
        parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message, severity: 'error' as const })),
      );
    }
    const input: RequestInput = { ...parsed.data, items: mergeItems(parsed.data.items) };
    const issues = validateRequestInput(input, { sites: region.sites, operational: (id) => store.siteState(id).operational });
    const errors = issues.filter((i) => i.severity === 'error');
    if (errors.length > 0) throw new DemandError(422, errors.map((e) => e.message).join(' '), issues);

    const now = this.#now();
    const facility = region.sites.find((s) => s.site_id === input.facility_id);
    const request: ReliefRequest = {
      request_id: store.nextId('REQ'),
      facility_id: input.facility_id,
      lines: input.items.map((i) => ({ item_id: i.item_id, requested: i.quantity, allocated: 0, delivered: 0, requeued: 0 })),
      created_at: now.toISOString(),
      deadline: new Date(now.getTime() + input.deadline_hours * 3_600_000).toISOString(),
      status: 'open',
      source,
      parent_request_id: null,
      boost: 0,
      note: input.note ?? null,
      population: facility?.demand ?? 0,
    };
    store.requests.set(request.request_id, request);
    store.touch();
    this.#bus.publish(
      createEvent('request.created', {
        source: DEMAND_AGENT,
        entity_id: request.request_id,
        correlation_id: request.request_id,
        payload: { request_id: request.request_id, facility_id: request.facility_id, source, units: input.items.reduce((s, i) => s + i.quantity, 0) },
        now,
      }),
    );
    return { request, warnings: issues.filter((i) => i.severity === 'warning') };
  }

  /**
   * Gap #2: the undelivered remainder of a partial or failed delivery becomes
   * a new request linked to the original, with boosted priority and the
   * original deadline, so the rest of the order is not dropped.
   */
  requeueDeficit(store: LogisticsStore, parent: ReliefRequest, lines: { item_id: string; quantity: number }[], reason: string): ReliefRequest | null {
    const items = mergeItems(lines.filter((l) => l.quantity > 0));
    if (items.length === 0) return null;
    const now = this.#now();
    const request: ReliefRequest = {
      request_id: store.nextId('REQ'),
      facility_id: parent.facility_id,
      lines: items.map((i) => ({ item_id: i.item_id, requested: i.quantity, allocated: 0, delivered: 0, requeued: 0 })),
      created_at: now.toISOString(),
      // Keep the original deadline; if it has passed, the deadline factor already scores the maximum.
      deadline: parent.deadline,
      status: 'open',
      source: 'deficit',
      parent_request_id: parent.parent_request_id ?? parent.request_id,
      boost: PRIORITY_POLICY.requeueBoost,
      note: reason,
      population: parent.population,
    };
    store.requests.set(request.request_id, request);
    store.touch();
    this.#bus.publish(
      createEvent('request.requeued', {
        source: DEMAND_AGENT,
        entity_id: request.request_id,
        correlation_id: parent.request_id,
        payload: {
          request_id: request.request_id,
          parent_request_id: request.parent_request_id ?? parent.request_id,
          facility_id: request.facility_id,
          units: items.reduce((s, i) => s + i.quantity, 0),
          reason,
        },
        now,
      }),
    );
    return request;
  }

  cancelRequest(store: LogisticsStore, requestId: string, reason: string): ReliefRequest {
    const request = store.requests.get(requestId);
    if (!request) throw new DemandError(404, 'Request not found.');
    if (request.lines.some((l) => l.allocated > 0)) throw new DemandError(409, 'Request has goods on an active trip; cancel or complete that trip first.');
    if (request.status === 'cancelled' || request.status === 'fulfilled') throw new DemandError(409, `Request is already ${request.status}.`);
    request.status = 'cancelled';
    store.priorities.delete(requestId);
    store.touch();
    this.#bus.publish(
      createEvent('request.cancelled', { source: DEMAND_AGENT, entity_id: requestId, payload: { request_id: requestId, reason }, now: this.#now() }),
    );
    return request;
  }

  /** Converts a free-text report into a draft for the operator to confirm. */
  parseReport(store: LogisticsStore, region: Region, text: string): Promise<ReportDraft> {
    return parseReport(text, { sites: region.sites, llm: this.#llm, operational: (id) => store.siteState(id).operational });
  }
}

/**
 * Derives a request's status from its lines. Units re-queued to a child
 * deficit request count as closed here: the child carries them.
 */
export function refreshRequestStatus(request: ReliefRequest): void {
  if (request.status === 'cancelled') return;
  const delivered = request.lines.reduce((s, l) => s + l.delivered, 0);
  const allocated = request.lines.reduce((s, l) => s + l.allocated, 0);
  const left = request.lines.reduce((s, l) => s + outstanding(l), 0);
  if (left === 0 && allocated === 0) request.status = request.lines.every((l) => l.delivered >= l.requested) ? 'fulfilled' : 'partially_fulfilled';
  else request.status = delivered > 0 || allocated > 0 ? 'in_progress' : 'open';
}

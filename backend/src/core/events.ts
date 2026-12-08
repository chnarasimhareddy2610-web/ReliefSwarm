import { randomUUID } from 'node:crypto';
import type { AssessmentLevel, HazardFeedEvent, RiskLevel } from '../domain/types.ts';
import type { LlmProviderId } from '../providers/llm.ts';

/**
 * Event envelope shared by every agent (see blueprint §4).
 * Agents never call each other directly: they publish facts and subscribe to
 * the event types they care about.
 */
export interface DomainEvent<TType extends EventType = EventType> {
  event_id: string;
  type: TType;
  occurred_at: string;
  source: string;
  entity_id: string;
  payload: EventPayloads[TType];
  correlation_id: string | null;
  version: 1;
}

export interface EventPayloads {
  'weather.updated': { region_id: string; site_count: number; provider: string; data_quality: string };
  'hazard.risk_changed': {
    region_id: string;
    site_name: string;
    from: AssessmentLevel | null;
    to: AssessmentLevel;
    direction: 'escalated' | 'deescalated' | 'initial';
    score: number;
    reasons: string[];
  };
  'hazard.alert_raised': { region_id: string; alert_id: string; level: RiskLevel; message: string };
  'hazard.alert_cleared': { region_id: string; alert_id: string; reason: string };
  'hazard.alert_acknowledged': { region_id: string; alert_id: string; note: string | null };
  'hazard.feed_event': { region_id: string; hazard: HazardFeedEvent; distance_km: number };
  'hazard.briefing_updated': { region_id: string; generated_by: LlmProviderId | 'template'; headline: string };
  'agent.run_completed': { agent: string; run_id: string; status: 'ok' | 'degraded'; duration_ms: number };
  'agent.run_failed': { agent: string; run_id: string; error: string };
  'simulation.condition_injected': { region_id: string; kind: string; target: string };
  'simulation.conditions_cleared': { region_id: string };
  'operations.settings_changed': { region_id: string; mode: string };

  // Agent 1 — infrastructure (gap #1)
  'infrastructure.incident_reported': { region_id: string; incident_id: string; kind: string; target_type: 'edge' | 'site'; target_id: string; label: string };
  'infrastructure.incident_resolved': { region_id: string; incident_id: string; kind: string; target_type: 'edge' | 'site'; target_id: string; label: string };
  'road.risk_updated': { region_id: string; changed_edges: number; high_risk_edges: number; flooded_edges: number; graph_version: number };

  // Agent 2 — demand
  'request.created': { request_id: string; facility_id: string; source: string; units: number };
  'request.requeued': { request_id: string; parent_request_id: string; facility_id: string; units: number; reason: string };
  'request.cancelled': { request_id: string; reason: string };
  'demand.prioritised': { open_requests: number; p1: number; p2: number; top_request_id: string | null };

  // Agent 3 — supplier
  'inventory.changed': { supplier_id: string; item_id: string; on_hand: number; reason: string };
  'sourcing.completed': { assignments: number; split_lines: number; unmet_lines: number };

  // Agent 4 — routing
  'route.rerouted': { trip_id: string; vehicle_id: string; reason: string; old_risk: number; new_risk: number; delta_s: number };
  'route.blocked': { trip_id: string; vehicle_id: string; reason: string };

  // Agent 5 — fleet
  'vehicle.breakdown': { vehicle_id: string; trip_id: string | null; cargo_on_board: boolean };
  'vehicle.repaired': { vehicle_id: string };
  'fleet.assigned': { trips: number; vehicles_used: number; solver: string; unassigned_drops: number };

  // Agent 6 — procurement and delivery
  'order.reserved': { order_id: string; trip_id: string; supplier_id: string; units: number; replayed: boolean };
  'order.cancelled': { order_id: string; trip_id: string; reason: string };
  'delivery.dispatched': { trip_id: string; vehicle_id: string; stops: number };
  'delivery.picked_up': { trip_id: string; supplier_id: string; units: number };
  'delivery.completed': { trip_id: string; request_id: string; facility_id: string; units: number };
  'delivery.partial': { trip_id: string; request_id: string; facility_id: string; delivered: number; expected: number };
  'trip.completed': { trip_id: string; vehicle_id: string; distance_km: number };

  // Agent 7 — coordinator
  'plan.proposed': { plan_id: string; trips: number; awaiting_approval: number; unmet_units: number; solver: string };
  'plan.approved': { trip_id: string; by: string };
  'plan.rejected': { trip_id: string; by: string; reason: string };
  'plan.failed': { trip_id: string; reason: string };
  'coordinator.escalated': { escalation_id: string; rule: string; detail: string };
}

export type EventType = keyof EventPayloads;

export function createEvent<TType extends EventType>(
  type: TType,
  init: { source: string; entity_id: string; payload: EventPayloads[TType]; correlation_id?: string | null; now?: Date },
): DomainEvent<TType> {
  return {
    event_id: randomUUID(),
    type,
    occurred_at: (init.now ?? new Date()).toISOString(),
    source: init.source,
    entity_id: init.entity_id,
    payload: init.payload,
    correlation_id: init.correlation_id ?? null,
    version: 1,
  };
}

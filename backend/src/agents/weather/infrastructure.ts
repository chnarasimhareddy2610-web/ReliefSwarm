import { DomainError } from '../../core/errors.ts';
import type { EventBus } from '../../core/eventBus.ts';
import { createEvent } from '../../core/events.ts';
import type { Incident, IncidentKind } from '../../domain/logistics.ts';
import type { Region, SiteAssessment } from '../../domain/types.ts';
import { applyHazardRisk } from '../../logistics/roadNetwork.ts';
import type { LogisticsStore } from '../../logistics/store.ts';
import { WEATHER_AGENT } from './weatherAgent.ts';

export class IncidentError extends DomainError {}

export interface IncidentInput {
  kind: IncidentKind;
  edge_id?: string | null;
  site_id?: string | null;
  note?: string | null;
  severity?: 'moderate' | 'major';
  source: 'operator' | 'simulation';
}

const EDGE_KINDS: ReadonlySet<IncidentKind> = new Set(['road_closure', 'bridge_collapse', 'debris']);

const KIND_LABEL: Record<IncidentKind, string> = {
  road_closure: 'Road closed',
  bridge_collapse: 'Bridge collapsed',
  debris: 'Debris blocking road',
  power_outage: 'Power outage',
  facility_damage: 'Facility damaged',
};

/**
 * Agent 1, infrastructure half (gap #1). Weather APIs do not report bridge
 * collapses, debris or power cuts, so operators (or the simulator) report
 * them here. Each incident changes the shared road network or site state,
 * and is published so routing, supply and fleet agents react.
 *
 * Also turns each weather scan into road risk (0–10) for the routing agent.
 */
export class InfrastructureMonitor {
  readonly #bus: EventBus;
  readonly #store: () => LogisticsStore;
  readonly #now: () => Date;

  constructor(options: { bus: EventBus; store: () => LogisticsStore; now?: () => Date }) {
    this.#bus = options.bus;
    this.#store = options.store;
    this.#now = options.now ?? (() => new Date());
  }

  report(input: IncidentInput): Incident {
    const store = this.#store();
    const now = this.#now();
    const onEdge = EDGE_KINDS.has(input.kind);
    let target: Incident['target'];
    let place: string;

    if (onEdge) {
      const edge = input.edge_id ? store.edge(input.edge_id) : undefined;
      if (!edge) throw new IncidentError(404, `Road segment "${input.edge_id ?? ''}" does not exist in this network.`);
      if (input.kind === 'bridge_collapse' && edge.road_class !== 'bridge') throw new IncidentError(422, `${edge.edge_id} is not a bridge.`);
      target = { type: 'edge', edge_id: edge.edge_id };
      place = `${nodeLabel(store, edge.from)} → ${nodeLabel(store, edge.to)}`;
    } else {
      const node = input.site_id ? store.node(input.site_id) : undefined;
      if (!node?.site_id) throw new IncidentError(404, `Site "${input.site_id ?? ''}" is not a monitored site in this region.`);
      target = { type: 'site', site_id: node.site_id };
      place = node.label ?? node.site_id;
    }

    const incident: Incident = {
      incident_id: store.nextId('INC'),
      kind: input.kind,
      target,
      label: `${KIND_LABEL[input.kind]}: ${place}`,
      note: input.note?.trim() || null,
      severity: input.severity ?? (input.kind === 'bridge_collapse' || input.kind === 'facility_damage' ? 'major' : 'moderate'),
      source: input.source,
      status: 'active',
      reported_at: now.toISOString(),
      resolved_at: null,
    };
    store.incidents.set(incident.incident_id, incident);
    this.#recompute(store, target);
    this.#publish('infrastructure.incident_reported', incident);
    return incident;
  }

  resolve(incidentId: string): Incident {
    const store = this.#store();
    const incident = store.incidents.get(incidentId);
    if (!incident) throw new IncidentError(404, 'Incident not found.');
    if (incident.status === 'resolved') throw new IncidentError(409, 'Incident is already resolved.');
    incident.status = 'resolved';
    incident.resolved_at = this.#now().toISOString();
    this.#recompute(store, incident.target);
    this.#publish('infrastructure.incident_resolved', incident);
    return incident;
  }

  /** Re-derives road risk from the latest site assessments; publishes only material changes. */
  applyHazard(assessments: SiteAssessment[], region: Region): string[] {
    const store = this.#store();
    if (store.region_id !== region.region_id) return [];
    const changed = applyHazardRisk(store.network, assessments, region);
    if (changed.length > 0) {
      store.touch();
      const edges = store.network.edges;
      this.#bus.publish(
        createEvent('road.risk_updated', {
          source: WEATHER_AGENT,
          entity_id: region.region_id,
          payload: {
            region_id: region.region_id,
            changed_edges: changed.length,
            high_risk_edges: edges.filter((e) => e.risk > 7).length / 2,
            flooded_edges: edges.filter((e) => e.flooded).length / 2,
            graph_version: store.network.graph_version,
          },
          now: this.#now(),
        }),
      );
    }
    return changed;
  }

  /**
   * State of a target is the union of its active incidents, so resolving one
   * of two closures on the same road keeps it closed.
   */
  #recompute(store: LogisticsStore, target: Incident['target']): void {
    const activeOn = (t: Incident['target']) => [...store.incidents.values()].filter((i) => i.status === 'active' && sameTarget(i.target, t));
    if (target.type === 'edge') {
      const edge = store.edge(target.edge_id);
      if (!edge) return;
      const twin = edge.twin_id ? store.edge(edge.twin_id) : undefined;
      // A road is one physical asset: an incident on either carriageway closes both.
      const blocking = [...activeOn(target), ...(twin ? activeOn({ type: 'edge', edge_id: twin.edge_id }) : [])][0];
      for (const e of [edge, twin]) {
        if (!e) continue;
        e.status = blocking ? 'closed' : 'open';
        e.closure_reason = blocking ? KIND_LABEL[blocking.kind] : null;
      }
      store.network.graph_version++;
    } else {
      const active = activeOn(target);
      const status = {
        power: active.some((i) => i.kind === 'power_outage') ? ('outage' as const) : ('on' as const),
        operational: !active.some((i) => i.kind === 'facility_damage'),
      };
      store.siteStatus.set(target.site_id, status);
      for (const supplier of store.suppliers.values()) {
        if (supplier.site_id !== target.site_id) continue;
        supplier.power = status.power;
        supplier.status = status.operational ? 'active' : 'offline';
      }
    }
    store.touch();
  }

  #publish(type: 'infrastructure.incident_reported' | 'infrastructure.incident_resolved', incident: Incident): void {
    const targetId = incident.target.type === 'edge' ? incident.target.edge_id : incident.target.site_id;
    this.#bus.publish(
      createEvent(type, {
        source: WEATHER_AGENT,
        entity_id: targetId,
        correlation_id: incident.incident_id,
        payload: {
          region_id: this.#store().region_id,
          incident_id: incident.incident_id,
          kind: incident.kind,
          target_type: incident.target.type,
          target_id: targetId,
          label: incident.label,
        },
        now: this.#now(),
      }),
    );
  }
}

function sameTarget(a: Incident['target'], b: Incident['target']): boolean {
  if (a.type === 'edge' && b.type === 'edge') return a.edge_id === b.edge_id;
  if (a.type === 'site' && b.type === 'site') return a.site_id === b.site_id;
  return false;
}

function nodeLabel(store: LogisticsStore, nodeId: string): string {
  const node = store.node(nodeId);
  return node?.label ?? nodeId;
}

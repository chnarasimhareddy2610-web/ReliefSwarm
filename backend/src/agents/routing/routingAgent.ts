import type { AgentLog } from '../../core/agentLog.ts';
import { DomainError } from '../../core/errors.ts';
import type { RoadNetwork, RouteLeg } from '../../domain/logistics.ts';
import type { LogisticsStore } from '../../logistics/store.ts';
import type { TravelTime } from '../supplier/supplierAgent.ts';
import { DEFAULT_WEIGHTS, RoadGraph, ROUTE_PROFILES, type CostWeights, type Route, type RouteProfile } from './graph.ts';

export const ROUTING_AGENT = 'routing';

export class RoutingError extends DomainError {}

/** Slider position (0 = fastest, 100 = safest) to the risk weight γ. Quadratic, so the middle stays moderate. */
export function riskWeightFor(aversion: number): number {
  const v = Math.min(100, Math.max(0, aversion)) / 100;
  return Math.round(3 * v * v * 1000) / 1000;
}

export interface RouteComparison {
  from: string;
  to: string;
  flood_capable: boolean;
  /** Route at the operator's chosen risk weight. */
  chosen: (Route & { weights: CostWeights }) | null;
  /** Fastest / balanced / safest for comparison (deduplicated by path). */
  profiles: { profile: RouteProfile; route: Route }[];
  /** Same query with Dijkstra, for the A* comparison. */
  dijkstra_expanded: number | null;
  graph_version: number;
}

/**
 * Agent 4 — Routing. Finds least-cost paths on the live road network
 * (closures, flooding and hazard risk from Agent 1), offers fastest vs safest
 * alternatives, and supplies drive-time matrices to the supplier and fleet
 * agents. Matrices are cached per graph version.
 */
export class RoutingAgent {
  readonly #log: AgentLog;
  readonly #now: () => Date;
  readonly #graphs = new WeakMap<RoadNetwork, RoadGraph>();
  readonly #times = new WeakMap<RoadNetwork, { version: number; key: string; rows: Map<string, Map<string, number>> }>();

  constructor(options: { log: AgentLog; now?: () => Date }) {
    this.#log = options.log;
    this.#now = options.now ?? (() => new Date());
  }

  graph(store: LogisticsStore): RoadGraph {
    let graph = this.#graphs.get(store.network);
    if (!graph) {
      graph = new RoadGraph(store.network);
      this.#graphs.set(store.network, graph);
    }
    return graph;
  }

  /** Operator query: route between two sites at a chosen risk aversion, with alternatives. */
  compare(store: LogisticsStore, from: string, to: string, options: { floodCapable: boolean; aversion: number }): RouteComparison {
    const graph = this.graph(store);
    if (!graph.node(from)) throw new RoutingError(404, `Unknown start "${from}".`);
    if (!graph.node(to)) throw new RoutingError(404, `Unknown destination "${to}".`);
    return this.#log.run(ROUTING_AGENT, { trigger: 'operator', state_version: () => store.version, now: this.#now }, () => {
      const weights = { ...DEFAULT_WEIGHTS, risk: riskWeightFor(options.aversion) };
      const chosen = graph.shortest(from, to, { weights, floodCapable: options.floodCapable });
      const profiles: RouteComparison['profiles'] = [];
      for (const profile of Object.keys(ROUTE_PROFILES) as RouteProfile[]) {
        const route = graph.shortest(from, to, { weights: ROUTE_PROFILES[profile], floodCapable: options.floodCapable });
        if (route && !profiles.some((p) => p.route.edge_ids.join() === route.edge_ids.join())) profiles.push({ profile, route });
      }
      const dijkstra = graph.shortest(from, to, { weights, floodCapable: options.floodCapable, algorithm: 'dijkstra' });
      const label = (id: string) => graph.node(id)?.label ?? id;
      return {
        value: {
          from,
          to,
          flood_capable: options.floodCapable,
          chosen: chosen ? { ...chosen, weights } : null,
          profiles,
          dijkstra_expanded: dijkstra?.expanded ?? null,
          graph_version: store.network.graph_version,
        },
        status: chosen ? 'ok' : 'partial',
        summary: chosen
          ? `${label(from)} → ${label(to)}: ${(chosen.distance_m / 1000).toFixed(1)} km, ${Math.round(chosen.duration_s / 60)} min, max risk ${chosen.max_risk}/10.`
          : `No open route from ${label(from)} to ${label(to)}${options.floodCapable ? '' : ' for a standard vehicle'}.`,
        facts: chosen ? [`A* settled ${chosen.expanded} nodes; Dijkstra settled ${dijkstra?.expanded ?? '—'} for the same optimum.`] : [],
      };
    });
  }

  /** Drive-time lookup for other agents, using balanced weights; cached until the network changes. */
  travelTime(store: LogisticsStore, floodCapable = true): TravelTime {
    const graph = this.graph(store);
    const key = `${floodCapable}`;
    let cache = this.#times.get(store.network);
    if (!cache || cache.version !== store.network.graph_version || cache.key !== key) {
      cache = { version: store.network.graph_version, key, rows: new Map() };
      this.#times.set(store.network, cache);
    }
    const rows = cache.rows;
    return (from, to) => {
      let row = rows.get(from);
      if (!row) {
        row = graph.timesFrom(from, { floodCapable });
        rows.set(from, row);
      }
      const t = row.get(to);
      return t === undefined ? null : Math.round(t);
    };
  }

  /** A trip leg for a specific vehicle, or null if no open road exists. */
  leg(store: LogisticsStore, from: string, to: string, floodCapable: boolean, weights: CostWeights = DEFAULT_WEIGHTS): RouteLeg | null {
    const route = this.graph(store).shortest(from, to, { floodCapable, weights });
    return route ? toLeg(from, to, route) : null;
  }

  /**
   * Whether the rest of a leg is still acceptable: no closed or (for this
   * vehicle) flooded segment, and no segment above the risk threshold that
   * was not already accepted when the trip was approved.
   */
  legStatus(store: LogisticsStore, leg: RouteLeg, fromIndex: number, floodCapable: boolean, riskThreshold: number): 'ok' | 'blocked' | 'risky' {
    const graph = this.graph(store);
    for (const id of leg.edge_ids.slice(fromIndex)) {
      const edge = graph.edge(id);
      if (!edge || !graph.passable(edge, { floodCapable })) return 'blocked';
      if (edge.risk > riskThreshold && edge.risk > leg.max_risk) return 'risky';
    }
    return 'ok';
  }
}

export function toLeg(from: string, to: string, route: Route): RouteLeg {
  return {
    from_node: from,
    to_node: to,
    node_path: route.node_path,
    edge_ids: route.edge_ids,
    distance_m: route.distance_m,
    duration_s: route.duration_s,
    max_risk: route.max_risk,
    uses_flooded: route.uses_flooded,
    uses_unverified: route.uses_unverified,
  };
}

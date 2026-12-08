import type { RoadEdge, RoadNetwork, RoadNode } from '../../domain/logistics.ts';
import { MinHeap } from '../../lib/heap.ts';
import { haversineKm } from '../../lib/geo.ts';
import { SPEED_KMH } from '../../logistics/roadNetwork.ts';

/**
 * Weights of the routing objective (blueprint: cost = αT + βD + γR).
 *
 *   edge cost = α · T/600 + β · D/5000 + γ · (R²/10) · D_km
 *
 * T is travel time in seconds, D distance in metres, R the edge's 0–10 risk.
 * Ten minutes of driving and five kilometres each cost 1; risk is squared so
 * low risk costs little while a risk-8 road costs 6.4 per km per unit γ.
 */
export interface CostWeights {
  time: number;
  distance: number;
  risk: number;
}

export const DEFAULT_WEIGHTS: CostWeights = { time: 1, distance: 0.25, risk: 0.5 };

/** Presets behind the "fastest ↔ safest" slider. */
export const ROUTE_PROFILES = {
  fastest: { time: 1, distance: 0.25, risk: 0 },
  balanced: DEFAULT_WEIGHTS,
  safest: { time: 1, distance: 0.25, risk: 3 },
} as const satisfies Record<string, CostWeights>;

export type RouteProfile = keyof typeof ROUTE_PROFILES;

/** Unknown risk is never assumed safe: unverified roads cost at least this much. */
export const UNVERIFIED_RISK_FLOOR = 5;
/** Flood-capable trucks can drive through standing water, slowly. */
export const FLOOD_SLOWDOWN = 1.6;

export interface RouteOptions {
  weights?: CostWeights;
  floodCapable?: boolean;
  /** Edges to treat as closed (used for alternatives and what-ifs). */
  avoid?: ReadonlySet<string>;
  /** Extra cost multipliers per edge (used to find diverse alternatives). */
  penalty?: ReadonlyMap<string, number>;
  algorithm?: 'astar' | 'dijkstra';
}

export interface Route {
  node_path: string[];
  edge_ids: string[];
  distance_m: number;
  duration_s: number;
  /** Highest edge risk on the route (0–10). */
  max_risk: number;
  /** Σ risk × km: how much risky road the vehicle is exposed to. */
  risk_exposure: number;
  uses_flooded: boolean;
  uses_unverified: boolean;
  cost: number;
  /** Nodes settled by the search (shows how much A* saves over Dijkstra). */
  expanded: number;
}

/**
 * Read-only routing view of the road network. Built once per graph version;
 * edge state (closures, risk, flooding) is read live from the network.
 */
export class RoadGraph {
  readonly network: RoadNetwork;
  readonly #nodes: Map<string, RoadNode>;
  readonly #out = new Map<string, RoadEdge[]>();
  readonly #edges: Map<string, RoadEdge>;
  readonly #maxSpeedMps: number;

  constructor(network: RoadNetwork) {
    this.network = network;
    this.#nodes = new Map(network.nodes.map((n) => [n.node_id, n]));
    this.#edges = new Map(network.edges.map((e) => [e.edge_id, e]));
    for (const e of network.edges) {
      const list = this.#out.get(e.from) ?? [];
      list.push(e);
      this.#out.set(e.from, list);
    }
    this.#maxSpeedMps = (Math.max(...Object.values(SPEED_KMH)) * 1000) / 3600;
  }

  edge(id: string): RoadEdge | undefined {
    return this.#edges.get(id);
  }

  node(id: string): RoadNode | undefined {
    return this.#nodes.get(id);
  }

  /** Whether a vehicle may use the edge at all. */
  passable(edge: RoadEdge, options: RouteOptions): boolean {
    if (edge.status === 'closed' || options.avoid?.has(edge.edge_id)) return false;
    return !edge.flooded || options.floodCapable === true;
  }

  edgeTime(edge: RoadEdge): number {
    return edge.flooded ? edge.travel_time_s * FLOOD_SLOWDOWN : edge.travel_time_s;
  }

  edgeCost(edge: RoadEdge, w: CostWeights): number {
    const risk = edge.risk_unverified ? Math.max(edge.risk, UNVERIFIED_RISK_FLOOR) : edge.risk;
    const km = edge.distance_m / 1000;
    return w.time * (this.edgeTime(edge) / 600) + w.distance * (edge.distance_m / 5000) + w.risk * ((risk * risk) / 10) * km;
  }

  /**
   * Least-cost path. A* uses straight-line distance at the top road speed,
   * which never overestimates (roads are at least as long as the straight
   * line), so it returns the same optimum as Dijkstra while expanding fewer
   * nodes.
   */
  shortest(from: string, to: string, options: RouteOptions = {}): Route | null {
    const target = this.#nodes.get(to);
    if (!this.#nodes.has(from) || !target) return null;
    if (from === to) return emptyRoute(from);
    const w = options.weights ?? DEFAULT_WEIGHTS;
    const useHeuristic = (options.algorithm ?? 'astar') === 'astar';
    const heuristic = (id: string) => {
      if (!useHeuristic) return 0;
      const n = this.#nodes.get(id) as RoadNode;
      const metres = haversineKm(n, target) * 1000;
      return w.time * (metres / this.#maxSpeedMps / 600) + w.distance * (metres / 5000);
    };

    const best = new Map<string, number>([[from, 0]]);
    const via = new Map<string, RoadEdge>();
    const settled = new Set<string>();
    const heap = new MinHeap<string>();
    heap.push(heuristic(from), from);
    while (heap.size > 0) {
      const { value: id } = heap.pop() as { key: number; value: string };
      if (settled.has(id)) continue;
      settled.add(id);
      if (id === to) break;
      const g = best.get(id) as number;
      for (const edge of this.#out.get(id) ?? []) {
        if (settled.has(edge.to) || !this.passable(edge, options)) continue;
        const next = g + this.edgeCost(edge, w) * (options.penalty?.get(edge.edge_id) ?? 1);
        if (next < (best.get(edge.to) ?? Infinity)) {
          best.set(edge.to, next);
          via.set(edge.to, edge);
          heap.push(next + heuristic(edge.to), edge.to);
        }
      }
    }
    if (!via.has(to)) return null;
    const edges: RoadEdge[] = [];
    for (let at = to; at !== from;) {
      const edge = via.get(at) as RoadEdge;
      edges.unshift(edge);
      at = edge.from;
    }
    return { ...this.describe(from, edges, w), expanded: settled.size };
  }

  /** One-to-many drive times (s) from `from` to every reachable node. */
  timesFrom(from: string, options: RouteOptions = {}): Map<string, number> {
    const w = options.weights ?? DEFAULT_WEIGHTS;
    const cost = new Map<string, number>([[from, 0]]);
    const time = new Map<string, number>([[from, 0]]);
    const settled = new Set<string>();
    const heap = new MinHeap<string>();
    heap.push(0, from);
    while (heap.size > 0) {
      const { value: id } = heap.pop() as { key: number; value: string };
      if (settled.has(id)) continue;
      settled.add(id);
      for (const edge of this.#out.get(id) ?? []) {
        if (settled.has(edge.to) || !this.passable(edge, options)) continue;
        const next = (cost.get(id) as number) + this.edgeCost(edge, w);
        if (next < (cost.get(edge.to) ?? Infinity)) {
          cost.set(edge.to, next);
          time.set(edge.to, (time.get(id) as number) + this.edgeTime(edge));
          heap.push(next, edge.to);
        }
      }
    }
    return time;
  }

  /**
   * Up to `k` meaningfully different routes: after each route, its edges are
   * made more expensive and the search runs again; near-duplicates (≥ 80 %
   * shared segments) are dropped.
   */
  alternatives(from: string, to: string, k: number, options: RouteOptions = {}): Route[] {
    const routes: Route[] = [];
    const penalty = new Map<string, number>();
    for (let attempt = 0; attempt < k * 3 && routes.length < k; attempt++) {
      const found = this.shortest(from, to, { ...options, penalty });
      if (!found) break;
      const real = {
        ...this.describe(
          from,
          found.edge_ids.map((id) => this.#edge(id)),
          options.weights ?? DEFAULT_WEIGHTS,
        ),
        expanded: found.expanded,
      };
      if (routes.every((r) => overlap(r, real) < 0.8)) routes.push(real);
      for (const id of found.edge_ids) penalty.set(id, (penalty.get(id) ?? 1) * 1.6);
    }
    return routes;
  }

  /** Totals for a path, re-read from the live edges (used again when re-checking a route). */
  describe(from: string, edges: RoadEdge[], w: CostWeights = DEFAULT_WEIGHTS): Omit<Route, 'expanded'> {
    let distance = 0;
    let duration = 0;
    let maxRisk = 0;
    let exposure = 0;
    let cost = 0;
    for (const e of edges) {
      distance += e.distance_m;
      duration += this.edgeTime(e);
      maxRisk = Math.max(maxRisk, e.risk_unverified ? Math.max(e.risk, UNVERIFIED_RISK_FLOOR) : e.risk);
      exposure += e.risk * (e.distance_m / 1000);
      cost += this.edgeCost(e, w);
    }
    return {
      node_path: [from, ...edges.map((e) => e.to)],
      edge_ids: edges.map((e) => e.edge_id),
      distance_m: Math.round(distance),
      duration_s: Math.round(duration),
      max_risk: Math.round(maxRisk * 10) / 10,
      risk_exposure: Math.round(exposure * 10) / 10,
      uses_flooded: edges.some((e) => e.flooded),
      uses_unverified: edges.some((e) => e.risk_unverified),
      cost: Math.round(cost * 1000) / 1000,
    };
  }

  #edge(id: string): RoadEdge {
    const edge = this.#edges.get(id);
    if (!edge) throw new Error(`Unknown edge ${id}`);
    return edge;
  }
}

function emptyRoute(node: string): Route {
  return {
    node_path: [node],
    edge_ids: [],
    distance_m: 0,
    duration_s: 0,
    max_risk: 0,
    risk_exposure: 0,
    uses_flooded: false,
    uses_unverified: false,
    cost: 0,
    expanded: 1,
  };
}

/** Share of the shorter route's road segments that the other route also uses. */
function overlap(a: Route, b: Route): number {
  const shared = new Set(a.edge_ids);
  const common = b.edge_ids.filter((id) => shared.has(id)).length;
  return common / Math.max(1, Math.min(a.edge_ids.length, b.edge_ids.length));
}

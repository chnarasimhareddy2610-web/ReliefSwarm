/**
 * Capacitated vehicle routing for one pickup point (the "depot" is the
 * supplier the goods are loaded at). Node 0 is the depot; nodes 1…n are drop
 * stops. Costs are drive seconds from the routing agent.
 */
export interface Load {
  kg: number;
  l: number;
}

export interface CvrpProblem {
  /** matrix[i][j]: cost from i to j; index 0 is the depot. */
  matrix: number[][];
  /** demands[i] for i ≥ 1; demands[0] is ignored. */
  demands: Load[];
  capacity: Load;
  /** Optional cap on a closed tour's cost (e.g. the ReliefAid "Maximum_tour_limit"). */
  maxRouteCost?: number;
}

export type SolverName = 'or-tools' | 'savings-2opt' | 'baseline-greedy';

export interface CvrpSolution {
  /** Each route lists drop indices in visiting order (depot excluded). */
  routes: number[][];
  /** Σ closed-tour cost (depot → stops → depot). */
  cost: number;
  solver: SolverName;
  status: 'optimal' | 'feasible' | 'fallback';
  runtime_ms: number;
  note: string | null;
}

export function routeCost(matrix: number[][], route: number[]): number {
  if (route.length === 0) return 0;
  let cost = at(matrix, 0, route[0] as number);
  for (let i = 1; i < route.length; i++) cost += at(matrix, route[i - 1] as number, route[i] as number);
  return cost + at(matrix, route.at(-1) as number, 0);
}

export function totalCost(matrix: number[][], routes: number[][]): number {
  return routes.reduce((s, r) => s + routeCost(matrix, r), 0);
}

export function routeLoad(demands: Load[], route: number[]): Load {
  return route.reduce((acc, i) => ({ kg: acc.kg + (demands[i]?.kg ?? 0), l: acc.l + (demands[i]?.l ?? 0) }), { kg: 0, l: 0 });
}

const fits = (load: Load, cap: Load) => load.kg <= cap.kg + 1e-9 && load.l <= cap.l + 1e-9;

/**
 * Clarke–Wright savings (parallel version) followed by 2-opt on every route.
 *
 * Start with one route per stop; repeatedly join the two route ends with the
 * largest saving s(i,j) = c(i,0) + c(0,j) − c(i,j) when the joined load fits
 * the vehicle. Costs are symmetrised for the savings list, since the road
 * network has both carriageways.
 */
export function savings2opt(problem: CvrpProblem): CvrpSolution {
  const started = performance.now();
  const n = problem.matrix.length - 1;
  const sym = (i: number, j: number) => (at(problem.matrix, i, j) + at(problem.matrix, j, i)) / 2;
  const routes = new Map<number, number[]>();
  const owner = new Array<number>(n + 1).fill(-1);
  for (let i = 1; i <= n; i++) {
    routes.set(i, [i]);
    owner[i] = i;
  }

  const savings: { i: number; j: number; s: number }[] = [];
  for (let i = 1; i <= n; i++) for (let j = i + 1; j <= n; j++) savings.push({ i, j, s: sym(i, 0) + sym(0, j) - sym(i, j) });
  savings.sort((a, b) => b.s - a.s || a.i - b.i || a.j - b.j);

  for (const { i, j, s } of savings) {
    if (s <= 0) break;
    const ri = owner[i] as number;
    const rj = owner[j] as number;
    if (ri === rj) continue;
    const a = routes.get(ri) as number[];
    const b = routes.get(rj) as number[];
    // i and j must be route ends to be joined.
    const iEnd = a.at(-1) === i ? 'tail' : a[0] === i ? 'head' : null;
    const jEnd = b[0] === j ? 'head' : b.at(-1) === j ? 'tail' : null;
    if (!iEnd || !jEnd) continue;
    if (!fits(addLoads(routeLoad(problem.demands, a), routeLoad(problem.demands, b)), problem.capacity)) continue;
    const left = iEnd === 'tail' ? a : [...a].reverse();
    const right = jEnd === 'head' ? b : [...b].reverse();
    const merged = [...left, ...right];
    if (problem.maxRouteCost !== undefined && routeCost(problem.matrix, merged) > problem.maxRouteCost) continue;
    routes.set(ri, merged);
    routes.delete(rj);
    for (const node of right) owner[node] = ri;
  }

  const improved = [...routes.values()].map((r) => twoOpt(problem.matrix, r));
  return {
    routes: improved,
    cost: totalCost(problem.matrix, improved),
    solver: 'savings-2opt',
    status: 'feasible',
    runtime_ms: Math.round((performance.now() - started) * 10) / 10,
    note: null,
  };
}

/** 2-opt: reverse any segment whose reversal shortens the closed tour, until no move helps. */
export function twoOpt(matrix: number[][], route: number[]): number[] {
  if (route.length < 3) return [...route];
  let best = [...route];
  let bestCost = routeCost(matrix, best);
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < best.length - 1; i++) {
      for (let k = i + 1; k < best.length; k++) {
        const candidate = [...best.slice(0, i), ...best.slice(i, k + 1).reverse(), ...best.slice(k + 1)];
        const cost = routeCost(matrix, candidate);
        if (cost < bestCost - 1e-9) {
          best = candidate;
          bestCost = cost;
          improved = true;
        }
      }
    }
  }
  return best;
}

/**
 * Baseline for benchmarks: nearest-neighbour, filling one vehicle at a time
 * until the next nearest stop no longer fits. What a dispatcher does by hand.
 */
export function greedyBaseline(problem: CvrpProblem): CvrpSolution {
  const started = performance.now();
  const n = problem.matrix.length - 1;
  const left = new Set<number>(Array.from({ length: n }, (_, i) => i + 1));
  const routes: number[][] = [];
  while (left.size > 0) {
    const route: number[] = [];
    let load: Load = { kg: 0, l: 0 };
    let here = 0;
    for (;;) {
      let next = -1;
      let nextCost = Infinity;
      for (const j of left) {
        const c = at(problem.matrix, here, j);
        const d = problem.demands[j] as Load;
        if (c < nextCost && fits(addLoads(load, d), problem.capacity)) {
          next = j;
          nextCost = c;
        }
      }
      if (next === -1) break;
      route.push(next);
      load = addLoads(load, problem.demands[next] as Load);
      left.delete(next);
      here = next;
    }
    if (route.length === 0) {
      // A stop larger than a vehicle: it still gets its own (overloaded) route so nothing is silently dropped.
      const j = left.values().next().value as number;
      route.push(j);
      left.delete(j);
    }
    routes.push(route);
  }
  return {
    routes,
    cost: totalCost(problem.matrix, routes),
    solver: 'baseline-greedy',
    status: 'feasible',
    runtime_ms: Math.round((performance.now() - started) * 10) / 10,
    note: null,
  };
}

function addLoads(a: Load, b: Load): Load {
  return { kg: a.kg + b.kg, l: a.l + b.l };
}

function at(matrix: number[][], i: number, j: number): number {
  return matrix[i]?.[j] ?? Infinity;
}

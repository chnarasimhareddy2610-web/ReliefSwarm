"""OR-Tools CVRP solver for ReliefSwarm's Fleet agent.

Reads one problem as JSON on stdin and writes the solution as JSON on stdout,
so the Node backend can call it as a child process (local) or through the
HTTP wrapper in api/index.py (Vercel Python service).

Input:
  matrix         square list of int costs (seconds); index 0 is the depot
  demand_kg      list of int demands per node (index 0 = 0), scaled by the caller
  demand_l       same, for volume
  capacity_kg    int vehicle capacity (same scale)
  capacity_l     int vehicle capacity (same scale)
  max_route_cost optional int cap on a closed tour's cost
  time_limit_s   search time limit in seconds (1-20)

Output:
  {"status": "feasible" | "infeasible" | "error", "routes": [[node, ...], ...], "objective": int | null}

No network access, no secrets; pure computation. Requires `pip install ortools`.
"""

from __future__ import annotations

import json
import sys
from typing import Any

MAX_NODES = 200


def solve(problem: dict[str, Any]) -> dict[str, Any]:
    from ortools.constraint_solver import pywrapcp, routing_enums_pb2

    matrix: list[list[int]] = problem["matrix"]
    n = len(matrix)
    if n < 2:
        return {"status": "feasible", "routes": [], "objective": 0}
    if n > MAX_NODES or any(len(row) != n for row in matrix):
        raise ValueError("matrix must be square and at most %d nodes" % MAX_NODES)

    demand_kg = [int(v) for v in problem["demand_kg"]]
    demand_l = [int(v) for v in problem["demand_l"]]
    capacity_kg = int(problem["capacity_kg"])
    capacity_l = int(problem["capacity_l"])
    # Upper bound on routes: one per stop. Unused vehicles cost nothing.
    vehicles = n - 1

    manager = pywrapcp.RoutingIndexManager(n, vehicles, 0)
    routing = pywrapcp.RoutingModel(manager)

    def cost(from_index: int, to_index: int) -> int:
        return int(matrix[manager.IndexToNode(from_index)][manager.IndexToNode(to_index)])

    transit = routing.RegisterTransitCallback(cost)
    routing.SetArcCostEvaluatorOfAllVehicles(transit)

    max_route = problem.get("max_route_cost")
    if max_route is not None:
        routing.AddDimension(transit, 0, int(max_route), True, "Tour")

    def kg(index: int) -> int:
        return demand_kg[manager.IndexToNode(index)]

    def litres(index: int) -> int:
        return demand_l[manager.IndexToNode(index)]

    routing.AddDimensionWithVehicleCapacity(routing.RegisterUnaryTransitCallback(kg), 0, [capacity_kg] * vehicles, True, "Weight")
    routing.AddDimensionWithVehicleCapacity(routing.RegisterUnaryTransitCallback(litres), 0, [capacity_l] * vehicles, True, "Volume")

    params = pywrapcp.DefaultRoutingSearchParameters()
    params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    # Guided local search runs until the limit, so scale it with the instance:
    # ~150 ms per stop, at least 0.5 s, at most the configured limit.
    limit_ms = int(1000 * max(1, min(20, float(problem.get("time_limit_s", 3)))))
    params.time_limit.FromMilliseconds(max(500, min(limit_ms, 150 * (len(demand_kg) - 1))))

    solution = routing.SolveWithParameters(params)
    if solution is None:
        return {"status": "infeasible", "routes": [], "objective": None}

    routes: list[list[int]] = []
    for v in range(vehicles):
        index = routing.Start(v)
        route: list[int] = []
        while not routing.IsEnd(index):
            node = manager.IndexToNode(index)
            if node != 0:
                route.append(node)
            index = solution.Value(routing.NextVar(index))
        if route:
            routes.append(route)

    # Guided local search runs until the time limit, so the result is feasible, not proven optimal.
    return {"status": "feasible", "routes": routes, "objective": int(solution.ObjectiveValue())}


def main() -> None:
    try:
        problem = json.loads(sys.stdin.read())
        result = solve(problem)
    except Exception as exc:  # report, never crash silently
        json.dump({"status": "error", "routes": [], "objective": None, "error": str(exc)[:300]}, sys.stdout)
        sys.exit(1)
    json.dump(result, sys.stdout)


if __name__ == "__main__":
    main()

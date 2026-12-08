# OR-Tools solver

Google OR-Tools CVRP model used by the Fleet agent (Agent 5). It is optional:
without it the backend uses its built-in Clarke–Wright savings + 2-opt
heuristic, and when it is present the backend keeps whichever plan is shorter.

- **Local**: `npm run solver:install` (repository root) creates `solver/.venv`;
  the backend calls `cvrp_solver.py` as a child process (JSON on stdin/stdout).
- **Hosted**: deploy this folder as its own Vercel project (Python function in
  `api/index.py`), set `SOLVER_TOKEN` there, and set `SOLVER_URL` +
  `SOLVER_TOKEN` on the API.

No network access and no secrets inside the solver; inputs are bounded
(≤ 200 nodes, ≤ 512 KB body, ≤ 5 s search on the hosted endpoint).

"""HTTP wrapper around cvrp_solver.solve for a Vercel Python function.

POST / with the same JSON as the stdin interface; GET / is a health check.
Requires the shared SOLVER_TOKEN as a bearer token when it is configured,
so the endpoint is not free public compute.
"""

from __future__ import annotations

import hmac
import json
import os
import sys
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from cvrp_solver import solve  # noqa: E402

MAX_BODY_BYTES = 512_000
MAX_TIME_LIMIT_S = 5


class handler(BaseHTTPRequestHandler):  # noqa: N801 (name required by the Vercel runtime)
    def _send(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("cache-control", "no-store")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorised(self) -> bool:
        token = os.environ.get("SOLVER_TOKEN", "")
        if not token:
            return True
        given = self.headers.get("authorization", "")
        return hmac.compare_digest(given.encode(), f"Bearer {token}".encode())

    def do_GET(self) -> None:  # noqa: N802
        try:
            from ortools import __version__ as version
        except Exception:  # pragma: no cover
            version = None
        self._send(200, {"status": "ok", "ortools": version})

    def do_POST(self) -> None:  # noqa: N802
        if not self._authorised():
            self._send(401, {"status": "error", "error": "unauthorised"})
            return
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > MAX_BODY_BYTES:
            self._send(413, {"status": "error", "error": "body missing or too large"})
            return
        try:
            problem = json.loads(self.rfile.read(length))
            problem["time_limit_s"] = min(MAX_TIME_LIMIT_S, float(problem.get("time_limit_s", 3)))
            self._send(200, solve(problem))
        except (ValueError, KeyError, TypeError) as exc:
            self._send(400, {"status": "error", "routes": [], "objective": None, "error": str(exc)[:300]})
        except Exception as exc:  # noqa: BLE001
            self._send(500, {"status": "error", "routes": [], "objective": None, "error": str(exc)[:300]})

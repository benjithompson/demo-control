"""__ID__-api: the API of the __NAME__ demo (a starting point; replace it with the real services of the demo).

Owner: the __NAME__ demo. Standard library only. Routes (the gateway sends /__ID__/api here):
  GET /__ID__/api/v1/health   {"status": "UP"}
  GET /__ID__/api/v1/items    the demo items
"""
from __future__ import annotations

import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

BASE = "/__ID__/api/v1"
ITEMS = [{"id": "item-1", "name": "First demo item"}, {"id": "item-2", "name": "Second demo item"}]


class Handler(BaseHTTPRequestHandler):
    def send(self, code: int, body: dict | list) -> None:
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json" if code < 400 else "application/problem+json")
        self.send_header("Content-Length", str(len(data)))
        cid = self.headers.get("X-Correlation-Id")
        if cid:
            self.send_header("X-Correlation-Id", cid)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802 (the name that http.server calls)
        path = self.path.split("?", 1)[0].rstrip("/")
        if path == f"{BASE}/health":
            return self.send(200, {"status": "UP", "service": "__ID__-api"})
        if path == f"{BASE}/items":
            return self.send(200, {"items": ITEMS})
        return self.send(404, {"title": "Not Found", "status": 404})

    def log_message(self, fmt: str, *args) -> None:
        print(f"{self.address_string()} {fmt % args}", flush=True)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "8080"))), Handler).serve_forever()

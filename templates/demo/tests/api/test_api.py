"""API tests of __NAME__, through the gateway of an environment.

Run them with Demo Control (bin/env run __ID__ api --name <env>) or by hand:
    GATEWAY_URL=http://localhost:__PORT__ uv run --with pytest pytest tests/api -q
"""
import json
import os
import urllib.request

GW = os.environ.get("GATEWAY_URL", "http://localhost:__PORT__").rstrip("/")


def get(path: str) -> tuple[int, dict]:
    with urllib.request.urlopen(f"{GW}{path}", timeout=10) as r:
        return r.status, json.loads(r.read())


def test_health():
    code, body = get("/__ID__/api/v1/health")
    assert code == 200
    assert body["status"] == "UP"


def test_items():
    code, body = get("/__ID__/api/v1/items")
    assert code == 200
    assert len(body["items"]) >= 1

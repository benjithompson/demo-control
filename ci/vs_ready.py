#!/usr/bin/env python3
"""Make sure that a BlazeMeter virtual service runs and answers, before a test relies on it.

The pipelines of the demos (.github/workflows/ of demo-control) run it at the start of each job that calls a virtual
service, for example perfectum-tests.yml: the API tests, the reset of the Demo Patients and the Autonomous Testing
suite each call perfectum-patient-api.

  1. Read the status of the virtual service in BlazeMeter Service Virtualization.
  2. When it is not RUNNING: with --start, deploy it and wait until it is RUNNING; else fail.
  3. Wait until its health path answers 200 (after a deploy, the endpoint can answer 503 for some seconds).
  4. With --export NAME: write NAME=<endpoint><suffix> to $GITHUB_ENV for the next steps of the job.

The endpoint of a virtual service is private: the script masks it in the GitHub log and never prints it.

Environment:
  BLAZEMETER_API_KEY_ID, BLAZEMETER_API_KEY_SECRET   the BlazeMeter API key (Basic auth)

Exit 0 = running and healthy, 1 = not running or not healthy, 2 = settings missing.
Standard library only.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://mock.blazemeter.com/api/v1"


class Bzm:
    def __init__(self, key_id: str, secret: str, workspace: int):
        self.auth = "Basic " + base64.b64encode(f"{key_id}:{secret}".encode()).decode()
        self.workspace = workspace

    def get(self, path: str) -> dict:
        url = path if path.startswith("http") else f"{API}/workspaces/{self.workspace}{path}"
        for attempt in range(5):
            req = urllib.request.Request(url, headers={"Authorization": self.auth, "Accept": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=60) as r:
                    return json.loads(r.read() or b"{}")
            except urllib.error.HTTPError as e:
                if (e.code == 429 or e.code >= 500) and attempt < 4:
                    time.sleep(2 ** attempt)
                    continue
                raise SystemExit(f"GET {url.split('?')[0].replace(API, '')} → HTTP {e.code}") from None
            except urllib.error.URLError as e:
                if attempt < 4:
                    time.sleep(2 ** attempt)
                    continue
                raise SystemExit(f"BlazeMeter does not answer: {e.reason}") from None
        return {}

    def vs(self, vs_id: int) -> dict:
        return self.get(f"/service-mocks/{vs_id}")["result"]

    def deploy(self, vs_id: int, timeout_s: int) -> dict:
        tracking = self.get(f"/service-mocks/{vs_id}/deploy")["result"]
        end = time.monotonic() + timeout_s
        while time.monotonic() < end:
            t = self.get(f"{API}/trackings/{tracking['trackingId']}")["result"]
            if t["status"] in ("FINISHED", "FAILED"):
                if t["status"] == "FAILED" or t.get("errors"):
                    raise SystemExit(f"The deploy failed in BlazeMeter: {t.get('errors') or t['status']}")
                break
            print(f"  {time.strftime('%H:%M:%S')}  deploy {t['status'].lower()}")
            time.sleep(5)
        while time.monotonic() < end:
            v = self.vs(vs_id)
            if v["status"] == "RUNNING":
                return v
            if v["status"] == "FAILED":
                raise SystemExit("The virtual service FAILED in BlazeMeter.")
            print(f"  {time.strftime('%H:%M:%S')}  {v['status']}")
            time.sleep(5)
        raise SystemExit(f"The virtual service is not RUNNING after {timeout_s} s.")


def endpoint_of(vs: dict) -> str:
    for e in vs.get("endpoints") or []:
        if e.get("runnerSubType") == "HTTPS" and e.get("endpoint"):
            return e["endpoint"].rstrip("/")
    raise SystemExit("The virtual service has no HTTPS endpoint.")


def healthy(url: str, timeout_s: int) -> int:
    """The last HTTP status of the health path; 0 when it does not answer."""
    end, code = time.monotonic() + timeout_s, 0
    while True:
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"Accept": "application/json"}), timeout=30) as r:
                return r.status
        except urllib.error.HTTPError as e:
            code = e.code
        except urllib.error.URLError:
            code = 0
        if time.monotonic() > end or code not in (0, 502, 503, 504):
            return code
        print(f"  {time.strftime('%H:%M:%S')}  health {code or 'no answer'}, waiting")
        time.sleep(5)


def summary(lines: list[str]) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a") as out:
            out.write("\n".join(lines) + "\n")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--vs-id", type=int, required=True, help="the id of the virtual service")
    ap.add_argument("--name", default="", help="its name, for the log")
    ap.add_argument("--workspace", type=int, required=True, help="the BlazeMeter workspace")
    ap.add_argument("--start", action="store_true", help="deploy it when it is not RUNNING")
    ap.add_argument("--health", default="", help="the health path, for example /perfectum/api/v1/health")
    ap.add_argument("--export", default="", help="write NAME=<endpoint><suffix> to $GITHUB_ENV")
    ap.add_argument("--suffix", default="", help="the path to add to the endpoint for --export")
    ap.add_argument("--timeout", type=int, default=600, help="seconds for the deploy and for the health check")
    a = ap.parse_args()

    key_id, secret = os.environ.get("BLAZEMETER_API_KEY_ID", ""), os.environ.get("BLAZEMETER_API_KEY_SECRET", "")
    if not key_id or not secret:
        print("Set BLAZEMETER_API_KEY_ID and BLAZEMETER_API_KEY_SECRET.", file=sys.stderr)
        return 2
    name = a.name or str(a.vs_id)
    bzm = Bzm(key_id, secret, a.workspace)

    vs = bzm.vs(a.vs_id)
    before = vs["status"]
    print(f"{name} is {before}.")
    if before != "RUNNING":
        if not a.start:
            print(f"{name} is not RUNNING. Start it in Demo Control (the demo → Services) or rerun with --start.", file=sys.stderr)
            summary([f"### Virtual service {name}", "", f"❌ {before}: not started (no --start).", ""])
            return 1
        print(f"Starting {name}.")
        t0 = time.monotonic()
        vs = bzm.deploy(a.vs_id, a.timeout)
        print(f"{name} is RUNNING ({time.monotonic() - t0:.0f} s).")

    endpoint = endpoint_of(vs)
    if os.environ.get("GITHUB_ACTIONS"):
        print(f"::add-mask::{endpoint}")
    code = healthy(endpoint + a.health, a.timeout) if a.health else 200
    ok = code == 200
    print(f"Health {a.health}: HTTP {code or 'no answer'}." if a.health else "No health path to check.")
    if ok and a.export and os.environ.get("GITHUB_ENV"):
        with open(os.environ["GITHUB_ENV"], "a") as env:
            env.write(f"{a.export}={endpoint}{a.suffix}\n")
    summary([f"### Virtual service {name}", "", "| Status before | Status now | Health |", "| --- | --- | --- |",
             f"| {before} | RUNNING{' (started here)' if before != 'RUNNING' else ''} | {'✅' if ok else '❌'} {code or 'no answer'} |", ""])
    if not ok:
        print(f"{name} runs but its health path does not answer 200.", file=sys.stderr)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

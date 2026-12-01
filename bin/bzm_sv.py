"""bzm_sv: the BlazeMeter Service Virtualization client of Demo Control (standard library only).

Owner: Platform Engineering. "env vs" (bin/env.py) uses it to start, stop, reset and read virtual services, and the
Demo Control server uses it to read their status. Settings: BZM_WORKSPACE (environment, else
control.local.properties); the API key in api-key.json ({"id", "secret"}) in SECRETS_DIR, or the file that
BLAZEMETER_API_KEY names. Nothing here prints a key or an endpoint.
"""
from __future__ import annotations

import base64
import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "https://mock.blazemeter.com/api/v1"


class SVError(Exception):
    pass


def load_key(secrets_dir: Path) -> tuple[str, str] | None:
    path = Path(os.environ.get("BLAZEMETER_API_KEY") or secrets_dir / "api-key.json")
    try:
        k = json.loads(path.read_text())
        return k["id"], k["secret"]
    except (OSError, ValueError, KeyError):
        return None


class SV:
    """One workspace. log(text) gets the progress lines; cancelled() stops a wait early."""

    def __init__(self, key: tuple[str, str] | None, workspace: str, log=print, cancelled=lambda: False):
        if not key:
            raise SVError("No BlazeMeter API key. Put api-key.json in SECRETS_DIR.")
        if not workspace:
            raise SVError("No BlazeMeter workspace. Set BZM_WORKSPACE in control.local.properties.")
        self.auth = "Basic " + base64.b64encode(f"{key[0]}:{key[1]}".encode()).decode()
        self.workspace, self.log, self.cancelled = workspace, log, cancelled

    def call(self, method: str, path: str, timeout: int = 60):
        url = path if path.startswith("http") else f"{API}/workspaces/{self.workspace}{path}"
        for attempt in range(4):
            req = urllib.request.Request(url, method=method, headers={"Authorization": self.auth, "Accept": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    return json.loads(r.read() or b"null")
            except urllib.error.HTTPError as e:
                if (e.code == 429 or e.code >= 500) and attempt < 3:
                    time.sleep(2 ** attempt)
                    continue
                raise SVError(f"{method} {url.replace(API, '')} → HTTP {e.code}") from None
            except urllib.error.URLError as e:
                if attempt < 3:
                    time.sleep(2 ** attempt)
                    continue
                raise SVError(f"{method} {url.replace(API, '')} → {e.reason}") from None

    def read(self, vs_id: int) -> dict:
        return self.call("GET", f"/service-mocks/{vs_id}")["result"]

    def status(self, vs_id: int) -> dict:
        r = self.read(vs_id)
        return {"status": r.get("status", "UNKNOWN"), "transactions": len(r.get("mockServiceTransactions") or [])}

    def _wait_tracking(self, tracking: dict, timeout_s: int = 600) -> None:
        end = time.monotonic() + timeout_s
        while time.monotonic() < end and not self.cancelled():
            t = self.call("GET", f"{API}/trackings/{tracking['trackingId']}")["result"]
            if t["status"] in ("FINISHED", "FAILED"):
                if t["status"] == "FAILED" or t.get("errors"):
                    raise SVError(f"BlazeMeter tracking {t['status']}")
                return
            self.log(f"  {time.strftime('%H:%M:%S')}  {t['status'].lower()}")
            time.sleep(5)
        raise SVError("The BlazeMeter task did not finish in time.")

    def _wait_status(self, vs_id: int, wanted: str, timeout_s: int = 600) -> None:
        end = time.monotonic() + timeout_s
        while time.monotonic() < end and not self.cancelled():
            s = self.read(vs_id)["status"]
            if s == wanted:
                return
            if s == "FAILED":
                raise SVError("The virtual service FAILED.")
            self.log(f"  {time.strftime('%H:%M:%S')}  {s}")
            time.sleep(5)
        raise SVError(f"The virtual service is not {wanted} in time.")

    def run(self, op: str, vs_id: int, name: str) -> bool:
        """op: start, stop or reset. Returns False when the operation cannot run now."""
        s = self.read(vs_id)["status"]
        self.log(f"{name} ({vs_id}) is {s}.")
        t0 = time.monotonic()
        if op == "start":
            if s == "RUNNING":
                self.log("Already RUNNING.")
                return True
            self._wait_tracking(self.call("GET", f"/service-mocks/{vs_id}/deploy")["result"])
            self._wait_status(vs_id, "RUNNING")
        elif op == "stop":
            if s in ("STOPPED", "NOT_DEPLOYED"):
                self.log("Already stopped.")
                return True
            self._wait_tracking(self.call("GET", f"/service-mocks/{vs_id}/stop")["result"])
            self.log("Stopped. Its state stays until the next reset.")
            return True
        elif op == "reset":
            if s != "RUNNING":
                self.log("Start it first: only a RUNNING virtual service can be reset.")
                return False
            self._wait_tracking(self.call("GET", f"/service-mocks/{vs_id}/configure?keepBlazeData=false")["result"])
            self._wait_status(vs_id, "RUNNING")
            self.log("Back to the baseline records.")
        else:
            raise SVError(f"Unknown operation '{op}'.")
        self.log(f"{name}: RUNNING ({time.monotonic() - t0:.0f} s).")
        return True

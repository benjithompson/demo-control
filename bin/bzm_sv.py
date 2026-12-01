"""bzm_sv: the BlazeMeter Service Virtualization client of Demo Control (standard library only).

Owner: Platform Engineering. "env vs" (bin/env.py) uses it to start, stop, reset and read virtual services, the
Demo Control server uses it to read their status, and the build scripts of the demos use it to make their services,
transactions and virtual services. A script outside this repository imports it from $DEMO_CONTROL_DIR/bin
("env run" sets DEMO_CONTROL_DIR).

Settings: the workspace (BZM_WORKSPACE in control.local.properties, or the constant of a build script); the API key in
api-key.json ({"id", "secret"}) in SECRETS_DIR, or the file that BLAZEMETER_API_KEY names. Nothing here prints a key
or an endpoint.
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

    def __init__(self, key: tuple[str, str] | None, workspace: str | int, log=print, cancelled=lambda: False):
        if not key:
            raise SVError("No BlazeMeter API key. Put api-key.json in SECRETS_DIR, or set BLAZEMETER_API_KEY to its path.")
        if not workspace:
            raise SVError("No BlazeMeter workspace. Set BZM_WORKSPACE in control.local.properties.")
        self.auth = "Basic " + base64.b64encode(f"{key[0]}:{key[1]}".encode()).decode()
        self.workspace, self.log, self.cancelled = workspace, log, cancelled

    # --- REST ---------------------------------------------------------------------------------------

    def call(self, method: str, path: str, body=None, *, raw: bool = False, base: str = API, timeout: int = 120,
             retries: int = 5):
        """One REST call. path is relative to the workspace on base, or a full URL. Retries on 429, 5xx and network
        errors. Returns the parsed JSON (None for an empty body), or the bytes with raw=True. The error text has the
        status and the start of the response body, never the key."""
        url = path if path.startswith("http") else f"{base}/workspaces/{self.workspace}{path}"
        shown = url.split("?")[0].replace(base, "")
        data = json.dumps(body).encode() if body is not None else None
        for attempt in range(retries):
            req = urllib.request.Request(url, data=data, method=method, headers={
                "Authorization": self.auth, "Content-Type": "application/json", "Accept": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    payload = r.read()
                return payload if raw else (json.loads(payload) if payload else None)
            except urllib.error.HTTPError as e:
                text = e.read().decode(errors="replace")
                if (e.code == 429 or e.code >= 500) and attempt < retries - 1:
                    time.sleep(2 ** attempt)
                    continue
                raise SVError(f"{method} {shown} → HTTP {e.code}: {text[:800]}".rstrip(": ")) from None
            except urllib.error.URLError as e:
                if attempt < retries - 1:
                    time.sleep(2 ** attempt)
                    continue
                raise SVError(f"{method} {shown} → {e.reason}") from None

    def paged(self, path: str, limit: int = 100, base: str = API) -> list:
        """All results of a list call (skip/limit)."""
        out, skip = [], 0
        sep = "&" if "?" in path else "?"
        while True:
            page = self.call("GET", f"{path}{sep}skip={skip}&limit={limit}", base=base) or {}
            result = page.get("result") or []
            out += result
            skip += len(result)
            if not result or skip >= (page.get("total") or 0):
                return out

    def find_service(self, name: str) -> dict | None:
        return next((s for s in self.paged(f"/services?name={name}") if s["name"] == name), None)

    def find_vs(self, name: str) -> dict | None:
        return next((v for v in self.paged(f"/service-mocks?name={name}") if v["name"] == name), None)

    def read(self, vs_id: int) -> dict:
        return self.call("GET", f"/service-mocks/{vs_id}")["result"]

    def status(self, vs_id: int) -> dict:
        r = self.read(vs_id)
        return {"status": r.get("status", "UNKNOWN"), "transactions": len(r.get("mockServiceTransactions") or [])}

    # --- waits and the lifecycle of a virtual service -----------------------------------------------

    def wait_tracking(self, tracking: dict, timeout_s: int = 600) -> dict:
        end = time.monotonic() + timeout_s
        while time.monotonic() < end and not self.cancelled():
            t = self.call("GET", f"{API}/trackings/{tracking['trackingId']}")["result"]
            if t["status"] in ("FINISHED", "FAILED"):
                if t["status"] == "FAILED" or t.get("errors"):
                    raise SVError(f"BlazeMeter tracking {t['status']}: {t.get('errors') or ''}".rstrip(": "))
                return t
            self.log(f"  {time.strftime('%H:%M:%S')}  {t['status'].lower()}")
            time.sleep(5)
        raise SVError("The BlazeMeter task did not finish in time.")

    def wait_status(self, vs_id: int, wanted: str = "RUNNING", timeout_s: int = 600) -> dict:
        """Wait until the virtual service has the status wanted. Returns the virtual service."""
        end = time.monotonic() + timeout_s
        while time.monotonic() < end and not self.cancelled():
            vs = self.read(vs_id)
            if vs["status"] == wanted:
                return vs
            if vs["status"] == "FAILED":
                raise SVError("The virtual service FAILED.")
            self.log(f"  {time.strftime('%H:%M:%S')}  {vs['status']}")
            time.sleep(5)
        raise SVError(f"The virtual service is not {wanted} in time.")

    def deploy(self, vs_id: int) -> dict:
        """Deploy (start) and wait until RUNNING. Returns the virtual service."""
        self.wait_tracking(self.call("GET", f"/service-mocks/{vs_id}/deploy")["result"])
        return self.wait_status(vs_id)

    def configure(self, vs_id: int, keep_data: bool = True) -> dict:
        """Apply the transactions of a RUNNING virtual service again. keep_data=False also clears its state (a reset).
        Returns the virtual service, RUNNING."""
        q = "" if keep_data else "?keepBlazeData=false"
        self.wait_tracking(self.call("GET", f"/service-mocks/{vs_id}/configure{q}")["result"])
        return self.wait_status(vs_id)

    def stop(self, vs_id: int) -> None:
        self.wait_tracking(self.call("GET", f"/service-mocks/{vs_id}/stop")["result"])

    def run(self, op: str, vs_id: int, name: str) -> bool:
        """op: start, stop or reset. Returns False when the operation cannot run now."""
        s = self.read(vs_id)["status"]
        self.log(f"{name} ({vs_id}) is {s}.")
        t0 = time.monotonic()
        if op == "start":
            if s == "RUNNING":
                self.log("Already RUNNING.")
                return True
            self.deploy(vs_id)
        elif op == "stop":
            if s in ("STOPPED", "NOT_DEPLOYED"):
                self.log("Already stopped.")
                return True
            self.stop(vs_id)
            self.log("Stopped. Its state stays until the next reset.")
            return True
        elif op == "reset":
            if s != "RUNNING":
                self.log("Start it first: only a RUNNING virtual service can be reset.")
                return False
            self.configure(vs_id, keep_data=False)
            self.log("Back to the baseline records.")
        else:
            raise SVError(f"Unknown operation '{op}'.")
        self.log(f"{name}: RUNNING ({time.monotonic() - t0:.0f} s).")
        return True

#!/usr/bin/env python3
"""Demo Control: one local web page that runs and presents the demos: DriveLink (connected cars) and the
demos that describe themselves in a manifest, demo.json (Arcwell Health in demos/arcwell, Perfectum in
demos/perfectum; see demo_manifests.py). They run on the platform of a DriveLink environment.

Owner: Platform Engineering.

    python3 control/server.py [--port 18000]
    bin/control                      # the same, and opens the browser

The server binds 127.0.0.1 only. It runs a fixed list of actions (no free commands): the `env`
command, the virtual service REST API, the test scripts of the repository, and GitHub workflows.
It reads the keys from the gitignored key files in SECRETS_DIR and never sends a key, a token or
a virtual service endpoint to the browser. Job output is scrubbed of every known secret value.

Python 3.9+, standard library only.
"""
from __future__ import annotations

import argparse
import base64
import calendar
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent                      # the demo-control repository: control.local.properties is here
STATIC = HERE / "static"
ENV_CMD = str(ROOT / "bin" / "env")
STATE_DIR = Path(".")                   # the state folder of the base demo (init_demos)
SECRETS_DIR = Path(".")                 # the folder of the key files (init_demos): SECRETS_DIR, else the home of the base demo

# BlazeMeter: the account and workspace of the demos, and the default project of a demo that names none.
# They come from control.local.properties (BZM_ACCOUNT, BZM_WORKSPACE, BZM_PROJECT) in init_demos.
ACCOUNT = WORKSPACE = PROJECT = ""
SV_API = "https://mock.blazemeter.com/api/v1"
APIMON_API = "https://api.runscope.com"
BZM_REPORT = "https://a.blazemeter.com/app/#/masters"

# --- the platform: what every environment has, whatever demos run in it ------------------------------
INFRA = ["gateway", "postgres", "mongo", "redis", "kafka"]
SERVICES = list(INFRA)  # + the services of the demo manifests (init_demos)
VS_BY_KEY: dict = {}    # the virtual services of the demo manifests (init_demos)
PARTS: dict = {}        # the parts that run alone (iso-<part>), from the demo plug-ins (init_demos)
SAFE_STATE_KEYS = {"ENV_NAME", "GATEWAY_PORT", "GATEWAY_PUBLIC_URL", "DEBUG", "SECRETS"}  # + the state keys of the demo manifests

# --- demos -----------------------------------------------------------------------------------------
# Every demo describes itself in a manifest, demo.json (see demo_manifests.py). DriveLink is the base demo.

import demo_manifests as MF  # noqa: E402  (the demos with a manifest; see init_demos())

# --- secrets: read on the server, never sent ------------------------------------------------------


def read_props(path: Path) -> dict:
    out = {}
    try:
        for line in path.read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


def read_text(name: str) -> str:
    try:
        return (SECRETS_DIR / name).read_text().strip()
    except OSError:
        return ""


def bzm_key() -> tuple[str, str] | None:
    path = Path(os.environ.get("BLAZEMETER_API_KEY") or SECRETS_DIR / "api-key.json")
    try:
        k = json.loads(path.read_text())
        return k["id"], k["secret"]
    except (OSError, ValueError, KeyError):
        return None


def pat_authorization() -> str:
    """The Authorization header for the Autonomous Testing MCP server. Sources, first match wins: the environment
    variable PAT_AUTHORIZATION (the full header value), pat-authorization.txt (the full header value), or
    pat-api-token.txt (the plain PAT API token; the server expects "Bearer <token>", measured 2026-11-23)."""
    full = os.environ.get("PAT_AUTHORIZATION") or read_text("pat-authorization.txt")
    if full:
        return full
    token = read_text("pat-api-token.txt")
    if not token:
        return ""
    return token if token.split(" ", 1)[0] in ("Bearer", "Basic", "Token") else "Bearer " + token


def secret_values() -> list[str]:
    vals = set(read_props(SECRETS_DIR / "secrets.properties").values())
    for f in STATE_DIR.glob("*.env"):
        for k, v in read_props(f).items():
            if k not in SAFE_STATE_KEYS and re.search(r"(SECRET|KEY|TOKEN|PASSWORD|_URL)$", k):
                vals.add(v)
    k = bzm_key()
    if k:
        vals.update(k)
    for name in ("api-testing-token.txt", "api-testing-trigger-url.txt", "pat-authorization.txt", "pat-api-token.txt", "gitlab-token.txt"):
        vals.add(read_text(name))
    try:
        vals.update(str(v) for v in json.loads((SECRETS_DIR / "perfecto-api-key.json").read_text()).values())
    except (OSError, ValueError, AttributeError):
        pass
    vals.update(MF.secrets())
    vals.add(os.environ.get("PAT_AUTHORIZATION", ""))
    vals.add(pat_authorization())
    # longest first, so a value that contains another one is replaced whole
    return sorted((v for v in vals if v and len(v) >= 6 and v not in ("random", "virtual", "services", "local")), key=len, reverse=True)


ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


class Scrubber:
    def __init__(self):
        self.vals = secret_values()
        self.at = time.monotonic()

    def __call__(self, line: str) -> str:
        if time.monotonic() - self.at > 30:
            self.vals, self.at = secret_values(), time.monotonic()
        line = ANSI.sub("", line)
        for v in self.vals:
            if v in line:
                line = line.replace(v, "••••")
        return re.sub(r"https://[a-z0-9]+\.mock\.blazemeter\.com\S*", "<virtual service endpoint>", line)


SCRUB = Scrubber()

# --- jobs -----------------------------------------------------------------------------------------

LINK_RE = re.compile(r"https://(?:a\.blazemeter\.com/app/#/masters/\d+|github\.com/[\w./-]+/actions/runs/\d+|"
                     r"[\w.-]+\.perfectomobile\.com/reporting/\S+|[\w.-]+\.trycloudflare\.com)")


class Job:
    def __init__(self, action: str, label: str, kind: dict, lock: str):
        self.id = uuid.uuid4().hex[:10]
        self.action, self.label, self.kind, self.lock = action, label, kind, lock
        self.status = "running"
        self.started, self.ended = time.time(), None
        self.lines: list[str] = []
        self.links: list[str] = []
        self.proc: subprocess.Popen | None = None
        self.cancelled = False

    def log(self, text: str):
        for line in str(text).rstrip("\n").splitlines() or [""]:
            line = SCRUB(line)
            self.lines.append(line)
            for m in LINK_RE.findall(line):
                if m not in self.links:
                    self.links.append(m)
        del self.lines[:-2000]

    def summary(self, since: int | None = None) -> dict:
        d = {"id": self.id, "action": self.action, "label": self.label, "kind": self.kind, "status": self.status,
             "started": self.started, "ended": self.ended, "links": self.links, "count": len(self.lines),
             "last": self.lines[-1] if self.lines else ""}
        if since is not None:
            d["lines"] = self.lines[since:]
            d["from"] = since
        return d


JOBS: dict[str, Job] = {}
LOCKS: dict[str, str] = {}
JLOCK = threading.Lock()


def start_job(action: str, label: str, kind: dict, lock: str, fn) -> Job:
    with JLOCK:
        busy = LOCKS.get(lock)
        if busy and JOBS[busy].status == "running":
            raise Busy(f"“{JOBS[busy].label}” is still running. Wait until it ends.")
        job = Job(action, label, kind, lock)
        JOBS[job.id] = job
        LOCKS[lock] = job.id
        for old in sorted(JOBS.values(), key=lambda j: j.started)[:-60]:
            if old.status != "running":
                JOBS.pop(old.id, None)

    def run():
        try:
            ok = fn(job)
            job.status = "cancelled" if job.cancelled else ("passed" if ok else "failed")
        except Exception as e:  # report, never crash the server
            job.log(f"Error: {e}")
            job.status = "failed"
        job.ended = time.time()
        job.log(f"— {job.status} after {int(job.ended - job.started)} s")
        STATE_CACHE.clear()
        if job.action.startswith("vs.") or job.kind.get("type") == "reset":
            VS_CACHE["at"] = 0

    threading.Thread(target=run, daemon=True).start()
    return job


class Busy(Exception):
    pass


class BadRequest(Exception):
    pass


def run_cmd(job: Job, argv: list[str], cwd: Path = ROOT, env: dict | None = None, timeout: int = 3600) -> bool:
    shown = " ".join(a if not any(s in a for s in ("KEY", "TOKEN")) else "••••" for a in argv)
    job.log(f"$ {shown.replace(str(ROOT) + '/', '')}")
    full_env = {**os.environ, "PYTHONUNBUFFERED": "1", "NO_COLOR": "1", **(env or {})}
    job.proc = subprocess.Popen(argv, cwd=str(cwd), env=full_env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, bufsize=1, errors="replace")
    deadline = time.monotonic() + timeout
    assert job.proc.stdout is not None
    for line in job.proc.stdout:
        job.log(line)
        if time.monotonic() > deadline:
            job.proc.kill()
            job.log("Timeout. The command was stopped.")
            return False
    code = job.proc.wait()
    if code != 0 and not job.cancelled:
        job.log(f"Exit code {code}.")
    return code == 0


def env_key(name: str) -> str:
    out = subprocess.run([ENV_CMD, "key", "--name", name], capture_output=True, text=True, timeout=30)
    return out.stdout.strip()


# --- BlazeMeter Service Virtualization (REST, the same calls as sv.py) -----------------------------


def bzm_project_url(project="") -> str:
    """The BlazeMeter page of a project, or "" when control.local.properties has no BZM_ACCOUNT or BZM_WORKSPACE."""
    project = project or PROJECT
    if not (ACCOUNT and WORKSPACE and project):
        return ""
    return f"https://a.blazemeter.com/app/#/accounts/{ACCOUNT}/workspaces/{WORKSPACE}/projects/{project}"


def sv_call(method: str, path: str, timeout: int = 60):
    k = bzm_key()
    if not k:
        raise RuntimeError("No BlazeMeter API key. Put api-key.json in SECRETS_DIR.")
    if not WORKSPACE and not path.startswith("http"):
        raise RuntimeError("No BlazeMeter workspace. Set BZM_WORKSPACE in control.local.properties.")
    url = path if path.startswith("http") else f"{SV_API}/workspaces/{WORKSPACE}{path}"
    auth = "Basic " + base64.b64encode(f"{k[0]}:{k[1]}".encode()).decode()
    for attempt in range(4):
        req = urllib.request.Request(url, method=method, headers={"Authorization": auth, "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            if (e.code == 429 or e.code >= 500) and attempt < 3:
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f"{method} {path.replace(SV_API, '')} → HTTP {e.code}") from None
        except urllib.error.URLError as e:
            if attempt < 3:
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(f"{method} {path} → {e.reason}") from None


def vs_read(vs_id: int) -> dict:
    return sv_call("GET", f"/service-mocks/{vs_id}")["result"]


def vs_wait_tracking(job: Job, tracking: dict, timeout_s: int = 600):
    tid = tracking["trackingId"]
    end = time.monotonic() + timeout_s
    while time.monotonic() < end and not job.cancelled:
        t = sv_call("GET", f"{SV_API}/trackings/{tid}")["result"]
        if t["status"] in ("FINISHED", "FAILED"):
            if t["status"] == "FAILED" or t.get("errors"):
                raise RuntimeError(f"BlazeMeter tracking {t['status']}")
            return
        job.log(f"  {time.strftime('%H:%M:%S')}  {t['status'].lower()}")
        time.sleep(5)
    raise RuntimeError("The BlazeMeter task did not finish in time.")


def vs_wait_status(job: Job, vs_id: int, wanted: str, timeout_s: int = 600) -> dict:
    end = time.monotonic() + timeout_s
    while time.monotonic() < end and not job.cancelled:
        vs = vs_read(vs_id)
        if vs["status"] == wanted:
            return vs
        if vs["status"] == "FAILED":
            raise RuntimeError("The virtual service FAILED.")
        job.log(f"  {time.strftime('%H:%M:%S')}  {vs['status']}")
        time.sleep(5)
    raise RuntimeError(f"The virtual service is not {wanted} in time.")


def vs_job(op: str, key: str):
    _, name, vs_id, *_ = VS_BY_KEY[key]

    def fn(job: Job) -> bool:
        vs = vs_read(vs_id)
        job.log(f"{name} ({vs_id}) is {vs['status']}.")
        start = time.monotonic()
        if op == "deploy":
            if vs["status"] == "RUNNING":
                job.log("Already RUNNING.")
                return True
            vs_wait_tracking(job, sv_call("GET", f"/service-mocks/{vs_id}/deploy")["result"])
            vs_wait_status(job, vs_id, "RUNNING")
        elif op == "stop":
            if vs["status"] in ("STOPPED", "NOT_DEPLOYED"):
                job.log("Already stopped.")
                return True
            vs_wait_tracking(job, sv_call("GET", f"/service-mocks/{vs_id}/stop")["result"])
            job.log("Stopped. Its state stays until the next reset.")
            return True
        elif op == "reset":
            if vs["status"] != "RUNNING":
                job.log("Deploy it first: only a RUNNING virtual service can be reset.")
                return False
            vs_wait_tracking(job, sv_call("GET", f"/service-mocks/{vs_id}/configure?keepBlazeData=false")["result"])
            vs_wait_status(job, vs_id, "RUNNING")
            job.log("Back to the baseline records.")
        job.log(f"{name}: RUNNING ({time.monotonic() - start:.0f} s).")
        return True

    return fn


VS_CACHE: dict = {"at": 0, "data": {}, "error": "", "busy": False}
VS_LOCK = threading.Lock()


def vs_status(force: bool = False) -> dict:
    with VS_LOCK:
        fresh = time.time() - VS_CACHE["at"] < 45
        if (fresh and not force) or VS_CACHE["busy"]:
            return VS_CACHE
        VS_CACHE["busy"] = True

    def one(v):
        try:
            r = vs_read(v[2])
            return v[0], {"status": r.get("status", "UNKNOWN"), "transactions": len(r.get("mockServiceTransactions") or [])}
        except Exception as e:
            return v[0], {"status": "UNKNOWN", "error": str(e)}

    try:
        if not bzm_key():
            VS_CACHE.update(error="No BlazeMeter API key (api-key.json).")
        else:
            with ThreadPoolExecutor(12) as ex:
                VS_CACHE["data"] = dict(ex.map(one, MF.virtual_services()))
            VS_CACHE["error"] = ""
        VS_CACHE["at"] = time.time()
    finally:
        VS_CACHE["busy"] = False
    return VS_CACHE


# --- environment state ----------------------------------------------------------------------------

STATE_CACHE: dict = {}


def docker_ps() -> list[dict]:
    fmt = '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.service"}}\t{{.State}}\t{{.Status}}\t{{.Names}}'
    try:
        out = subprocess.run(["docker", "ps", "-a", "--format", fmt], capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.TimeoutExpired):
        return []
    rows = []
    for line in out.splitlines():
        p = line.split("\t")
        if len(p) == 5:
            rows.append(dict(zip(["project", "service", "state", "status", "name"], p)))
    return rows


def health_of(row: dict) -> str:
    if row["state"] != "running":
        return "stopped" if row["state"] in ("exited", "created", "dead") else row["state"]
    s = row["status"]
    if "(healthy)" in s:
        return "healthy"
    if "unhealthy" in s:
        return "unhealthy"
    if "starting" in s:
        return "starting"
    return "running"


def http_code(url: str, timeout: float = 2.0) -> int:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception:
        return 0


def pid_alive(path: Path) -> bool:
    try:
        os.kill(int(path.read_text().strip()), 0)
        return True
    except (OSError, ValueError):
        return False


GH_OK: dict = {}


def gh_ready() -> bool:
    if "ok" not in GH_OK:
        try:
            GH_OK["ok"] = subprocess.run(["gh", "auth", "status"], capture_output=True, timeout=15).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            GH_OK["ok"] = False
    return GH_OK["ok"]


def state() -> dict:
    if STATE_CACHE.get("at", 0) > time.time() - 2:
        return STATE_CACHE["data"]
    rows = docker_ps()
    envs = []
    for f in sorted(STATE_DIR.glob("*.env")):
        p = read_props(f)
        name = f.stem
        part = next((k for k in PARTS if name == f"iso-{k}"), None)
        cont = {r["service"]: {"health": health_of(r), "status": r["status"]} for r in rows if r["project"] == name}
        tunnel_pid = STATE_DIR / f"{name}.tunnel.pid"
        url_file = STATE_DIR / f"{name}.public-url"
        envs.append({
            "name": name, "kind": "isolated" if part else "full", "part": part,
            "port": int(p.get("GATEWAY_PORT") or (PARTS.get(part) if part else 0) or 0),
            "secrets": p.get("SECRETS", "dev"), **MF.env_fields(p),
            "demos": MF.env_state(p),
            "containers": cont,
            # One-shot containers (arcwell-db-init) exit when they are done: they do not count.
            "running": sum(1 for k, c in cont.items() if c["health"] in ("healthy", "running") and not k.endswith("-init")),
            "total": sum(1 for k in cont if not k.endswith("-init")),
            "tunnel": {"running": pid_alive(tunnel_pid),
                       "url": url_file.read_text().strip() if url_file.is_file() and pid_alive(tunnel_pid) else ""},
        })

    def probe(e):
        MF.env_probe(e)
        if e["running"] and e["port"]:
            path = MF.base_health() if e["kind"] == "full" else ("/care/next/" if e["part"] in ("care-console", "no-gateway") else "/")
            e["health"] = http_code(f"http://127.0.0.1:{e['port']}{path}")
        else:
            e["health"] = 0
        if e["tunnel"]["url"]:
            e["tunnel"]["health"] = http_code(e["tunnel"]["url"] + MF.base_health(), 4)
        return e

    with ThreadPoolExecutor(8) as ex:
        envs = list(ex.map(probe, envs))
    data = {
        "now": time.time(),
        "envs": envs,
        "privateLocation": {"running": any(r["name"].startswith("bzm-crane") and r["state"] == "running" for r in rows)},
        "tools": {
            "blazemeter": bool(bzm_key()),
            "apiMonitoring": bool(read_text("api-testing-trigger-url.txt") and read_text("api-testing-token.txt")),
            "patLocal": bool(pat_authorization()),
            "github": gh_ready(),
            "docker": bool(rows) or subprocess.run(["docker", "info"], capture_output=True).returncode == 0,
        },
        "jobs": [j.summary() for j in sorted(JOBS.values(), key=lambda j: j.started, reverse=True)[:30]],
        "plugins": MF.state(envs),
    }
    STATE_CACHE.update(at=time.time(), data=data)
    return data


# --- latest results in BlazeMeter and API Monitoring (for the links on the Tests page) ------------------
_REPORTS = {"at": 0.0, "data": None}
_REPORTS_LOCK = threading.Lock()


def _bzm_latest(tid: int) -> dict | None:
    k = bzm_key()
    if not k:
        return None
    auth = "Basic " + base64.b64encode(f"{k[0]}:{k[1]}".encode()).decode()
    req = urllib.request.Request(f"https://a.blazemeter.com/api/v4/masters?testId={tid}&limit=1",
                                 headers={"Authorization": auth, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        res = json.loads(r.read()).get("result") or []
    if not res:
        return None
    m = res[0]
    return {"master": m["id"], "url": f"{BZM_REPORT}/{m['id']}", "at": m.get("ended") or m.get("created"),
            "result": m.get("reportStatus") or ("running" if not m.get("ended") else "unknown")}


def _apimon_latest(bucket: str, test: str) -> dict | None:
    tok = read_text("api-testing-token.txt")
    if not tok:
        return None
    req = urllib.request.Request(f"{APIMON_API}/buckets/{bucket}/tests/{test}/results?count=1",
                                 headers={"Authorization": f"Bearer {tok}", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        res = json.loads(r.read()).get("data") or []
    if not res:
        return None
    x = res[0]
    return {"at": x.get("finished_at") or x.get("started_at"), "result": x.get("result")}


def reports(force: bool = False) -> dict:
    """The last run of each BlazeMeter test and API Monitoring test. Cached for 2 minutes; a failed call gives null."""
    with _REPORTS_LOCK:
        if _REPORTS["data"] is not None and not force and time.time() - _REPORTS["at"] < 120:
            return _REPORTS
        def safe(fn, *a):
            try:
                return fn(*a)
            except Exception:
                return None
        with ThreadPoolExecutor(max_workers=8) as ex:
            bzm = {i: ex.submit(safe, _bzm_latest, i) for i in MF.bzm_test_ids()}
            api = {t: ex.submit(safe, _apimon_latest, b, t) for b, t in MF.apimon_tests()}
            data = {"bzm": {str(k): f.result() for k, f in bzm.items()}, "apimon": {k: f.result() for k, f in api.items()}}
        _REPORTS.update(at=time.time(), data=data)
        return _REPORTS


def catalog() -> dict:
    """The demos (in the order of their manifests) and their catalogs. The base demo adds its keys at the top level."""
    manifests = MF.catalog()
    return {
        **MF.catalog_top(),
        "services": SERVICES,
        "demos": [{"id": m["id"], "name": m["name"], "tagline": m["tagline"]} for m in manifests],
        "manifests": manifests,
    }


# --- actions --------------------------------------------------------------------------------------


def env_names() -> list[str]:
    return [f.stem for f in STATE_DIR.glob("*.env")]


def need_env(p: dict) -> str:
    """A full environment (not a part started alone)."""
    name = str(p.get("env", ""))
    if name not in env_names() or name.startswith("iso-"):
        raise BadRequest(f"No full environment named “{name}”.")
    return name


def env_port(name: str) -> int:
    return int(read_props(STATE_DIR / f"{name}.env").get("GATEWAY_PORT") or 0)


def gh_workflow_job(workflow: str, fields: dict, cwd: Path = ROOT):
    def fn(job: Job) -> bool:
        argv = ["gh", "workflow", "run", workflow, "--ref", "main"]
        for k, v in fields.items():
            argv += ["-f", f"{k}={v}"]
        if not run_cmd(job, argv):
            return False
        job.log("Waiting for GitHub to start the run …")
        run_id = ""
        for _ in range(12):
            time.sleep(5)
            out = subprocess.run(["gh", "run", "list", "--workflow", workflow, "--limit", "1", "--json",
                                  "databaseId,url,createdAt,event"], capture_output=True, text=True, cwd=cwd).stdout
            runs = json.loads(out or "[]")
            if runs and runs[0].get("event") == "workflow_dispatch" and time.time() - iso_ts(runs[0]["createdAt"]) < 120:
                run_id = str(runs[0]["databaseId"])
                job.log(f"Run: {runs[0]['url']}")
                break
        if not run_id:
            job.log("GitHub did not show the run. Open the Actions page.")
            return False
        return run_cmd(job, ["gh", "run", "watch", run_id, "--exit-status", "--interval", "20"], timeout=5400)

    return fn


def iso_ts(s: str) -> float:
    return calendar.timegm(time.strptime(s.replace("Z", ""), "%Y-%m-%dT%H:%M:%S"))


def action(name: str, p: dict) -> Job:
    py = sys.executable
    uv = ["uv", "run", "--quiet"]
    if name == "env.up":
        n = need_env(p)
        return start_job(name, f"Start {n}", {"type": "env", "env": n}, f"env:{n}",
                         lambda j: run_cmd(j, [ENV_CMD, "up", "--name", n], timeout=1500))
    if name == "env.down":
        n = need_env(p)
        return start_job(name, f"Stop {n}", {"type": "env", "env": n}, f"env:{n}",
                         lambda j: run_cmd(j, [ENV_CMD, "down", "--name", n]))
    if name == "env.reset":
        n = need_env(p)
        return start_job(name, f"Reset the data of {n}", {"type": "env", "env": n}, f"env:{n}",
                         lambda j: run_cmd(j, [ENV_CMD, "reset", "--name", n], timeout=1800))
    if name == "env.logs":
        n, s = need_env(p), str(p.get("service", ""))
        if s not in SERVICES:
            raise BadRequest("Unknown service.")
        return start_job(name, f"Logs of {s} in {n}", {"type": "logs", "env": n, "node": s}, f"logs:{n}:{s}",
                         lambda j: run_cmd(j, [ENV_CMD, "logs", "--name", n, "--no-follow", "--tail", "150", s], timeout=60))
    if name == "tunnel.open":
        n = need_env(p)
        return start_job(name, f"Open the public URL of {n}", {"type": "tunnel", "env": n}, f"env:{n}",
                         lambda j: run_cmd(j, [ENV_CMD, "expose", "--name", n, "--apply"], timeout=300))
    if name == "tunnel.close":
        n = need_env(p)
        return start_job(name, f"Close the public URL of {n}", {"type": "tunnel", "env": n}, f"env:{n}",
                         lambda j: run_cmd(j, [ENV_CMD, "expose", "--name", n, "--stop"], timeout=120))
    if name in ("vs.deploy", "vs.stop", "vs.reset"):
        key = str(p.get("vs", ""))
        if key not in VS_BY_KEY:
            raise BadRequest("Unknown virtual service.")
        op = name.split(".")[1]
        verb = {"deploy": "Start", "stop": "Stop", "reset": "Reset"}[op]
        return start_job(name, f"{verb} {VS_BY_KEY[key][1]}", {"type": "vs", "node": VS_BY_KEY[key][3], "op": op},
                         f"vs:{key}", vs_job(op, key))
    if MF.owns(name):
        return MF.action(name, p)
    raise BadRequest("Unknown action.")


# --- HTTP -----------------------------------------------------------------------------------------

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon"}


class Handler(BaseHTTPRequestHandler):
    server_version = "DemoControl/1"

    def log_message(self, fmt, *args):  # quiet
        pass

    def _host_ok(self) -> bool:
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _send(self, code: int, body: bytes, ctype: str = "application/json", extra: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code: int, obj):
        self._send(code, json.dumps(obj).encode())

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, b"Forbidden", "text/plain")
        u = urlparse(self.path)
        q = parse_qs(u.query)
        try:
            if u.path == "/api/state":
                return self._json(200, state())
            if u.path == "/api/catalog":
                return self._json(200, catalog())
            if u.path == "/api/reports":
                r = reports(force=q.get("refresh") == ["1"])
                return self._json(200, {"at": r["at"], "data": r["data"]})
            if u.path == "/api/vs":
                c = vs_status(force=q.get("refresh") == ["1"])
                return self._json(200, {"at": c["at"], "data": c["data"], "error": c["error"], "busy": c["busy"]})
            if u.path.startswith("/api/jobs/"):
                job = JOBS.get(u.path.rsplit("/", 1)[1])
                if not job:
                    return self._json(404, {"error": "No such job."})
                return self._json(200, job.summary(since=int((q.get("since") or ["0"])[0])))
            if u.path.startswith("/demos/"):  # the page scripts of a demo with a manifest
                parts = u.path.split("/")
                f = MF.script(parts[2], parts[3]) if len(parts) == 4 else None
                if not f:
                    return self._send(404, b"Not found", "text/plain")
                return self._send(200, f.read_bytes(), TYPES.get(f.suffix, "application/octet-stream"))
            path = "index.html" if u.path in ("/", "") else u.path.lstrip("/")
            f = (STATIC / path).resolve()
            if STATIC not in f.parents or not f.is_file():
                return self._send(404, b"Not found", "text/plain")
            return self._send(200, f.read_bytes(), TYPES.get(f.suffix, "application/octet-stream"))
        except Exception as e:
            return self._json(500, {"error": str(e)})

    def do_POST(self):
        if not self._host_ok() or self.headers.get("X-Demo-Control") != "1":
            return self._send(403, b"Forbidden", "text/plain")
        origin = self.headers.get("Origin")
        if origin and urlparse(origin).hostname not in ("127.0.0.1", "localhost"):
            return self._send(403, b"Forbidden", "text/plain")
        u = urlparse(self.path)
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}") if n else {}
            if u.path.startswith("/api/actions/"):
                job = action(u.path.rsplit("/", 1)[1], body)
                STATE_CACHE.clear()
                return self._json(202, job.summary())
            if u.path.startswith("/api/jobs/") and u.path.endswith("/cancel"):
                job = JOBS.get(u.path.split("/")[3])
                if job and job.status == "running":
                    job.cancelled = True
                    if job.proc and job.proc.poll() is None:
                        job.proc.terminate()
                    job.log("Cancel requested.")
                return self._json(200, {"ok": True})
            return self._json(404, {"error": "Not found."})
        except Busy as e:
            return self._json(409, {"error": str(e)})
        except BadRequest as e:
            return self._json(400, {"error": str(e)})
        except Exception as e:
            return self._json(500, {"error": str(e)})


def init_demos() -> None:
    """Read the demo manifests and add their services, virtual services, parts and state keys."""
    global STATE_DIR, SECRETS_DIR, ACCOUNT, WORKSPACE, PROJECT
    local = read_props(ROOT / "control.local.properties")
    ACCOUNT, WORKSPACE, PROJECT = (os.environ.get(k) or local.get(k, "") for k in ("BZM_ACCOUNT", "BZM_WORKSPACE", "BZM_PROJECT"))
    MF.bind(sys.modules[__name__])
    b = MF.base()
    if not b or not b.get("environment"):
        sys.exit("No base demo: one demo.json must have \"base\": true and an \"environment\" section. Set DEMO_DIRS in control.local.properties.")
    STATE_DIR = (b["_dir"] / b["environment"]["stateDir"]).resolve()
    sd = os.environ.get("SECRETS_DIR") or local.get("SECRETS_DIR", "")
    SECRETS_DIR = Path(sd).expanduser() if sd else (b["_dir"] / b.get("home", ".")).resolve()
    SCRUB.vals = secret_values()
    SERVICES[:] = INFRA + [s for s in MF.services() if s not in INFRA]
    VS_BY_KEY.update({v[0]: v for v in MF.virtual_services()})
    PARTS.update(MF.parts())
    SAFE_STATE_KEYS.update(MF.state_keys())


def main():
    ap = argparse.ArgumentParser(description="Demo Control: run and present the demo environment.")
    ap.add_argument("--port", type=int, default=int(os.environ.get("CONTROL_PORT", "18000")))
    ap.add_argument("--open", action="store_true", help="open the page in the default browser")
    args = ap.parse_args()
    init_demos()
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    url = f"http://127.0.0.1:{args.port}/"
    print(f"Demo Control: {url}  (this machine only; Ctrl-C to stop)")
    threading.Thread(target=vs_status, daemon=True).start()
    if args.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()

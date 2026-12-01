#!/usr/bin/env python3
"""env: start, stop, check and expose demo environments (Docker Compose), driven by the demo manifests.

Owner: Platform Engineering. Python 3.9+, standard library only. Run "platform/bin/env help" for the commands.

This file knows no demo. Each demo describes itself in demo.json, in one of the folders of DEMO_DIRS
(control.local.properties of this repository, or the environment variable; ":" between folders):
- The base demo ("base": true) has the "environment" section: its compose files, its env files, the state folder,
  the secrets file, the secrets of an environment, the ready check, the data packs, the summary and the parts
  that run alone ("isolate"). Every environment is a copy of the base environment.
- Every demo has "env": its seams (an option, a state key, the values, a default), the variables that a seam
  sets (a virtual service URL from the secrets file, or a fixed value), and, for an add-on demo, the on/off flag,
  its compose overlay and its summary lines.
An option that you leave out keeps the value of the last "up" of the same environment.
"""
from __future__ import annotations

import json
import os
import re
import secrets as _secrets
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import bzm_sv
import vs_gate

BIN = Path(__file__).resolve().parent
ROOT = BIN.parent  # the demo-control repository: control.local.properties is here
WAIT_TIMEOUT = int(os.environ.get("ENV_WAIT_TIMEOUT", "600"))
TTY = sys.stdout.isatty()
BOLD, DIM, RED, GREEN, RESET = ("\033[1m", "\033[2m", "\033[31m", "\033[32m", "\033[0m") if TTY else ("",) * 5
DRY = False


def say(t=""):
    print(t, flush=True)


def info(t):
    print(f"{BOLD}==>{RESET} {t}", flush=True)


def warn(t):
    print(f"{RED}warning:{RESET} {t}", file=sys.stderr, flush=True)


class Die(Exception):
    pass


def die(t):
    raise Die(t)


# --- files ----------------------------------------------------------------------------------------

def read_props(path: Path) -> dict:
    out = {}
    try:
        for line in path.read_text().splitlines():
            line = line.strip()
            if not line or line[0] in "#!" or "=" not in line:
                continue
            k, v = line.split("=", 1)
            v = v.strip()
            if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
                v = v[1:-1]
            out[k.strip()] = v
    except OSError:
        pass
    return out


def manifests() -> list[dict]:
    """DEMO_DIRS (environment variable, else control.local.properties): folders separated by ":". A folder is one
    demo (it has demo.json) or a folder of demos (its sub-folders have demo.json)."""
    extra = os.environ.get("DEMO_DIRS") or read_props(ROOT / "control.local.properties").get("DEMO_DIRS", "")
    dirs = []
    for x in [Path(x).expanduser() for x in extra.split(":") if x.strip()]:
        dirs += [x] if (x / "demo.json").is_file() else sorted(p.parent for p in x.glob("*/demo.json"))
    out, seen = [], set()
    for d in dirs:
        try:
            m = json.loads((d / "demo.json").read_text())
        except (OSError, ValueError) as e:
            warn(f"{d}/demo.json is not read: {e}")
            continue
        if m.get("id") in seen:
            continue
        seen.add(m["id"])
        m["_dir"] = d.resolve()
        out.append(m)
    return sorted(out, key=lambda m: (m.get("order", 99), m["id"]))


MANIFESTS = manifests()
BASE = next((m for m in MANIFESTS if m.get("base") and m.get("environment")), None)
if not BASE:
    print("error: no base demo: one demo.json must have \"base\": true and an \"environment\" section. Set DEMO_DIRS in control.local.properties.", file=sys.stderr)
    sys.exit(1)
E = BASE["environment"]
ADDONS = [m for m in MANIFESTS if not m.get("base") and m.get("env", {}).get("flag")]


def bpath(p: str) -> Path:
    return (BASE["_dir"] / p).resolve()


def mpath(m: dict, p: str) -> Path:
    return (m["_dir"] / p).resolve()


COMPOSE = [bpath(p) for p in E["compose"]]
PROJECT_DIR = COMPOSE[0].parent
STATE_DIR = bpath(E["stateDir"])
SECRETS_FILE = Path(os.environ.get("DRIVELINK_SECRETS_FILE") or bpath(E["secretsFile"]))
LOCAL = read_props(ROOT / "control.local.properties")
# The folder of the key files (api-key.json, ...): SECRETS_DIR, else the home folder of the base demo.
SECRETS_DIR = Path(os.environ.get("SECRETS_DIR") or LOCAL.get("SECRETS_DIR") or BASE["_dir"] / BASE.get("home", ".")).expanduser().resolve()
BASE_ENV_FILE = next((bpath(p) for p in E["envFiles"] if bpath(p).is_file()), bpath(E["envFiles"][-1]))


# --- one environment ------------------------------------------------------------------------------

class Env:
    def __init__(self, name: str):
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", name or ""):
            die(f"The name '{name}' is not valid. Use lower-case letters, digits, '-' and '_'.")
        self.name = name
        self.state = STATE_DIR / f"{name}.env"
        self.public_url_file = STATE_DIR / f"{name}.public-url"
        self.tunnel_pid = STATE_DIR / f"{name}.tunnel.pid"
        self.tunnel_log = STATE_DIR / f"{name}.tunnel.log"

    def props(self) -> dict:
        return read_props(self.state)

    def setting(self, key: str, default: str = "") -> str:
        v = self.props().get(key)
        if v:
            return v
        v = read_props(BASE_ENV_FILE).get(key)
        return v if v else default

    def secrets_mode(self) -> str:
        return self.props().get("SECRETS") or "dev"

    def test_data_key(self) -> str:
        k = E.get("testDataKey", "TEST_DATA_KEY")
        return self.props().get(k) or os.environ.get(k) or self.setting(k, next((s["dev"] for s in E["secrets"] if s["key"] == k), ""))

    def compose_files(self, overrides: dict | None = None) -> list[Path]:
        p = {**self.props(), **(overrides or {})}
        files = list(COMPOSE)
        if p.get("DEBUG") == "1" and E.get("debugCompose"):
            files.append(bpath(E["debugCompose"]))
        part = p.get("ISOLATE")
        if part:
            files.append(bpath(E["parts"][part]["compose"]))
        for m in ADDONS:
            if p.get(m["env"]["stateKey"]) == "on":
                files += [mpath(m, c) for c in m["env"].get("compose", [])]
        return files

    def compose(self, *args, overrides: dict | None = None, check: bool = True, capture: bool = False):
        argv = ["docker", "compose", "--project-name", self.name, "--project-directory", str(PROJECT_DIR), "--env-file", str(BASE_ENV_FILE)]
        if self.state.is_file():
            argv += ["--env-file", str(self.state)]
        for f in self.compose_files(overrides):
            argv += ["-f", str(f)]
        argv += list(args)
        # The state file wins over a shell variable with the same name (for example GATEWAY_PORT of another environment).
        env = {**os.environ, **self.props()}
        return run(argv, env=env, check=check, capture=capture)

    def gateway_url(self) -> str:
        return f"http://localhost:{self.setting('GATEWAY_PORT', str(E.get('defaultPort', 8000)))}"

    def gateway_running(self) -> bool:
        if DRY:
            return False
        r = self.compose("ps", "--status", "running", "-q", "gateway", check=False, capture=True)
        return bool((r.stdout or "").strip())

    def tunnel_alive(self) -> bool:
        try:
            os.kill(int(self.tunnel_pid.read_text().strip()), 0)
            return True
        except (OSError, ValueError):
            return False

    def stop_tunnel(self):
        if self.tunnel_alive():
            info(f"Stop the tunnel of {self.name}")
            if not DRY:
                try:
                    os.kill(int(self.tunnel_pid.read_text().strip()), signal.SIGTERM)
                except (OSError, ValueError):
                    pass
        if not DRY:
            for f in (self.tunnel_pid, self.public_url_file):
                f.unlink(missing_ok=True)


def run(argv: list[str], env: dict | None = None, check: bool = True, capture: bool = False):
    if DRY and not capture:
        say(f"{DIM}+{RESET} " + " ".join(shlex.quote(a) for a in argv))
        return subprocess.CompletedProcess(argv, 0, "", "")
    r = subprocess.run(argv, env=env, text=True, capture_output=capture)
    if check and r.returncode != 0:
        raise subprocess.CalledProcessError(r.returncode, argv)
    return r


def need(cmd: str, how: str):
    if not shutil.which(cmd):
        die(f"{cmd} is not installed. {how}")


def port_in_use(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def secret_get(key: str) -> str:
    if not SECRETS_FILE.is_file():
        die(f"{SECRETS_FILE} does not exist. It must have the key {key}.")
    v = read_props(SECRETS_FILE).get(key)
    if v is None:
        die(f"{SECRETS_FILE} has no key {key}.")
    if not v:
        die(f"The key {key} in {SECRETS_FILE} is empty.")
    if not re.match(r"https?://", v):
        die(f"The key {key} in {SECRETS_FILE} is not an http(s) URL.")
    return v.rstrip("/")


def safe_value(key: str, v: str):
    """Values go into a Compose env file without quotes: URL characters only."""
    if re.search(r"[^A-Za-z0-9._:/?&=%+,@~-]", v):
        die(f"The value of {key} has a character that an env file cannot hold.")


def http(url: str, headers: dict | None = None, data: bytes | None = None, timeout: float = 10):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read().decode(errors="replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors="replace")
    except (urllib.error.URLError, OSError):
        return 0, ""


# --- options --------------------------------------------------------------------------------------

def seams() -> list[tuple[dict, dict]]:
    """(manifest, seam) for every seam of every demo, in the order of the manifests."""
    return [(m, s) for m in MANIFESTS for s in m.get("env", {}).get("seams", [])]


FLAGS_NOVALUE = {"--volumes", "--debug", "--no-debug", "--no-follow", "--apply", "--stop", "--force", "--dev-secrets", "--random-secrets", "--allow-dev-secrets", "--dry-run", "--json"}


def up_flags() -> list[str]:
    return ["--name", "--port", "--debug", "--no-debug", "--dev-secrets", "--random-secrets", "--force"] + \
        [m["env"]["flag"] for m in ADDONS] + [s["flag"] for _, s in seams() if s.get("flag")]


def parse(args: list[str], allowed: list[str]) -> tuple[dict, list[str]]:
    global DRY
    opts, pos, i = {}, [], 0
    while i < len(args):
        a = args[i]
        val = None
        if a.startswith("--") and "=" in a:
            a, val = a.split("=", 1)
        if a in ("-h", "--help"):
            usage()
            sys.exit(0)
        if a == "--dry-run":
            DRY = True
            i += 1
            continue
        if not a.startswith("--"):
            pos.append(a)
            i += 1
            continue
        if a not in allowed:
            die(f"The option {a} is not valid here. Run: platform/bin/env help")
        if a in FLAGS_NOVALUE:
            if val is not None:
                die(f"{a} takes no value.")
            opts[a] = True
        else:
            if val is None:
                if i + 1 >= len(args):
                    die(f"{a} needs a value.")
                i += 1
                val = args[i]
            opts[a] = val
        i += 1
    return opts, pos


def env_of(opts: dict, default: str | None = None) -> Env:
    return Env(opts.get("--name") or os.environ.get("ENV_NAME") or default or E.get("defaultName", "demo"))


# --- up -------------------------------------------------------------------------------------------

def resolve(env: Env, opts: dict) -> tuple[dict, list[str]]:
    """The new state (key -> value) of the environment, and the words of the info line. Exits on a bad value."""
    st = {}
    words = []
    port = opts.get("--port") or env.setting("GATEWAY_PORT", str(E.get("defaultPort", 8000)))
    if not (port.isdigit() and 1 <= int(port) <= 65535):
        die("--port must be a number from 1 to 65535.")
    debug = "1" if opts.get("--debug") else "0" if opts.get("--no-debug") else env.setting("DEBUG", "0")
    for m in MANIFESTS:
        e = m.get("env", {})
        on = True
        if not m.get("base") and e.get("flag"):
            v = opts.get(e["flag"]) or env.setting(e["stateKey"], "off")
            if v not in ("on", "off"):
                die(f"{e['flag']} must be 'on' or 'off'.")
            st[e["stateKey"]] = v
            on = v == "on"
        vals = {}
        for s in e.get("seams", []):
            if s.get("flag") in opts:
                v = opts[s["flag"]]
            else:
                # defaultFrom: with no stored value, the seam follows the value of another seam of this "up"
                v = env.setting(s["stateKey"], vals.get(s.get("defaultFrom"), s.get("default", "")))
            if "list" in s:
                v = v.replace(" ", "")
                for g in [x for x in v.split(",") if x]:
                    if g not in s["list"]:
                        die(f"The group '{g}' is not known. Groups: {' '.join(s['list'])}")
            elif seam_values(s) and v not in seam_values(s):
                die(f"{s['flag']} must be " + " or ".join(f"'{x}'" for x in seam_values(s)) + ".")
            vals[s["key"]] = v
        for s in e.get("seams", []):  # --virtual-groups a,b without --gateway: the gateway becomes virtual
            if s.get("implies") and s.get("flag") in opts and vals.get(s["key"]):
                for k, v in s["implies"].items():
                    flag = next(x["flag"] for x in e["seams"] if x["key"] == k)
                    if flag not in opts:
                        vals[k] = v
        for s in e.get("seams", []):
            if s.get("noEffectUnless") and vals.get(s["key"]) and any(vals.get(k) != v for k, v in s["noEffectUnless"].items()):
                warn(f"{s['flag']} has no effect with " + ", ".join(f"{k} {vals.get(k)}" for k in s["noEffectUnless"]) + ".")
        for s in e.get("seams", []):
            st[s["stateKey"]] = vals[s["key"]]
        for var in e.get("vars", []):
            want = all(vals.get(k) == v for k, v in var.get("when", {}).items())
            value = secret_get(var["secret"]) if (on and want) else var.get("else", "")
            safe_value(var["key"], value)
            st[var["key"]] = value
        if m.get("base"):
            words.append(", ".join(f"{s['key']} {vals[s['key']]}" for s in e.get("seams", []) if vals[s["key"]] != ""))
        else:
            words.append(f"{m['id']} {'on' if on else 'off'}" + (f" ({', '.join(f'{k} {v}' for k, v in vals.items())})" if on and vals else ""))
    st = {"ENV_NAME": env.name, "GATEWAY_PORT": port, "DEBUG": debug, **st}
    return st, words


def cmd_up(env: Env, opts: dict):
    st, words = resolve(env, opts)
    port = int(st["GATEWAY_PORT"])
    need("docker", "Install Docker Desktop or Docker Engine with the Compose plugin.")

    # Secrets of the environment. Random on the first "up" of a name; then the same values on each "up".
    old = env.props()
    mode = "dev" if opts.get("--dev-secrets") else "random" if opts.get("--random-secrets") else (env.secrets_mode() if env.state.is_file() else "random")
    keys = [s["key"] for s in E["secrets"]]
    if mode == "random" and not opts.get("--random-secrets") and env.secrets_mode() == "random" and all(old.get(k) for k in keys):
        sec = {k: old[k] for k in keys}  # keep the random values of the last "up"
    elif mode == "random":
        sec = {k: _secrets.token_hex(32) for k in keys}
    else:
        base = read_props(BASE_ENV_FILE)
        sec = {s["key"]: base.get(s["key"]) or s["dev"] for s in E["secrets"]}
    for k, v in sec.items():
        safe_value(k, v)

    public = f"http://localhost:{port}"
    if env.tunnel_alive() and env.public_url_file.is_file() and env.setting("GATEWAY_PUBLIC_URL") == env.public_url_file.read_text().strip():
        public = env.public_url_file.read_text().strip()
    safe_value("GATEWAY_PUBLIC_URL", public)

    if not env.state.is_file() and not opts.get("--force") and not DRY:
        r = run(["docker", "compose", "--project-name", env.name, "ps", "-a", "-q"], check=False, capture=True)
        if (r.stdout or "").strip():
            die(f"Containers of project '{env.name}' exist, but platform/bin/env did not start them. Use another --name, or add --force to replace them.")
    prev = old.get("GATEWAY_PORT")
    if port_in_use(port) and not (prev == str(port) and env.gateway_running()):
        if DRY:
            warn(f"Port {port} is in use on this host. The real run stops here.")
        else:
            die(f"Port {port} is in use on this host. Use another port: platform/bin/env up --name {env.name} --port <N>")

    info(f"Environment {env.name}: gateway port {port}, {'; '.join(w for w in words if w)}, secrets {mode}{', debug ports' if st['DEBUG'] == '1' else ''}")
    full = {"SECRETS": mode, **sec, "ENV_NAME": env.name, "GATEWAY_PORT": str(port), "GATEWAY_PUBLIC_URL": public, **{k: v for k, v in st.items() if k not in ("ENV_NAME", "GATEWAY_PORT")}}
    if DRY:
        say(f"{DIM}(dry run: the state file {env.state} is not written){RESET}")
    else:
        write_state(env, full, "Written by platform/bin/env up. Do not commit. Holds the secrets and the virtual service URLs.")

    info("Build the images (this can take some minutes the first time)")
    try:
        env.compose("build", overrides=full)
    except subprocess.CalledProcessError:
        die("The build failed. Each service folder must have a Dockerfile (see the output above).")
    info("Start the containers and wait until they are healthy")
    try:
        env.compose("up", "-d", "--remove-orphans", "--wait", "--wait-timeout", str(WAIT_TIMEOUT), overrides=full)
    except subprocess.CalledProcessError:
        env.compose("ps", "-a", check=False)
        die(f"Some containers are not healthy. Look at the logs: platform/bin/env logs --name {env.name} <service>")
    if DRY:
        return
    wait_ready(env)
    summary(env)


def write_state(env: Env, values: dict, header: str):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = env.state.with_suffix(".env.tmp")
    old = os.umask(0o077)
    try:
        tmp.write_text(f"# {header}\n" + "".join(f"{k}={v}\n" for k, v in values.items()))
    finally:
        os.umask(old)
    tmp.replace(env.state)


def wait_ready(env: Env):
    r = E.get("ready")
    if not r:
        return
    info(f"Wait until the {r['label']} is {r['ok']}")
    deadline = time.time() + int(os.environ.get("ENV_BASELINE_TIMEOUT", r.get("timeout", 240)))
    status = ""
    while time.time() < deadline:
        code, body = http(env.gateway_url() + r["path"], {r["keyHeader"]: env.test_data_key()})
        try:
            status = str(json.loads(body).get(r["field"], ""))
        except ValueError:
            status = ""
        if status == r["ok"]:
            say(f"    {r['label']}: {r['ok']}")
            return
        if status == r.get("fail"):
            say(body)
            die(f"The {r['label']} is {status}. Look at: platform/bin/env logs --name {env.name} {r.get('logs', '')}")
        time.sleep(3)
    die(f"The {r['label']} is not {r['ok']} after {int(deadline - time.time() + r.get('timeout', 240))}s (last status: {status or 'no answer'}). Look at: platform/bin/env logs --name {env.name} {r.get('logs', '')}")


def fill(line: str, env: Env, m: dict | None = None) -> str:
    gw = env.gateway_url()
    line = line.replace("{gw}", gw).replace("{name}", env.name)
    if m:
        for s in m.get("env", {}).get("seams", []):
            line = line.replace("{seam:" + s["key"] + "}", env.setting(s["stateKey"], s.get("default", "")))
    return line


def summary(env: Env):
    gw = env.gateway_url()
    public = env.setting("GATEWAY_PUBLIC_URL", gw)
    modes = "  ".join(f"{s['stateKey']}={env.setting(s['stateKey'], s.get('default', ''))}" for s in BASE.get("env", {}).get("seams", [])
                      if env.setting(s["stateKey"], s.get("default", "")))
    say(f"\n{GREEN}{BOLD}Environment {env.name} is ready.{RESET}\n")
    for line in E.get("summary", [])[:2]:
        say(fill(line, env, BASE))
    say(f"  Public URL     {public if public != gw else f'none (run: platform/bin/env expose --name {env.name})'}")
    say(f"  Modes          {modes}")
    if E.get("debugCompose"):
        say(f"  Debug ports    {'on (' + Path(E['debugCompose']).name + ')' if env.setting('DEBUG', '0') == '1' else 'off'}")
    say(f"  Secrets        {env.secrets_mode()}" + (f"  (test data key: platform/bin/env key --name {env.name})" if env.secrets_mode() == "random"
                                                   else "  (dev values of the base env file; env expose refuses this environment)"))
    say()
    for line in E.get("summary", [])[2:-1]:
        say(fill(line, env, BASE))
    say()
    for m in ADDONS:
        if env.setting(m["env"]["stateKey"], "off") == "on":
            for line in m["env"].get("summary", []):
                say(fill(line, env, m))
    if E.get("summary"):
        say(fill(E["summary"][-1], env, BASE))
    say(f"  Stop           platform/bin/env down --name {env.name}")


# --- the other commands ---------------------------------------------------------------------------

def cmd_down(env: Env, opts: dict):
    env.stop_tunnel()
    info(f"Stop environment {env.name}{' and delete its data' if opts.get('--volumes') else ''}")
    env.compose("down", *(["--volumes"] if opts.get("--volumes") else []), "--remove-orphans")


def cmd_status(env: Env, opts: dict):
    if not env.state.is_file():
        warn(f"Environment {env.name} has no state file. It was not started with platform/bin/env up.")
    info(f"Containers of {env.name}")
    env.compose("ps", "-a", "--format", "table {{.Service}}\t{{.State}}\t{{.Status}}", check=False)
    if DRY:
        return
    gw = env.gateway_url()
    info(f"Gateway checks ({gw})")
    code, _ = http(gw + E.get("health", "/"), timeout=5)
    say(f"    GET {E.get('health', '/'):<33}{code or '000'}")
    r = E.get("ready")
    if r:
        _, body = http(gw + r["path"], {r["keyHeader"]: env.test_data_key()})
        try:
            status = json.loads(body).get(r["field"], "")
        except ValueError:
            status = ""
        say(f"    {r['label']:<36}{status or 'no answer'}")
    info("Mode")
    say("    " + " ".join(f"{s['stateKey']}={env.setting(s['stateKey'], s.get('default', ''))}" for _, s in seams()))
    say(f"    secrets: {env.secrets_mode()}")
    if env.tunnel_alive() and env.public_url_file.is_file():
        say(f"    public URL: {env.public_url_file.read_text().strip()}")


def cmd_logs(env: Env, opts: dict, pos: list[str]):
    tail = opts.get("--tail", "200")
    if not str(tail).isdigit():
        die("--tail must be a number.")
    env.compose("logs", "--tail", str(tail), *([] if opts.get("--no-follow") else ["--follow"]), *pos, check=False)


def cmd_pack(env: Env, opts: dict, pos: list[str]):
    pk = E.get("packs")
    if not pk:
        die("The base demo has no data packs.")
    if not pos:
        die("Give a template, for example: platform/bin/env pack ev-owner --customers 2")
    t = pos[0]
    if not re.fullmatch(r"[a-z0-9-]+", t):
        die(f"The template name '{t}' is not valid.")
    body = {"template": t}
    for flag, key in (("--customers", "customers"), ("--vehicles", "vehiclesPerCustomer"), ("--trips", "tripsPerVehicle"), ("--ttl", "ttlMinutes")):
        if flag in opts:
            if not str(opts[flag]).isdigit():
                die(f"The value of {key} must be a number.")
            body[key] = int(opts[flag])
    body["label"] = (opts.get("--label") or f"env-cli {os.environ.get('USER', 'user')}").replace('"', "").replace("\\", "")
    gw = env.gateway_url()
    print(f"{BOLD}==>{RESET} Make a data pack (template {t}) in {env.name}", file=sys.stderr)
    url = f"{gw}{pk['path']}?wait=true"
    if DRY:
        say(f"{DIM}+{RESET} POST {url} {json.dumps(body)}")
        return
    code, text = http(url, {"Content-Type": "application/json", pk["keyHeader"]: env.test_data_key()}, json.dumps(body).encode(), timeout=90)
    try:
        say(json.dumps(json.loads(text), indent=4))
    except ValueError:
        say(text)
    if code in (200, 201):
        return
    if code in (202, 504):
        die(f"The pack is not READY yet (HTTP {code}). Ask again: curl -H '{pk['keyHeader']}: ...' {gw}{pk['path']}/<packId>")
    die(f"The data pack service answered HTTP {code or '000'}.")


def cmd_expose(env: Env, opts: dict):
    port = env.setting("GATEWAY_PORT", str(E.get("defaultPort", 8000)))
    if opts.get("--stop"):
        env.stop_tunnel()
        return
    if env.secrets_mode() != "random" and not opts.get("--allow-dev-secrets"):
        die(f"Environment {env.name} uses the dev secrets of the base env file. Anybody who reads the repository knows them, so a public URL is not safe.\n"
            f"  Make random secrets first:  platform/bin/env up --name {env.name} --random-secrets\n"
            f"  Or accept the risk:         platform/bin/env expose --name {env.name} --allow-dev-secrets")
    if env.tunnel_alive() and env.public_url_file.is_file():
        url = env.public_url_file.read_text().strip()
        info(f"The tunnel of {env.name} is already open")
    else:
        if not shutil.which("cloudflared"):
            if DRY:
                warn("cloudflared is not installed. The real run stops here.")
            else:
                die("cloudflared is not installed. It makes the public HTTPS URL (a Cloudflare quick tunnel, no account).\n  macOS:  brew install cloudflared\n"
                    "  Linux:  https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/\nThen run: platform/bin/env expose")
        if not DRY and not env.gateway_running():
            die(f"Environment {env.name} is not running. Start it first: platform/bin/env up --name {env.name}")
        info(f"Open a cloudflared quick tunnel to http://localhost:{port}")
        argv = ["cloudflared", "tunnel", "--no-autoupdate", "--url", f"http://localhost:{port}"]
        if DRY:
            run(argv)
            say(f"{DIM}(dry run: the URL would go to {env.public_url_file}){RESET}")
            return
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        log = open(env.tunnel_log, "w")
        p = subprocess.Popen(argv, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        env.tunnel_pid.write_text(f"{p.pid}\n")
        url = ""
        for _ in range(60):
            m = re.search(r"https://[a-z0-9-]+\.trycloudflare\.com", env.tunnel_log.read_text(errors="replace"))
            if m:
                url = m.group(0)
                break
            if p.poll() is not None:
                break
            time.sleep(1)
        if not url:
            env.stop_tunnel()
            die(f"cloudflared gave no URL. Look at {env.tunnel_log}")
        env.public_url_file.write_text(url + "\n")
    if opts.get("--apply"):
        svcs = E.get("publicUrlServices", [])
        info(f"Set GATEWAY_PUBLIC_URL={url} in {' and '.join(svcs)}")
        if not DRY:
            p = env.props()
            p["GATEWAY_PUBLIC_URL"] = url
            write_state(env, p, "Written by platform/bin/env. Do not commit. Holds the secrets and the virtual service URLs.")
        if svcs:
            env.compose("up", "-d", "--no-deps", "--wait", *svcs)
    say(f"\nPublic URL of {env.name}:  {url}")
    for label, path in E.get("publicLinks", []):
        say(f"  {label:<15} {url}{path}")
    say(f"  Saved in        {env.public_url_file}")
    say(f"The tunnel runs in the background (PID {env.tunnel_pid.read_text().strip() if env.tunnel_pid.is_file() else '?'}). Close it: platform/bin/env expose --stop --name {env.name}")


def cmd_key(env: Env):
    if not env.state.is_file():
        die(f"Environment {env.name} has no state file. Start it first: platform/bin/env up --name {env.name}")
    k = E.get("testDataKey", "TEST_DATA_KEY")
    say(env.props().get(k) or read_props(BASE_ENV_FILE).get(k) or next((s["dev"] for s in E["secrets"] if s["key"] == k), ""))


def cmd_list():
    files = sorted(STATE_DIR.glob("*.env")) if STATE_DIR.is_dir() else []
    if not files:
        say("No environments.")
        return
    for f in files:
        p = read_props(f)
        rest = " ".join(f"{s['key']} {p.get(s['stateKey'], '')}" for s in BASE.get("env", {}).get("seams", []) if p.get(s["stateKey"]))
        on = " ".join(m["id"] for m in ADDONS if p.get(m["env"]["stateKey"]) == "on")
        say(f"{f.stem:<24} port {p.get('GATEWAY_PORT', ''):<6} secrets {p.get('SECRETS', 'dev'):<7} {rest}{('  + ' + on) if on else ''}")


def cmd_isolate(args: list[str]):
    parts = E.get("parts", {})
    part = args[0] if args else ""
    if not part or part.startswith("-"):
        die(f"Give a part: platform/bin/env isolate {'|'.join(parts)}")
    if part not in parts:
        die(f"The part '{part}' is not known. Parts: {', '.join(parts)}.")
    opts, _ = parse(args[1:], ["--name", "--port"])
    env = Env(opts.get("--name") or f"iso-{part}")
    P = parts[part]
    port = opts.get("--port") or env.setting("ISOLATE_PORT", str(P.get("port", 18090)))
    if not (str(port).isdigit() and 1 <= int(port) <= 65535):
        die("--port must be a number from 1 to 65535.")
    need("docker", "Install Docker Desktop or Docker Engine with the Compose plugin.")
    if port_in_use(int(port)) and env.props().get("ISOLATE_PORT") != str(port):
        die(f"Port {port} is in use on this host. Use another port: platform/bin/env isolate {part} --port <N>")
    base = read_props(BASE_ENV_FILE)
    values = {"SECRETS": "dev", **{s["key"]: base.get(s["key"]) or s["dev"] for s in E["secrets"]},
              "ENV_NAME": env.name, "ISOLATE": part, "ISOLATE_PORT": str(port), "GATEWAY_PORT": str(port)}
    info(f"Isolate {part} in environment {env.name}: port {port}")
    if DRY:
        say(f"{DIM}(dry run: the state file {env.state} is not written){RESET}")
    else:
        for k in P.get("secrets", []):
            v = secret_get(k)
            safe_value(k, v)
            values[E.get("partRename", {}).get(k, k)] = v
        write_state(env, values, "Written by platform/bin/env isolate. Do not commit. Holds the virtual service URLs.")
    info(f"Build {' '.join(P['build'])}")
    try:
        env.compose("build", *P["build"], overrides=values)
    except subprocess.CalledProcessError:
        die("The build failed.")
    info(f"Start {' '.join(P['services'])} (no other containers: the neighbors are virtual services)")
    try:
        env.compose("up", "-d", "--no-deps", "--remove-orphans", "--wait", "--wait-timeout", str(WAIT_TIMEOUT), *P["services"], overrides=values)
    except subprocess.CalledProcessError:
        env.compose("ps", "-a", check=False)
        die(f"Some containers are not healthy. Look at the logs: platform/bin/env logs --name {env.name} <service>")
    if DRY:
        return
    vs = " ".join(k.replace("_VS_URL", "").lower().replace("_", "-") for k in P.get("secrets", []))
    say(f"\n{GREEN}{BOLD}{part} runs alone in {env.name}.{RESET} Containers: {' '.join(P['services'])}")
    say(f"  Virtual services   {vs}")
    for line in P.get("summary", []):
        say(line.replace("{port}", str(port)))
    if E.get("partData"):
        say(E["partData"])
    say(f"  Stop               platform/bin/env down --name {env.name}")


# --- virtual services -----------------------------------------------------------------------------

def virtual_services() -> dict[str, tuple[dict, dict]]:
    """key -> (manifest, virtual service) for every virtual service of every manifest."""
    return {v["key"]: (m, v) for m in MANIFESTS for v in m.get("virtualServices", [])}


def sv_client() -> bzm_sv.SV:
    try:
        return bzm_sv.SV(bzm_sv.load_key(SECRETS_DIR), os.environ.get("BZM_WORKSPACE") or LOCAL.get("BZM_WORKSPACE", ""), log=say)
    except bzm_sv.SVError as e:
        die(str(e))


def vs_status(keys: list[str]) -> dict[str, dict]:
    """key -> {"status", "transactions"} (or {"status": "UNKNOWN", "error"}), read in parallel."""
    sv, vss = sv_client(), virtual_services()

    def one(k):
        try:
            return k, sv.status(int(vss[k][1]["id"]))
        except bzm_sv.SVError as e:
            return k, {"status": "UNKNOWN", "error": str(e)}
    with ThreadPoolExecutor(12) as ex:
        return dict(ex.map(one, keys))


def vs_gate_check(keys: list[str]) -> None:
    """The gate of "env run": every virtual service that the command relies on must be RUNNING."""
    if not keys:
        return
    vss = virtual_services()
    names = ", ".join(vss[k][1]["name"] for k in keys)
    if DRY:
        say(f"[dry-run] gate: {names} must be RUNNING")
        return
    st = vs_status(keys)
    bad = [k for k in keys if st[k]["status"] != "RUNNING"]
    if bad:
        die("Gate: this command relies on virtual services that are not RUNNING: "
            + ", ".join(f"{vss[k][1]['name']} ({st[k]['status']})" for k in bad)
            + ". Start them first: " + "; ".join(f"platform/bin/env vs start {k}" for k in bad))
    say(f"Gate: {names} RUNNING.")


def cmd_vs(args: list[str]):
    opts, pos = parse(args, ["--json"])
    op, keys = (pos[0] if pos else "list"), pos[1:]
    vss = virtual_services()
    for k in keys:
        if k not in vss:
            die(f"Unknown virtual service '{k}'. Run: platform/bin/env vs list")
    if op == "list":
        for k, (m, v) in vss.items():
            say(f"{k:<18} {m['id']:<10} {v['name']:<30} {v['id']}  {v.get('for', '')}")
        return
    if op == "status":
        out = vs_status(keys or list(vss))
        if opts.get("--json"):
            print(json.dumps(out))
        else:
            for k, r in out.items():
                say(f"{k:<18} {r['status']:<14} {r.get('error', '')}")
        return
    if op in ("start", "stop", "reset"):
        if len(keys) != 1:
            die(f"Name one virtual service: platform/bin/env vs {op} <key>")
        m, v = vss[keys[0]]
        if DRY:
            say(f"[dry-run] {op} {v['name']} ({v['id']})")
            return
        try:
            ok = sv_client().run(op, int(v["id"]), v["name"])
        except bzm_sv.SVError as e:
            die(str(e))
        if not ok:
            raise SystemExit(1)
        return
    die(f"Unknown vs command '{op}'. Use list, status, start, stop or reset.")


# --- run: the tests, resets and commands of the manifests -----------------------------------------

def commands(m: dict) -> dict[str, dict]:
    """The commands of a demo that "env run" knows: its "tests", "resets" and "commands", by key."""
    return {c["key"]: c for part in ("tests", "resets", "commands") for c in m.get(part, [])}


def demo_on(m: dict, env: Env) -> bool:
    return bool(m.get("base")) or env.props().get(m.get("env", {}).get("stateKey", "")) == "on"


PLACEHOLDER = re.compile(r"\{(gateway|gatewayPort|publicUrl|env|testDataKey|python|secretsDir|vs|secret|local|file|json|partPort|param)(\?)?(?::([\w.#-]+))?\}")


class _Missing(Exception):
    pass


def fill_cmd(text: str, env: Env | None, params: dict) -> str:
    """The placeholders of a manifest command:
      {gateway}, {gatewayPort}, {env}, {testDataKey}   the gateway URL, its port, the name and the test data key of the
                                                       environment (--name)
      {publicUrl}                                      the public URL of the environment, while its tunnel is open
                                                       (env expose)
      {python}, {secretsDir}                           this Python; the folder of the key files (SECRETS_DIR)
      {vs:<key>}                                       the endpoint of a virtual service (its urlSecret in the secrets file)
      {secret:<KEY>}                                   a key of the secrets file
      {local:<KEY>}                                    a key of the process environment or control.local.properties
      {file:<name>}, {json:<name>#<field>}             a key file in SECRETS_DIR (text), or one field of a JSON key file
      {partPort:<part>}                                the port of a part that runs alone (env isolate <part>)
      {param:<key>}                                    the value of the option --<key>
    With "?" (for example {gateway?} or {vs?:patient-api}), a value that is not there makes the whole argument or
    variable empty, and the command itself decides whether it needs it."""
    vss = virtual_services()

    def value(name: str, key: str | None) -> str:
        if name == "param":
            if key not in params:
                die(f"The option --{key} is missing.")
            return params[key]
        if name == "python":
            return sys.executable
        if name == "secretsDir":
            return str(SECRETS_DIR)
        if name in ("gateway", "gatewayPort", "env", "testDataKey", "publicUrl"):
            if not env:
                raise _Missing("This needs an environment: add --name NAME.")
            if name == "publicUrl":
                if not (env.tunnel_alive() and env.public_url_file.is_file()):
                    raise _Missing(f"The public URL of {env.name} is not open. Open it: platform/bin/env expose --name {env.name}")
                return env.public_url_file.read_text().strip().rstrip("/")
            return {"gateway": env.gateway_url, "env": lambda: env.name, "testDataKey": env.test_data_key,
                    "gatewayPort": lambda: env.setting("GATEWAY_PORT", str(E.get("defaultPort", 8000)))}[name]()
        if name in ("vs", "secret"):
            secret = vss.get(key, ({}, {}))[1].get("urlSecret") if name == "vs" else key
            if not secret:
                die(f"The virtual service {key} has no urlSecret in its manifest.")
            v = read_props(SECRETS_FILE).get(secret, "")
            if not v:
                raise _Missing(f"{secret} is not in {SECRETS_FILE.name}.")
            return v.rstrip("/")
        if name in ("file", "json"):
            fname, _, field = key.partition("#")
            try:
                v = (SECRETS_DIR / fname).read_text().strip()
                v = str(json.loads(v).get(field, "")) if name == "json" else v
            except (OSError, ValueError, AttributeError):
                v = ""
            if not v:
                raise _Missing(f"{fname} is not in {SECRETS_DIR} (SECRETS_DIR).")
            return v
        if name == "partPort":
            if key not in E.get("parts", {}):
                die(f"Unknown part '{key}'.")
            return Env(f"iso-{key}").setting("ISOLATE_PORT", str(E["parts"][key].get("port", 18090)))
        v = os.environ.get(key) or LOCAL.get(key, "")  # local
        if not v:
            raise _Missing(f"Set {key} in control.local.properties of demo-control.")
        return str(Path(v).expanduser())

    out, pos = [], 0
    for mt in PLACEHOLDER.finditer(text):
        try:
            out += [text[pos:mt.start()], value(mt.group(1), mt.group(3))]
        except _Missing as e:
            if mt.group(2):
                return ""
            die(str(e))
        pos = mt.end()
    return "".join(out) + text[pos:]


def option_values(p: dict) -> list[str]:
    """The values of a param of a manifest command. An option is a value, or an object {"value", "label", ...}."""
    return [str(o["value"]) if isinstance(o, dict) else str(o) for o in p.get("options", [])]


def cmd_run(args: list[str]):
    if len(args) < 2 or args[0].startswith("--"):
        die("Use: platform/bin/env run <demo> <command> [--name NAME] [--<param> VALUE]. "
            "Run: platform/bin/env run <demo> to list the commands.")
    m = next((x for x in MANIFESTS if x["id"] == args[0]), None)
    if not m:
        die(f"Unknown demo '{args[0]}'. Demos: {' '.join(x['id'] for x in MANIFESTS)}")
    cmds = commands(m)
    t = cmds.get(args[1])
    if not t:
        die(f"{m['name']} has no command '{args[1]}'. Commands: {' '.join(cmds)}")
    prm = {p["key"]: p for p in t.get("params", [])}
    opts, _ = parse(args[2:], ["--name"] + [f"--{k}" for k in prm])
    params = {}
    for k, p in prm.items():
        v = str(opts.get(f"--{k}", p.get("default", "")))
        if p.get("options") and v not in option_values(p):
            die(f"--{k} must be one of: {' '.join(option_values(p))}")
        if not v:
            die(f"--{k} is missing.")
        params[k] = v
    needs = t.get("needs", "")
    blob = json.dumps({k: t.get(k) for k in ("run", "envVars", "cwd")})
    env = env_of(opts) if needs == "env" or "--name" in opts or re.search(r"\{(gateway|gatewayPort|env|testDataKey)\}", blob) else None
    if env and not env.state.is_file():
        die(f"Environment {env.name} has no state file. Start it first: platform/bin/env up --name {env.name}")
    if needs == "env" and not demo_on(m, env):
        die(f"{m['name']} is not on in {env.name}: platform/bin/env up --name {env.name} {m['env']['flag']} on")
    unknown = [k for k in vs_gate.static_vs(MANIFESTS, t) if k not in virtual_services()]
    if unknown:
        die(f"The manifest names unknown virtual services: {' '.join(unknown)}")
    vs_gate_check(list(dict.fromkeys(vs_gate.static_vs(MANIFESTS, t) + vs_gate.option_vs(t, params)
                                     + (vs_gate.env_vs(m, env.props()) if env and needs == "env" else []))))
    argv = [fill_cmd(a, env, params) for a in t["run"]]
    extra = {k: fill_cmd(v, env, params) for k, v in (t.get("envVars") or {}).items()}
    extra = {k: v for k, v in extra.items() if v}  # an optional value that is not there: the variable is not set
    cwd = Path(fill_cmd(t.get("cwd", "."), env, params))
    cwd = cwd if cwd.is_absolute() else mpath(m, str(cwd))
    # The command line as written in the manifest: the filled values can hold a key or an endpoint.
    shown = [re.sub(r"\{param:([\w-]+)\}", lambda x: params.get(x.group(1), x.group(0)), a).replace("{python}", "python3") for a in t["run"]]
    say(f"$ {' '.join(shown)}" + (f"   (in {m['id']}/{t['cwd']})" if t.get("cwd") and not t["cwd"].startswith(("{", "..")) else ""))
    if DRY:
        return
    if not cwd.is_dir():
        die(f"The folder {cwd} does not exist.")
    try:
        code = subprocess.run(argv, cwd=str(cwd), env={**os.environ, "PYTHONUNBUFFERED": "1", "DEMO_CONTROL_DIR": str(ROOT), "SECRETS_DIR": str(SECRETS_DIR), **extra},
                              timeout=int(t.get("timeout", 3600))).returncode
    except subprocess.TimeoutExpired:
        die("Timeout. The command was stopped.")
    except FileNotFoundError as e:
        die(f"Cannot run {argv[0]}: {e.strerror}.")
    if code:
        raise SystemExit(code)


def cmd_run_list(demo: str):
    m = next((x for x in MANIFESTS if x["id"] == demo), None)
    if not m:
        die(f"Unknown demo '{demo}'.")
    for k, t in commands(m).items():
        opts = " ".join(f"--{p['key']} {'|'.join(option_values(p)) or 'VALUE'}" for p in t.get("params", []))
        say(f"{k:<20} {t.get('title', '')}" + (f"   [{opts}]" if opts else "") + (f"   needs {t['needs']}" if t.get("needs") else ""))


def seam_values(s: dict) -> list[str]:
    """The values of a seam: "values", else the "v" of each of its "opts" (the cards of the admin page)."""
    return s.get("values") or [o["v"] for o in s.get("opts", [])]


def usage():
    up = []
    for m in MANIFESTS:
        e = m.get("env", {})
        bits = ([f"[{e['flag']} on|off]"] if not m.get("base") and e.get("flag") else []) + \
               [f"[{s['flag']} {'a,b' if 'list' in s else '|'.join(seam_values(s))}]" for s in e.get("seams", []) if s.get("flag")]
        if bits:
            up.append(f"          {m['name']}: " + " ".join(bits))
    parts = "|".join(E.get("parts", {}))
    say(f"""Usage: platform/bin/env <command> [options]

Commands:
  up      [--name NAME] [--port N] [--debug|--no-debug] [--dev-secrets|--random-secrets] [--force]
{chr(10).join(up)}
          Build and start the environment, wait until all containers are healthy and the ready check passes,
          then print a summary. The options of each demo come from its demo.json. The first "up" of a name makes
          random secrets ({', '.join(s['key'] for s in E['secrets'])}); --dev-secrets uses the values of the base env file.
  down    [--name NAME] [--volumes]       Stop the environment. --volumes also deletes its data.
  reset   [--name NAME] [up options]      down --volumes, then up.
  status  [--name NAME]                   Containers, health, checks and modes.
  logs    [--name NAME] [--no-follow] [--tail N] [service]
  pack    <template> [--name NAME] [--customers N] [--vehicles N] [--trips N] [--ttl MIN] [--label TEXT]
  key     [--name NAME]                   Print the test data key of the environment (the only command that prints a secret).
  expose  [--name NAME] [--apply] [--stop] [--allow-dev-secrets]
          Open a public HTTPS URL to the gateway (cloudflared quick tunnel).
  isolate <{parts}> [--name NAME] [--port N]
          Start one part alone. Each HTTP API that it calls is a BlazeMeter virtual service. Default name: iso-<part>.
  list                                    The environments that have a state file.
  run     <demo> [<command> [--name NAME] [--<param> VALUE]]
          Run a test, reset or command of a demo manifest, the same way as Demo Control. Without a command:
          list the commands of the demo.
  vs      list | status [KEY...] [--json] | start KEY | stop KEY | reset KEY
          The BlazeMeter virtual services of every demo manifest (BZM_WORKSPACE and api-key.json).
          reset: back to the baseline records; only a RUNNING virtual service can be reset.
  demos                                   The demos that the manifests describe.
  help

Global options:
  --dry-run    Print the docker and cloudflared commands. Do not run them.

Names: --name, else $ENV_NAME, else "{E.get('defaultName', 'demo')}". The name is the Compose project name.
An option that you leave out keeps the value of the last "up" of the same environment.""")


def main(argv: list[str]) -> int:
    cmd, args = (argv[0], argv[1:]) if argv else ("help", [])
    try:
        if cmd == "up":
            opts, _ = parse(args, up_flags())
            cmd_up(env_of(opts), opts)
        elif cmd == "reset":
            opts, _ = parse(args, up_flags())
            env = env_of(opts)
            cmd_down(env, {"--volumes": True})
            cmd_up(env, opts)
        elif cmd == "down":
            opts, _ = parse(args, ["--name", "--volumes"])
            cmd_down(env_of(opts), opts)
        elif cmd == "status":
            opts, _ = parse(args, ["--name"])
            cmd_status(env_of(opts), opts)
        elif cmd == "logs":
            opts, pos = parse(args, ["--name", "--no-follow", "--tail"])
            cmd_logs(env_of(opts), opts, pos)
        elif cmd == "pack":
            opts, pos = parse(args, ["--name", "--customers", "--vehicles", "--trips", "--ttl", "--label"])
            cmd_pack(env_of(opts), opts, pos)
        elif cmd == "expose":
            opts, _ = parse(args, ["--name", "--apply", "--stop", "--allow-dev-secrets"])
            cmd_expose(env_of(opts), opts)
        elif cmd == "key":
            opts, _ = parse(args, ["--name"])
            cmd_key(env_of(opts))
        elif cmd == "list":
            parse(args, [])
            cmd_list()
        elif cmd == "isolate":
            cmd_isolate(args)
        elif cmd == "vs":
            cmd_vs(args)
        elif cmd == "run":
            cmd_run_list(args[0]) if len(args) == 1 else cmd_run(args)
        elif cmd == "demos":
            for m in MANIFESTS:
                say(f"{m['id']:<12} {'base' if m.get('base') else (m.get('env', {}).get('flag') or '-'):<14} {m['name']} · {m['_dir']}")
        elif cmd in ("help", "-h", "--help"):
            usage()
        else:
            usage()
            die(f"Unknown command '{cmd}'.")
    except Die as e:
        print(f"{RED}error:{RESET} {e}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

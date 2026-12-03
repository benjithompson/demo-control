"""Demo manifests for Demo Control.

A demo describes itself in one file, demo.json, in its own folder. Control finds the manifests in the folders that
DEMO_DIRS lists in control.local.properties (separated by ":"; a folder is one demo or a folder of demos). From a
manifest, Control makes the generic parts:

- its environments (the "environment" section: each environment belongs to one demo and runs only its stack),
  with the value of each seam and the health of its API,
- its virtual services (status, start, stop),
- the generic actions: env.create, env.pack, demo.modes, demo.test, demo.reset, demo.run,
- the catalog that the page reads to draw the generic panels.

The standard sections (blazemeter, perfecto, apiMonitoring, pipelines) become tests of the demo when it loads
(bin/demo_contract.py: expand), so every demo has the same settings. AGENTS.md of this repository is the contract.

The parts that are special to a demo stay in the demo folder: control/server.py (a plug-in with the optional
functions secrets(), state(envs) and action(name, p) for the actions that start with control.prefix) and the page
scripts in control.scripts. The server serves only those scripts, at /demos/<id>/<file>.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
from pathlib import Path

import demo_contract  # bin/demo_contract.py: the server puts bin on sys.path
import vs_gate

S = None                      # the server module
MANIFESTS: dict[str, dict] = {}
PLUGINS: dict[str, object] = {}
ID_RE = re.compile(r"^[a-z][a-z0-9-]{1,30}$")


def bind(server_module) -> None:
    global S
    S = server_module
    load()


def _dirs() -> list[Path]:
    """DEMO_DIRS (environment variable, else control.local.properties): folders separated by ":". A folder is one
    demo (it has demo.json) or a folder of demos (its sub-folders have demo.json)."""
    extra = os.environ.get("DEMO_DIRS") or S.read_props(S.ROOT / "control.local.properties").get("DEMO_DIRS", "")
    out = []
    for x in [Path(x).expanduser() for x in extra.split(":") if x.strip()]:
        out += [x] if (x / "demo.json").is_file() else sorted(p.parent for p in x.glob("*/demo.json"))
    return out


def load() -> None:
    MANIFESTS.clear()
    PLUGINS.clear()
    for d in _dirs():
        try:
            m = json.loads((d / "demo.json").read_text())
        except (OSError, ValueError) as e:
            print(f"Demo manifest {d}/demo.json: not read ({e}).")
            continue
        if not ID_RE.match(str(m.get("id", ""))) or m["id"] in MANIFESTS:
            print(f"Demo manifest {d}/demo.json: bad or reserved id.")
            continue
        m["_dir"] = d
        MANIFESTS[m["id"]] = demo_contract.expand(m)
        srv = (m.get("control") or {}).get("server")
        if srv and (d / srv).is_file():
            spec = importlib.util.spec_from_file_location(f"demo_plugin_{m['id'].replace('-', '_')}", d / srv)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            if hasattr(mod, "bind"):
                mod.bind(S, m)
            PLUGINS[m["id"]] = mod
    order = sorted(MANIFESTS.values(), key=lambda m: (m.get("order", 99), m["id"]))
    MANIFESTS.clear()
    MANIFESTS.update({m["id"]: m for m in order})


# --- what the server module needs from the manifests ----------------------------------------------

def services() -> list[str]:
    return [s for m in MANIFESTS.values() for s in m.get("env", {}).get("services", [])]


def _hook(name: str, *a):
    """The results of one plug-in hook, for every plug-in that has it, in the order of the manifests."""
    return [getattr(PLUGINS[i], name)(*a) for i in MANIFESTS if i in PLUGINS and hasattr(PLUGINS[i], name)]


def state_dir(m: dict) -> Path | None:
    """The folder of the state files of the environments of demo m, or None when it has no environments."""
    e = m.get("environment")
    return (m["_dir"] / e.get("stateDir", ".state")).resolve() if e else None


def env_files() -> list[tuple[dict, Path]]:
    """(demo, state file) for every environment of every demo, in the order of the manifests."""
    out = []
    for m in MANIFESTS.values():
        d = state_dir(m)
        if d and d.is_dir():
            out += [(m, f) for f in sorted(d.glob("*.env"))]
    return out


def env_file(name: str) -> tuple[dict, Path] | None:
    """(demo, state file) of the environment with this name, or None."""
    return next(((m, f) for m, f in env_files() if f.stem == name), None)


def env_demo(name: str) -> str:
    """The id of the demo that an environment belongs to, or ""."""
    x = env_file(name)
    return x[0]["id"] if x else ""


def health_of(m: dict) -> str:
    """The path that tells whether the stack of demo m answers."""
    return (m.get("environment") or {}).get("health") or m.get("env", {}).get("health") or "/"


def secrets_file(m: dict) -> Path:
    """The secrets file of demo m (its virtual service URLs). Same rule as bin/env.py: <ID>_SECRETS_FILE wins."""
    over = os.environ.get(re.sub(r"[^A-Z0-9]", "_", m["id"].upper()) + "_SECRETS_FILE")
    e = m.get("environment")
    if over:
        return Path(over)
    return (m["_dir"] / e.get("secretsFile", "secrets.properties")).resolve() if e else S.SECRETS_DIR / "secrets.properties"


def env_fields(m: dict, props: dict) -> dict:
    """The extra fields of an environment that the plug-in of its demo adds (hook env_fields)."""
    p = PLUGINS.get(m["id"])
    return p.env_fields(props) if p and hasattr(p, "env_fields") else {}


def parts() -> dict:
    out = {}
    for d in _hook("parts"):
        out.update(d)
    return out


def apimon_tests() -> list[tuple[str, str, str]]:
    """(bucket, test id, token file) of every API Monitoring test of every manifest."""
    return [(b["key"], str(t["id"]), (m.get("apiMonitoring") or {}).get("token", "api-testing-token.txt"))
            for m in MANIFESTS.values() for b in (m.get("apiMonitoring") or {}).get("buckets", []) for t in b.get("tests", [])]


def apimon_ready(m: dict) -> bool:
    """Has this machine the key files that the API Monitoring run of demo m needs?"""
    a = m.get("apiMonitoring") or {}
    return bool(a) and bool(S.read_text(a.get("trigger", f"{m['id']}-apimon-trigger-url.txt")) and S.read_text(a.get("token", "api-testing-token.txt")))


def state_keys() -> set[str]:
    keys = set()
    for m in MANIFESTS.values():
        e = m.get("env", {})
        keys.update(e.get("stateKeys", []))
        keys.add(e.get("stateKey", ""))
        keys.update(s.get("stateKey", "") for s in e.get("seams", []))
    return {k for k in keys if k}


def virtual_services() -> list[tuple]:
    """In the tuple layout of server.VIRTUAL_SERVICES: key, name, id, node, group, stands in for."""
    return [(v["key"], v["name"], int(v["id"]), v.get("node", ""), v.get("group", ""), v.get("for", ""))
            for m in MANIFESTS.values() for v in m.get("virtualServices", [])]


def vs_demo(key: str) -> str:
    """The id of the demo that has the virtual service with this key."""
    return next((m["id"] for m in MANIFESTS.values() for v in m.get("virtualServices", []) if v["key"] == key), "")


def secrets() -> list[str]:
    out = []
    for p in PLUGINS.values():
        if hasattr(p, "secrets"):
            out += p.secrets()
    return out


def env_state(m: dict, props: dict) -> dict:
    """The state of the demo in one of its environments, keyed by its id (the page reads e.demos[id])."""
    return {m["id"]: {"on": True, "seams": vs_gate.seam_values(m, props), "health": 0,
                      "vs": vs_gate.env_vs(m, props)}}  # the virtual services that its seams use here


def env_probe(e: dict) -> None:
    m = MANIFESTS.get(e.get("demo", ""))
    if not m:
        return
    d = e["demos"][m["id"]]
    h = m.get("env", {}).get("health") or (m.get("environment") or {}).get("health")
    if h and e["running"] and e["port"]:
        d["health"] = S.http_code(f"http://127.0.0.1:{e['port']}{h}")


def state(envs: list[dict]) -> dict:
    out = {}
    for i, p in PLUGINS.items():
        if hasattr(p, "state"):
            try:
                out[i] = p.state(envs)
            except Exception as ex:  # a plug-in must never break the state of the others
                out[i] = {"error": str(ex)}
    return out


def vs_url(key: str) -> str:
    """The endpoint of a virtual service, from the secrets file of its demo. Read on the server only."""
    for m in MANIFESTS.values():
        for v in m.get("virtualServices", []):
            if v["key"] == key and v.get("urlSecret"):
                return S.read_props(secrets_file(m)).get(v["urlSecret"], "").rstrip("/")
    return ""


def bzm_test_ids() -> list[int]:
    ids = [int(t["id"]) for m in MANIFESTS.values() for t in (m.get("blazemeter") or {}).get("tests", [])]
    return ids + [i for ts in _hook("bzm_test_ids") for i in ts if i not in ids]


def _bzm(m: dict) -> dict | None:
    b = m.get("blazemeter")
    if not b:
        return None
    proj = S.bzm_project_url(b.get("project", ""))
    return {"project": proj, "tests": [{**t, "url": f"{proj}/tests/{t['id']}" if proj else ""} for t in b.get("tests", [])]}


def _links(m: dict) -> list[dict]:
    """The links of a demo for its Overview page and the menu: [{label, url, group?, desc?}], only http(s) addresses.
    group: BlazeMeter, Perfecto, Code and pipelines or More."""
    out = []
    for x in m.get("links") or []:
        if isinstance(x, dict) and x.get("label") and re.match(r"^https?://", str(x.get("url", ""))):
            out.append({k: str(x[k]) for k in ("label", "url", "group", "desc") if x.get(k)})
    return out


def catalog() -> list[dict]:
    """The manifests for the page, without the server-side fields (commands, folders, secret key names)."""
    out, ms = [], list(MANIFESTS.values())
    for i, m in MANIFESTS.items():
        e, env = m.get("env", {}), m.get("environment") or {}
        out.append({
            "id": i, "name": m.get("name", i), "short": m.get("short", m.get("name", i)), "tagline": m.get("tagline", ""),
            "repo": m.get("repo", ""),
            "env": {k: e.get(k) for k in ("services", "apiBase", "about", "links")} | {"health": e.get("health") or env.get("health"), "seams": e.get("seams", [])},
            "environment": {"has": bool(env), "defaultName": env.get("defaultName", i), "defaultPort": env.get("defaultPort"),
                            "packs": (env.get("packs") or {}).get("templates", [])} if env else {"has": False, "packs": []},
            "virtualServices": [{k: v.get(k) for k in ("key", "name", "id", "node", "group", "for", "contract")} | {"hasUrl": bool(vs_url(v["key"]))}
                                for v in m.get("virtualServices", [])],
            "tests": [{k: t.get(k) for k in ("key", "title", "type", "needs", "desc", "params", "button", "confirm", "label", "bzmKey", "publicUrl", "std", "workflow")}
                      | {"vs": vs_gate.static_vs(ms, t), "group": demo_contract.group_of(t)} for t in m.get("tests", [])],
            "resets": [{k: r.get(k) for k in ("key", "title", "type", "needs", "desc", "confirm", "label", "bzmKey", "params", "button", "publicUrl")} | {"vs": vs_gate.static_vs(ms, r)} for r in m.get("resets", [])],
            "commands": [{k: c.get(k) for k in ("key", "title", "type", "needs", "params")} | {"vs": vs_gate.static_vs(ms, c)} for c in m.get("commands", [])],
            "accounts": m.get("accounts"), "perfecto": m.get("perfecto"), "blazemeter": _bzm(m), "apiMonitoring": m.get("apiMonitoring"),
            "pipelines": m.get("pipelines") or [], "links": _links(m), "urls": demo_contract.links(m),
            "scripts": [f"/demos/{i}/{Path(s).name}" for s in (m.get("control") or {}).get("scripts", [])],
            "plugin": (PLUGINS[i].catalog() if i in PLUGINS and hasattr(PLUGINS[i], "catalog") else {}),
        })
    return out


def script(demo: str, name: str) -> Path | None:
    """The file of a page script that the manifest lists, or None."""
    m = MANIFESTS.get(demo)
    if not m:
        return None
    for s in (m.get("control") or {}).get("scripts", []):
        if Path(s).name == name:
            f = (m["_dir"] / s).resolve()
            return f if f.is_file() and m["_dir"].resolve() in f.parents else None
    return None


# --- generic actions --------------------------------------------------------------------------------

def demo_on(m: dict, n: str) -> bool:
    """Does the environment n belong to demo m? (Plug-ins use it too.)"""
    d = state_dir(m)
    return bool(d) and (d / f"{n}.env").is_file()


NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,40}$")


def action(name: str, p: dict):
    BadRequest = S.BadRequest
    m = MANIFESTS.get(str(p.get("demo", "")))
    if name == "env.pack":  # bin/env pack <template> --name N: a data pack in an environment of the demo
        if not m:
            raise BadRequest("Unknown demo.")
        n, tpl = S.need_env(p), str(p.get("template", ""))
        if not demo_on(m, n):
            raise BadRequest(f"{n} is not an environment of {m['name']}.")
        if tpl not in ((m.get("environment") or {}).get("packs") or {}).get("templates", []):
            raise BadRequest("Unknown template.")
        return S.start_job(name, f"{m['short']} · Data pack {tpl} in {n}", {"demo": m["id"], "type": "pack", "env": n, "template": tpl}, f"pack:{n}",
                           lambda j: S.run_cmd(j, [S.ENV_CMD, "pack", tpl, "--name", n, "--ttl", "120", "--label", "demo-control"]))
    if name == "env.create":  # bin/env up --demo <id> [--name N]: a new environment of one demo
        if not m or not m.get("environment"):
            raise BadRequest("This demo has no environment section.")
        n = str(p.get("name") or m["environment"].get("defaultName", m["id"]))
        if not NAME_RE.match(n):
            raise BadRequest("Use lower-case letters, digits, '-' and '_' for the name.")
        if env_file(n):
            raise BadRequest(f"An environment named “{n}” exists already.")
        return S.start_job(name, f"Create {n} for {m['name']}", {"demo": m["id"], "type": "env", "env": n}, f"env:{n}",
                           lambda j: S.run_cmd(j, [S.ENV_CMD, "up", "--demo", m["id"], "--name", n], timeout=1800))
    if name.startswith("demo."):
        if not m:
            raise BadRequest("Unknown demo.")
        e, kind = m.get("env", {}), {"demo": m["id"]}
        if name == "demo.modes":
            n = S.need_env(p)
            if not demo_on(m, n):
                raise BadRequest(f"{n} is not an environment of {m['name']}.")
            want = p.get("seams") or {}
            argv, words = [S.ENV_CMD, "up", "--name", n], []
            for s in [x for x in e.get("seams", []) if x.get("opts")]:  # a list seam (no card) keeps its value
                v = str(want.get(s["key"], ""))
                if v not in [o["v"] for o in s["opts"]]:
                    raise BadRequest(f"Unknown value for {s['title']}.")
                argv += [s["flag"], v]
                words.append(f"{s['title']} {next(o['name'] for o in s['opts'] if o['v'] == v).lower()}")
            return S.start_job(name, f"{m['name']} in {n}: " + ", ".join(words), {**kind, "type": "env", "env": n, "seams": True},
                               f"env:{n}", lambda j: S.run_cmd(j, argv, timeout=1500))
        if name in ("demo.test", "demo.reset", "demo.run"):  # env run <demo> <key> [--name N] [--<param> V]
            items = m.get({"demo.test": "tests", "demo.reset": "resets", "demo.run": "commands"}[name], [])
            t = next((x for x in items if x["key"] == p.get("key")), None)
            if not t:
                raise BadRequest("Unknown test or reset.")
            n = None
            if t.get("needs") == "env" or re.search(r"\{(gateway|gatewayPort|publicUrl|env|testDataKey)\}", json.dumps(t)):
                n = S.need_env(p)
            if t.get("needs") == "env" and not demo_on(m, n):
                raise BadRequest(f"{n} is not an environment of {m['name']}.")
            if t.get("bzmKey") and not S.bzm_key():
                raise BadRequest("This needs the BlazeMeter key (api-key.json).")
            params = {}
            for prm in t.get("params", []):
                v = str((p.get("params") or {}).get(prm["key"], ""))
                if v not in [str(o["value"]) if isinstance(o, dict) else str(o) for o in prm["options"]] if prm.get("options") else not v:
                    raise BadRequest(f"Choose a value for {prm['label']}.")
                params[prm["key"]] = v
            argv = [S.ENV_CMD, "run", m["id"], t["key"], *(["--name", n] if n else []), *[a for k, v in params.items() for a in (f"--{k}", v)]]
            def shown(prm: dict, v: str) -> str:  # the label of the chosen option
                o = next((o for o in prm.get("options", []) if isinstance(o, dict) and str(o["value"]) == v), None)
                return str(o.get("label") or v) if o else v
            words = [shown(prm, params[prm["key"]]) for prm in t.get("params", []) if prm["key"] in params]
            label = f"{m['short'] if 'short' in m else m['name']} · " + (t.get("label") or t["title"]).replace("{env}", n or "") \
                + (" · " + ", ".join(words) if words else "") + (f" on {n}" if n and "{env}" not in t["title"] else "")
            lock = t.get("lock") or f"{m['id']}:{t['key']}:{n or ''}"
            if "{testDataKey}" in json.dumps(t):
                S.SCRUB.vals = S.secret_values()  # the test data key of this environment is then scrubbed from the log
            return S.start_job(name, label, {**kind, "type": t.get("type", "test"), "key": t["key"], "params": params, **({"env": n} if n else {})}, lock,
                               lambda j: S.run_cmd(j, argv, timeout=int(t.get("timeout", 600)) + 60))
        raise BadRequest("Unknown action.")
    for i, mm in MANIFESTS.items():
        c = mm.get("control") or {}
        if (c.get("prefix") and name.startswith(c["prefix"]) or name in c.get("actions", [])) and i in PLUGINS and hasattr(PLUGINS[i], "action"):
            job = PLUGINS[i].action(name, p)
            job.kind.setdefault("demo", i)  # a job of a plug-in belongs to its demo
            return job
    raise BadRequest("Unknown action.")


def owns(name: str) -> bool:
    if name.startswith("demo.") or name in ("env.create", "env.pack"):
        return True
    for m in MANIFESTS.values():
        c = m.get("control") or {}
        if (c.get("prefix") and name.startswith(c["prefix"])) or name in c.get("actions", []):
            return True
    return False

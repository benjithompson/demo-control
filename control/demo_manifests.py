"""Demo manifests for Demo Control.

A demo describes itself in one file, demo.json, in its own folder. Control finds the manifests in the folders that
DEMO_DIRS lists in control.local.properties (separated by ":"; a folder is one demo or a folder of demos). From a
manifest, Control makes the generic parts:

- the environment state of the demo (on or off, the value of each seam, the health of its API),
- its virtual services (status, start, stop),
- the generic actions: demo.enable, demo.modes, demo.test, demo.reset,
- the catalog that the page reads to draw the generic panels.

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
        MANIFESTS[m["id"]] = m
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


def base() -> dict | None:
    """The base demo: always part of an environment (DriveLink)."""
    return next((m for m in MANIFESTS.values() if m.get("base")), None)


def base_health() -> str:
    b = base()
    return (b or {}).get("env", {}).get("health") or "/"


def env_fields(props: dict) -> dict:
    out = {}
    for d in _hook("env_fields", props):
        out.update(d)
    return out


def parts() -> dict:
    out = {}
    for d in _hook("parts"):
        out.update(d)
    return out


def apimon_tests() -> list:
    return [t for ts in _hook("apimon_tests") for t in ts]


def catalog_top() -> dict:
    out = {}
    for d in _hook("catalog_top"):
        out.update(d)
    return out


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


def secrets() -> list[str]:
    out = []
    for p in PLUGINS.values():
        if hasattr(p, "secrets"):
            out += p.secrets()
    return out


def env_state(props: dict) -> dict:
    out = {}
    for i, m in MANIFESTS.items():
        e = m.get("env", {})
        seams = {}
        for s in e.get("seams", []):  # defaultFrom: an older state file has no value; it follows another seam
            seams[s["key"]] = props.get(s["stateKey"]) or seams.get(s.get("defaultFrom", ""), "") or s.get("default", "")
        out[i] = {"on": bool(m.get("base")) or props.get(e.get("stateKey", ""), "off") == "on", "seams": seams, "health": 0}
    return out


def env_probe(e: dict) -> None:
    for i, m in MANIFESTS.items():
        d = e["demos"][i]
        h = m.get("env", {}).get("health")
        if h and d["on"] and e["running"] and e["port"]:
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
    for m in MANIFESTS.values():
        for v in m.get("virtualServices", []):
            if v["key"] == key and v.get("urlSecret"):
                return S.read_props(S.SECRETS_DIR / "secrets.properties").get(v["urlSecret"], "").rstrip("/")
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


def catalog() -> list[dict]:
    """The manifests for the page, without the server-side fields (commands, folders, secret key names)."""
    out = []
    for i, m in MANIFESTS.items():
        e = m.get("env", {})
        out.append({
            "id": i, "name": m.get("name", i), "short": m.get("short", m.get("name", i)), "tagline": m.get("tagline", ""), "base": bool(m.get("base")),
            "env": {k: e.get(k) for k in ("flag", "services", "health", "apiBase", "about", "onConfirm", "offConfirm", "links")} | {"seams": e.get("seams", [])},
            "virtualServices": [{k: v.get(k) for k in ("key", "name", "id", "node", "group", "for", "contract")} | {"hasUrl": bool(vs_url(v["key"]))}
                                for v in m.get("virtualServices", [])],
            "tests": [{k: t.get(k) for k in ("key", "title", "type", "needs", "desc", "params", "button")} for t in m.get("tests", [])],
            "resets": [{k: r.get(k) for k in ("key", "title", "type", "needs", "desc", "confirm", "label", "bzmKey", "params", "button")} for r in m.get("resets", [])],
            "dataTitle": m.get("dataTitle"), "accounts": m.get("accounts"), "perfecto": m.get("perfecto"), "blazemeter": _bzm(m),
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

def _fill(text: str, n: str | None, params: dict | None = None) -> str:
    """Placeholders, filled on the server only: {gateway} (the gateway of the environment), {env}, {python},
    {testDataKey} (the test data key of the environment), {vs:<key>} (the endpoint of a virtual service),
    {param:<key>} (a value that the page chose from the options of the manifest)."""
    import sys
    for key, v in (params or {}).items():
        text = text.replace("{param:" + key + "}", v)
    if "{param:" in text:
        raise S.BadRequest("A parameter is missing.")
    if "{testDataKey}" in text:
        if not n:
            raise S.BadRequest("This needs an environment.")
        text = text.replace("{testDataKey}", S.env_key(n))
    text = text.replace("{python}", sys.executable)
    if "{gateway}" in text:
        if not n:
            raise S.BadRequest("This needs an environment.")
        text = text.replace("{gateway}", f"http://localhost:{S.env_port(n)}")
    for key in re.findall(r"\{vs:([\w-]+)\}", text):
        u = vs_url(key)
        if not u:
            raise S.BadRequest(f"The endpoint of virtual service {key} is not in secrets.properties.")
        text = text.replace("{vs:" + key + "}", u)
    return text.replace("{env}", n or "")


def demo_on(m: dict, n: str) -> bool:
    """Is the add-on demo m on in the environment n? (Plug-ins use it too.)"""
    return S.read_props(S.STATE_DIR / f"{n}.env").get(m["env"]["stateKey"]) == "on"


def action(name: str, p: dict):
    BadRequest = S.BadRequest
    m = MANIFESTS.get(str(p.get("demo", "")))
    if name.startswith("demo."):
        if not m:
            raise BadRequest("Unknown demo.")
        e, kind = m.get("env", {}), {"demo": m["id"]}
        if name == "demo.enable":
            n = S.need_env(p)
            want = "on" if p.get("on") else "off"
            label = f"{'Add' if want == 'on' else 'Remove'} {m['name']} {'to' if want == 'on' else 'from'} {n}"
            return S.start_job(name, label, {**kind, "type": "env", "env": n}, f"env:{n}",
                               lambda j: S.run_cmd(j, [S.ENV_CMD, "up", "--name", n, e["flag"], want], timeout=1500))
        if name == "demo.modes":
            n = S.need_env(p)
            if not demo_on(m, n):
                raise BadRequest(f"{m['name']} is not on in {n}. Turn it on on the Test environments page first.")
            want = p.get("seams") or {}
            argv, words = [S.ENV_CMD, "up", "--name", n, e["flag"], "on"], []
            for s in e.get("seams", []):
                v = str(want.get(s["key"], ""))
                if v not in [o["v"] for o in s["opts"]]:
                    raise BadRequest(f"Unknown value for {s['title']}.")
                argv += [s["flag"], v]
                words.append(f"{s['title']} {next(o['name'] for o in s['opts'] if o['v'] == v).lower()}")
            return S.start_job(name, f"{m['name']} in {n}: " + ", ".join(words), {**kind, "type": "env", "env": n, "seams": True},
                               f"env:{n}", lambda j: S.run_cmd(j, argv, timeout=1500))
        if name in ("demo.test", "demo.reset"):
            items = m.get("tests" if name == "demo.test" else "resets", [])
            t = next((x for x in items if x["key"] == p.get("key")), None)
            if not t:
                raise BadRequest("Unknown test or reset.")
            n = None
            if t.get("needs") == "env":
                n = S.need_env(p)
                if not demo_on(m, n):
                    raise BadRequest(f"{m['name']} is not on in {n}.")
            if t.get("bzmKey") and not S.bzm_key():
                raise BadRequest("This needs the BlazeMeter key (api-key.json).")
            params = {}
            for prm in t.get("params", []):
                v = str((p.get("params") or {}).get(prm["key"], ""))
                if v not in prm["options"]:
                    raise BadRequest(f"Choose a value for {prm['label']}.")
                params[prm["key"]] = v
            argv = [_fill(a, n, params) for a in t["run"]]
            env = {k: _fill(v, n, params) for k, v in (t.get("envVars") or {}).items()}
            cwd = (m["_dir"] / t.get("cwd", ".")).resolve()
            label = f"{m['short'] if 'short' in m else m['name']} · " + _fill(t.get("label") or t["title"], n) \
                + (" · " + ", ".join(params.values()) if params else "") + (f" on {n}" if n and "{env}" not in t["title"] else "")
            lock = t.get("lock") or f"{m['id']}:{t['key']}:{n or ''}"
            if "{testDataKey}" in json.dumps(t):
                S.SCRUB.vals = S.secret_values()  # the test data key of this environment is then scrubbed from the log
            return S.start_job(name, label, {**kind, "type": t.get("type", "test"), "key": t["key"], **({"env": n} if n else {})}, lock,
                               lambda j: S.run_cmd(j, argv, cwd=cwd, env=env, timeout=int(t.get("timeout", 600))))
        raise BadRequest("Unknown action.")
    for i, mm in MANIFESTS.items():
        c = mm.get("control") or {}
        if (c.get("prefix") and name.startswith(c["prefix"]) or name in c.get("actions", [])) and i in PLUGINS and hasattr(PLUGINS[i], "action"):
            return PLUGINS[i].action(name, p)
    raise BadRequest("Unknown action.")


def owns(name: str) -> bool:
    if name.startswith("demo."):
        return True
    for m in MANIFESTS.values():
        c = m.get("control") or {}
        if (c.get("prefix") and name.startswith(c["prefix"])) or name in c.get("actions", []):
            return True
    return False

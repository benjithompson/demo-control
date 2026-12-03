"""demo_contract: the contract of a demo manifest (demo.json), shared by bin/env.py and the control server.

Owner: Platform Engineering. Standard library only. AGENTS.md of this repository explains the contract.

- expand(m): the standard sections of a manifest ("blazemeter", "perfecto", "apiMonitoring", "pipelines") become
  commands of its "tests", so that "bin/env run <demo> <key>" and the page run them the same way as a test of the
  demo. Their commands are the runners in ci/ of Demo Control. The keys bzm, pat and apimon are reserved.
- links(m): the addresses that the page shows for the standard sections (catalog of the server).
- check(m, manifests): the errors and the warnings of one manifest (bin/env check).
"""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # the demo-control repository
SCHEMA = json.loads((ROOT / "schema" / "demo.schema.json").read_text())
RESERVED = {"bzm", "pat", "apimon"}
# The sections of the Tests page, and the field of demo.json that fills each one. Every demo page shows all of them.
GROUPS = [("machine", "On this machine", "tests"), ("data", "Test data", "environment.packs.templates or resets"),
          ("blazemeter", "BlazeMeter", "blazemeter"), ("perfecto", "Perfecto", "perfecto"),
          ("apimon", "API Monitoring", "apiMonitoring"), ("pipelines", "GitHub Actions", "pipelines")]
GROUP_OF_TYPE = {"load": "blazemeter", "perfecto": "perfecto", "apimon": "apimon", "pipeline": "pipelines", "reset": "data", "pack": "data"}


# --- standard commands ----------------------------------------------------------------------------------

def expand(m: dict) -> dict:
    """Add the commands of the standard sections to m["tests"] (in place; a test with the same key wins)."""
    tests = m.setdefault("tests", [])
    have = {t["key"] for t in tests}
    for t in _standard(m):
        if t["key"] not in have:
            tests.append(t)
    return m


def _standard(m: dict) -> list[dict]:
    out = []
    b = m.get("blazemeter") or {}
    if b.get("tests"):
        out.append({
            "key": "bzm", "title": "BlazeMeter test", "type": "load", "group": "blazemeter", "std": "blazemeter", "bzmKey": True,
            "desc": "Starts the test in BlazeMeter, waits for its end and reports its failure criteria.",
            "confirm": "The test uses BlazeMeter engines and the load that is set in BlazeMeter.",
            "run": ["{python}", "{control}/ci/bzm_run.py"],
            "envVars": {"BLAZEMETER_API_KEY_ID": "{json:api-key.json#id}", "BLAZEMETER_API_KEY_SECRET": "{json:api-key.json#secret}",
                        "BLAZEMETER_TEST_ID": "{param:test}", "TIMEOUT_S": "1500"},
            "timeout": 1600, "lock": f"bzm:{m['id']}",
            "params": [{"key": "test", "label": "BlazeMeter test", "options": [
                {"value": str(t["id"]), "label": t.get("title") or t["name"], **{k: t[k] for k in ("desc", "note", "entry", "vs") if k in t}}
                for t in b["tests"]]}],
        })
    p = m.get("perfecto") or {}
    if p.get("suites") and p.get("environments"):
        wf = p.get("workflow") or {}
        envs = p["environments"]
        params = [{"key": "suite", "label": "Suite", "options": [{"value": str(s["id"]), "label": f"{s['id']} · {s['name']}"} for s in p["suites"]]}]
        if len(envs) > 1:
            params.append({"key": "environment", "label": "Environment", "options": [{"value": str(e["id"]), "label": f"{e['id']} · {e['name']}"} for e in envs]})
        out.append({
            "key": "pat", "title": "Perfecto AI suite", "type": "perfecto", "group": "perfecto", "std": "perfecto",
            "desc": "An Autonomous Testing suite in the Perfecto cloud. With a PAT token on this machine it starts here; "
                    "without one, GitHub Actions runs it" + (f" ({wf['file']})." if wf.get("file") else ". The demo has no perfecto.workflow, so it needs the token."),
            "confirm": "The suite runs in the Perfecto cloud and uses Perfecto device or browser time."
                       + (" Its scenarios open the public URL of an environment: open it first." if p.get("publicUrl") else ""),
            "run": ["{python}", "{control}/ci/pat_run.py"],
            "envVars": {"PAT_AUTHORIZATION": "{file?:pat-authorization.txt}", "PAT_API_TOKEN": "{file?:pat-api-token.txt}",
                        "PAT_CLOUD": p.get("cloud", "demo"), "PAT_APPLICATION_ID": str(p["application"]),
                        "PAT_SUITE_ID": "{param:suite}",
                        "PAT_ENVIRONMENT_ID": "{param:environment}" if len(envs) > 1 else str(envs[0]["id"]),
                        "PAT_SUITES": json.dumps({str(s["id"]): s["name"] for s in p["suites"]}),
                        "PAT_ENVIRONMENTS": json.dumps({str(e["id"]): e["name"] for e in envs}),
                        "PAT_WORKFLOW": wf.get("file", ""), "PAT_WORKFLOW_REPO": m["repo"] if wf.get("repo") == "demo" else "",
                        "PAT_WORKFLOW_FIELDS": json.dumps(wf.get("fields") or {}),
                        "SUMMARY_TITLE": f"Perfecto AI tests ({m.get('name', m['id'])})", "TIMEOUT_S": "3300"},
            "timeout": 3700, "lock": f"pat:{m['id']}", "params": params, **({"publicUrl": True} if p.get("publicUrl") else {}),
        })
    a = m.get("apiMonitoring") or {}
    run = next((x for x in a.get("buckets", []) if x.get("run")), None)
    if run:
        out.append({
            "key": "apimon", "title": f"API Monitoring · bucket {run['name']}", "type": "apimon", "group": "apimon", "std": "apiMonitoring",
            "desc": run.get("checks", "") + ("." if run.get("checks") and not run["checks"].endswith(".") else ""),
            "run": ["{python}", "{control}/ci/apimon_run.py"],
            "envVars": {"BZM_APITEST_TRIGGER_URL": "{file:" + a.get("trigger", f"{m['id']}-apimon-trigger-url.txt") + "}",
                        "BZM_APITEST_TOKEN": "{file:" + a.get("token", "api-testing-token.txt") + "}", "BZM_APITEST_BUCKET": run["key"]},
            "timeout": 400, "lock": f"apimon:{m['id']}",
        })
    for pl in m.get("pipelines") or []:
        fields = [a for k, v in (pl.get("fields") or {}).items() for a in ("-f", f"{k}={v}")]
        out.append({
            "key": pl["key"], "title": pl["title"], "type": "pipeline", "group": "pipelines", "std": "pipelines", "desc": pl.get("desc", ""),
            "confirm": pl.get("confirm") or f"GitHub Actions runs the workflow {pl['workflow']} on main. Its tests can use devices, browsers or engines.",
            "run": ["{python}", "{control}/ci/gh_workflow.py", "--workflow", pl["workflow"],
                    *(["--repo", m["repo"]] if pl.get("repo") == "demo" else []), *fields],
            "timeout": int(pl.get("timeout", 5400)), "lock": f"pipeline:{m['id']}:{pl['key']}", "workflow": pl["workflow"],
        })
    return out


def group_of(t: dict) -> str:
    """The section of the Tests page of a command."""
    return t.get("group") or GROUP_OF_TYPE.get(t.get("type", ""), "machine")


# --- links ----------------------------------------------------------------------------------------------

_CONTROL: dict = {}


def control_repo() -> str:
    """OWNER/NAME of the repository of Demo Control (git remote "origin"), or ""."""
    if "r" not in _CONTROL:
        try:
            url = subprocess.run(["git", "-C", str(ROOT), "remote", "get-url", "origin"], capture_output=True, text=True, timeout=5).stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            url = ""
        mt = re.search(r"github\.com[:/]([^/]+/[^/]+?)(?:\.git)?$", url)
        _CONTROL["r"] = mt.group(1) if mt else ""
    return _CONTROL["r"]


APIMON_UI = "https://www.runscope.com/radar"


def links(m: dict) -> dict:
    """The addresses of the standard sections of demo m: repository, workflows, Perfecto and API Monitoring."""
    repo = f"https://github.com/{m['repo']}" if m.get("repo") else ""
    ctl = f"https://github.com/{control_repo()}" if control_repo() else ""
    wf = lambda where, f: f"{repo if where == 'demo' else ctl}/actions/workflows/{f}" if (repo if where == "demo" else ctl) else ""
    p = m.get("perfecto") or {}
    cloud = p.get("cloud", "demo")
    out = {
        "repo": repo, "control": ctl,
        "pipelines": {pl["key"]: wf(pl.get("repo", "control"), pl["workflow"]) for pl in m.get("pipelines") or []},
    }
    if p:
        out["perfecto"] = {
            "autonomous": f"https://{cloud}.autonomous-testing.perforce.com/application/{p['application']}" if p.get("application") else "",
            "reporting": f"https://{cloud}.app.perfectomobile.com/reporting/library",
            "portal": f"https://{cloud}.app.perfectomobile.com",
            "workflow": wf((p.get("workflow") or {}).get("repo", "control"), p["workflow"]["file"]) if p.get("workflow") else "",
        }
    if m.get("apiMonitoring"):
        out["apimon"] = [{"key": b["key"], "url": f"{APIMON_UI}/{b['key']}",
                          "tests": {str(t["id"]): f"{APIMON_UI}/{b['key']}/{t['id']}/overview" for t in b.get("tests", [])}}
                         for b in m["apiMonitoring"]["buckets"]]
    return out


# --- check ----------------------------------------------------------------------------------------------

def validate(doc, schema: dict = SCHEMA, path: str = "") -> list[str]:
    """The errors of doc against a JSON Schema (the subset that schema/demo.schema.json uses)."""
    if "$ref" in schema:
        schema = SCHEMA["$defs"][schema["$ref"].split("/")[-1]]
    errs: list[str] = []
    where = path or "demo.json"
    types = schema.get("type")
    if types:
        ok = {"object": dict, "array": list, "string": str, "boolean": bool, "integer": int, "number": (int, float)}
        tl = types if isinstance(types, list) else [types]
        if not any(isinstance(doc, ok[t]) and not (t in ("integer", "number") and isinstance(doc, bool)) for t in tl):
            return [f"{where}: must be {' or '.join(tl)}"]
    if "enum" in schema and doc not in schema["enum"]:
        errs.append(f"{where}: must be one of {', '.join(map(str, schema['enum']))}")
    if isinstance(doc, str):
        if "pattern" in schema and not re.search(schema["pattern"], doc):
            errs.append(f"{where}: \"{doc}\" does not match {schema['pattern']}")
        if len(doc) < schema.get("minLength", 0):
            errs.append(f"{where}: is empty")
    if isinstance(doc, list):
        if len(doc) < schema.get("minItems", 0):
            errs.append(f"{where}: needs at least {schema['minItems']} item(s)")
        if "items" in schema:
            for i, x in enumerate(doc):
                errs += validate(x, schema["items"], f"{path}[{i}]")
    if isinstance(doc, dict):
        props = schema.get("properties", {})
        for k in schema.get("required", []):
            if k not in doc:
                errs.append(f"{where}: \"{k}\" is missing")
        for k, v in doc.items():
            sub = f"{path}.{k}" if path else k
            if k in props:
                errs += validate(v, props[k], sub)
            elif schema.get("additionalProperties") is False:
                errs.append(f"{where}: \"{k}\" is not a field of the contract")
            elif isinstance(schema.get("additionalProperties"), dict):
                errs += validate(v, schema["additionalProperties"], sub)
    return errs


def _texts(d: Path) -> list[Path]:
    """The tracked text files of the repository of a demo (git ls-files), else none."""
    try:
        out = subprocess.run(["git", "-C", str(d), "ls-files"], capture_output=True, text=True, timeout=20).stdout.split()
    except (OSError, subprocess.TimeoutExpired):
        return []
    return [d / f for f in out if Path(f).suffix in {".py", ".js", ".json", ".md", ".yml", ".yaml", ".sh", ".conf", ".txt", ""}]


def check(m: dict, manifests: list[dict]) -> tuple[list[str], list[str]]:
    """(errors, warnings) of one manifest. m and manifests as loaded (with "_dir"), before expand()."""
    raw = {k: v for k, v in m.items() if not k.startswith("_")}
    errs = validate(raw)
    warns: list[str] = []
    if errs:
        return errs, warns
    d: Path = m["_dir"]
    others = [x for x in manifests if x["id"] != m["id"]]
    env, E = m["environment"], m["env"]

    def need_file(p: str, what: str):
        if not (d / p).exists():
            errs.append(f"{what}: {p} does not exist")
    for c in env["compose"]:
        need_file(c, "environment.compose")
    for s in m["control"]["scripts"]:
        need_file(s, "control.scripts")
    if m["control"].get("server"):
        need_file(m["control"]["server"], "control.server")
    home = (d / m.get("home", ".")).resolve()
    if not (home / "bin" / "env").is_file():
        errs.append("bin/env (the wrapper of the engine, a copy of templates/demo/bin/env) is missing at the root of the repository")
    for o in others:
        oe = o.get("environment") or {}
        if oe.get("defaultName") == env["defaultName"]:
            errs.append(f"environment.defaultName \"{env['defaultName']}\" is also the default name of {o['id']}")
        if oe.get("defaultPort") == env["defaultPort"]:
            errs.append(f"environment.defaultPort {env['defaultPort']} is also the default port of {o['id']}")
        for s in E.get("seams", []):
            if s["flag"] in {x["flag"] for x in o.get("env", {}).get("seams", [])}:
                errs.append(f"env.seams: the flag {s['flag']} is also a flag of {o['id']}")
        for v in m.get("virtualServices", []):
            if v["key"] in {x["key"] for x in o.get("virtualServices", [])}:
                errs.append(f"virtualServices: the key {v['key']} is also a key of {o['id']}")
    vs_keys = {v["key"] for v in m.get("virtualServices", [])}
    for s in E.get("seams", []):
        if "list" not in s and not s.get("opts"):
            errs.append(f"env.seams.{s['key']}: needs \"opts\" (the cards of the Services page) with title, what and why")
        for o in s.get("opts", []):
            for k in o.get("vs", []):
                if k not in vs_keys:
                    errs.append(f"env.seams.{s['key']}: unknown virtual service {k}")
        if s.get("opts") and not all(s.get(k) for k in ("title", "what", "why")):
            errs.append(f"env.seams.{s['key']}: needs title, what and why")
    keys = [t["key"] for sec in ("tests", "resets", "commands") for t in m.get(sec, [])]
    for k in {k for k in keys if keys.count(k) > 1}:
        errs.append(f"the key {k} is used twice in tests, resets and commands")
    for k in RESERVED & set(keys):
        errs.append(f"the key {k} is reserved for a standard section (blazemeter, perfecto, apiMonitoring)")
    for pl in m.get("pipelines", []):
        if pl["key"] in keys or pl["key"] in RESERVED:
            errs.append(f"pipelines.{pl['key']}: the key is also a test, reset or command")
        if pl.get("repo", "control") == "control":
            if not (ROOT / ".github" / "workflows" / pl["workflow"]).is_file():
                errs.append(f"pipelines.{pl['key']}: .github/workflows/{pl['workflow']} is not in demo-control")
            elif not pl["workflow"].startswith(m["id"] + "-"):
                errs.append(f"pipelines.{pl['key']}: a workflow in demo-control starts with \"{m['id']}-\"")
        elif not (home / ".github" / "workflows" / pl["workflow"]).is_file():
            errs.append(f"pipelines.{pl['key']}: .github/workflows/{pl['workflow']} is not in the repository of the demo")
    wf = (m.get("perfecto") or {}).get("workflow")
    if wf and wf.get("repo", "control") == "control" and not (ROOT / ".github" / "workflows" / wf["file"]).is_file():
        errs.append(f"perfecto.workflow: .github/workflows/{wf['file']} is not in demo-control")
    for sec in ("tests", "resets", "commands"):
        for t in m.get(sec, []):
            for k in t.get("vs", []):
                if k not in vs_keys:
                    errs.append(f"{sec}.{t['key']}: unknown virtual service {k}")
    for sec, why in (("blazemeter", "the BlazeMeter section of the Tests page is empty"),
                     ("perfecto", "the Perfecto section of the Tests page is empty"),
                     ("apiMonitoring", "the API Monitoring section of the Tests page is empty"),
                     ("pipelines", "the demo has no pipeline in demo-control"),
                     ("virtualServices", "the Services page has no virtual service")):
        if not m.get(sec):
            warns.append(f"no \"{sec}\": {why}")
    if not (env.get("packs", {}).get("templates") or m.get("resets")):
        warns.append("no environment.packs.templates and no resets: the Test data section of the Tests page is empty")
    if not E.get("seams"):
        warns.append("no env.seams: no part of the stack can be a virtual service")
    if not m.get("tests"):
        warns.append("no \"tests\": the section On this machine of the Tests page is empty")
    for f in ("AGENTS.md", "CLAUDE.md", "README.md"):
        if not (home / f).is_file():
            warns.append(f"{f} is missing at the root of the repository")
    # A demo refers to no other demo: no other id or name in its tracked files.
    words = {w for o in others for w in (o["id"], o.get("name", "")) if len(w) > 3}
    if words:
        rx = re.compile(r"\b(" + "|".join(re.escape(w) for w in sorted(words)) + r")\b", re.I)
        for f in _texts(home):
            try:
                text = f.read_text(errors="ignore")
            except OSError:
                continue
            hit = rx.search(text)
            if hit:
                warns.append(f"{f.relative_to(home)} names another demo (\"{hit.group(1)}\")")
    return errs, warns

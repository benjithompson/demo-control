"""vs_gate: the virtual services that a command of a demo manifest relies on (standard library only).

Owner: Platform Engineering. "env run" (bin/env.py) stops a command when one of these virtual services is not RUNNING,
and the Demo Control page shows the same reason on the row of the command and disables it. A command relies on:

  - the keys in its "vs" list;
  - the virtual service of each {vs:<key>} in its run, envVars or cwd ({vs?:<key>} is optional: not counted);
  - the virtual services that a part calls, for each {partPort:<part>} (the urlSecret of each virtual service in the
    "secrets" of environment.parts.<part>);
  - for the option chosen for a param: the "vs" list of that option (an option object {"value", "label", "vs"});
  - with "needs": "env": the virtual services that the seams of its demo use in that environment (a seam option with
    "vs", or the "vs" map {value: [keys]} of a seam with "values").
"""
from __future__ import annotations

import json
import re

PLACE = re.compile(r"\{(vs|partPort):([\w.-]+)\}")


def seam_values(m: dict, props: dict) -> dict[str, str]:
    """The value of each seam of demo m in an environment (props: its state file). A seam with no stored value
    follows its defaultFrom seam, else its default."""
    out: dict[str, str] = {}
    for s in m.get("env", {}).get("seams", []):
        out[s["key"]] = props.get(s["stateKey"]) or out.get(s.get("defaultFrom", ""), "") or s.get("default", "")
    return out


def seam_vs(s: dict, value: str) -> list[str]:
    opt = next((o for o in s.get("opts", []) if o.get("v") == value), None)
    return list((opt or {}).get("vs") or (s.get("vs") or {}).get(value, []))


def env_vs(m: dict, props: dict) -> list[str]:
    """The virtual services that the seams of demo m use in an environment."""
    vals = seam_values(m, props)
    return _uniq(k for s in m.get("env", {}).get("seams", []) for k in seam_vs(s, vals.get(s["key"], "")))


def static_vs(manifests: list[dict], t: dict) -> list[str]:
    """The virtual services of a command that do not depend on its params or on an environment."""
    by_secret = {v["urlSecret"]: v["key"] for m in manifests for v in m.get("virtualServices", []) if v.get("urlSecret")}
    parts = next((m.get("environment", {}).get("parts", {}) for m in manifests if m.get("base")), {})
    keys = list(t.get("vs", []))
    for kind, name in PLACE.findall(json.dumps({k: t.get(k) for k in ("run", "envVars", "cwd")})):
        keys += [name] if kind == "vs" else [by_secret[s] for s in parts.get(name, {}).get("secrets", []) if s in by_secret]
    return _uniq(keys)


def option_vs(t: dict, params: dict) -> list[str]:
    """The virtual services of the options chosen for the params of a command."""
    out = []
    for p in t.get("params", []):
        for o in p.get("options", []):
            if isinstance(o, dict) and str(o.get("value")) == str(params.get(p["key"], "")):
                out += o.get("vs", [])
    return _uniq(out)


def _uniq(keys) -> list[str]:
    return list(dict.fromkeys(keys))

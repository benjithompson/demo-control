# Demo Control: agent guide

Demo Control is the management layer of the demos on this machine: the admin console (`control/`), the environment
engine (`bin/env`), the shared CI runners (`ci/`) and the pipelines of every demo (`.github/workflows/<id>-*.yml`).
Each demo is an independent repository with one `demo.json`. The words follow [GLOSSARY.md](GLOSSARY.md).

## The contract

Every demo declares the same settings in `demo.json`, and Demo Control draws the same pages from them for every demo.
The **contract** is this file plus [schema/demo.schema.json](schema/demo.schema.json) (each field has a
`description`). `bin/env check` enforces it. A demo that fails the check is not *done*.

Rules that the schema cannot express:

- **Independent.** A demo repository names no other demo, and runs alone: its own compose stack, gateway, data
  stores, secrets file and `.state/`. It depends only on Demo Control (through `bin/env`).
- **Settings in the manifest, never in plug-in code.** Everything that every demo can have lives in a standard
  section, so the generic kit ([control/static/demo-kit.js](control/static/demo-kit.js)) draws it. A plug-in
  (`control/module.js`, optional `control/server.py`) holds only what is special to one demo: its diagram, its
  animations, a page such as Apps or a custom Isolated services page.
- **No secret in a tracked file.** URLs of virtual services go in the gitignored `secrets.properties` of the demo,
  under the key that `virtualServices[].urlSecret` names. Keys of the machine (BlazeMeter, PAT, API Monitoring)
  stay in `SECRETS_DIR`.
- **Unique over all demos:** `id`, `environment.defaultName`, `environment.defaultPort` (next free block of 100:
  18100 Perfectum, 18200 Arcwell Health, 18080 DriveLink), seam flags, virtual service keys.
- **Gateway.** The compose service named `gateway` is the only service with a host port: `${GATEWAY_PORT}`. Every
  service has a health check: `bin/env up` waits for them. Paths start with `/<id>/`.

### The standard sections and the page they fill

| Section of demo.json | Page of the demo | What Demo Control does with it |
| --- | --- | --- |
| `environment` | Overview, Environments | `bin/env up/down/pack/expose` |
| `env` (`about`, `apiBase`, `links`, `seams`) | Overview, Services | health, links, one card per seam (`demo.modes`) |
| `accounts` | Overview | the Demo accounts table |
| `virtualServices` | Services | start, stop, reset in BlazeMeter |
| `tests` | Tests · On this machine | `bin/env run <id> <key>` |
| `environment.packs.templates`, `resets` | Tests · Test data | `env.pack`, `demo.reset` |
| `blazemeter` | Tests · BlazeMeter | test `bzm` → [ci/bzm_run.py](ci/bzm_run.py) |
| `perfecto` | Tests · Perfecto | test `pat` → [ci/pat_run.py](ci/pat_run.py) (here with a PAT token, else `perfecto.workflow`) |
| `apiMonitoring` | Tests · API Monitoring | test `apimon` → [ci/apimon_run.py](ci/apimon_run.py) |
| `pipelines` | Tests · GitHub Actions | one test per pipeline → [ci/gh_workflow.py](ci/gh_workflow.py) |
| `environment.parts` | Isolated services | `bin/env isolate` (plug-in page today) |
| `links`, `repo` | Links (sidebar, Overview) | GitHub, workflows, BlazeMeter, Perfecto |

[bin/demo_contract.py](bin/demo_contract.py) turns `blazemeter`, `perfecto`, `apiMonitoring` and `pipelines` into
commands of `tests` when a manifest loads, so the page and `bin/env run` run them the same way. The keys `bzm`, `pat`
and `apimon` are reserved. An empty section is allowed; `bin/env check` warns, and the page says which field fills it.

## Onboard a new demo

Follow the skill [new-demo](.claude/skills/new-demo/SKILL.md): its steps, its questions for the user and the check
that ends each step. `bin/new-demo` scaffolds the repository; `bin/env check` checks it.

## Change Demo Control itself

- A setting that more than one demo needs goes into the schema, `demo_contract.py` (expand, links, check) and the
  kit, never into one plug-in. Update the table above and [README.md](README.md).
- Check: `bin/env check` on every demo, `node --check` on changed JS, `python3 -m py_compile` on changed Python,
  then the pages in a browser. The workflow [contract.yml](.github/workflows/contract.yml) runs the check on every
  push, on the demo branches of the same name.
- Never print a secret or a virtual service URL; read `secrets.properties` and `control.local.properties` only by key.

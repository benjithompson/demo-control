# __NAME__: agent guide

__NAME__ is one demo of Demo Control. This repository is **independent**: it holds the whole demo (its stack, its
tests, its diagram) and names no other demo. Demo Control (the demo-control repository, next to this one) runs it.

## The contract

`demo.json` is the manifest of this demo. It follows the contract of Demo Control: read `AGENTS.md` of demo-control
(`$DEMO_CONTROL_DIR/AGENTS.md`, else `../demo-control/AGENTS.md`) before you change `demo.json`, `compose.yml`,
`gateway/` or `control/`. Every change ends with:

```
bin/env check __ID__        # done when it reports "contract ok"
```

## Where things live

| Path | What |
| --- | --- |
| `demo.json` | The manifest: environment, seams, virtual services, accounts, tests, BlazeMeter, Perfecto, API Monitoring, pipelines |
| `compose.yml`, `gateway/`, `services/` | The stack of one environment. Only `gateway` publishes a port: `${GATEWAY_PORT}` |
| `tests/` | The tests that `demo.json` runs |
| `control/map.js`, `control/module.js` | The diagram and the page module (only what is special to this demo) |
| `bin/env` | The engine of Demo Control for this demo (`bin/env help`) |
| `secrets.properties` | Gitignored: the URLs of the virtual services (`virtualServices[].urlSecret`) |

The pipeline of this demo is `.github/workflows/__ID__-tests.yml` in demo-control.

## Run it

```
bin/env up --name __ID__         # build and start an environment
bin/env run __ID__ api           # the API tests
bin/env down --name __ID__
```

# __NAME__

__TAGLINE__

One demo of Demo Control. This repository holds the whole demo: its stack (`compose.yml`: the gateway and
`__ID__-api`), its tests, its diagram and its manifest (`demo.json`). Demo Control runs it and draws its pages.

## Start it

Clone [demo-control](https://github.com/benjithompson/demo-control) next to this repository, add this folder to
`DEMO_DIRS` in its `control.local.properties`, then:

```
bin/env up --name __ID__     # http://localhost:__PORT__/__ID__/api/v1/health
bin/env run __ID__ api       # the API tests
bin/env check __ID__         # the manifest against the contract of Demo Control
```

| Part | Local | Virtual |
| --- | --- | --- |
| API (`/__ID__/api`) | `__ID__-api` | A BlazeMeter virtual service (`--__ID__-api virtual`, URL in `secrets.properties` as `__ENV___API_VS_URL`) |

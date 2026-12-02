Owner: Platform Engineering

# Demo Control

Demo Control is the home of the demos: one local web page that runs and presents them, and the engine that builds their environments. Its home page is the live system diagram that a customer sees during a demo: each part has its real state, and the traffic of each running job moves on the diagram. Its admin console starts the environments, changes the routing, opens the public URLs, starts and resets the virtual services, resets the demo data, manages the Demo Apps, and runs the tests.

This repository holds no demo. Each demo is a repository with a `demo.json` manifest. The demos are independent: no demo refers to another one, each one has its own stack, and each environment belongs to one demo. Demo Control is the management layer over them: the page, the environment engine, and the GitHub Actions pipelines that you start by hand.

| Layer | Where | What it does |
| --- | --- | --- |
| Control | [control/](control/) | The page, the job runner, the diagram engine, the generic admin panels, the safety rules |
| Environment engine | [bin/env.py](bin/env.py) (`bin/env`) | Builds, starts, changes and stops environments with Docker Compose, from the manifests |
| Pipelines | [.github/workflows/](.github/workflows/) and [ci/](ci/) | The workflows of every demo that you start by hand (Actions → **<Demo> · …**). Each one checks out the repository of its demo. |
| Demos | `demo.json` and `control/` in each demo repository | Each demo has its `environment` section (its compose files, its secrets, its ready check, its parts that run alone), its seams, its virtual services, its tests and resets, and its diagram and page module. |

## Set it up on a new machine

1. Clone this repository next to the demo repositories, for example `~/Code/Perfecto/demo-control` next to `~/Code/Perfecto/drivelink-app-demo`, `~/Code/Perfecto/perfectum-demo` and `~/Code/Perfecto/arcwell-demo`. The `bin/env` script of each demo (`platform/bin/env` in DriveLink) looks for it there (or in `$DEMO_CONTROL_DIR`).
2. Copy [control.local.properties.example](control.local.properties.example) to `control.local.properties` in this folder (it is gitignored), and set the values: the demo folders, the folder of the key files, the BlazeMeter account, workspace and project IDs, and the folders of the Perfectum Demo Apps.

   ```sh
   cp control.local.properties.example control.local.properties
   ```

3. Start it:

```sh
bin/control              # starts the server and opens http://127.0.0.1:18000/
bin/control --no-open    # starts the server only
bin/control --port 18010
bin/env help             # the environment engine: the options of every demo come from its demo.json
bin/env demos            # the demos that the manifests describe
```

Ctrl-C stops the server. Jobs that run at that time stop too. A BlazeMeter test or a GitHub run that already started keeps running there.

## Demos

The demo switch (**Menu → Demo** on the home page; the **Demo** switcher in the admin sidebar) lists every demo. It chooses the demo that the diagram and the demo pages show. With more than 6 demos, a search field filters the list. The page remembers the choice. The terms are in [GLOSSARY.md](GLOSSARY.md).

An environment runs the stack of one demo. A stack is the back end of one demo: its gateway, its local services and its data stores (containers), and, for each part, a local service or a BlazeMeter virtual service. A demo can have several environments (for example `dev` and `staging`). The name of an environment is the Compose project name, so it is unique over all the demos.

| Demo | Repository | What it is | Its stack |
| --- | --- | --- | --- |
| **DriveLink** | [drivelink-demo](https://github.com/benjithompson/drivelink-demo) | Connected cars: the DriveLink app, the Care Console, seven services, telematics, CRM and dealer partners | Kong gateway, 9 services, Postgres, MongoDB, Redis, Kafka (`platform/bin/env up --name dev`). Its isolated services run outside the environments. |
| **Arcwell Health** | [arcwell-demo](https://github.com/benjithompson/arcwell-demo) | Specialty health benefits: member and provider portals, EDI claims (837P), adjudication, provider payments (ACH, 835) | nginx gateway, 6 services, Postgres, Kafka (`bin/env up --name arcwell`, port 18200) |
| **Perfectum** | [perfectum-demo](https://github.com/benjithompson/perfectum-demo) | A patient portal: a Web Demo App and an Android Demo App on one Patient API, with a stateful cloud service (the virtual service `perfectum-patient-api`) | nginx gateway, the Patient API, Postgres (`bin/env up --name perfectum`, port 18100). The two Demo Apps: separate projects on this Mac. Their folders come from `control.local.properties` (see [What it needs](#what-it-needs)). |

Create an environment on the **Environments** page (choose the demo, then **Create**), on the Overview of a demo that has none (**Create environment**), or with `bin/env up --demo <id> --name <name>`. A new environment takes the default port of its demo, or the next free port.

Each demo has its own diagram (both views), its own **Show** buttons and its own demo pages. The Activity page lists the jobs of all demos; a job animates on the diagram of its own demo. To add a demo, see [Add a demo](#add-a-demo).

| Arcwell page | What it shows | What it runs |
| --- | --- | --- |
| **Overview** | Its selected environment (create, start, stop), then the panel “Arcwell stack”: portal API health, its parts, the demo accounts. Its parts at a glance, its recent jobs, and its links: the BlazeMeter project and the Autonomous Testing app. | `env up --demo arcwell --name N`, `env up|down --name N` |
| **Services** | **Parts of the stack: local or virtual**: Portal API (local or `arcwell-portal-api`), Upstream dependencies (built-in stand-in or the 4 partner virtual services), clinical-review-service (built-in stand-in or `arcwell-clinical-review`). A virtual choice can be applied when its virtual services run; the card has a Start button. Then its 6 virtual services with Start and Stop. | `env up --name N --arcwell-portal-api … --arcwell-partners … --arcwell-clinical-review …`; `env vs start|stop <key>` |
| **Tests** | API tests, an EDI claims batch, data packs (6 templates); links to the BlazeMeter test `arcwell-claims-surge` (with its last report) and to the Autonomous Testing suites (781, 782). The page does not start them. | `tests/api` (pytest), `tests/tools/edi_batch.py`, `tests/tools/pack.py` of arcwell-demo |

| Perfectum page | What it shows | What it runs |
| --- | --- | --- |
| **Overview** | Its selected environment (create, start, stop), then the panel “Perfectum stack”: Patient API health, the 10 Demo Patients. Its parts at a glance, its recent jobs, and its links. | `env up --demo perfectum --name N`, `env up|down --name N` |
| **Apps** | **Demo Apps on this Mac**: the Web Demo App (server, data source This browser / Local service / Cloud service, tunnel and its address), the Android Demo App (the data source of a fresh install, the APKs, the emulator), **Reset Demo Patients** and **Reseed**. | `env run perfectum web-start|web-stop|web-tunnel|web-tunnel-stop|web-source|mobile-install|mobile-build|mobile-upload|reset-patients|reseed` (the `commands` of its demo.json; `env run perfectum` lists their options) |
| **Services** | The Patient API part (local or virtual through the gateway) and `perfectum-patient-api` with Start and Stop. | `env up --name N --perfectum-api services|virtual`; `env vs start|stop patient-api` |
| **Tests** | The conformance suite (23 checks) on the environment or on the cloud service; **Reset Demo Patients**; the Perfecto suite of the Web Demo App (manifest `perfecto.suites`, link only) | `env run perfectum conformance-env|conformance-cloud|reset-patients` |

Demo data is reset here, never in a Perfecto scenario: a customer sees the scenarios. **Reset Demo Patients** signs in as each chosen Demo Patient and calls its reset (about 1 s each; the seed date stays), in the environment or in the cloud service. **Reseed** runs `build.py reset`: the seed date of the cloud service moves to today and all 10 Demo Patients reset (30 to 45 s).

## Add a demo

A demo describes itself in one file, `demo.json`, in its own repository. Control finds the manifests only in the
folders of `DEMO_DIRS` (the environment variable, else `control.local.properties`; separated by `:`). A folder is
one demo, or a folder of demos. When two folders have the same demo id, the first one wins. This repository holds
no demo. See `demo.json` of [perfectum-demo](https://github.com/benjithompson/perfectum-demo) for a full, small
example.

| Manifest part | What Control makes from it |
| --- | --- |
| `id`, `name`, `short`, `order`, `tagline` | The name of the demo in the demo switch, and its order |
| `environment` | The stack of the demo: `compose` (its compose files; the first one sets the project folder), `envFiles`, `stateDir` (default `.state`), `secretsFile` (default `secrets.properties`: its virtual service URLs), `defaultName`, `defaultPort`, `secrets` (made random for each environment), `testDataKey`, `health`, `ready`, `packs`, `publicLinks`, `publicUrlServices`, `summary`, `parts` (its isolated services). `bin/env.py` builds each environment of the demo from this section. The gateway service must be named `gateway` and publish `${GATEWAY_PORT}`. |
| `env.seams`, `env.vars` | The parts of the stack (seams): the options (`<seam flag> <value>`; the values are the `v` of each `opts` card, or `values`) and the variables that each seam value sets |
| `env` (other fields) | The stack panel on the Overview of the demo: `services`, `health`, `apiBase`, `links`, `about` |
| `accounts` | The demo accounts in that panel |
| `virtualServices` | The virtual service rows (status, Start, Stop). `urlSecret` names the key in `secrets.properties`; the value never reaches the page. |
| `tests`, `resets`, `commands`, `dataTitle` | The commands of the demo: `run` (the argv), `cwd`, `envVars`, `params` (each becomes the option `--<key>`), `needs` (`env`), `vs` (the virtual services that it relies on; see below), `timeout`, `lock`, `type`. `tests` and `resets` are also rows of Run tests, with the reason a row cannot run now. `bin/env run <demo> <key>` runs each one; the page runs the same command. The placeholders (`{gateway}`, `{publicUrl}` (the open tunnel), `{testDataKey}`, `{vs:<key>}`, `{json:api-key.json#id}`, `{local:<KEY>}`, `{param:<key>}`, …, with `?` for an optional value) are filled by `bin/env.py`: see `fill_cmd`. |
| `blazemeter` | The BlazeMeter project and tests (`project`, `tests: [{id, name, title, desc}]`): links and the last report. The project is also a link of the demo. |
| `perfecto` | The Perfecto row and its links: `title`, `desc`, `autonomous`, `suites: [{name, id?}]`. `autonomous` (the Autonomous Testing app of the demo) is also a link of the demo. |
| `links` | More links of the demo: `[{label, url, group?, desc?}]`; `group` is `BlazeMeter`, `Perfecto`, `Code and pipelines` or `More`. The Overview of the demo, the sidebar and the home **Menu** show the links of the selected demo. A demo whose plug-in adds keys at the top of the catalog (`catalog_top`: `links`, `reportLinks`, `apimon`) also gets those links. |
| `control.scripts` | The diagram (`window.DEMO_MAPS[id]`) and the page module (`window.DEMO_PLUGINS[id]`). The server serves only these files, at `/demos/<id>/<file>`. |
| `control.server`, `control.actions` | The server plug-in: the state and the catalog that the page module reads, and the actions that `actions` lists. An action of a plug-in runs one `bin/env` command, never its own code. A plug-in can use the helpers of the server, for example `MF.demo_on(manifest, env)` (does the environment belong to the demo?) and `MF.vs_url(key)`. |

A demo also needs its own compose file with a gateway, and a `bin/env` script that runs `bin/env.py` of Demo Control
with `DEMO=<id>` as the default (copy the one of perfectum-demo). The seam options come from `env.seams`:
`bin/env help` lists them. To add its pipelines, add `.github/workflows/<id>-*.yml` here: check out the repository of
the demo and use the scripts in [ci/](ci/).

## What the page does

The page has two areas.

- **The diagram** (<http://127.0.0.1:18000/>) is the home page, for customers. It has no control that starts, stops or changes something.
- **The admin console** (<http://127.0.0.1:18000/#/admin>) has every control. Open it from **Menu → Admin console** on the home page: it opens the Overview of the demo on show. A nav on the left has one page for each area, and the page opens the last area again after a reload.

### The diagram

| View | What it shows |
| --- | --- |
| **Architecture** | Perfecto on the far left: it runs AI tests against the clients from outside. Then the clients (the DriveLink app, the Care Console) and BlazeMeter (load engines, data packs), the DriveLink platform in the middle (the gateway, the services with their teams, Kafka and the databases), and the upstream dependencies on the right (3 other companies). battery-insights-service (Arcwell: clinical-review-service) is a service of another team that is not built yet: a dashed row in the services, with a line from the service that calls it. When BlazeMeter SV answers, the row turns into its virtual service. A BlazeMeter virtual service shows on the seam that it cuts, only when the routing selects it: on the API seam next to the gateway, or on the upstream dependencies seam in front of the real systems. The local simulator is not drawn: with it, the services call the upstream dependencies directly, as in a real environment. |
| **Architecture · High level** | One card for each component, as in a real environment: Clients (Perfecto), Load tests (BlazeMeter), the platform with the API gateway, the services and the data, and the upstream dependencies. Perfecto (AI tests) is a separate card left of the clients. Arcwell has no EDI senders card: in staging, no clearinghouse sends claim files, so the BlazeMeter test sends synthetic ones. Arcwell adds a **Database** group: Postgres is the masked copy that Delphix (not in this demo) makes from production, and the services use it directly. A BlazeMeter SV card shows only where a virtual service stands in: on the API seam, or between the services and the upstream dependencies. The local simulator is not drawn: with it, the services call the upstream dependencies directly. The fill color of a card says what it is, and a key under the diagram names each color. The text is centered, the cards sit on one grid, and each line meets a card at the middle of a side. Each card takes its state from the parts that it holds; hover a card for the counts. Select **Detailed** next to it to see each part again. |
| **Layers** | One lane for each owner, top to bottom, with one card for each Perforce product in line with the lane where it removes a blocker: Perfecto (front ends), BlazeMeter performance (the way in), BlazeMeter Test Data (services and data), BlazeMeter Service Virtualization (dependencies). |

The **High level** / **Detailed** switch shows only in the Architecture view. The page keeps the choice after a reload. Both levels play the same Show and job animations.

Both views show the live state of the environment that the admin console selects. Select a part: the line under the diagram says what it is and who owns it. **Show** highlights the parts of one product, plays an animation and explains the problem that the product removes. The jobs that run show as animations.

The diagram follows the choices of the stack of the demo in the environment (Admin console → the demo → Services). A part or a line that no request of the app or the console can reach in that routing is grey and dashed: for example, when the gateway sends `/v1` and `/care/api` to BlazeMeter virtual services, the five back-end services and the partners are grey. Select a grey part to see why it is not in use. Animations use only the lines in use, and a **Show** lights every part that its requests pass through.

In the architecture view, the BlazeMeter virtual services sit on the seams that they cut: the **API seam** between the gateway and the services, and the **upstream dependencies seam** between the services and the real systems. The upstream dependencies seam is drawn only when BlazeMeter SV answers there; the group behind it then has the name **REAL SYSTEMS**. On the API seam, only the virtual services that the gateway routes to are drawn, each on the routes that it answers (for example, drivelink-proto covers only the `/v1` groups that go to it). The other routes go straight to their services. When no route goes to a virtual service, the diagram closes the gap. With BlazeMeter SV, the real systems are grey, because tests never call them. Each group has the color of the product that covers it: Perfecto (clients, blue), BlazeMeter performance (load tests, orange), BlazeMeter Test Data (test data, purple) and BlazeMeter SV (seams, pink). BlazeMeter Test Data is drawn inside the **BLAZEMETER TEST** group, with the load engines, because it is part of the BlazeMeter test (`drivelink-gateway-journey-tdo`). The purple dashed lines show its order: before the run, it calls `/qe` through the gateway once for each virtual user; test-data-service writes the pack through each owner service (the bracket on the right of the services) and into the TSP, CRM and DMS stand-ins; the rows go to the load engines; each virtual user plays the journey with its own pack; after the run, the packs are deleted. **Show → Test Data** plays these four steps and names each one under the diagram. Other companies have a neutral dashed outline.

### The admin console

The admin console has two levels, like an organization and its projects, so that it stays clear with tens of demos.

- **Workspace**: the pages for every demo: **Demos**, **Environments**, **Tools and keys** and **Activity**.
- **Demo**: the **Demo** switcher (a list with a search field and the state of each stack), then the pages of the selected demo only: **Overview**, **Apps** (only when the demo has front ends on this Mac), **Services**, **Tests**, **Isolated services** (only DriveLink) and **Activity**. Each demo page names its demo above its title. Selecting another demo keeps the page open: for example, Tests of Arcwell goes to Tests of Perfectum.

The bar at the top of every admin page shows where you are (for example **Demos / Arcwell Health / Tests**) and the **Environment** picker. The environment is the context of every page: the state of each stack, the Services and the Tests are those of the selected environment. Selecting an environment does not start, stop or change it. Below the sidebar is **Links**: the links of the selected demo.

Each page has its own address: `#/admin/<page>` for a workspace page and `#/admin/demo/<demo id>/<page>` for a demo page. The addresses of the last versions (`#/admin/stack`, `#/admin/app`, `#/admin/virtual-services`, `#/admin/routing`, `#/admin/tests`, `#/admin/parts`) open the page of the selected demo that holds them now.

| Page | Level | What it shows | What it runs |
| --- | --- | --- | --- |
| **Demos** (`#/admin/demos`) | Workspace | One card for each demo: its name, its story, the state of its stack in the selected environment, its virtual parts, its virtual services and its tests. A search field and the filter **All / On / Off** find a demo in a long list. Select a card to open the demo. | Nothing |
| **Environments** (`#/admin/environment`) | Workspace | **Your environments**: the form **Create** (a demo and a name), then one row for each environment of every demo, with its demo (pink, with the count, when virtual services replace parts of its stack), its state, and whether Perfecto devices and BlazeMeter cloud engines can reach it; select a row to work with it (that also selects its demo). Then the selected environment: two or three sentences for a QA engineer, its demo and health, **Access for Perfecto and BlazeMeter cloud** (the public URL), folded **What runs on this machine** (the gateway and data stores, the containers of the stack, then the virtual services in BlazeMeter), and **Reset test data**. | `env up --demo <id> --name N`, `env up`, `env down`, `env reset`; `env expose --apply`, `env expose --stop` |
| **Tools and keys** (`#/admin/setup`) | Workspace | Docker, the BlazeMeter API key, the API Monitoring trigger, the Perfecto token, the GitHub CLI and the BlazeMeter private location: Ready or Missing, what each one is for, and where it comes from. The nav shows how many are missing. | Nothing |
| **Activity** (`#/admin/activity`) | Workspace | The jobs of this session. A filter shows the jobs of one demo, or the jobs of no demo. The nav shows how many run now. | Select a job to read its log and its report links |
| **Overview** (`#/admin/demo/<id>/overview`) | Demo | The name and story of the demo. **Environment <name>**: its selected environment, with **Create environment** (when it has none), **Start** or **Stop**, and its local links. Then the panel of its plug-in (`buildEnvPanel`): its API, its parts, its demo accounts. Then **Services in <environment>** (each part that a virtual service replaces, or "Every part: Local"), **Recent activity** (its last 4 jobs), and **Links**, grouped by product: BlazeMeter (the project, API Monitoring), Perfecto (the Autonomous Testing app, Smart Reporting), Code and pipelines. | `env up --demo <id> --name N`, `env up|down --name N` |
| **Apps** (`#/admin/demo/<id>/apps`) | Demo | What the plug-in adds below its stack panel: the front ends that run on this Mac (Perfectum: the Demo Apps). The page shows only for a demo that has them. | The commands of the plug-in |
| **Services** (`#/admin/demo/<id>/services`) | Demo | **Parts of the stack: local or virtual**: one card for each part that a virtual service can replace, in the words of the diagram (DriveLink: Mobile API, Care API, Upstream dependencies, battery-insights-service). Each card offers the local service (or **Built-in stand-in**) and **Virtual**, marked **Now** or **New**, with the status of the virtual service and a **Start** button. The bar at the bottom applies all changes together. Then the virtual services of the demo in BlazeMeter, with Start and Stop (DriveLink: also Reset). | `env up <seam flags> …` (only what changes restarts); `env vs start|stop|reset <key>` |
| **Tests** (`#/admin/demo/<id>/tests`) | Demo | One row for each test, grouped by tool: BlazeMeter, Perfecto, test data, this machine, GitHub Actions. Each row shows why it cannot run now, the result of its last run, and links: the test in BlazeMeter and its last report, both API Monitoring buckets and their tests with the last result, Autonomous Testing and Smart Reporting, the BlazeMeter test with Test Data, and the GitHub workflows. The last results come from `GET /api/reports` (cached for 2 minutes). | API Monitoring, a BlazeMeter load test, a Perfecto AI suite, a data pack, API tests (pytest), the contract checks, the full GitHub pipeline |
| **Isolated services** (`#/admin/demo/drivelink/parts`) | Demo (DriveLink) | care-bff, vehicle-service, Care Console 2.0 and no-gateway, each alone and outside the environments, with the virtual services that answer for what it calls. **Select** on no-gateway shows that setup on the diagram and the admin pages (the front ends call the virtual services directly). | `env isolate`, `env down`, the isolated test suites |
| **Activity** (`#/admin/demo/<id>/activity`) | Demo | The jobs of this demo in this session. The nav shows how many run now. | Select a job to read its log and its report links |

The page asks before each action that costs something or removes something: a BlazeMeter load test, a Perfecto device run, the GitHub pipeline, stop, reset, and close of the public URL.

## What it needs

| For | It needs | Where it comes from |
| --- | --- | --- |
| Everything | Python 3.9+, Docker | This machine |
| Tests in Python | `uv` | The page runs `uv run --with …`, so no virtual environment is necessary |
| Virtual services, BlazeMeter tests | `api-key.json` (BlazeMeter API key: `id`, `secret`) | `SECRETS_DIR` (gitignored there) |
| API Monitoring | `api-testing-trigger-url.txt`, `api-testing-token.txt` | `SECRETS_DIR` (gitignored there) |
| Perfecto AI suites | `pat-api-token.txt` (the plain PAT API token; the page sends `Authorization: Bearer <token>`), or the full header value in `pat-authorization.txt` or the environment variable `PAT_AUTHORIZATION`. Without one of them, the page starts the suite through the workflow "DriveLink · Run tests" of this repository. | `SECRETS_DIR` (gitignored there) |
| Full pipeline | A signed-in `gh` (`gh auth login`) | GitHub CLI |
| Public URL | `cloudflared` and an environment with random secrets | Homebrew |
| Perfectum Demo Apps | `control.local.properties` in this repository (gitignored): `PERFECTUM_WEBAPP_DIR` and `PERFECTUM_MOBILEAPP_DIR`, the folders of the two Demo Apps. Node and npm for the web app; the Android SDK (`local.properties` of the app) for the Android app. The same keys in the process environment win. | This machine |
| Perfectum APK upload | The Perfecto token (`perfecto.properties` or `perfecto-api-key.json`) and a repository folder: `PERFECTUM_PERFECTO_FOLDER` in `control.local.properties`, else `PERFECTO_REPO_FOLDER` in `perfecto.properties` | `SECRETS_DIR` (gitignored there) |
| Perfectum cloud service | `PERFECTUM_API_VS_URL` in `secrets.properties` (written by `build.py apply`) | `SECRETS_DIR` (gitignored there) |

A row whose setting is missing is disabled. Its tooltip says what is missing.

## Safety

- The server binds `127.0.0.1` only. It refuses a request with another `Host` header, a POST from another origin, and a POST without the header `X-Demo-Control: 1`.
- The page can run only the actions in the action catalog of [control/server.py](control/server.py), the demo plug-ins (`control.server` of each demo.json) and the `tests` and `resets` commands of the manifests. There is no free command.
- The server reads the keys from the gitignored key files in `SECRETS_DIR`. It never sends a key, a token or a virtual service endpoint to the page. Before it stores a log line, it replaces each known secret value with `••••` and each virtual service endpoint with `<virtual service endpoint>`.
- `env key` is not an action. The API tests get the test data key from the server directly.
- The data pack manifests in the log have the passwords of the pack users. These users exist only in the demo environment, and the pack TTL is 120 minutes.

## Files

| File | Content |
| --- | --- |
| [control/server.py](control/server.py) | The HTTP server, the state collector, the action catalog and the jobs. Standard library only. |
| [control/static/index.html](control/static/index.html) | The page |
| [control/static/map.js](control/static/map.js) | The live system map: the lanes, the product column, the overview and detail views, and the animations |
| [control/static/app.js](control/static/app.js) | Polling, the controls, the log drawer and the job animations |
| [control/demo_manifests.py](control/demo_manifests.py) | Reads the demo manifests (`demo.json`), loads their server plug-ins, and runs the generic demo actions |
| [control/static/demo-kit.js](control/static/demo-kit.js) | The generic admin panels of a demo with a manifest: its stack, seams, virtual services, tests, resets, Perfecto |
| [control/static/style.css](control/static/style.css) | The styles, light and dark |
| [bin/control](bin/control) | The launcher |
| [bin/env.py](bin/env.py), [bin/env](bin/env) | The environment engine. It knows no demo: it reads the `environment` and `env` sections of each demo. An environment belongs to one demo. |
| [.github/workflows/](.github/workflows/) | The pipelines that you start by hand: `perfectum-tests.yml` (**Perfectum · Tests**), `drivelink-run-tests.yml` (**DriveLink · Run tests**), `drivelink-blazemeter-tests.yml` (**DriveLink · BlazeMeter tests**) |
| [ci/vs_ready.py](ci/vs_ready.py), [ci/pat_suite.py](ci/pat_suite.py) | The steps that the pipelines share: make sure that a virtual service runs and answers (and start it); run a Perforce Autonomous Testing suite and wait for it |

## API

| Method and path | Result |
| --- | --- |
| `GET /api/state` | Environments, containers, health, tunnels, private location, tool settings (present or not), jobs |
| `GET /api/vs[?refresh=1]` | The status of the virtual services of every demo manifest (cached 45 s) |
| `GET /api/reports[?refresh=1]` | The last results of the BlazeMeter tests and the API Monitoring tests (cached 2 min) |
| `GET /api/catalog` | The tests, suites, templates, parts and virtual services that the page can run |
| `POST /api/actions/{name}` | Start an action. Body: its parameters. Answer `202` with the job, `409` when the same target is busy, `400` for a bad parameter. |
| `GET /api/jobs/{id}?since=N` | The job and its log lines from line `N` |
| `POST /api/jobs/{id}/cancel` | Stop the command of a job |

Actions. Each action runs one CLI command, so everything that the page does, you can also do in a terminal. The
first line of the job log is that command.

| Action | CLI command |
| --- | --- |
| `env.up`, `env.down`, `env.reset`, `env.logs` | `bin/env up|down|reset|logs --name N …` |
| `env.expose` (`stop: true` to close) | `bin/env expose --name N --apply`, `bin/env expose --name N --stop` |
| `vs.start`, `vs.stop`, `vs.reset` | `bin/env vs start|stop|reset <key>` (`bin/env vs list`, `bin/env vs status`) |
| `env.create` (`demo`, `name`) | `bin/env up --demo <id> --name N` (a new environment of one demo) |
| `demo.modes` | `bin/env up --name N <seam flag> <value> …` |
| `demo.test`, `demo.reset`, `demo.run` | `bin/env run <demo> <key> [--name N] [--<param> <value>]`. An option of a param is a value, or an object `{"value", "label", …}`: the page shows the label, the CLI takes the value. |
| DriveLink: `env.modes`, `env.pack`, `part.up`, `part.down` | `bin/env up …`, `bin/env pack <template>`, `bin/env isolate <part>`, `bin/env down --name iso-<part>` |
| DriveLink: `test.api`, `test.part`, `test.conformance`, `bzm.run`, `apimon.run`, `pat.run`, `pipeline.run` | `bin/env run drivelink api|part-<part>|conformance-<which>|bzm --test <id>|apimon|pat --suite <id>|pipeline`. Without a PAT token, `pat` starts the workflow "DriveLink · Run tests" of this repository; `pipeline` starts "Continuous testing" of the DriveLink repository. Both follow the GitHub run to its end. |

**The virtual service gate.** `bin/env run` stops a command when a virtual service that it relies on is not
`RUNNING`, and names the command that starts it. The page shows the same reason on the row and disables it
(`bin/vs_gate.py`, one rule for both). A command relies on: its `vs` list; each `{vs:<key>}` in its `run`, `envVars`
or `cwd`; the virtual services that a part calls, for each `{partPort:<part>}` (the `urlSecret` of each virtual service
in the `secrets` of the part); the `vs` list of the option chosen for a param (an option object
`{"value", "label", "vs"}`); and, with `"needs": "env"`, the virtual services that the seams of its demo use in that
environment (a seam option with `vs`, or the `vs` map `{value: [keys]}` of a seam with `values`). `GET /api/state`
gives these last ones for each environment and demo (`demos.<id>.vs`).

Arcwell Health and Perfectum have no actions of their own: the page runs their tests, resets and commands with
`demo.test`, `demo.reset` and `demo.run`.

## Measured

On 2026-11-23, with `drivelink` (port 18080) and `drivelink-vs` (port 18081) running. On 2026-12-01 these two environments were renamed to `dev` and `staging`.

| Check | Result |
| --- | --- |
| `GET /api/state` | 5 environments, 14 of 14 containers in each full environment, gateway `200`, tunnel of `drivelink-vs` open (`200`), private location agent running |
| `GET /api/vs` | 11 of 11 virtual services `RUNNING`, in less than 1 s |
| Action `env.logs` (gateway of `drivelink`) | Passed, 152 lines |
| Action `env.pack` (`ev-owner` in `drivelink`) | Passed, pack `READY` in less than 1 s |
| Action `test.api` on `drivelink` | Passed: 174 passed, 1 skipped, in 7 s |
| POST without the control header | `403` |
| A secret or an endpoint in `/api/state` | None found |
| Action `env.modes` on `drivelink`: app `/v1` and Care API virtual, then back to services | Passed, 10 s and 9 s. `/v1/vehicles/{vin}/status` answered by route `vehicles-virtual`, `/care/api/info` by `care-api-virtual`, `/care/` and `/care/next/` stayed on care-bff and care-console-next. Care Console 2.0 sign-in worked in a browser against `drivelink-care-api`. |

On 2026-11-23, `iso-no-gateway` (port 18093): Care Console 2.0 signed in, searched, opened the Customer 360, sent Unlock and signed out in a browser. Every Care API call went from the browser to `drivelink-care-api` with a bearer token and no cookie. `/care/api/info` on port 18093 answers `404`: no DriveLink server forwards an API call.

On 2026-11-30, Perfectum, with `drivelink` running and Perfectum on: `/api/state` shows the Patient API healthy, the Web Demo App running on the cloud service, the Android Demo App with its APKs and one emulator; no virtual service endpoint in `/api/state`. The reset of Demo Patient `shart` (now `env run perfectum reset-patients`): passed in `drivelink` and in the cloud service, under 1 s each.

Not run from the page yet: the other Perfectum actions (on/off, Real/Virtual, Reseed, the conformance suites, the Web Demo App and Android Demo App actions, the upload to Perfecto).

Not run from the page yet (DriveLink): BlazeMeter load tests, Perfecto suites, the GitHub pipeline, the virtual service stop and reset, `env up`, `env down`, `env reset`, and the tunnel actions.

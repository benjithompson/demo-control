# Glossary

The words that Demo Control, its page and its docs use. One word has one meaning.

| Term | Meaning | Not |
| --- | --- | --- |
| **Demo Control** | The one system that manages all demos on this machine: the diagram, the admin console and the environment engine (`bin/env`). | — |
| **Demo** | One demo with its own story, its own repository, its own `demo.json` and its own diagram: DriveLink, Arcwell Health or Perfectum. A demo refers to no other demo. | "App". An app is a front end of a demo, for example the DriveLink app or the Perfectum Web Demo App. |
| **Environment** | One running copy of the stack of one demo on this machine: one Docker Compose project, with its own address (port), passwords, test data and public URL. A demo can have several environments, like dev and staging. The name is unique over all the demos. | A copy of several demos. |
| **Stack** | The back end of one demo in one environment: its gateway, its local services and its data stores, and for each part a local service or a virtual service. | — |
| **Contract** | The rules that every demo follows, so that every demo has the same settings and the same pages: [AGENTS.md](AGENTS.md), [schema/demo.schema.json](schema/demo.schema.json), checked by `bin/env check`. | — |
| **Standard section** | A section of `demo.json` that every demo can fill and that Demo Control draws the same way for every demo: `blazemeter`, `perfecto`, `apiMonitoring`, `pipelines` (they become tests), and `accounts`, `virtualServices`, `environment.packs.templates`, `links`. An empty one says on the page which field fills it. | A setting in the plug-in code of one demo. |
| **Pipeline** | A GitHub Actions workflow of a demo in this repository (`.github/workflows/<id>-*.yml`, named **<Demo> · …**). It checks out the repository of its demo. A pipeline that a push to the demo starts stays in the demo repository. | — |
| **Part** | A piece of a stack that a virtual service can replace, for example the Mobile API or the Patient API. The manifest calls it a seam (`env.seams`). | — |
| **Local service** | A container of a stack on this machine. A **built-in stand-in** is a local service that gives simple fixed answers in place of another company's system (`upstream-sim`, `arcwell-partner-sim`). | — |
| **Virtual service** | A BlazeMeter Service Virtualization service that answers in place of a part. It runs in BlazeMeter, not on this machine. | — |
| **Isolated service** | One part of a demo that runs alone, outside the environments, with virtual services for everything that it calls (`env isolate`). no-gateway is the isolated setup of DriveLink in which the front ends call the virtual services directly. | An environment. |
| **Test** | A command in the `tests` of a manifest, including the tests that the standard sections make: a BlazeMeter test (`bzm`), a Perfecto AI suite (`pat`), an API Monitoring bucket (`apimon`) and each pipeline. The Tests page runs each one in one of six sections. | — |
| **Reset** | A command that brings the data of a demo back to its seed data (`resets` of a manifest). **Reset test data** on the Environments page resets the data of one environment. | — |
| **Job** | One run of an action from the page. The Activity pages list the jobs: every job on the workspace page, the jobs of one demo on its own page. | — |
| **Workspace page** | A page of the admin console for every demo: Demos, Environments, Tools and keys, Activity. | — |
| **Demo page** | A page of the admin console for the selected demo only: Overview, Apps, Services, Tests, Isolated services, Activity. The **Services** page shows the parts of the stack of the demo, each local or virtual. | "Stack page". The stack is shown on the Overview (its environment and its health) and on Services (its parts). |
| **Link of a demo** | An address outside Demo Control where the tests, the reports or the code of one demo live: its BlazeMeter project, its Autonomous Testing app, Smart Reporting, GitHub. From the manifest (`repo`, `pipelines`, `blazemeter.project`, `perfecto.application`, `apiMonitoring`, `links`). | — |

## Environment names

| Name | Demo | Purpose | Passwords | Public URL |
| --- | --- | --- | --- | --- |
| `dev` (port 18080, the default port of DriveLink) | DriveLink | Development and tests on this machine | Demo passwords from the DriveLink env file | Not possible |
| `staging` (port 18081) | DriveLink | Customer demos with Perfecto devices and BlazeMeter cloud engines | Random | Yes |
| `perfectum` (port 18100) | Perfectum | Its Patient API as the local service of the Demo Apps | Random | When needed |
| `arcwell` (port 18200) | Arcwell Health | Tests and demos on this machine | Random | When needed |

Before 2026-12-02, Arcwell Health and Perfectum ran inside the DriveLink environments as add-on demos. Before 2026-12-01, `dev` had the name `drivelink` and `staging` had the name `drivelink-vs`. Those names came from the time when DriveLink was the only demo. Old measurement records keep the old names.

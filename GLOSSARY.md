# Glossary

The words that Demo Control, its page and its docs use. One word has one meaning.

| Term | Meaning | Not |
| --- | --- | --- |
| **Demo Control** | The one system that manages all demos on this machine: the diagram, the admin console and the environment engine (`bin/env`). | — |
| **Demo** | One demo with its own story, its own `demo.json` and its own diagram: DriveLink, Arcwell Health or Perfectum. | "App". An app is a front end of a demo, for example the DriveLink app or the Perfectum Web Demo App. |
| **Base demo** | The demo with `"base": true` (DriveLink). Its manifest has the `environment` section, and its stack is always on. | — |
| **Environment** | One running copy of the demos on this machine: one Docker Compose project, with its own address (port), passwords, test data and public URL. Environments differ by purpose, like dev and staging, not by demo. | One environment for each demo. |
| **Shared platform** | The containers of an environment that every stack uses: the gateway, Postgres, MongoDB, Redis and Kafka. | Part of DriveLink. |
| **Stack** | The back end of one demo in one environment: its local services, and for each part a local service or a virtual service. The stack of an add-on demo is on or off in each environment. A change to one stack does not change another stack. | — |
| **Part** | A piece of a stack that a virtual service can replace, for example the Mobile API or the Patient API. The manifest calls it a seam (`env.seams`). | — |
| **Local service** | A container of a stack on this machine. A **built-in stand-in** is a local service that gives simple fixed answers in place of another company's system (`upstream-sim`, `arcwell-partner-sim`). | — |
| **Virtual service** | A BlazeMeter Service Virtualization service that answers in place of a part. It runs in BlazeMeter, not on this machine. | — |
| **Isolated service** | One part of a demo that runs alone, outside the environments, with virtual services for everything that it calls (`env isolate`). no-gateway is the isolated setup of DriveLink in which the front ends call the virtual services directly. | An environment. |
| **Test** | A command or a suite in the `tests` of a manifest, or a BlazeMeter, Perfecto, API Monitoring or GitHub test that the Tests page links to. | — |
| **Reset** | A command that brings the data of a demo back to its seed data (`resets` of a manifest). **Reset test data** on the Environments page resets the whole environment. | — |
| **Job** | One run of an action from the page. The Activity pages list the jobs: every job on the workspace page, the jobs of one demo on its own page. | — |
| **Workspace page** | A page of the admin console for every demo: Demos, Environments, Tools and keys, Activity. | — |
| **Demo page** | A page of the admin console for the selected demo only: Overview, Apps, Services, Tests, Isolated services, Activity. The **Services** page shows the parts of the stack of the demo, each local or virtual. | "Stack page". The stack is shown on the Overview (on or off) and on Services (its parts). |
| **Link of a demo** | An address outside Demo Control where the tests, the reports or the code of one demo live: its BlazeMeter project, its Autonomous Testing app, Smart Reporting, GitHub. From the manifest (`blazemeter.project`, `perfecto.autonomous`, `links`). | — |

## Environment names

| Name | Purpose | Passwords | Public URL |
| --- | --- | --- | --- |
| `dev` (port 18080) | Development and tests on this machine | Demo passwords from the base env file | Not possible |
| `staging` (port 18081) | Customer demos with Perfecto devices and BlazeMeter cloud engines | Random | Yes |

Before 2026-12-01, `dev` had the name `drivelink` and `staging` had the name `drivelink-vs`. Those names came from the time when DriveLink was the only demo. Old measurement records keep the old names.

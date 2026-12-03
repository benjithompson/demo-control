---
name: new-demo
description: Onboard a new demo into Demo Control, from the first questions to a merged pipeline run. Use when the user wants to add, create, scaffold or onboard a demo, or to bring an existing demo repository under Demo Control.
---

# Onboard a new demo

The **contract** is [AGENTS.md](../../../AGENTS.md) (rules, standard sections) and
[schema/demo.schema.json](../../../schema/demo.schema.json) (every field, with a description). Read both before
step 2. This skill is the sequence; it does not restate the contract. A step is done only when its **done when** holds.

Names used below: `<id>` is the demo id; `<owner>/<repo>` is its GitHub repository; `<dir>` is the folder
`../<repo>` next to demo-control. The branch is `feat/<id>-demo` in both repositories.

## 1. Ask, in one list

Send the user one message with every question below, numbered, each with the default you will use. Wait for one
answer. After it, ask again only when an answer blocks a step.

1. **Name and id.** Display name, short name, id (default: the name in lower case with `-`).
2. **Story.** The tagline (one line) and who uses the demo: the users, the front ends, the business problem.
3. **Stack.** The services, the data stores, the front ends. Which parts a virtual service can replace (the seams),
   which of them are systems of other companies, and which virtual services exist in BlazeMeter already.
4. **Products.** For each, the ids or "not yet": BlazeMeter (project, test ids), Perfecto (Autonomous Testing
   application, environments, suites), API Monitoring (bucket keys, the trigger key file), pipelines (what runs in CI).
5. **Repository.** `<owner>/<repo>` on GitHub (default: `benjithompson/<id>-demo`, public), and whether you may create it.
6. **Port.** The default gateway port (default: the next free block of 100 after the default ports that
   `bin/env demos` lists; the environments of a demo take ports inside its own block).
7. **Demo accounts.** The sign-ins that a presenter uses (default: one synthetic user, `demo-password`).

Done when: every question has an answer or an accepted default.

## 2. Scaffold

```
bin/new-demo <id> --name "<Name>" --short "<Short>" --tagline "<tagline>" --repo <owner>/<repo> --port <port> --dir ../<repo>
```

It makes `<dir>` (a git repository, files staged, no commit) and `.github/workflows/<id>-tests.yml` here
(`--no-workflow` is for the CI check only). `<dir>` must be under `/Users`: Docker Desktop cannot mount files from
`/private/tmp`, so a stack there starts with an empty gateway. The `bin/env` of the demo finds the engine at
`../demo-control`; from any other folder, set `DEMO_CONTROL_DIR`.

Done when: `bin/env check <dir>` reports `contract ok`.

## 3. Register and run the skeleton

- Add `<dir>` (absolute) to the `DEMO_DIRS` line of `control.local.properties` (`:` between folders). Edit only that
  line: the file holds local keys. Never print the file. A `DEMO_DIRS` environment variable overrides the file: unset
  it, or test with it instead of an edit.
- Add `<owner>/<repo>` to `DEMOS` in [.github/workflows/contract.yml](../../../.github/workflows/contract.yml)
  (`<owner>/<repo>:<folder>` when `demo.json` is not at the root).

```
bin/env up --demo <id>
bin/env run <id> api
```

Done when: `bin/env demos` lists the id, and both commands exit 0.

## 4. Build the demo

Replace the template with the answers of step 1, in `<dir>`:

- **Stack:** `services/`, `compose.yml`, the routes in `gateway/entrypoint.sh`. Remove the template route `/items`, its
  test and the `env.links` entry "Items" when the demo has no such route.
- **Seams:** the option values are `services` (a local service of the demo) or `local` (a built-in stand-in for a
  system of another company), and `virtual`. Keep a seam only when its virtual service exists: add it to
  `virtualServices`, put its key in the `vs` of the option `virtual`, and its URL in the gitignored
  `secrets.properties` under the key that both `virtualServices[].urlSecret` and the `env.vars[].secret` of that seam
  name. Without a virtual service, remove the seam and its `env.vars` entry (`bin/env check` then warns).
- **Texts:** `accounts`, `env.about`, `environment.summary` (printed by `bin/env up`), `environment.publicLinks`.
- **Tests and products:** `tests`, then each standard section that the user gave ids for.
- **Pages:** the parts and texts of `control/map.js` and `control/module.js`; the README and the "Where things live"
  table of the `AGENTS.md` of the demo.

```
bin/env check <id>
bin/env up --demo <id>
bin/env run <id> <key>        # each key of "tests" (bin/env run <id> lists them)
grep -rniE "<every id and name from bin/env demos, except this demo>" <dir> --exclude-dir=.git
```

Done when: the check has no error and every warning is a section the user chose to leave empty; `up` and each test
exit 0, except the tests of `pipelines` (they run only after the merge, step 6); the grep finds nothing.

## 5. Check the pages

`bin/control` reads `DEMO_DIRS` only when it starts: stop the running server (port 18000), start `bin/control` again,
then open the demo in a browser: the diagram (both views, both levels) and Overview, Services, Tests, Isolated services
and Activity.

Done when: every page renders with no console error, and each Run button either runs or names its missing need.
Select Run only on tests that use no paid time and no GitHub Actions: not BlazeMeter, Perfecto or pipeline rows,
unless the user says so.

## 6. Ship

- Ask before you create the GitHub repository or push. Then, on branch `feat/<id>-demo` in both repositories:
  - the demo repository: commit, push, open its pull request;
  - demo-control: the pipeline, `contract.yml`, a row for the demo in the demo table of [README.md](../../../README.md)
    and in the environment names of [GLOSSARY.md](../../../GLOSSARY.md); open its pull request. Its check
    **Demo contract** reads the demo branch of the same name.
- Merge order: the demo repository first, then demo-control. **Demo contract** on main reads the main of every demo,
  so it fails while a demo is not merged; run it again after both merges.
- A workflow that you start by hand runs only from main: after the merge, run the pipeline of the demo once from its
  Tests page (or `gh workflow run <id>-tests.yml -R benjithompson/demo-control`).

Done when: both pull requests are merged, **Demo contract** passes on main, and the pipeline of the demo passed once.

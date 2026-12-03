#!/usr/bin/env python3
"""Run a Perfecto AI suite (Perforce Autonomous Testing) of a demo: on this machine with a PAT token, else through
the pipeline of the demo in GitHub Actions.

Owner: Platform Engineering. Standard library and the GitHub CLI (gh). Demo Control runs it for the "perfecto"
section of a demo manifest (bin/env run <demo> pat --suite <id> [--environment <id>]).

Environment (bin/env sets them from the manifest and the key files in SECRETS_DIR):
  PAT_AUTHORIZATION or PAT_API_TOKEN   the PAT token. With one of them, ci/pat_suite.py runs here.
  PAT_CLOUD, PAT_APPLICATION_ID, PAT_SUITE_ID, PAT_ENVIRONMENT_ID   the run
  PAT_SUITES, PAT_ENVIRONMENTS         JSON {id: name}, for the labels of the workflow inputs
  PAT_WORKFLOW                         the workflow of the demo that runs a suite (perfecto.workflow.file)
  PAT_WORKFLOW_REPO                    optional: its repository (default: Demo Control)
  PAT_WORKFLOW_FIELDS                  JSON {input: value}; "{suite}" and "{environment}" become "<id> · <name>"
  TIMEOUT_S                            optional, for the run on this machine
Exit code: that of the suite run (0 = every test run passed).
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from gh_workflow import fail, run_workflow, say  # noqa: E402


def label(kind: str, value: str) -> str:
    names = json.loads(os.environ.get(f"PAT_{kind.upper()}S") or "{}")
    return f"{value} · {names[value]}" if names.get(value) else value


def main() -> int:
    suite, envid = os.environ.get("PAT_SUITE_ID", ""), os.environ.get("PAT_ENVIRONMENT_ID", "")
    if not (suite and envid and os.environ.get("PAT_APPLICATION_ID")):
        fail("Set PAT_APPLICATION_ID, PAT_SUITE_ID and PAT_ENVIRONMENT_ID (the perfecto section of demo.json).")
    if os.environ.get("PAT_AUTHORIZATION") or os.environ.get("PAT_API_TOKEN"):
        say(f"Suite {label('suite', suite)}, environment {label('environment', envid)}: on this machine, with the PAT token.")
        return subprocess.run([sys.executable, str(HERE / "pat_suite.py")]).returncode
    wf = os.environ.get("PAT_WORKFLOW", "")
    if not wf:
        fail("No PAT token here (pat-api-token.txt or pat-authorization.txt in SECRETS_DIR), and the demo has no "
             "perfecto.workflow to run the suite in GitHub Actions.")
    say(f"Suite {label('suite', suite)}: no PAT token here, so GitHub Actions runs it ({wf}).")
    fields = {k: str(v).replace("{suite}", label("suite", suite)).replace("{environment}", label("environment", envid))
              for k, v in json.loads(os.environ.get("PAT_WORKFLOW_FIELDS") or "{}").items()}
    return run_workflow(wf, fields, os.environ.get("PAT_WORKFLOW_REPO", ""))


if __name__ == "__main__":
    sys.exit(main())

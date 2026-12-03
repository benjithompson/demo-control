#!/usr/bin/env python3
"""Start a GitHub Actions workflow on main and follow its run to the end.

Owner: Platform Engineering. Standard library and the GitHub CLI (gh). Demo Control runs it for each entry of the
"pipelines" section of a demo manifest (bin/env run <demo> <pipeline key>), and pat_run.py uses it when this machine
has no PAT token.

    python3 ci/gh_workflow.py --workflow perfectum-tests.yml [--repo OWNER/NAME] [-f key=value ...]

Without --repo, the workflow is in the repository of Demo Control (the git remote "origin" of this folder).
Exit code: that of the run (0 = success), 1 when the run cannot start.
"""
from __future__ import annotations

import argparse
import calendar
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # the demo-control repository


def say(t: str) -> None:
    print(t, flush=True)


def fail(t: str) -> None:
    print(f"error: {t}", file=sys.stderr, flush=True)
    sys.exit(1)


def gh(*args: str, capture: bool = False) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(["gh", *args], cwd=ROOT, text=True, capture_output=capture)
    except FileNotFoundError:
        fail("The GitHub CLI (gh) is not installed.")


def run_workflow(name: str, fields: dict[str, str], repo: str = "") -> int:
    """Start the workflow on main (of repo, else of Demo Control), then follow its run. Returns the exit code of the run."""
    if gh("auth", "status", capture=True).returncode:
        fail("gh is not signed in: run gh auth login.")
    where = ["-R", repo] if repo else []
    argv = ["workflow", "run", name, "--ref", "main", *where] + [a for k, v in fields.items() for a in ("-f", f"{k}={v}")]
    say("$ gh " + " ".join(argv))
    if gh(*argv).returncode:
        return 1
    say("Waiting for GitHub to start the run …")
    for _ in range(12):
        time.sleep(5)
        out = gh("run", "list", "--workflow", name, *where, "--limit", "1", "--json", "databaseId,url,createdAt,event",
                 capture=True).stdout
        runs = json.loads(out or "[]")
        if runs and runs[0].get("event") == "workflow_dispatch" and \
                time.time() - calendar.timegm(time.strptime(runs[0]["createdAt"].replace("Z", ""), "%Y-%m-%dT%H:%M:%S")) < 120:
            say(f"Run: {runs[0]['url']}")
            return gh("run", "watch", str(runs[0]["databaseId"]), *where, "--exit-status", "--interval", "20").returncode
    fail("GitHub did not show the run. Open the Actions page of the repository.")
    return 1


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--workflow", required=True, help="the workflow file, for example perfectum-tests.yml")
    ap.add_argument("--repo", default="", help="OWNER/NAME; default: the repository of Demo Control")
    ap.add_argument("-f", dest="fields", action="append", default=[], help="an input of the workflow: key=value")
    a = ap.parse_args()
    fields = dict(x.split("=", 1) for x in a.fields if "=" in x)
    return run_workflow(a.workflow, fields, a.repo)


if __name__ == "__main__":
    sys.exit(main())

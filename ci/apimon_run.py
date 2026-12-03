#!/usr/bin/env python3
"""Run a BlazeMeter API Monitoring bucket through its trigger URL and wait for the result of each test.

Owner: Platform Engineering. Standard library only. Demo Control runs it for the "apiMonitoring" section of a demo
manifest (bin/env run <demo> apimon), and the pipelines of the demos run it too.

Environment:
  BZM_APITEST_TRIGGER_URL  trigger URL of the bucket (bucket settings -> Trigger URL)
  BZM_APITEST_TOKEN        API Monitoring access token (to read the results)
  BZM_APITEST_BUCKET       optional: the bucket key, when the trigger answer has none
  TIMEOUT_S                optional, default 300

A result that is not there yet (HTTP 404 or a 5xx answer right after the trigger) counts as "still running": the
script asks again until TIMEOUT_S.

Exit 0 = every test passed, 1 = a test failed or timed out, 2 = settings missing.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request

API = "https://api.runscope.com"


def request(method: str, url: str, token: str | None = None) -> dict:
    req = urllib.request.Request(url, method=method, headers={"Accept": "application/json"})
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)


def summary(lines: list[str]) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a") as out:
            out.write("\n".join(lines) + "\n")


def main() -> int:
    trigger = os.environ.get("BZM_APITEST_TRIGGER_URL", "")
    token = os.environ.get("BZM_APITEST_TOKEN", "")
    if not trigger or not token:
        print("Set BZM_APITEST_TRIGGER_URL and BZM_APITEST_TOKEN.", file=sys.stderr)
        return 2
    deadline = time.time() + int(os.environ.get("TIMEOUT_S", "300"))

    runs = request("POST", trigger)["data"]["runs"]
    print(f"Started {len(runs)} API test(s).")
    results: dict[str, dict] = {}
    while time.time() < deadline:
        for run in runs:
            if run["test_run_id"] in results:
                continue
            bucket = run.get("bucket_key") or os.environ.get("BZM_APITEST_BUCKET", "")
            if not bucket:
                print("The trigger answer has no bucket key. Set BZM_APITEST_BUCKET.", file=sys.stderr)
                return 2
            url = f"{API}/buckets/{bucket}/tests/{run['test_id']}/results/{run['test_run_id']}"
            try:
                data = request("GET", url, token)["data"]
            except urllib.error.HTTPError as e:
                if e.code == 404 or e.code >= 500:  # the run is not readable yet: ask again
                    continue
                raise
            if data.get("result") in ("pass", "fail"):
                results[run["test_run_id"]] = data
                print(f"  {data['result'].upper():4}  {run['test_name']}  "
                      f"({data.get('assertions_passed', 0)}/{data.get('assertions_defined', 0)} assertions)")
        if len(results) == len(runs):
            break
        time.sleep(5)

    rows = ["### API Monitoring (BlazeMeter)", "",
            "| Test | Result | Assertions | Report |", "| --- | --- | --- | --- |"]
    ok = len(results) == len(runs)
    for run in runs:
        data = results.get(run["test_run_id"])
        result = data["result"] if data else "timeout"
        ok = ok and result == "pass"
        asserts = f"{data.get('assertions_passed', 0)}/{data.get('assertions_defined', 0)}" if data else "-"
        rows.append(f"| {run['test_name']} | {'✅' if result == 'pass' else '❌'} {result} | {asserts} "
                    f"| [run]({run.get('test_run_url', '')}) |")
    summary(rows + [""])
    if not ok:
        print("API tests failed or timed out.", file=sys.stderr)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

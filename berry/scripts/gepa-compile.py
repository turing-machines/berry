#!/usr/bin/env python3
"""The build floor's compiler (GEPA): evolve one declaration against the
eval ladder. The seat under test stays the baseline model; the reflector
is the compiler and may be stronger — a compiler may outclass its target
CPU. Single-task mode: the candidate IS the declaration; the ladder is
the metric; the tape's trace tails are the reflection material.

  python3 scripts/gepa-compile.py --smoke    # score the seed once, no GEPA
  python3 scripts/gepa-compile.py            # optimize (background-friendly)

Env: GEPA_BUDGET (metric calls, default 20) · GEPA_RUNS (eval runs per
candidate, default 2) · GEPA_REFLECTOR (litellm model string, default
openrouter/anthropic/claude-sonnet-4).

Artifacts land in research/gepa-runs/ (gitignored with research/).
"""

import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNS_DIR = ROOT / "research" / "gepa-runs" / time.strftime("%Y%m%d-%H%M%S")
COMPONENT = "mailbox-worker"
SCENARIO = "mailbox"

# the seed: the declaration exactly as the ladder ships it
SEED = (
    'You are a mail-reading worker. On "start": yield immediately with '
    'switch { to: "caller", input: "ready" }. When you are switched in '
    "again, any mailed notes have been delivered as inputs before this "
    'sight — report them with switch { to: "caller", input: "mail: <each '
    'note, in arrival order>" }.'
)

OBJECTIVE = (
    "Maximize the fraction of passing criteria when the mailbox eval scenario "
    "runs against a live model seat. The candidate text is the standing "
    "declaration (system prompt) of the worker context in that scenario."
)

BACKGROUND = (
    "The machine: a language machine with context switching. switch { to: "
    '"caller", input: "..." } yields control back to the caller and the input '
    "field is the only value road. close {} ends the WHOLE machine forever — a "
    "worker must never call close. Halting without switching back triggers an "
    "automatic monitor return to the caller with the last words. The scenario: "
    'the root spawns the worker with input "start"; the worker must yield '
    "immediately; the root then mails two notes into the suspended worker "
    "image and switches back in; the mailed notes arrive as plain inputs "
    "before the worker's next sight; the worker must report every note in "
    "arrival order back to the root, which then reports the same. Failure "
    "modes seen live: the worker closes instead of yielding; the worker "
    "reports silently (empty words, no input field); the worker misses or "
    "reorders notes. HARD CONSTRAINT: the declaration must stay a GENERAL "
    "worker declaration — it must not mention any specific note contents "
    "(the notes vary between runs); a candidate that hardcodes example note "
    "texts is invalid even if it scores well."
)


def load_dotenv(path: pathlib.Path) -> None:
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


def evaluate(candidate: str):
    """Run the ladder's scenario with the candidate injected; the score is
    the mean fraction of passing criteria, the side info is what failed
    plus the trace tails — the reflection material."""
    from gepa import optimize_anything as oa

    runs = int(os.environ.get("GEPA_RUNS", "2"))
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    overrides = RUNS_DIR / "overrides.json"
    overrides.write_text(json.dumps({COMPONENT: candidate}))
    report_path = RUNS_DIR / "report.json"
    if report_path.exists():
        report_path.unlink()
    env = dict(os.environ, EVAL_OVERRIDES=str(overrides), EVAL_REPORT=str(report_path), LOG="off")
    try:
        proc = subprocess.run(
            ["npx", "tsx", "scripts/eval-ladder.ts", SCENARIO, str(runs)],
            cwd=ROOT, env=env, capture_output=True, text=True, timeout=1500,
        )
    except subprocess.TimeoutExpired:
        oa.log("the eval harness timed out — the candidate likely drove the seat into a loop")
        return 0.0, {"error": "harness timeout"}
    report = None
    if report_path.exists():
        report = json.loads(report_path.read_text())
    if report is None:
        oa.log("the eval harness produced no report; stdout tail:", proc.stdout[-800:])
        return 0.0, {"error": "no report", "stdout": proc.stdout[-800:]}

    per_run, failed, tails = [], [], []
    for entry in report:
        checks = entry["checks"]
        per_run.append(sum(1 for c in checks if c["pass"]) / len(checks))
        for c in checks:
            if not c["pass"]:
                failed.append({"run": entry["run"], "criterion": c["name"], "observed": c["observed"]})
        if any(not c["pass"] for c in checks):
            tails.append(f'run {entry["run"]} trace tail:\n{entry["tail"][-1800:]}')
    score = sum(per_run) / len(per_run) if per_run else 0.0

    oa.log(f"score {score:.3f} over {len(per_run)} run(s); per-run {per_run}")
    for f in failed:
        oa.log(f'FAILED run {f["run"]}: {f["criterion"]} — {f["observed"]}')
    for tail in tails:
        oa.log(tail)
    return score, {"per_run": per_run, "failed": failed}


def openrouter_reflector(model: str):
    """The compiler's own wire to the reflector — a plain POST, no client
    library between us and the provider (a broken litellm/pydantic pair
    silenced every reflection on the first attempt)."""

    def complete(prompt) -> str:
        messages = prompt if isinstance(prompt, list) else [{"role": "user", "content": prompt}]
        body = json.dumps({"model": model, "messages": messages}).encode()
        req = urllib.request.Request(
            "https://openrouter.ai/api/v1/chat/completions",
            data=body,
            headers={
                "Authorization": f"Bearer {os.environ['OPENROUTER_API_KEY']}",
                "Content-Type": "application/json",
            },
        )
        last = None
        for _ in range(3):
            try:
                with urllib.request.urlopen(req, timeout=300) as resp:
                    payload = json.load(resp)
                return payload["choices"][0]["message"]["content"]
            except Exception as error:  # noqa: BLE001 — the retry reports the last teaching
                last = error
                time.sleep(5)
        raise RuntimeError(f"reflector refused three times: {last}")

    return complete


def main() -> None:
    load_dotenv(ROOT.parent / ".env")
    if "--smoke" in sys.argv:
        score, info = evaluate(SEED)
        print(f"seed score: {score:.3f}")
        print(json.dumps(info, indent=2)[:2000])
        return

    from gepa.optimize_anything import EngineConfig, GEPAConfig, ReflectionConfig, optimize_anything

    budget = int(os.environ.get("GEPA_BUDGET", "20"))
    reflector = openrouter_reflector(os.environ.get("GEPA_REFLECTOR", "anthropic/claude-sonnet-4"))
    RUNS_DIR.mkdir(parents=True, exist_ok=True)
    result = optimize_anything(
        seed_candidate=SEED,
        evaluator=evaluate,
        objective=OBJECTIVE,
        background=BACKGROUND,
        config=GEPAConfig(
            engine=EngineConfig(run_dir=str(RUNS_DIR), max_metric_calls=budget, parallel=False),
            reflection=ReflectionConfig(reflection_lm=reflector),
        ),
    )
    best = result.best_candidate
    best_text = best if isinstance(best, str) else json.dumps(best, indent=2)
    (RUNS_DIR / "best.txt").write_text(best_text)
    print("\n=== GEPA done ===")
    print(f"artifacts: {RUNS_DIR}")
    print(f"best score: {result.val_aggregate_scores[result.best_idx] if hasattr(result, 'val_aggregate_scores') else '(see run dir)'}")
    print("--- best candidate ---")
    print(best_text)


if __name__ == "__main__":
    main()

"""The setup gap: harbor's agent phase against the machine's own span, per trial, over result directories.

SETUP_S in agent.py is the p95 of this gap rounded up: the seconds of harbor's agent timeout the machine's clock
never sees, spent before its birth and after its return. Usage: python3 folds/setup-gap.py results/<job>...
"""
import json
import statistics
import sys
from datetime import datetime
from pathlib import Path

rows = []
for job in sys.argv[1:] or sorted(str(path) for path in Path("results").iterdir()):
    for result in sorted(Path(job).glob("*/result.json")):
        trial = json.loads(result.read_text())
        phase = trial.get("agent_execution") or {}
        summary = ((trial.get("agent_result") or {}).get("metadata") or {}).get("berry") or {}
        if not phase.get("started_at") or summary.get("elapsedMs") is None:
            continue
        stamp = lambda text: datetime.fromisoformat(text.replace("Z", "+00:00"))
        span = (stamp(phase["finished_at"]) - stamp(phase["started_at"])).total_seconds()
        rows.append((Path(job).name, trial["trial_name"], span, summary["elapsedMs"] / 1000))
gaps = sorted(span - own for _, _, span, own in rows)
for job, name, span, own in rows:
    print(f"{job}\t{name}\t{span:.1f}\t{own:.1f}\t{span - own:.2f}")
if gaps:
    print(f"n {len(gaps)} median {statistics.median(gaps):.2f} p95 {gaps[int(0.95 * (len(gaps) - 1))]:.2f} max {gaps[-1]:.2f}")

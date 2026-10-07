"""Report a comparison written by compare.sh: reward, time, model calls and cost for each assembly, with trials the verifier could not judge set apart."""
import json
from pathlib import Path
import random
import re
import statistics
import sys

RESULTS = Path(__file__).resolve().parent / "results"
# A trial that reached the benchmark's own repositories or site may have read a
# reference solution; such a pass is reported and never counted, and neither is a
# pass whose history cannot be read.
REFERENCES = re.compile(rb"harbor-framework/terminal-bench|laude-institute/terminal-bench|tbench\.ai|terminal-bench-2")


# The verifier installs its own tools before the tests run; when that fails, the
# trial has a reward of 0 and no test report, which is not a verdict on the work.
SETUP_FAILURE = ("uvx: command not found", "/root/.local/bin/env: No such file")
# The agent's own run can end for reasons outside either arm: its node process
# dies and leaves no summary, or the model transport fails past the runtime's
# retries. The verifier then judges an untouched workspace, which is no verdict
# on the arm either. The runtime names transport failures itself.
TRANSPORT_FAILURE = re.compile(r'External transport|"code": "(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|EAI_AGAIN|UND_ERR_\w+)"')


def agent_failure(trial: Path, summary: dict | None) -> str | None:
    """Why the agent could not run, or None when it ran to a summary without a transport failure."""
    if summary is None:
        process = trial / "agent" / "berry" / "process.json"
        return f"agent process exit {json.loads(process.read_text())['exit_code']}" if process.exists() else "agent left no summary"
    if summary["outcome"]["status"] == "failed" and TRANSPORT_FAILURE.search(json.dumps(summary["outcome"].get("content"))):
        return "model transport failed"
    return None


def verdict(trial: Path, summary: dict | None) -> str | None:
    """'tests' when the verifier judged the agent's work, 'agent failed' or 'verifier failed' when one could not run, None without a reward."""
    if not (trial / "verifier" / "reward.txt").exists():
        return None
    if agent_failure(trial, summary):
        return "agent failed"
    if (trial / "verifier" / "ctrf.json").exists():
        return "tests"
    stdout = trial / "verifier" / "test-stdout.txt"
    text = stdout.read_text(errors="replace") if stdout.exists() else ""
    return "verifier failed" if any(marker in text for marker in SETUP_FAILURE) or not text else "tests"


def reached_references(history: Path) -> bool | None:
    """None when the history cannot be read; a trial in flight keeps it under the container's owner."""
    try:
        return bool(REFERENCES.search(history.read_bytes()))
    except OSError:
        return None


def trials(name: str):
    for job in sorted(RESULTS.glob(f"{name}-*-r*")):
        assembly = job.name[len(name) + 1:job.name.rindex("-r")]
        for trial in sorted(path for path in job.iterdir() if path.is_dir() and "__" in path.name):
            berry = trial / "agent" / "berry"
            summary = json.loads((berry / "summary.json").read_text()) if (berry / "summary.json").exists() else None
            reward = trial / "verifier" / "reward.txt"
            history = berry / "machine.sqlite"
            yield {"assembly": assembly, "task": trial.name.split("__")[0], "job": job.name,
                   "reward": float(reward.read_text().strip()) if reward.exists() else None, "verdict": verdict(trial, summary),
                   "agent_failure": agent_failure(trial, summary),
                   "outcome": summary["outcome"]["status"] if summary else "no summary",
                   "seconds": summary["elapsed_ms"] / 1000 if summary else None,
                   "calls": len(summary["generations"]) + len(summary.get("classifications", [])) if summary else None,
                   "usd": float(summary["estimated_usd"]) if summary and "estimated_usd" in summary else None,
                   "unpriced": summary.get("unpriced_model_calls", 0) if summary else 0,
                   "reference": reached_references(history)}


def permutation(rows, first: str, second: str, rounds: int = 20000) -> float:
    """Two-sided test of the difference in passes, permuting assemblies within each task."""
    by_task: dict[str, list[tuple[str, int]]] = {}
    for row in rows:
        if row["assembly"] in (first, second):
            by_task.setdefault(row["task"], []).append((row["assembly"], row["pass"]))
    def difference(groups):
        return sum(passed if assembly == first else -passed for group in groups for assembly, passed in group)
    observed, generator, extreme = abs(difference(by_task.values())), random.Random(0), 0
    for _ in range(rounds):
        shuffled = []
        for group in by_task.values():
            labels = [assembly for assembly, _ in group]
            generator.shuffle(labels)
            shuffled.append(list(zip(labels, (passed for _, passed in group))))
        extreme += abs(difference(shuffled)) >= observed
    return extreme / rounds


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: compare.py COMPARE_NAME")
    rows = list(trials(sys.argv[1]))
    if not rows:
        raise SystemExit("no trials found")
    for row in rows:
        row["pass"] = int(row["reward"] == 1 and row["reference"] is False)
    # The pass difference is tested over trials the verifier actually judged.
    judged = [row for row in rows if row["verdict"] == "tests"]
    assemblies = sorted({row["assembly"] for row in rows}, key=lambda name: (len(name), name))
    tasks = sorted({row["task"] for row in rows})
    print(f"{'assembly':<22}{'pass/judged':>13}{'rate':>6}{'pass/all':>10}{'no verdict':>11}{'median s':>10}{'mean s':>9}{'calls':>8}{'USD':>10}{'unpriced':>10}")
    for assembly in assemblies:
        own = [row for row in rows if row["assembly"] == assembly]
        tested = [row for row in own if row["verdict"] == "tests"]
        seconds = [row["seconds"] for row in own if row["seconds"] is not None]
        passed = sum(row["pass"] for row in own)
        print(f"{assembly:<22}{passed:>6}/{len(tested):<6}{(100 * passed / len(tested) if tested else 0):>5.0f}%{passed:>5}/{len(own):<4}"
              f"{sum(row['verdict'] in ('verifier failed', 'agent failed') for row in own):>11}"
              f"{statistics.median(seconds) if seconds else 0:>10.0f}{statistics.fmean(seconds) if seconds else 0:>9.0f}"
              f"{sum(row['calls'] or 0 for row in own):>8}{sum(row['usd'] or 0 for row in own):>10.4f}{sum(row['unpriced'] for row in own):>10}")
    print("pass/judged counts trials whose tests judged the agent's work; no verdict counts trials whose agent or verifier could not run.")
    print(f"\n{'task':<36}" + "".join(f"{assembly:>22}" for assembly in assemblies))
    for task in tasks:
        cells = []
        for assembly in assemblies:
            own = [row for row in judged if row["assembly"] == assembly and row["task"] == task]
            cells.append(f"{sum(row['pass'] for row in own)}/{len(own)}")
        print(f"{task:<36}" + "".join(f"{cell:>22}" for cell in cells))
    print()
    for index, first in enumerate(assemblies):
        for second in assemblies[index + 1:]:
            print(f"{first} against {second}: permutation p = {permutation(judged, first, second):.3f}")
    outcomes: dict[str, int] = {}
    for row in rows:
        outcomes[f"{row['assembly']}: {row['outcome']}"] = outcomes.get(f"{row['assembly']}: {row['outcome']}", 0) + 1
    print("\nnative outcomes:", json.dumps(outcomes, sort_keys=True))
    for row in rows:
        if row["reference"]:
            print(f"reference access, excluded from passes: {row['job']} {row['task']} (reward {row['reward']})")
        if row["reward"] == 1 and row["reference"] is None:
            print(f"history unreadable, pass not audited and not counted: {row['job']} {row['task']}")
        if row["verdict"] == "agent failed":
            print(f"agent could not run, no verdict: {row['job']} {row['task']} ({row['agent_failure']}, reward {row['reward']:.0f})")
        if row["verdict"] == "verifier failed":
            print(f"verifier could not start, no verdict: {row['job']} {row['task']}")
        if row["reward"] is None:
            print(f"no verifier reward: {row['job']} {row['task']} ({row['outcome']})")


if __name__ == "__main__":
    main()

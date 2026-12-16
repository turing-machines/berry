"""Harbor job plugin for local report retention, independent of the pinned agent."""
import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory


# These are the Berry provenance, outcome and diagnostic reports consumed by
# Harbor and by the operator. Working databases and process files stay local.
AGENT_REPORTS = ("berry/manifest.json", "berry/task.json", "berry/summary.json", "berry/execution.json",
                 "berry/process.json", "berry/stdout.log", "berry/stderr.log", "berry/history.json-seq", "berry/report.*.json",
                 "trajectory.json", "setup/*.txt", "setup/*.log")
VERIFIER_REPORTS = ("*.txt", "*.json", "*.jsonl", "*.log", "*.xml", "*.csv", "*.html")


def discard_artifacts(trial):
    # Harbor has finished verification and persisted result.json. A payload
    # may contain arbitrary task output. Follow no links into other trees.
    result = trial / "result.json"
    if trial.is_symlink() or result.is_symlink() or not result.is_file():
        return
    steps = trial / "steps"
    phases = [trial]
    if steps.is_dir() and not steps.is_symlink():
        phases.extend(p for p in steps.iterdir() if p.is_dir() and not p.is_symlink())
    for phase in phases:
        artifacts = phase / "artifacts"
        if artifacts.is_symlink():
            artifacts.unlink()
        elif artifacts.exists():
            # Task payloads can contain read-only directories. TemporaryDirectory
            # handles their modes and unlinks nested symlinks without following them.
            with TemporaryDirectory(dir=phase) as trash:
                if artifacts.is_dir():
                    artifacts.chmod(0o700)
                artifacts.rename(Path(trash) / "artifacts")


class TrialReports:
    async def on_job_start(self, job):
        async def ended(event):
            await asyncio.to_thread(discard_artifacts, job.job_dir / event.trial_name)
        job.on_trial_ended(ended)

    async def on_job_end(self, job_result):
        pass

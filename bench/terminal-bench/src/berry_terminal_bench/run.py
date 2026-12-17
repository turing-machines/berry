"""Prepare a committed source snapshot, then hand the trial lifecycle to Harbor."""
import os
from pathlib import Path
import platform
import signal
import subprocess
import sys
import tempfile

from dotenv import load_dotenv

from .prepare import DATASET_COMMIT, ROOT, dataset, prepare
from .report_retention import AGENT_REPORTS, VERIFIER_REPORTS
from .run_storage import run_storage


def workload_workers():
    return int(subprocess.check_output(["node", "--input-type=module", "-e",
        "import {workloadWorkers} from './scripts/workload.ts'; console.log(workloadWorkers())"], cwd=ROOT, text=True).strip())


def main() -> None:
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise RuntimeError("This runner currently requires Linux x86_64 (including WSL) and Docker")
    load_dotenv(ROOT / ".env", override=False)
    args = sys.argv[1:]
    bench = ROOT / "bench/terminal-bench"
    if "--help" in args or "-h" in args:
        os.execv(sys.executable, [sys.executable, "-c", "from harbor.cli.main import app; app()", "run", "--help"])
    revision = os.environ.get("BENCH_COMMIT", "HEAD")
    if args == ["--prepare-only"]:
        package = prepare(ROOT, bench / ".cache", revision)
        print(f"Berry commit: {package.parent.name}; source snapshot: {package.name}", flush=True)
        print(package, flush=True)
        return
    with run_storage() as (run, lease), tempfile.TemporaryDirectory(dir=run) as temporary:
        inputs = Path(temporary)
        package = prepare(ROOT, inputs, revision)
        print(f"Berry commit: {package.parent.name}; source snapshot: {package.name}", flush=True)
        # Keep Harbor's recorded dataset path reproducible across runs.
        tasks = Path(os.environ["BENCH_DATASET_PATH"]).resolve() if os.environ.get("BENCH_DATASET_PATH") else dataset(
            bench, "https://github.com/harbor-framework/terminal-bench-2-1.git", DATASET_COMMIT) / "tasks"
        status = run_harbor(bench, args, package, tasks, run, lease)
    raise SystemExit(status if status >= 0 else 128 - status)


def run_harbor(bench, args, package, tasks, run, lease):
    # Freeze the evaluated agent and environment. Retention belongs to this
    # launcher, including when running an older committed subject.
    environment = {**os.environ, "BERRY_BENCH_PACKAGE": str(package), "BERRY_BENCH_RUN": str(run),
                   "PYTHONPATH": os.pathsep.join((str(package), str(Path(__file__).parent)))}
    selected_model = [] if any(arg in {"-m", "--model"} or arg.startswith("--model=") for arg in args) else [
        "-m", os.environ.get("BENCH_MODEL", "deepseek/deepseek-v4.1-flash")]
    workers = str(workload_workers())
    command = [sys.executable, "-c", "from harbor.cli.main import app; app()", "run", "-p", str(tasks),
               "--agent", "berry_terminal_bench.agent:BerryAgent",
               "--env", "managed_environment:ManagedEnvironment", "--plugin", "report_retention:TrialReports",
               *(arg for pattern in AGENT_REPORTS for arg in ("--agent-include-logs", pattern)),
               *(arg for pattern in VERIFIER_REPORTS for arg in ("--verifier-include-logs", pattern)),
               *selected_model,
               "--jobs-dir", str(bench / "results"), "-n", workers, "-k", "1", "--max-retries", "0", *args]
    with subprocess.Popen(command, env=environment, pass_fds=(lease,)) as child:
        # Keep the package available until Harbor finishes handling cancellation.
        def forward(signum, _frame):
            child.send_signal(signum)

        previous = {sig: signal.signal(sig, forward) for sig in (signal.SIGINT, signal.SIGTERM)}
        try:
            return child.wait()
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)


if __name__ == "__main__":
    main()

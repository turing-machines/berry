"""Prepare a committed source snapshot, then hand the trial lifecycle to Harbor."""
import os
from pathlib import Path
import platform
import sys

from dotenv import load_dotenv

from .prepare import ROOT, dataset, prepare


def main() -> None:
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise RuntimeError("This runner currently requires Linux x86_64 (including WSL) and Docker")
    load_dotenv(ROOT / ".env", override=False)
    args = sys.argv[1:]
    bench = ROOT / "bench/terminal-bench"
    if "--help" in args or "-h" in args:
        os.execv(sys.executable, [sys.executable, "-c", "from harbor.cli.main import app; app()", "run", "--help"])
    package = prepare(ROOT, bench / ".cache", os.environ.get("BENCH_COMMIT", "HEAD"))
    print(f"Berry commit: {package.parent.name}; source snapshot: {package.name}", flush=True)
    if args == ["--prepare-only"]:
        print(package, flush=True)
        return
    tasks = Path(os.environ["BENCH_DATASET_PATH"]).resolve() if os.environ.get("BENCH_DATASET_PATH") else dataset(bench)
    environment = {**os.environ, "BERRY_BENCH_PACKAGE": str(package), "PYTHONPATH": str(package)}
    selected_model = [] if any(arg in {"-m", "--model"} or arg.startswith("--model=") for arg in args) else [
        "-m", os.environ.get("BENCH_MODEL", "deepseek/deepseek-v4-flash")]
    command = [sys.executable, "-c", "from harbor.cli.main import app; app()", "run", "-p", str(tasks),
               "--agent", "berry_terminal_bench.agent:BerryAgent",
               *selected_model,
               "--jobs-dir", str(bench / "results"), "-n", "1", "-k", "1", "--max-retries", "0", *args]
    os.execvpe(sys.executable, command, environment)


if __name__ == "__main__":
    main()

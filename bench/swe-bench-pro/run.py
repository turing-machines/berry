"""Run Berry Code on the public V2 split and grade only its diff in a clean image."""
import argparse
import asyncio
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import tempfile
import time

from harbor.models.task.config import TaskConfig
from harbor.models.trial.paths import TrialPaths
from berry_terminal_bench.managed_environment import ManagedEnvironment
from berry_terminal_bench.prepare import ROOT, dataset
from berry_terminal_bench.run import workload_workers
from berry_terminal_bench.run_storage import run_storage

BENCH = Path(__file__).resolve().parent
EFFORT = "medium"
REVISION = "66f92766bba642462d4bbe5479e83f91f9211862"
URL = "https://github.com/scaleapi/SWE-bench_Pro-os.git"


class TaskEnvironment(ManagedEnvironment):
    checkout = None
    helper = "/berry-worker"

    async def _docker(self, operation, *args, **kwargs):
        if operation == "create" and self.checkout:
            source, repo, worker = self.checkout
            args = ("--network=none", "--mount", f"type=bind,src={source},dst={repo}",
                    "--mount", f"type=bind,src={worker},dst={self.helper},readonly", *args)
        return await super()._docker(operation, *args, **kwargs)

    async def checked(self, command, **kwargs):
        result = await self.exec(command, **kwargs)
        if result.return_code:
            raise RuntimeError(f"Task command failed: {result.stderr[-1000:]}")
        return result.stdout.strip()


@asynccontextmanager
async def sandbox(task, config, trial, checkout=None):
    env = TaskEnvironment(task / "environment", task.name, trial.name, TrialPaths(trial), config)
    env.checkout = checkout
    try:
        async with asyncio.timeout(config.build_timeout_sec):
            await env.start(force_build=False)
        yield env
    finally:
        try:
            if checkout and env.container:
                # The task may have created root-owned subdirectories on the bind mount.
                await env.checked(f"chown -Rh {os.getuid()}:{os.getgid()} {checkout[1]}")
        finally:
            await env.stop(delete=True)


async def solve(env, logs, workspace, repo, model, timeout):
    # Published images can already contain untracked files. Diff against
    # their initial tree so they never become part of the submitted patch.
    base = await env.checked(f"git config --global --add safe.directory {repo} && cd {repo} && "
                             "git add -A && git write-tree && git reset -q")
    if len(base) != 40 or not all(c in "0123456789abcdef" for c in base):
        raise ValueError("Invalid initial tree")

    with (logs / "runtime.log").open("wb") as stream:
        process = await asyncio.create_subprocess_exec(
            # A private mount namespace gives the host file tools the same
            # absolute checkout path that Docker and the task instruction use.
            "bwrap", "--die-with-parent", "--dev", "/dev", "--proc", "/proc",
            *(arg for path in ("/usr", "/lib", "/lib64", "/bin", "/etc", "/mnt/wsl")
              if Path(path).exists() for arg in ("--ro-bind", path, path)),
            "--bind", "/home", "/home", "--bind", "/run", "/run", "--symlink", "/run", "/var/run",
            "--bind", "/tmp", "/tmp", "--bind", workspace, repo,
            "--", "node", BENCH / "task.ts", logs, repo, env.container, env.helper, model, EFFORT, str(int(timeout)),
            cwd=ROOT, stdin=subprocess.DEVNULL, stdout=stream, stderr=stream)
        try:
            code = await asyncio.wait_for(process.wait(), timeout + 15)
        except TimeoutError:
            code = 124
        finally:
            if process.returncode is None:
                process.kill()
                await process.wait()
    await env.checked(f"cd {repo} && git add -A && git diff --cached --binary {base} > /tmp/model.patch")
    await env.download_file("/tmp/model.patch", logs / "model.patch")
    if not (logs / "execution.json").exists():
        raise RuntimeError(f"Agent session did not start (exit {code}). See agent/runtime.log")
    observation = await asyncio.to_thread(subprocess.check_output,
        ["node", ROOT / "bench/terminal-bench/src/history.ts", logs], timeout=130)
    return code, json.loads(observation)


async def grade(env, task, trial, repo, timeout):
    patch = trial / "agent/model.patch"
    if patch.stat().st_size:
        await env.upload_file(patch, "/tmp/model.patch")
        await env.checked(f"cd {repo} && git apply --verbose /tmp/model.patch", timeout_sec=300)
    await env.upload_dir(task / "tests", "/tests")
    verdict = await env.exec("mkdir -p /logs/verifier && bash /tests/test.sh", timeout_sec=timeout)
    evidence = trial / "verifier"
    await env.download_dir("/logs/verifier", evidence)
    (evidence / "stdout.log").write_text(verdict.stdout)
    (evidence / "stderr.log").write_text(verdict.stderr)
    reward = int((evidence / "reward.txt").read_text())
    expected = {1: (0, "RESULT: PASSED"), 0: (1, "RESULT: FAILED")}.get(reward)
    if not expected or verdict.return_code != expected[0] or expected[1] not in verdict.stdout.splitlines():
        raise RuntimeError("Verifier did not produce a test verdict")
    if not json.loads((evidence / "output.json").read_text())["tests"]:
        raise RuntimeError("Verifier observed no tests")
    return reward


async def run(task, trial, model, replay, work, worker):
    logs = trial / "agent"
    logs.mkdir(parents=True)
    summary = {"task": task.name, "dataset": REVISION, "model": model, "provider": "openai", "phase": "setup"}
    started = time.monotonic()
    try:
        config = TaskConfig.model_validate_toml((task / "task.toml").read_text())
        if config.environment.docker_image != "ghcr.io/scaleapi/swe-bench_pro-v2:" + task.name:
            raise ValueError("Unexpected task image")
        if replay:
            source = json.loads((replay / task.name / "result.json").read_text())
            summary["model"] = source["model"]
            summary["replay"] = str(replay)
        async with sandbox(task, config.environment, trial) as clean:
            repo = await clean.checked("if [ -d /app/.git ]; then echo /app; else test -d /testbed/.git && echo /testbed; fi")
            summary["base"] = await clean.checked(f"git -C {repo} rev-parse HEAD")
            summary["image"] = (await clean._docker("inspect", "--format", "{{.Image}}", clean.container)).stdout.strip()
            if replay:
                if any(source[key] != summary[key] for key in ("task", "dataset", "provider", "base", "image")):
                    raise ValueError("Patch source differs from the selected task or image")
                shutil.copyfile(replay / task.name / "agent/model.patch", logs / "model.patch")
            else:
                workspace = work / task.name
                await clean.download_dir(repo, workspace)
                shutil.copyfile(task / "instruction.md", logs / "instruction.md")
                # The tag could move between the two container creations.
                image = config.environment.model_copy(update={"docker_image": summary["image"]})
                async with sandbox(task, image, trial, (workspace, repo, worker)) as agent:
                    summary["phase"] = "agent"
                    print(task.name, "agent", flush=True)
                    summary["agent_exit"], session = await solve(agent, logs, workspace, repo, model, config.agent.timeout_sec)
                    summary["status"] = session["status"]
                    summary["usage"] = session.get("usage")
                    summary["effort"] = session.get("effort")
                    if session.get("model") != {"provider": summary["provider"], "model": model}:
                        raise RuntimeError("The runtime did not select the requested model")
                    if summary["effort"] != EFFORT:
                        raise RuntimeError("The runtime did not select the requested effort")
            summary["phase"] = "verifier"
            print(task.name, "verifier", flush=True)
            summary["reward"] = await grade(clean, task, trial, repo, config.verifier.timeout_sec)
            summary["phase"] = "complete"
    except Exception as error:
        summary["error"] = f"{type(error).__name__}: {error}"
    finally:
        summary["elapsed_s"] = round(time.monotonic() - started, 2)
        (trial / "result.json").write_text(json.dumps(summary, indent=2) + "\n")
        print(json.dumps(summary), flush=True)
    return summary


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--offset", type=int, default=0)
    subject = parser.add_mutually_exclusive_group()
    subject.add_argument("--model", default="gpt-6.1-terra")
    subject.add_argument("--regrade", type=Path, help="Reuse a prior run's patches without contacting the model")
    parser.add_argument("--list", action="store_true")
    args = parser.parse_args()
    base = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "berry-swe-pro"
    tasks = dataset(base, URL, REVISION) / "v2/tasks"
    ordered = sorted(tasks.glob("instance_*"))
    if args.limit < 1 or args.offset < 0 or args.offset + args.limit > len(ordered):
        parser.error("Select an in-range slice of the V2 split")
    selected = ordered[args.offset:args.offset + args.limit]
    if args.list:
        for task in selected:
            print(task.name)
        return
    if platform.system() != "Linux" or platform.machine() != "x86_64" or not args.regrade and not shutil.which("bwrap"):
        parser.error("Tasks require Linux x86_64, Docker and bubblewrap (bwrap)")
    results = ROOT / ".tmp/swe-bench-pro"
    results.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(dir=results, prefix="run-"))
    print(directory, flush=True)
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    workers = workload_workers()
    (directory / "run.json").write_text(json.dumps({"berry": revision, "dataset": REVISION, "workers": workers,
                                                   "tasks": [t.name for t in selected]}) + "\n")
    reports = []
    with tempfile.TemporaryDirectory(prefix="berry-swe-") as staging:
        worker = Path(staging) / "worker"
        if not args.regrade:
            subprocess.run(["node", BENCH / "worker.ts", worker], cwd=ROOT, timeout=60, check=True)
        for start in range(0, len(selected), workers):
            # Release this group's acquired images and workspaces before pulling more.
            with run_storage() as (work, _):
                os.environ["BERRY_BENCH_RUN"] = str(work)
                reports.extend(await asyncio.gather(*(run(task, directory / task.name, args.model, args.regrade, work, worker)
                                                      for task in selected[start:start + workers])))
    print(json.dumps({"selected": len(selected), "graded": sum("reward" in r for r in reports),
                      "passed": sum(r.get("reward", 0) for r in reports)}))
    return int(any("error" in r or r.get("agent_exit") for r in reports))


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))

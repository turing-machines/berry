"""Official WebArena-Verified tasks and grader around the production Berry runtime."""
import argparse
import contextlib
import fcntl
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tarfile
import time
from uuid import uuid4
from urllib.parse import urlsplit

from webarena_verified.api import WebArenaVerified
from webarena_verified.environments.container.manager import ContainerManager
from webarena_verified.types.agent_response import FinalAgentResponse
from webarena_verified.types.config import WebArenaVerifiedConfig

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n")


def command(argv, **kwargs):
    return subprocess.run(argv, check=True, text=True, capture_output=True, timeout=600, **kwargs).stdout.strip()


def snapshot(output, revision):
    """Both the seed and worker come from one committed subtree, as in Terminal-Bench."""
    def git(*args):
        return command(["git", *args], cwd=ROOT)
    commit = git("rev-parse", "--verify", "--end-of-options", f"{revision}^{{commit}}")
    prefix = git("rev-parse", "--show-prefix").rstrip("/")
    tree = git("rev-parse", f"{commit}:{prefix}" if prefix else f"{commit}^{{tree}}")
    archive = output / "runtime.tar"
    command(["git", "archive", "--format=tar", "-o", str(archive), tree], cwd=git("rev-parse", "--show-toplevel"))
    # Keep executable seed/MCP files outside the hidden results/evaluator directory.
    runtime = ROOT / ".berry" / "webarena-runtimes" / uuid4().hex
    runtime.mkdir(parents=True)
    with tarfile.open(archive) as source:
        source.extractall(runtime, filter="data")
    if not (runtime / "bench/webarena-verified/task.ts").exists():
        raise ValueError("The pinned commit has no WebArena runner. Commit the harness before running it.")
    for name in ("run.py", "pyproject.toml", "uv.lock"):
        if (runtime / "bench/webarena-verified" / name).read_bytes() != (HERE / name).read_bytes():
            raise ValueError(f"Host {name} differs from the pinned revision; launch from that revision")
    lock = (runtime / "package-lock.json").read_bytes()
    if lock != (ROOT / "package-lock.json").read_bytes():
        raise ValueError("Install host dependencies from the pinned revision: package-lock.json differs")
    (runtime / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
    return runtime, {"commit": commit, "tree": tree, "lockfile": hashlib.sha256(lock).hexdigest()}


def agent_input(task, config):
    # Explicit allowlist: neither expected_action nor any evaluator field crosses this boundary.
    intent = task.intent
    for site in task.sites:
        environment = config.get_environment(site)
        if environment is None or not environment.active_url:
            raise ValueError(f"Missing URL for {site}")
        intent = intent.replace(site.url_name_template, environment.active_url)
    return {"task_id": task.task_id, "intent": intent,
            "start_urls": config.render_url(list(task.start_urls), task.sites),
            "sites": [site.value for site in task.sites]}


def parse_response(answer):
    """The answer is the JSON object alone. The worker declares the response schema as the root frame's returns contract,
    so the machine refuses words before the object or a fence around it and the model returns again (2026-09-16, run 9:
    three narrations refused, each followed by the JSON); one law, held by the machine, not repeated here. Nothing is repaired."""
    try:
        value = json.loads(answer)
    except json.JSONDecodeError as error:
        raise ValueError(f"The answer is not one JSON object: {error}") from None
    if not isinstance(value, dict):
        raise ValueError("The answer is not one JSON object")
    return FinalAgentResponse.model_validate(value).model_dump(mode="json")


def site_port(url):
    """A managed site is one local container. Its URL keeps the path the benchmark templates, such as the Magento
    admin's /admin: __SHOPPING_ADMIN__ renders to it and admin requests derender against it."""
    parts = urlsplit(url)
    if parts.scheme != "http" or parts.hostname != "127.0.0.1" or not parts.port or parts.query or parts.fragment:
        raise ValueError("Managed benchmark sites require http://127.0.0.1:<port>[/path] URLs")
    return parts.port


def auth_headers(benchmark, site, env):
    """The Magento auto-login plugin logs in from username:password in its header on every admin request; it ignores a
    bare username, leaving the agent at the sign-in form."""
    if not env.use_header_login:
        return {}
    header = benchmark.get_custom_auth_header_name(site)
    if not header:
        raise ValueError(f"Header login is unsupported for {site}")
    credentials = env.credentials or {}
    if not credentials.get("username") or not credentials.get("password"):
        raise ValueError(f"Header login for {site} requires username and password")
    return {header: f"{credentials['username']}:{credentials['password']}"}


def hidden_paths(runtime, output, attempts, config, config_path):
    """What the agent's Computer never sees: this adapter and its archived copy (test accounts), the evaluator's Python
    environment with the dataset, provider keys, and every attempt directory. The archived seed and MCP client stay visible."""
    hidden = [HERE, runtime / "bench", Path(sys.prefix), ROOT.parent / ".env", ROOT / ".env",
              *[output / str(k) for k in range(1, attempts + 1)]]
    for path in (config.test_data_file.resolve(), config_path.resolve()):
        if not any(path.is_relative_to(parent) for parent in hidden):
            hidden.append(path)
    return hidden


def merge_hars(directory):
    pages, entries = [], []
    files = sorted(directory.glob("*.har"))
    if (any(directory.glob("*.error")) or
            any(not source.with_suffix(".complete").exists() for source in files) or
            any(not source.with_suffix(".har").exists() for source in directory.glob("*.started"))):
        raise ValueError("Browser recording did not close cleanly")
    for source in files:
        log = json.loads(source.read_text())["log"]
        for page in log.get("pages", []):
            page["id"] = f"{source.stem}:{page['id']}"
            pages.append(page)
        for entry in log["entries"]:
            if "pageref" in entry:
                entry["pageref"] = f"{source.stem}:{entry['pageref']}"
            entries.append(entry)
    entries.sort(key=lambda entry: entry["startedDateTime"])
    return {"log": {"version": "1.2", "creator": {"name": "Berry / Playwright", "version": "1"},
                    "pages": pages, "entries": entries}}


def run_worker(argv, env, directory, timeout, log_name="berry"):
    """An outer bound also covers startup/shutdown faults; never leave an agent running into reset."""
    with (directory / f"{log_name}.out").open("w") as out, (directory / f"{log_name}.log").open("w") as err:
        process = subprocess.Popen(argv, env=env, stdout=out, stderr=err, start_new_session=True)
        try:
            return process.wait(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            raise


def summarize(rows):
    return {"attempts": len(rows), "successes": sum(row.get("score") == 1 for row in rows),
            "success_rate": sum(row.get("score", 0) for row in rows) / len(rows) if rows else 0,
            "errors": sum(row.get("error") is not None for row in rows), "results": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=HERE / "config.example.json")
    parser.add_argument("-i", "--task-id", action="append", type=int)
    parser.add_argument("--site", action="append")
    parser.add_argument("-l", "--limit", type=int)
    parser.add_argument("-k", "--attempts", type=int, default=1)
    parser.add_argument("-m", "--model", default=os.getenv("BENCH_MODEL", "berry/minimax-m3"))
    parser.add_argument("--commit", default=os.getenv("BENCH_COMMIT", "HEAD"))
    parser.add_argument("--timeout", type=int, default=900, help="Agent seconds per attempt")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--list", action="store_true", help="Select tasks without Docker or model calls")
    args = parser.parse_args()
    if args.attempts < 1 or args.timeout < 1 or (args.limit is not None and args.limit < 1):
        parser.error("attempts, timeout and limit must be positive")
    config = WebArenaVerifiedConfig.from_file(args.config.resolve())
    benchmark = WebArenaVerified(config=config)
    tasks = benchmark.get_tasks()
    if args.task_id:
        missing = set(args.task_id) - {task.task_id for task in tasks}
        if missing:
            parser.error(f"Unknown task IDs: {sorted(missing)}")
        tasks = [task for task in tasks if task.task_id in args.task_id]
    if args.site:
        tasks = [task for task in tasks if set(map(str, task.sites)) <= set(args.site)]
    if args.limit:
        tasks = tasks[:args.limit]
    if not tasks:
        parser.error("No tasks selected")
    if args.list:
        for task in tasks:
            # Task text is intentionally not dumped: keep benchmark questions out of public logs.
            print(json.dumps({"task_id": task.task_id, "sites": list(task.sites), "revision": task.revision}))
        return
    output = (args.output or HERE / "results" / time.strftime("%Y%m%d-%H%M%S")).resolve()
    output.mkdir(parents=True, exist_ok=False)
    # All invocations use the same dedicated container name and port per site, irrespective of config path, so two
    # runs never share a site at once; runs on disjoint sites proceed together, each holding its sites' locks.
    sites = sorted({site for task in tasks for site in task.sites})
    with contextlib.ExitStack() as locks:
        for site in sites:
            lock = locks.enter_context((HERE / f"environments-{site}.lockfile").open("w"))
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        runtime, identity = snapshot(output, args.commit)
        browser_script = runtime / "bench/webarena-verified/browser.mjs"
        node = command(["which", "node"])
        chromium = os.getenv("BENCH_CHROMIUM") or command([node, str(browser_script), "--executable"])
        model = args.model.removeprefix("berry/")
        managers, browser_sites, images = {}, {}, {}
        for site in sites:
            env = config.get_environment(site)
            if env is None or not env.active_url:
                raise ValueError(f"Missing URL for {site}")
            port = site_port(env.active_url)
            manager = ContainerManager(site=site, config=env.container, hostname="127.0.0.1")
            manager.container_name = f"berry_webarena_{site.value}"
            image = manager.config.docker_img
            try:
                image_id = command(["docker", "image", "inspect", image, "--format", "{{.Id}}"])
            except subprocess.CalledProcessError:
                raise ValueError(f"Missing benchmark image. Prepare it with: docker pull {image}") from None
            manager.config = manager.config.model_copy(update={"docker_img": image_id})
            images[str(site)] = image_id
            managers[site] = (manager, port, env)
            browser_sites[str(site)] = {"url": env.active_url, "credentials": env.credentials,
                                        "headers": auth_headers(benchmark, site, env)}
        manifest = {**identity, "benchmark": "webarena-verified", "version": importlib.metadata.version("webarena-verified"),
                    "dataset_sha256": hashlib.sha256(config.test_data_file.read_bytes()).hexdigest(),
                    "images": images, "model": model, "node": command([node, "--version"]),
                    "chromium": command([chromium, "--version"]), "timeout": args.timeout, "attempts": args.attempts,
                    "task_ids": [task.task_id for task in tasks], "interface": "Berry browser / Playwright MCP / PageProtocol",
                    "bounds": {key: value for key, value in os.environ.items() if key in (
                        "BERRY_STEPS", "BERRY_MAX_OUTPUT", "BERRY_CONTEXT_TOKENS", "BERRY_CONTEXT_BYTES", "BERRY_REASONING_CHARS")}}
        write_json(output / "manifest.json", manifest)
        hidden = hidden_paths(runtime, output, args.attempts, config, args.config)
        rows = []
        for attempt in range(1, args.attempts + 1):
            for task in tasks:
                directory = output / str(attempt) / str(task.task_id)
                directory.mkdir(parents=True)
                row = {"attempt": attempt, "task_id": task.task_id, "score": 0}
                began = time.monotonic()
                try:
                    for site in task.sites:
                        manager, port, env = managers[site]
                        data_dir = env.extra.get("data_dir")
                        data = (args.config.resolve().parent / data_dir).resolve() if data_dir else None
                        with (directory / f"setup-{site}.log").open("w") as log:
                            # start recreates the container; restart/init alone would retain mutated databases.
                            result = manager.start(port=port, env_ctrl_port=manager.config.host_env_ctrl_port,
                                                   timeout=300, data_dir=data)
                            log.write(result.model_dump_json(indent=2))
                    public_task = agent_input(task, config)
                    write_json(directory / "task.json", public_task)
                    browser = {"chromium": chromium, "directory": str(directory),
                               "sites": {site: browser_sites[site] for site in public_task["sites"]}}
                    write_json(directory / "browser.json", browser)
                    login_exit = run_worker([node, str(browser_script), "--login", str(directory / "browser.json")],
                                            {"PATH": os.environ.get("PATH", "")}, directory, 300, "login")
                    if login_exit:
                        raise ValueError(f"Authentication setup failed (exit {login_exit}); see login.log")
                    environment = {**os.environ, "BERRY_MODEL": model, "BERRY_DIR": str(directory / ".berry"),
                                   "BERRY_WORKSPACE": str(directory / "workspace"), "BERRY_COMPUTER_UNSAFE": "0",
                                   "BERRY_DEADLINE_S": str(args.timeout), "LOG": "trace",
                                   "BERRY_STEPS": os.getenv("BERRY_STEPS", "256"),
                                   "BENCH_HIDDEN": json.dumps(list(map(str, hidden)))}
                    row["exit_code"] = run_worker([node, str(runtime / "bench/webarena-verified/task.ts"), str(directory)],
                                                  environment, directory, args.timeout + 60)
                    if row["exit_code"] < 0:
                        # A worker the kernel killed never closed its recording; the signal is the cause, not the HAR.
                        raise ValueError(f"Worker killed by signal {-row['exit_code']} ({signal.Signals(-row['exit_code']).name})")
                    write_json(directory / "network.har", merge_hars(directory / "browser"))
                    summary = json.loads((directory / "summary.json").read_text())
                    row["berry"] = summary
                    if summary["outcome"] != "returned":
                        raise ValueError(f"Agent did not return: {summary['outcome']}")
                    if row["exit_code"] != 0:
                        raise ValueError(f"Worker failed during shutdown: exit {row['exit_code']}")
                    response = parse_response((directory / "answer.txt").read_text())
                    write_json(directory / "agent_response.json", response)
                    result = benchmark.evaluate_task(task_id=task.task_id, agent_response=response,
                                                     network_trace=directory / "network.har")
                    write_json(directory / "eval_result.json", result.model_dump(mode="json"))
                    row["score"] = result.score
                    row["status"] = str(result.status)
                    if row["status"] == "error":
                        row["error"] = result.error_msg or "Official evaluator error"
                except Exception as error:
                    row["error"] = f"{type(error).__name__}: {error}"
                finally:
                    row["elapsed_seconds"] = round(time.monotonic() - began, 3)
                    write_json(directory / "result.json", row)
                    rows.append(row)
                    write_json(output / "summary.json", summarize(rows))
                    print(json.dumps({key: value for key, value in row.items() if key != "berry"}), flush=True)
        # The snapshot served the job's workers and the agents' MCP client; the results keep its identity in the manifest.
        shutil.rmtree(runtime, ignore_errors=True)
        if any(row.get("error") for row in rows):
            sys.exit(1)


if __name__ == "__main__":
    main()

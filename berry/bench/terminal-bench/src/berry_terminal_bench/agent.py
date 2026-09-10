"""
Harbor agent adapter for Berry — the language machine as a Terminal-Bench agent.

The agent is INSTALLED in the task container from what the host carries in
(the node runtime, the repo at a pinned ref, its node_modules: the container
fetches nothing, so a broken download never costs a trial) and RUN once per task: the
instruction is the machine's startup argument, the machine runs to idle with the shell
Computer attached (BERRY_COMPUTER_UNSAFE=1 — the container is the sandbox).
The task directory /app IS the machine workspace (BERRY_WORKSPACE=/app): one
physical directory, nothing staged, nothing synchronized back, so the verifier
reads exactly what the machine wrote. Memory under /logs/agent/berry is the
whole record of the attempt: every step replayable, every command and its
output a record.

    harbor run -p datasets/terminal-bench-2-1/tasks \
      --agent-import-path berry_terminal_bench:BerryAgent \
      -m berry/minimax-m3 -n 6 -k 1 --jobs-dir ./results

The per-attempt runner (task.ts, next to this file) comes from the pinned
tree: it feeds the instruction as the startup argument, runs to a terminal head, and
prints a {"berry": ...} summary line. BERRY_STEPS bounds the run's model steps
(the machine default, 256).

The model is a CATALOG name of the machine (catalog/models.yaml) under the
provider slug `berry`; the keys the catalog reads (OPENROUTER_API_KEY,
OPENAI_API_KEY) and SERPER_API_KEY pass through from the host environment.
The container gets the repo as a tarball of the local commit (git archive
HEAD) — no clone, no credential; commit before you run.
"""

import hashlib
import json
import os
import re
import shlex
import subprocess
import tarfile
import tempfile
from pathlib import Path
from typing import override

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.agents.model_connection import ModelConnectionSpec
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO_ROOT = Path(__file__).resolve().parents[4]
# The clock is the budget: at 256 steps the cap bound a 60-minute task at its 19th minute (winning-avg-corewars
# 2026-09-09), and the look then granted 256 more; 2048 stands above what an hour holds at any measured pace.
STEPS = os.environ.get("BERRY_STEPS", "2048")
MAX_OUTPUT = os.environ.get("BERRY_MAX_OUTPUT", "32768")
# The working-window bound (compaction starts at half of it); unset, the machine's default stands and the summary says so.
CONTEXT_BYTES = os.environ.get("BERRY_CONTEXT_BYTES")
# The window has a price: the working window in the model's tokens, below the catalog's context length. Measured on
# TB 2.1 first-20 round 2 (2026-09-08): a generation at 200k+ input tokens took 8.6 s against 3.8 s below 50k with the
# cache at 98%, and a task that grew to 336k tokens under 0.75 of a 1M window timed out; compaction at 0.75 of 200k
# keeps every generation near the cheap end.
# make-mips-interpreter 2026-09-08: 124 generations at ~80k tokens each paid 729 s of 1819 s in time to first byte
# with no compaction under 200k; a 128k window compacts at 96k and keeps every generation near the cheap end.
CONTEXT_TOKENS = os.environ.get("BERRY_CONTEXT_TOKENS", "128000")
# Seconds of harbor's agent timeout spent outside the machine's clock: birth before, shutdown after. Measured by
# folds/setup-gap.py over 48 trials of 2026-09-09 (rounds d, e and the failing set): median 0.7 s, p95 0.9 s,
# max 1.0 s; 2 s covers the largest with a second to spare. The machine's own reserve covers its return.
SETUP_S = 2
NODE_VERSION = "24.20.0"  # package.json engines: node >= 24; the official linux-x64 build, fetched once on the host
NODE_DIST = f"https://nodejs.org/dist/v{NODE_VERSION}/node-v{NODE_VERSION}-linux-x64.tar.gz"
NODE_SUMS = f"https://nodejs.org/dist/v{NODE_VERSION}/SHASUMS256.txt"
PASSTHROUGH_KEYS = ("OPENROUTER_API_KEY", "OPENAI_API_KEY", "SERPER_API_KEY")

AGENT_HOME = "$HOME/berry"
NODE_HOME = "$HOME/node"
LOGS = "/logs/agent/berry"


class BerryAgent(BaseInstalledAgent):
    # A resume is a run on the same environment: the record under /logs/agent/berry/.berry
    # stands, the machine wakes from its head, and the new instruction is operator input.
    SUPPORTS_RESUME = True
    MODEL_CONNECTION = ModelConnectionSpec(passthrough=True)

    @staticmethod
    @override
    def name() -> str:
        return "berry"

    @override
    def get_version_command(self) -> str | None:
        return f"cat {AGENT_HOME}/.berry-commit 2>/dev/null"

    @override
    def parse_version(self, stdout: str) -> str:
        return stdout.strip().splitlines()[-1].strip()

    @staticmethod
    def _archive() -> tuple[Path, str]:
        """The committed project subtree as one tarball, cached by tree identity without any credential.
        The job pins its commit: BENCH_COMMIT, set by run.sh at launch, names the tree every trial installs, so a
        commit made while the job runs never reaches it; without it, the trial archives HEAD as it stands."""
        def git(*args: str) -> str:
            return subprocess.run(["git", *args], cwd=REPO_ROOT, check=True, capture_output=True, text=True).stdout.strip()
        commit = git("rev-parse", "--verify", "--end-of-options", f"{os.environ.get('BENCH_COMMIT') or 'HEAD'}^{{commit}}")
        prefix = git("rev-parse", "--show-prefix").rstrip("/")
        tree = git("rev-parse", f"{commit}:{prefix}" if prefix else f"{commit}^{{tree}}")
        archive = Path(tempfile.gettempdir()) / f"berry-tree-{tree}.tar.gz"
        if not archive.exists():
            with tempfile.TemporaryDirectory(dir=archive.parent) as temporary:
                part = Path(temporary) / "tree.tar.gz"
                subprocess.run(["git", "archive", "--format=tar.gz", "-o", str(part), tree], cwd=git("rev-parse", "--show-toplevel"), check=True)
                part.replace(archive)
        return archive, commit

    @staticmethod
    def _node_archive() -> Path:
        """The node runtime, fetched once on the host with retries and kept, its digest checked against the published
        sums before it is kept, so a part that arrived short never becomes the cached archive; the container never
        talks to nodejs.org."""
        archive = Path(tempfile.gettempdir()) / f"node-v{NODE_VERSION}-linux-x64.tar.gz"
        if not archive.exists():
            part = archive.with_suffix(".part")
            sums = subprocess.run(["curl", "-fsSL", "--http1.1", "--retry", "5", "--retry-all-errors", NODE_SUMS], check=True, capture_output=True, text=True).stdout
            expected = next((line.split()[0] for line in sums.splitlines() if line.endswith(f" {archive.name}") or line.endswith(f"  {archive.name}")), None)
            if expected is None:
                raise RuntimeError(f"{archive.name} is not in {NODE_SUMS}")
            subprocess.run(["curl", "-fsSL", "--http1.1", "--retry", "5", "--retry-all-errors", "-o", str(part), NODE_DIST], check=True)
            actual = hashlib.sha256(part.read_bytes()).hexdigest()
            if actual != expected:
                part.unlink()
                raise RuntimeError(f"{archive.name}: sha256 {actual} does not match the published {expected}")
            part.replace(archive)
        return archive

    @staticmethod
    def _modules_archive(tree_archive: Path) -> tuple[Path, str]:
        """The host's node_modules as one tarball, keyed by the lockfile; the container never talks to the registry."""
        with tarfile.open(tree_archive) as tree:
            lockfile = tree.extractfile("package-lock.json").read()
        if lockfile != (REPO_ROOT / "package-lock.json").read_bytes():
            raise RuntimeError("Host package-lock.json differs from the pinned tree; install dependencies from that revision before running trials")
        lock = hashlib.sha256(lockfile).hexdigest()[:16]
        archive = Path(tempfile.gettempdir()) / f"berry-modules-{lock}.tar.gz"
        if not archive.exists():
            with tempfile.TemporaryDirectory(dir=archive.parent) as temporary:
                part = Path(temporary) / "modules.tar.gz"
                subprocess.run(["tar", "-czf", str(part), "-C", str(REPO_ROOT), "node_modules"], check=True)
                part.replace(archive)
        return archive, lock

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.ensure_system_dependencies(environment, ("bash", "tar"))
        archive, commit = self._archive()
        modules, self._installed_lock = self._modules_archive(archive)
        await environment.upload_file(self._node_archive(), "/tmp/node.tar.gz")
        await environment.upload_file(archive, "/tmp/berry.tar.gz")
        await environment.upload_file(modules, "/tmp/berry-modules.tar.gz")
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                f"rm -rf {AGENT_HOME} {NODE_HOME} && mkdir -p {AGENT_HOME} {NODE_HOME} && "
                f"tar -xzf /tmp/node.tar.gz -C {NODE_HOME} --strip-components=1 && "
                f"tar -xzf /tmp/berry.tar.gz -C {AGENT_HOME} && tar -xzf /tmp/berry-modules.tar.gz -C {AGENT_HOME} && "
                f"mkdir -p {AGENT_HOME}/scripts && cp {AGENT_HOME}/bench/terminal-bench/src/berry_terminal_bench/task.ts {AGENT_HOME}/scripts/task.ts && "
                f"echo {shlex.quote(commit)} > {AGENT_HOME}/.berry-commit && "
                f"{NODE_HOME}/bin/node --version"
            ),
        )

    def _catalog_model(self) -> str:
        # `berry/<catalog name>`; a bare name passes as is
        name = self.model_name or "minimax-m3"
        return name.split("/", 1)[1] if name.startswith("berry/") else name

    def _task_config(self) -> dict:
        """The task's public spec (task.toml) as the trial names it."""
        try:
            import tomllib

            config = json.loads((self.logs_dir.parent / "config.json").read_text())
            task_path = Path(config["task"]["path"])
            if not task_path.is_absolute():
                task_path = Path.cwd() / task_path
            return tomllib.loads((task_path / "task.toml").read_text())
        except Exception:
            return {}

    def _task_deadline_s(self, instruction: str) -> int | None:
        """The wall clock the machine sees: the task's declared agent budget, and under LHTB's
        continue-until-timeout loop the phase's share of it, the checkpoint interval or what the
        rejection says remains, whichever is less."""
        agent = self._task_config().get("agent", {})
        value = agent.get("timeout_sec")
        # The machine's clock ends before harbor's: the setup before its birth and the shutdown after its return
        # are harbor's seconds too (runs on 2026-09-08 ended 3 to 20 s past harbor's timer and were stamped timeouts).
        deadline = max(1, int(value) - SETUP_S) if value else None
        if deadline is not None and agent.get("continue_until_timeout"):
            deadline = min(deadline, int(float(os.environ.get("LHTB_CHECKPOINT_INTERVAL_SEC", "1800"))))
            remaining = re.search(r"approximately (\d+) seconds remain", instruction)
            if remaining is not None:
                deadline = min(deadline, int(remaining.group(1)))
        return deadline

    @override
    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        env: dict[str, str] = dict(self.model_connection.env)
        for key in PASSTHROUGH_KEYS:
            value = self._get_env(key)
            if value:
                env[key] = value
        await self.exec_as_agent(environment, command=f"mkdir -p {LOGS}")
        deadline = self._task_deadline_s(instruction)
        if deadline is not None:
            instruction = f"{instruction}\n\nWall-clock budget for this whole task: {deadline} seconds."
        await self._upload_config_text(environment, content=instruction, remote_path=f"{LOGS}/instruction.md", filename="instruction.md")
        model = shlex.quote(self._catalog_model())
        # The launcher is a script file, not a command line: a model's `pkill -f pip` matched "pipefail" in the
        # launcher's argv and ended the machine with 1072 s to spare (caffe-cifar-10 2026-09-09). What the shell's
        # command line shows of this machine is the script's path; the machine names its own process "berry".
        launcher = (
            f"export PATH={NODE_HOME}/bin:$PATH\ncd {AGENT_HOME} || exit 1\nset -o pipefail\n"
            f"mkdir -p {LOGS}/.berry\n"
            f"BERRY_COMPUTER_UNSAFE=1 BERRY_DIR={LOGS}/.berry BERRY_WORKSPACE=/app "
            f"BERRY_MODEL={model} BERRY_STEPS={shlex.quote(STEPS)} BERRY_MAX_OUTPUT={shlex.quote(MAX_OUTPUT)} "
            + (f"BERRY_CONTEXT_BYTES={shlex.quote(CONTEXT_BYTES)} " if CONTEXT_BYTES else "")
            + (f"BERRY_CONTEXT_TOKENS={shlex.quote(CONTEXT_TOKENS)} " if CONTEXT_TOKENS else "")
            + (f"BERRY_DEADLINE_S={deadline} " if deadline is not None else "")
            + "LOG=trace "
            f"node scripts/task.ts --file {LOGS}/instruction.md "
            f"2>>{LOGS}/berry.log </dev/null | tee -a {LOGS}/berry.out\n"
        )
        await self._upload_config_text(environment, content=launcher, remote_path=f"{LOGS}/machine.sh", filename="machine.sh")
        await self.exec_as_agent(environment, command=f"bash {LOGS}/machine.sh", env=env)

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        out = self.logs_dir / "berry" / "berry.out"
        if not out.exists():
            return
        for line in reversed(out.read_text(errors="replace").splitlines()):
            line = line.strip()
            if not line.startswith('{"berry"'):
                continue
            try:
                summary = json.loads(line)["berry"]
            except (json.JSONDecodeError, KeyError):
                return
            # The trial names what ran it beside the commit: the node build and the lockfile the modules came from.
            context.metadata = {**(context.metadata or {}), "berry": {**summary, "node": NODE_VERSION, "lockfile": getattr(self, "_installed_lock", None)}}
            return

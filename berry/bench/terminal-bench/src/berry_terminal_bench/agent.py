"""
Harbor agent adapter for Berry — the language machine as a Terminal-Bench agent.

The agent is INSTALLED in the task container (node via nvm, the repo at a
pinned ref) and RUN once per task: the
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

The per-attempt runner (task.ts, next to this file) is uploaded beside the
tree: it feeds the instruction as operator input, runs to a terminal head, and
prints a {"berry": ...} summary line. BERRY_STEPS bounds the run's model steps
(the machine default, 256).

The model is a CATALOG name of the machine (catalog/models.yaml) under the
provider slug `berry`; the keys the catalog reads (OPENROUTER_API_KEY,
OPENAI_API_KEY) and SERPER_API_KEY pass through from the host environment.
The container gets the repo as a tarball of the local commit (git archive
HEAD) — no clone, no credential; commit before you run.
"""

import json
import os
import re
import shlex
import subprocess
import tempfile
from pathlib import Path
from typing import override

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.agents.installed.node_install import nvm_node_install_snippet
from harbor.agents.model_connection import ModelConnectionSpec
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO_ROOT = Path(__file__).resolve().parents[4]
STEPS = os.environ.get("BERRY_STEPS", "256")
MAX_OUTPUT = os.environ.get("BERRY_MAX_OUTPUT", "32768")
# The working-window bound (compaction starts at half of it); unset, the machine's default stands and the summary says so.
CONTEXT_BYTES = os.environ.get("BERRY_CONTEXT_BYTES")
# THE WINDOW HAS A PRICE: the working window in the model's tokens, below the catalog's context length. Measured on
# TB 2.1 first-20 round 2 (2026-09-08): a generation at 200k+ input tokens took 8.6 s against 3.8 s below 50k with the
# cache at 98%, and a task that grew to 336k tokens under 0.75 of a 1M window timed out; compaction at 0.75 of 200k
# keeps every generation near the cheap end.
CONTEXT_TOKENS = os.environ.get("BERRY_CONTEXT_TOKENS", "200000")
NODE_MAJOR = 24  # package.json engines: node >= 24
PASSTHROUGH_KEYS = ("OPENROUTER_API_KEY", "OPENAI_API_KEY", "SERPER_API_KEY")

AGENT_HOME = "$HOME/berry"
RUNNER = Path(__file__).with_name("task.ts")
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
        """The committed tree as one tarball, built once per commit — the container gets the repo without any credential."""
        commit = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=REPO_ROOT, check=True, capture_output=True, text=True).stdout.strip()
        archive = Path(tempfile.gettempdir()) / f"berry-{commit}.tar.gz"
        if not archive.exists():
            subprocess.run(["git", "archive", "--format=tar.gz", "-o", str(archive), "HEAD"], cwd=REPO_ROOT, check=True)
        return archive, commit

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        await self.ensure_system_dependencies(environment, ("curl", "bash", "tar"))
        archive, commit = self._archive()
        await environment.upload_file(archive, "/tmp/berry.tar.gz")
        await environment.upload_file(RUNNER, "/tmp/berry-task.ts")
        await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                f"{nvm_node_install_snippet(NODE_MAJOR)} && "
                f"rm -rf {AGENT_HOME} && mkdir -p {AGENT_HOME} && tar -xzf /tmp/berry.tar.gz -C {AGENT_HOME} && "
                f"mkdir -p {AGENT_HOME}/scripts && cp /tmp/berry-task.ts {AGENT_HOME}/scripts/task.ts && "
                f"echo {shlex.quote(commit)} > {AGENT_HOME}/.berry-commit && "
                f"cd {AGENT_HOME} && npm ci --ignore-scripts --no-audit --no-fund"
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
        deadline = int(value) if value else None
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
        await self.exec_as_agent(
            environment,
            command=(
                f". ~/.nvm/nvm.sh; cd {AGENT_HOME} && set -o pipefail; "
                f"mkdir -p {LOGS}/.berry; "
                f"BERRY_COMPUTER_UNSAFE=1 BERRY_DIR={LOGS}/.berry BERRY_WORKSPACE=/app "
                f"BERRY_MODEL={model} BERRY_STEPS={shlex.quote(STEPS)} BERRY_MAX_OUTPUT={shlex.quote(MAX_OUTPUT)} "
                + (f"BERRY_CONTEXT_BYTES={shlex.quote(CONTEXT_BYTES)} " if CONTEXT_BYTES else "")
                + (f"BERRY_CONTEXT_TOKENS={shlex.quote(CONTEXT_TOKENS)} " if CONTEXT_TOKENS else "")
                + (f"BERRY_DEADLINE_S={deadline} " if deadline is not None else "")
                + "LOG=trace "
                f"node scripts/task.ts --file {LOGS}/instruction.md "
                f"2>>{LOGS}/berry.log </dev/null | tee -a {LOGS}/berry.out"
            ),
            env=env,
        )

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
            context.metadata = {**(context.metadata or {}), "berry": summary}
            return

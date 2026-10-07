"""Install a frozen Berry snapshot and run one native execution per Harbor trial."""
import json
import math
import os
from pathlib import Path
import shlex
import time

from harbor.agents.installed.base import BaseInstalledAgent
from harbor.agents.model_connection import ModelConnectionSpec
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from harbor.models.task.config import TaskConfig
from harbor.models.trial.config import TrialConfig

from .prepare import sha256


def run_script(logs: str) -> str:
    # The shell observes even native crashes. It records host evidence separately
    # from the machine's accepted outcome and never restarts the child.
    return f'''export PATH="$HOME/.berry-bench/node/bin:$PATH"
"$HOME/.berry-bench/node/bin/node" --report-on-fatalerror --report-uncaught-exception --report-exclude-env --report-exclude-network --report-directory={shlex.quote(logs)} "$HOME/.berry-bench/app/bench/terminal-bench/src/task.ts" {shlex.quote(logs + '/task.json')} >{shlex.quote(logs + '/stdout.log')} 2>{shlex.quote(logs + '/stderr.log')}
status=$?
printf '{{"exit_code":%d}}\\n' "$status" >{shlex.quote(logs + '/process.json')}
exit "$status"
'''


def timeout_seconds(trial: TrialConfig, task: TaskConfig) -> float:
    # Same documented trial precedence as pinned Harbor 0.23.0, including the
    # cap BEFORE multiplication. No guessed deadline when metadata is missing.
    base = trial.agent.override_timeout_sec or task.agent.timeout_sec
    if base is None:
        raise ValueError("Berry trials require a finite agent timeout")
    multiplier = trial.agent_timeout_multiplier
    seconds = min(base, trial.agent.max_timeout_sec or math.inf) * (trial.timeout_multiplier if multiplier is None else multiplier)
    if not math.isfinite(seconds) or seconds <= 15:
        raise ValueError("Agent timeout must leave more than 15 seconds for setup and cleanup")
    return seconds


class BerryAgent(BaseInstalledAgent):
    MODEL_CONNECTION = ModelConnectionSpec(passthrough=True)

    @staticmethod
    def name() -> str:
        return "berry"

    def get_version_command(self) -> str:
        return 'cat "$HOME/.berry-bench/source-sha256"'

    async def install(self, environment: BaseEnvironment) -> None:
        package = Path(os.environ["BERRY_BENCH_PACKAGE"])
        manifest = json.loads((package / "manifest.json").read_text())
        for name, key in (("agent.tar.gz", "archive_sha256"), ("node.tar.gz", "node_sha256")):
            if sha256((package / name).read_bytes()) != manifest[key]:
                raise RuntimeError(f"Prepared {name} checksum mismatch")
        await self.ensure_system_dependencies(environment, ("bash", "tar"))
        await environment.upload_file(package / "agent.tar.gz", "/tmp/berry-agent.tar.gz")
        # Docker cp preserves symlinks by default; upload the actual cached bytes.
        await environment.upload_file((package / "node.tar.gz").resolve(), "/tmp/berry-node.tar.gz")
        # Docker copies the host archive's mode/owner. Node downloads are staged
        # privately; the task's non-root agent still needs to read runtime bytes.
        await self.exec_as_root(environment, command="chmod 644 /tmp/berry-agent.tar.gz /tmp/berry-node.tar.gz")
        await self.exec_as_agent(environment, command='''
set -eu
test "$(uname -s)/$(uname -m)" = Linux/x86_64
mkdir -p "$HOME/.berry-bench/app" "$HOME/.berry-bench/node"
tar xzf /tmp/berry-agent.tar.gz -C "$HOME/.berry-bench/app"
tar xzf /tmp/berry-node.tar.gz -C "$HOME/.berry-bench/node" --strip-components=1
"$HOME/.berry-bench/node/bin/node" --version
''')
        logs = str(self.environment_logs_dir / "berry")
        await self.exec_as_agent(environment, command=f"mkdir -p {shlex.quote(logs)}")
        await self._upload_config_text(environment, content=manifest["source_sha256"] + "\n",
                                       remote_path="/tmp/berry-source-sha256", filename="source-sha256")
        await self.exec_as_agent(environment, command='cp /tmp/berry-source-sha256 "$HOME/.berry-bench/source-sha256"')
        await self._upload_config_text(environment, content=json.dumps(manifest, indent=2),
                                       remote_path=f"{logs}/manifest.json", filename="manifest.json")

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        started = time.time()
        trial = TrialConfig.model_validate_json((self.logs_dir.parent / "config.json").read_text())
        if trial.task.path is None:
            raise ValueError("Use the runner's pinned local TB2.1 dataset")
        task = TaskConfig.model_validate_toml((trial.task.path / "task.toml").read_text())
        seconds = timeout_seconds(trial, task)
        workspace = (await self.exec_as_agent(environment, command="pwd -P")).stdout.strip()
        logs = str(self.environment_logs_dir / "berry")
        calls = int(self._get_env("BERRY_BENCH_CALLS") or "1024")
        steps = int(self._get_env("BERRY_BENCH_STEPS") or "2048")
        if calls < 1 or steps < 1:
            raise ValueError("Call and step limits must be positive")
        config = {"workspace": workspace, "logs": logs, "instruction": instruction,
                  "model": self.model_name,
                  "connection": self._get_env("BERRY_BENCH_CONNECTION") or "openrouter-deepseek-flash",
                  "deadline": math.floor((started + seconds - 10) * 1000), "calls": calls, "steps": steps,
                  "assembly": self._get_env("BERRY_BENCH_ASSEMBLY") or "workspace"}
        await self._upload_config_text(environment, content=json.dumps(config),
                                       remote_path=f"{logs}/task.json", filename="task.json")
        command = run_script(logs)
        await self._upload_config_text(environment, content=command, remote_path=f"{logs}/run.sh", filename="run.sh")
        # Credentials travel only in process environment, never the archived config.
        env = {key: value for key in ("OPENROUTER_API_KEY", "ANTHROPIC_API_KEY") if (value := self._get_env(key))}
        await self.exec_as_agent(environment, command=f"bash {shlex.quote(logs + '/run.sh')}", env=env)

    def populate_context_post_run(self, context: AgentContext) -> None:
        manifest_path = self.logs_dir / "berry" / "manifest.json"
        if not manifest_path.exists():
            return
        manifest = json.loads(manifest_path.read_text())
        metadata = {"source_sha256": manifest["source_sha256"], "git_head": manifest["git_head"],
                    "node_version": manifest["node_version"]}
        process_path = self.logs_dir / "berry" / "process.json"
        if process_path.exists():
            metadata["process"] = json.loads(process_path.read_text())
        context.metadata = {**(context.metadata or {}), "berry": metadata}
        path = self.logs_dir / "berry" / "summary.json"
        if not path.exists():
            return
        summary = json.loads(path.read_text())
        metadata.update({
            "execution_id": summary["executionId"],
            "outcome": summary["outcome"]["status"], "elapsed_ms": summary["elapsed_ms"],
            "dispatched_models": summary["dispatched_models"], "calls": summary["calls"],
        })
        generations = summary["generations"]
        usage = [item["outcome"]["content"].get("usage", {}) for item in generations
                 if item["outcome"] and item["outcome"]["status"] == "completed"
                 and isinstance(item["outcome"]["content"], dict)]
        # Missing or failed generations leave totals unknown, rather than zero.
        for field, key in (("n_input_tokens", "prompt_tokens"), ("n_output_tokens", "completion_tokens"), ("cost_usd", "cost")):
            values = [item.get(key) if isinstance(item, dict) else None for item in usage]
            if values and len(values) == len(generations) and all(isinstance(value, (int, float)) and not isinstance(value, bool) for value in values):
                setattr(context, field, sum(values))

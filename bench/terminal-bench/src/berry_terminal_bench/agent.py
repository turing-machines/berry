"""Install a frozen Berry snapshot and run one native execution per Harbor trial."""
import hashlib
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

def run_script(logs: str) -> str:
    # The shell observes even native crashes. It records host evidence separately
    # from the runtime's accepted outcome and never restarts the child.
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
        manifest = shlex.quote(str(self.environment_logs_dir / "berry/manifest.json"))
        return f'''"$HOME/.berry-bench/node/bin/node" -p 'require(process.argv[1]).source_sha256' {manifest}'''

    async def install(self, environment: BaseEnvironment) -> None:
        package = Path(os.environ["BERRY_BENCH_PACKAGE"])
        manifest = json.loads((package / "manifest.json").read_text())
        for name, key in (("agent.tar.gz", "archive_sha256"), ("node.tar.gz", "node_sha256")):
            if hashlib.sha256((package / name).read_bytes()).hexdigest() != manifest[key]:
                raise RuntimeError(f"Prepared {name} checksum mismatch")
        await self.ensure_system_dependencies(environment, ("bash", "tar"))
        await environment.upload_file(package / "agent.tar.gz", "/tmp/berry-agent.tar.gz")
        # Docker cp preserves symlinks by default; upload the actual cached bytes.
        await environment.upload_file((package / "node.tar.gz").resolve(), "/tmp/berry-node.tar.gz")
        # Docker copies the host archive's mode/owner. Node downloads are staged
        # privately; the task's non-root agent still needs to read runtime bytes.
        # Node links libatomic dynamically. Minimal Debian and Ubuntu images
        # can lack the library even when bash and tar are already installed.
        await self.exec_as_root(environment, command="""
set -eu
chmod 644 /tmp/berry-agent.tar.gz /tmp/berry-node.tar.gz
if ! ldconfig -p | grep -Fq 'libatomic.so.1'; then
    apt-get -o Acquire::Retries=2 update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends libatomic1
fi
""")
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
        config = {"workspace": workspace, "logs": logs, "instruction": instruction,
                  "model": self.model_name,
                  "deadline": math.floor((started + seconds - 10) * 1000)}
        await self._upload_config_text(environment, content=json.dumps(config),
                                       remote_path=f"{logs}/task.json", filename="task.json")
        # Credentials travel only in process environment, never the archived config.
        env = {"OPENROUTER_API_KEY": self._get_env("OPENROUTER_API_KEY")}
        if not env["OPENROUTER_API_KEY"]:
            raise ValueError("Terminal-Bench requires OPENROUTER_API_KEY")
        await self.exec_as_agent(environment, command=run_script(logs), env=env)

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
            "session_id": summary["sessionId"],
            "outcome": summary["outcome"]["status"], "elapsed_ms": summary["elapsed_ms"],
        })
        if "error" in summary:
            metadata["error"] = summary["error"]
        # The task driver reports usage only when it measured dispatches.
        if not {"dispatched_models", "calls", "usage"} <= summary.keys():
            return
        usage = summary["usage"]
        metadata.update({"dispatched_models": summary["dispatched_models"], "calls": summary["calls"], "usage": usage})
        if 0 < usage["measuredRequests"] == len(summary["dispatched_models"]):
            context.n_input_tokens = usage["inputTokens"]
            context.n_output_tokens = usage["outputTokens"]

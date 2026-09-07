"""Long-Horizon Terminal-Bench (LHTB, arXiv 2607.08964) on Harbor 0.22.

LHTB ships its continue-until-timeout loop as a whole-file replacement of Harbor
0.20's single_step.py. Harbor 0.22 already carries agent.resume and per-phase
agent runs, so the loop is one method installed on SingleStepTrial by this
module's launcher; a task without `continue_until_timeout = true` under [agent]
in task.toml runs the stock trial untouched, so Terminal-Bench 2.x is unaffected.

The protocol is LHTB's hardened one: each phase is one agent invocation, the
first a run and every later one a resume with the base instruction plus a
binary rejection (no verifier details, no reward), each phase bounded by
min(remaining, LHTB_CHECKPOINT_INTERVAL_SEC); after a phase the interim
verifier runs (the shared kind inside the agent environment, the separate kind
from freshly collected artifacts), the checkpoint is recorded, the hidden tests
and the verifier's logs are scrubbed from the environment, and the loop ends on
a full pass or at the agent timeout. The stock final verifier then judges what
stands. HB_VERIFIER_FEEDBACK_MODE=diagnostic exposes verifier feedback and is
not benchmark-comparable.

What LHTB freezes and this port does not: LHTB stops the agent's tmux process
tree while the interim verifier runs. Berry's machine has returned when a phase
ends, and every process left on the computer is the computer's, as LHTB itself
leaves services started outside the agent's shell running; the scrub after the
verifier is the same as LHTB's.

    python -m berry_terminal_bench.lhtb run -p datasets/lhtb/tasks \
      --agent-import-path berry_terminal_bench:BerryAgent -m berry/minimax-m3 -n 2
"""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
import time
import tomllib
from pathlib import Path
from typing import Any

from harbor.agents.installed.base import NonZeroAgentExitCodeError
from harbor.models.agent.context import AgentContext
from harbor.models.task.task import Task
from harbor.models.task.verifier_mode import VerifierEnvironmentMode, resolve_task_verifier_mode
from harbor.models.verifier.result import VerifierResult
from harbor.trial.errors import AgentTimeoutError
from harbor.trial.single_step import SingleStepTrial

CHECKPOINT_INTERVAL_SEC = float(os.environ.get("LHTB_CHECKPOINT_INTERVAL_SEC", "1800"))
FEEDBACK_MODES = ("binary", "diagnostic")
TESTS_DIR = "/tests"
VERIFIER_LOGS = "/logs/verifier"


def continue_until_timeout(task: Task) -> bool:
    """The LHTB flag under [agent] in task.toml; Harbor 0.22's AgentConfig drops unknown fields, so it is read raw."""
    try:
        raw = tomllib.loads(Path(task.paths.config_path).read_text())
    except (OSError, tomllib.TOMLDecodeError):
        return False
    return bool(raw.get("agent", {}).get("continue_until_timeout", False))


def feedback_mode() -> str:
    mode = os.environ.get("HB_VERIFIER_FEEDBACK_MODE", "binary").strip().lower()
    if mode not in FEEDBACK_MODES:
        raise ValueError(f"HB_VERIFIER_FEEDBACK_MODE must be one of {', '.join(FEEDBACK_MODES)}; got {mode!r}")
    return mode


def reward_of(result: VerifierResult | None) -> float | None:
    if result is None or not result.rewards:
        return None
    try:
        return float(result.rewards.get("reward", 0))
    except (TypeError, ValueError):
        return None


def passed(result: VerifierResult | None) -> bool:
    reward = reward_of(result)
    return reward is not None and reward >= 1.0


def rejection(base: str, *, phase: int, remaining_sec: int, mode: str, feedback: str | None) -> str:
    """LHTB's continuation: the base instruction, then a rejection that in binary mode carries nothing of the verifier."""
    if mode == "diagnostic":
        body = (
            "## VERIFICATION FAILED — CONTINUE WORKING\n\n"
            f"Your previous attempt did not pass verification (phase {phase}). "
            f"You still have approximately {remaining_sec} seconds remaining in this trial.\n\n"
            "**Do not stop.** This trial only ends at timeout or full verifier success. "
            "Your shell session and project files are unchanged — keep fixing the task.\n\n"
            f"Verifier feedback:\n{(feedback or 'Verification failed.').strip()}\n"
        )
    else:
        body = (
            "Your submitted solution did not pass verification. No verifier details, "
            "test output, scalar reward, or hidden requirements are available. "
            "Continue working from the current project state. Re-read the original "
            "requirements, inspect your implementation, and run your own focused "
            f"checks before submitting again. This is continuation {phase}; "
            f"approximately {remaining_sec} seconds remain."
        )
    return f"{base.rstrip()}\n\n---\n{body}"


def merged(phases: list[AgentContext], *, phase: int, checkpoints: list[dict[str, Any]], mode: str) -> AgentContext:
    """One context for the trial: the phases' numbers summed, the last phase's metadata kept, the loop's facts added."""

    def total(field: str) -> int | float | None:
        values = [getattr(held, field) for held in phases if getattr(held, field) is not None]
        return sum(values) if values else None

    rollouts = [detail for held in phases if held.rollout_details for detail in held.rollout_details]
    metadata: dict[str, Any] = dict(phases[-1].metadata or {}) if phases else {}
    metadata["continue_until_timeout_phases"] = phase
    metadata["continue_until_timeout_checkpoints"] = checkpoints
    metadata["verifier_feedback_mode"] = mode
    metadata["phase_metadata"] = [held.metadata or {} for held in phases]
    return AgentContext(
        n_input_tokens=total("n_input_tokens"),
        n_cache_tokens=total("n_cache_tokens"),
        n_output_tokens=total("n_output_tokens"),
        cost_usd=total("cost_usd"),
        rollout_details=rollouts or None,
        metadata=metadata,
    )


async def _scrub_after_interim(trial: SingleStepTrial, phase: int) -> None:
    """LHTB's scrub: the verifier's logs move aside host-side, and the environment loses the hidden tests and the logs."""
    live = Path(str(trial.paths.verifier_dir))
    try:
        if live.exists() and any(live.iterdir()):
            snapshot = live.parent / f"verifier-interim-{phase}"
            snapshot.mkdir(parents=True, exist_ok=True)
            for entry in live.iterdir():
                shutil.move(str(entry), str(snapshot / entry.name))
    except OSError as exc:
        trial.logger.warning("interim verifier logs could not be moved aside: %s", exc)
    try:
        await trial.agent_environment.exec(
            command=f"rm -rf {TESTS_DIR} {VERIFIER_LOGS}/* {VERIFIER_LOGS}/.[!.]* 2>/dev/null; true",
            timeout_sec=60,
        )
    except Exception as exc:  # the environment may already be gone at the deadline
        trial.logger.warning("interim scrub did not run in the environment: %s", exc)


async def _interim_verifier(trial: SingleStepTrial, phase: int) -> VerifierResult | None:
    mode = resolve_task_verifier_mode(trial.task.config)
    user = trial.task.config.verifier.user
    timeout = trial._verifier_timeout_sec
    try:
        if mode == VerifierEnvironmentMode.SEPARATE:
            artifacts = Path(str(trial.paths.artifacts_dir)).parent / f"artifacts-interim-{phase}"
            await trial._collect_artifacts_phased(artifacts_dir=artifacts)
            return await trial._run_separate_verifier(key=f"interim-{phase}", timeout_sec=timeout, artifacts_dir=artifacts, user=user)
        return await trial._run_shared_verifier(timeout_sec=timeout, user=user)
    except asyncio.TimeoutError:
        trial.logger.warning("interim verifier timed out at phase %s; the agent continues", phase)
        return None
    finally:
        await _scrub_after_interim(trial, phase)


async def run_agent_until_timeout(trial: SingleStepTrial) -> None:
    """The LHTB phase loop on Harbor 0.22's trial."""
    timeout = trial._agent_timeout_sec
    mode = feedback_mode()
    if mode == "diagnostic":
        trial.logger.warning("HB_VERIFIER_FEEDBACK_MODE=diagnostic exposes verifier details; results are not benchmark-comparable")
    base = trial.task.instruction
    instruction = base
    user = trial.task.config.agent.user
    started = time.monotonic()
    deadline = started + float(timeout)
    phase = 0
    phases: list[AgentContext] = []
    checkpoints: list[dict[str, Any]] = []
    first_started = None
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            ended = False
            try:
                await trial._run_agent_phase(
                    target=trial.result,
                    instruction=instruction,
                    timeout_sec=min(remaining, CHECKPOINT_INTERVAL_SEC),
                    user=user,
                    resume=phase > 0,
                )
            except NotImplementedError:
                trial.logger.warning("agent does not support resume; keeping the phase-%s result", phase - 1)
                break
            except AgentTimeoutError as exc:
                if time.monotonic() >= deadline:
                    trial._record_exception(exc)
                    ended = True
                # otherwise the checkpoint interval ended the phase: verify and continue
            except NonZeroAgentExitCodeError as exc:
                trial._record_exception(exc)
                ended = True
            finally:
                await trial._sync_agent_output(trial.result)
            if first_started is None and trial.result.agent_execution is not None:
                first_started = trial.result.agent_execution.started_at
            phases.append(trial.result.agent_result or AgentContext())
            if ended:
                break
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            interim = await _interim_verifier(trial, phase)
            checkpoints.append({
                "phase": phase,
                "elapsed_sec": round(time.monotonic() - started, 1),
                "reward": reward_of(interim),
                "passed": passed(interim),
            })
            if passed(interim):
                break
            phase += 1
            feedback = None
            if mode == "diagnostic":
                snapshot = Path(str(trial.paths.verifier_dir)).parent / f"verifier-interim-{phase - 1}" / "reward.txt"
                feedback = f"Verifier reward: {snapshot.read_text().strip()}" if snapshot.exists() else None
            instruction = rejection(base, phase=phase, remaining_sec=max(0, int(remaining)), mode=mode, feedback=feedback)
            trial.logger.info("continue_until_timeout: verification failed at phase %s; resuming the agent (%.0f s remain)", phase, remaining)
    finally:
        if phases:
            trial.result.agent_result = merged(phases, phase=phase, checkpoints=checkpoints, mode=mode)
        if first_started is not None and trial.result.agent_execution is not None:
            trial.result.agent_execution.started_at = first_started


_stock_run_agent = SingleStepTrial._run_agent


async def _run_agent(self: SingleStepTrial) -> None:
    if continue_until_timeout(self.task) and self._agent_timeout_sec is not None:
        await run_agent_until_timeout(self)
    else:
        await _stock_run_agent(self)


def install() -> None:
    """Put the LHTB loop on SingleStepTrial; idempotent."""
    SingleStepTrial._run_agent = _run_agent  # type: ignore[method-assign]


def main() -> None:
    install()
    from harbor.cli.main import app

    sys.exit(app())


if __name__ == "__main__":
    main()

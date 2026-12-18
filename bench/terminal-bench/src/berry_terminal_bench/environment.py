"""Harbor's single-container tasks on published images, under the host Docker guard."""
import asyncio
import os
from pathlib import Path
import shlex
from weakref import WeakKeyDictionary

from harbor.environments.base import BaseEnvironment, ExecResult
from harbor.environments.capabilities import EnvironmentResourceCapabilities
from harbor.models.task.config import TaskConfig
from harbor.models.trial.paths import EnvironmentPaths
from harbor.models.trial.config import ResourceMode


class PrebuiltEnvironment(BaseEnvironment):
    @staticmethod
    def type() -> str:
        return "berry-prebuilt"

    @classmethod
    def resource_capabilities(cls):
        return EnvironmentResourceCapabilities(cpu_limit=True, memory_limit=True)

    def _validate_definition(self):
        if not self.task_env_config.docker_image or (self.environment_dir / "docker-compose.yaml").exists():
            raise ValueError("Local trials require a published, single-container task image")
        self.container = None

    async def _docker(self, *args, env=None, timeout=300, check=True):
        # Pass credential overrides by name, outside argv and diagnostics.
        child = await asyncio.create_subprocess_exec("docker", *args, env=env,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
        try:
            stdout, stderr = await asyncio.wait_for(child.communicate(), timeout)
        finally:
            if child.returncode is None:
                child.kill()
                await child.wait()
        result = ExecResult(stdout=stdout.decode(errors="replace"), stderr=stderr.decode(errors="replace"),
                            return_code=child.returncode)
        if check and result.return_code:
            raise RuntimeError(f"Docker {args[0]} failed: {result.stderr.strip()}")
        return result

    _pull_locks: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = WeakKeyDictionary()

    @classmethod
    def _pull_lock(cls) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        lock = cls._pull_locks.get(loop)
        if lock is None:
            lock = asyncio.Lock()
            cls._pull_locks[loop] = lock
        return lock

    async def _ensure_image(self, image):
        inspect = ("image", "inspect", "--format", "{{.Id}}", image)
        if not (await self._docker(*inspect, check=False)).return_code:
            return
        # Serialize concurrent pulls in one process so parallel workers do not
        # race on containerd's shared content-store ingest commits.
        async with PrebuiltEnvironment._pull_lock():
            if not (await self._docker(*inspect, check=False)).return_code:
                return
            # The daemon can lose a lease, drop a TCP stream or fail to unpack a
            # layer during a pull. Reconcile the published image before retrying
            # acquisition. Harbor's one startup deadline covers every attempt.
            for attempt in range(1, 6):
                result = await self._docker("pull", image, timeout=None, check=False)
                if not result.return_code:
                    return
                detail = result.stderr.strip()
                lost_content = ("lease does not exist" in detail
                                or ("content digest sha256:" in detail and "not found" in detail)
                                or ("failed commit on ref" in detail and "no such file or directory" in detail))
                bad_layer = "failed to extract layer" in detail and any(reason in detail for reason in
                    ("no such file or directory", "invalid tar header", "crc32 mismatch"))
                transient_network = any(reason in detail for reason in
                    ("connection reset by peer", "unexpected EOF", "TLS handshake timeout", "i/o timeout", "failed to copy"))
                if lost_content or bad_layer or transient_network:
                    if not (await self._docker(*inspect, check=False)).return_code:
                        return
                    if attempt < 5:
                        self.logger.warning("Retrying acquisition of %s after pull %s failed: %s", image, attempt, detail)
                        await asyncio.sleep(attempt)
                        continue
                raise RuntimeError(f"Docker pull failed: {detail}")

    async def start(self, force_build: bool):
        if force_build:
            raise ValueError("Local trials require a prebuilt image")
        image = self.task_env_config.docker_image
        await self._ensure_image(image)
        args = []
        if cpus := self._resource_limit_value("cpu", auto_mode=ResourceMode.LIMIT):
            args += ["--cpus", str(cpus)]
        if memory := self._resource_limit_value("memory", auto_mode=ResourceMode.LIMIT):
            args += ["--memory", f"{memory}m"]
        created = await self._docker("create", *args, image, "sh", "-c", "sleep infinity")
        self.container = created.stdout.strip()
        await self._docker("start", self.container)
        result = await self.ensure_dirs(self._mount_targets(writable_only=True))
        if result is not None and result.return_code:
            raise RuntimeError("Unable to prepare Harbor log directories")
        await self._upload_environment_dir_after_start()

    async def stop(self, delete: bool):
        if self.container:
            if delete:
                await self._docker("rm", "-f", self.container)
                self.container = None
            else:
                await self._docker("stop", self.container)

    async def exec(self, command, cwd=None, env=None, timeout_sec=None, user=None):
        args = []
        if directory := cwd or self.task_env_config.workdir:
            args += ["--workdir", directory]
        user = self._resolve_user(user)
        if user is not None:
            args += ["--user", str(user)]
        variables = self._merge_env(env) or {}
        for key in variables:
            args += ["--env", key]
        return await self._docker("exec", *args, self.container, "bash", "-c", command,
                                  env={**os.environ, **variables}, timeout=timeout_sec or 3600, check=False)

    async def upload_file(self, source_path, target_path):
        await self._docker("cp", str(source_path), f"{self.container}:{target_path}")

    async def upload_dir(self, source_dir, target_dir):
        result = await self.ensure_dirs([target_dir])
        if result.return_code:
            raise RuntimeError("Unable to prepare upload directory")
        await self.upload_file(f"{source_dir}/.", target_dir)

    async def download_file(self, source_path, target_path):
        await self._docker("cp", f"{self.container}:{source_path}", str(target_path))

    async def download_dir(self, source_dir, target_dir):
        Path(target_dir).mkdir(parents=True, exist_ok=True)
        await self.download_file(f"{source_dir}/.", target_dir)

    async def download_dir_filtered(self, *, source_dir, target_dir, include=None, exclude=None, protect=None):
        if source_dir == str(EnvironmentPaths.for_os(self.os).agent_dir):
            logs = shlex.quote(source_dir + "/berry")
            try:
                task = TaskConfig.model_validate_toml((self.environment_dir.parent / "task.toml").read_text())
                report = await self.exec(f'if [ -f {logs}/execution.json ]; then '
                                         f'"$HOME/.berry-bench/node/bin/node" "$HOME/.berry-bench/app/bench/terminal-bench/src/history.ts" {logs}; fi',
                                         user=task.agent.user, timeout_sec=150)
                if report.return_code:
                    self.logger.warning("Unable to export public session history: %s", report.stderr.strip())
            except (OSError, RuntimeError, TimeoutError) as error:
                self.logger.warning("Unable to export public session history: %s", error)
        await super().download_dir_filtered(source_dir=source_dir, target_dir=target_dir, include=include, exclude=exclude, protect=protect)

"""Pinned installation witnesses using a local temporary Git repository; no provider or container."""
import asyncio
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from berry_terminal_bench import agent


class Installation(unittest.TestCase):
    def test_installation_uses_the_pinned_project_tree_and_runner(self):
        for prefix in ("", "berry"):
            with self.subTest(prefix=prefix), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                project = root / prefix
                project.mkdir(exist_ok=True)
                runner = project / "bench/terminal-bench/src/berry_terminal_bench/task.ts"
                runner.parent.mkdir(parents=True)
                runner.write_text("pinned runner")
                lockfile = project / "package-lock.json"
                lockfile.write_text('{"lockfileVersion":3}')
                (project / "package.json").write_text('{"name":"fixture"}')
                modules = project / "node_modules"
                modules.mkdir()
                (modules / "fixture").write_text("installed dependency")

                def git(*args):
                    return subprocess.run(["git", *args], cwd=root, check=True, capture_output=True, text=True).stdout.strip()

                git("init")
                git("add", ".")
                git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "fixture")
                commit = git("rev-parse", "HEAD")
                cache = root / "cache"
                cache.mkdir()
                with patch.object(agent, "REPO_ROOT", project), patch.dict(os.environ, {"BENCH_COMMIT": commit}), patch.object(agent.tempfile, "gettempdir", return_value=str(cache)):
                    archive, installed = agent.BerryAgent._archive()
                    self.assertEqual(installed, commit)
                    with tarfile.open(archive) as tree:
                        self.assertEqual(tree.extractfile("bench/terminal-bench/src/berry_terminal_bench/task.ts").read(), b"pinned runner")
                        self.assertIn("package.json", tree.getnames())
                    runner.write_text("uncommitted runner from another experiment")
                    self.assertEqual(agent.BerryAgent._archive(), (archive, commit))

                    node = root / "node.tar.gz"
                    node.write_bytes(b"fixture runtime")
                    installed_agent = SimpleNamespace(
                        _archive=agent.BerryAgent._archive,
                        _modules_archive=agent.BerryAgent._modules_archive,
                        _node_archive=lambda: node,
                        ensure_system_dependencies=AsyncMock(), exec_as_agent=AsyncMock(),
                    )
                    environment = SimpleNamespace(upload_file=AsyncMock())
                    asyncio.run(agent.BerryAgent.install(installed_agent, environment))
                    self.assertEqual(len(environment.upload_file.call_args_list), 3)
                    self.assertNotIn(runner, [call.args[0] for call in environment.upload_file.call_args_list])
                    command = installed_agent.exec_as_agent.call_args.kwargs["command"]
                    self.assertIn("/bench/terminal-bench/src/berry_terminal_bench/task.ts $HOME/berry/scripts/task.ts", command)
                    self.assertEqual(len(installed_agent._installed_lock), 16)
                    lockfile.write_text('{"lockfileVersion":3,"changed":true}')
                    with self.assertRaisesRegex(RuntimeError, "differs from the pinned tree"):
                        agent.BerryAgent._modules_archive(archive)


if __name__ == "__main__":
    unittest.main()

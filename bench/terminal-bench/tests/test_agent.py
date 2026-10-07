import asyncio
import io
import json
import os
from pathlib import Path, PurePosixPath
import tempfile
import subprocess
import shutil
import tarfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from harbor.models.task.config import TaskConfig
from harbor.models.trial.config import TrialConfig

from berry_terminal_bench.agent import BerryAgent, timeout_seconds
from berry_terminal_bench import agent as adapter
from berry_terminal_bench.prepare import source_files, write_source, sha256, prepare, ROOT, SOURCE_DIRS, NODE_VERSION


class AgentTests(unittest.TestCase):
    def test_runner_records_normal_and_abnormal_process_exit_without_retry_or_secrets(self):
        for ending, code in [('process.exit(0)', 0), ('process.exit(7)', 7),
                             ('process.kill(process.pid, "SIGKILL")', 137), ('throw new Error("witness")', 1)]:
            with self.subTest(ending=ending), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                logs = root / "logs with spaces"
                logs.mkdir()
                runtime = root / '.berry-bench/node/bin'
                runtime.mkdir(parents=True)
                (runtime / 'node').symlink_to(shutil.which('node'))
                source = root / '.berry-bench/app/bench/terminal-bench/src'
                source.mkdir(parents=True)
                (source / 'task.ts').write_text('import {appendFileSync} from "node:fs";\n'
                    f'appendFileSync({json.dumps(str(logs / "attempts"))}, "once\\n");\n' + ending)
                # Synthetic environment only: no real credentials in this child.
                result = subprocess.run(['bash', '-c', adapter.run_script(str(logs))],
                    env={'HOME': str(root), 'PATH': '/usr/bin:/bin', 'OPENROUTER_API_KEY': 'secret-fixture'},
                    capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, code)
                self.assertEqual(json.loads((logs / 'process.json').read_text()), {'exit_code': code})
                self.assertEqual((logs / 'attempts').read_text(), 'once\n')
                self.assertFalse((logs / 'summary.json').exists())
                self.assertNotIn('secret-fixture', (logs / 'process.json').read_text())
                if ending.startswith('throw'):
                    report, = logs.glob('report.*.json')
                    contents = report.read_text()
                    self.assertNotIn('secret-fixture', contents)
                    self.assertNotIn('environmentVariables', json.loads(contents))

    def test_process_failure_metadata_does_not_invent_a_native_outcome(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            logs = root / 'berry'
            logs.mkdir()
            (logs / 'manifest.json').write_text(json.dumps({'source_sha256': 'source', 'git_head': 'commit', 'node_version': 'runtime'}))
            (logs / 'process.json').write_text('{"exit_code":139}')
            context = SimpleNamespace(metadata=None)
            BerryAgent.populate_context_post_run(SimpleNamespace(logs_dir=root), context)
            self.assertEqual(context.metadata['berry']['process'], {'exit_code': 139})
            self.assertNotIn('outcome', context.metadata['berry'])
            self.assertEqual(context.metadata['berry']['git_head'], 'commit')

    def test_snapshot_uses_committed_bytes_and_cache_keeps_commit_identity(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / 'repo'
            root.mkdir()
            def git(*args):
                return subprocess.check_output(['git', '-c', 'user.name=Witness', '-c', 'user.email=witness@example.invalid',
                                                *args], cwd=root, text=True).strip()
            git('init', '-q')
            for directory in (*SOURCE_DIRS, 'bench/terminal-bench/src'):
                path = root / directory / 'fixture.ts'
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('committed bytes')
            for name in ('package.json', 'package-lock.json', 'bench/terminal-bench/pyproject.toml', 'bench/terminal-bench/uv.lock'):
                (root / name).write_text('{}')
            git('add', '.')
            git('commit', '-qm', 'First')
            first = git('rev-parse', 'HEAD')
            # Uncommitted and untracked files cannot enter a commit-pinned run.
            (root / 'machine/fixture.ts').write_text('dirty bytes')
            (root / 'machine/untracked.ts').write_text('untracked bytes')
            files = source_files(root)
            self.assertEqual(files['machine/fixture.ts'], b'committed bytes')
            self.assertNotIn('machine/untracked.ts', files)
            node = Path(temporary) / 'node.tar.gz'
            with tarfile.open(node, 'w:gz') as archive:
                content = b'#!/bin/sh\nexit 0\n'
                entry = tarfile.TarInfo(f'node-v{NODE_VERSION}-linux-x64/bin/node')
                entry.size, entry.mode = len(content), 0o755
                archive.addfile(entry, io.BytesIO(content))
            with patch('berry_terminal_bench.prepare.node_runtime', return_value=(node, sha256(node.read_bytes()))):
                cache = Path(temporary) / 'cache'
                a = prepare(root, cache)
                git('commit', '--allow-empty', '-qm', 'Same source, new commit')
                second = git('rev-parse', 'HEAD')
                b = prepare(root, cache)
                ma, mb = [json.loads((p / 'manifest.json').read_text()) for p in (a, b)]
                self.assertEqual(ma['git_head'], first)
                self.assertEqual(mb['git_head'], second)
                self.assertEqual(ma['source_sha256'], mb['source_sha256'])
                self.assertNotEqual(a, b)
                self.assertEqual(prepare(root, cache), b)
                (b / 'agent.tar.gz').write_bytes(b'corrupt cache')
                with self.assertRaisesRegex(RuntimeError, 'checksum'):
                    prepare(root, cache)

    def test_install_uploads_runtime_bytes_instead_of_a_host_cache_symlink(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            node = root / 'cached-node.tar.gz'
            node.write_bytes(b'fixture runtime')
            node.chmod(0o600)
            package = root / 'package'
            package.mkdir()
            (package / 'node.tar.gz').symlink_to(node)
            (package / 'agent.tar.gz').write_bytes(b'fixture source')
            (package / 'manifest.json').write_text(json.dumps({'source_sha256': 'source-id',
                'archive_sha256': sha256(b'fixture source'), 'node_sha256': sha256(b'fixture runtime')}))
            uploaded = {}

            async def upload(source, target):
                # Docker cp preserves a link, so accepting one would leave the
                # container pointing to an unavailable host cache path.
                self.assertFalse(Path(source).is_symlink())
                uploaded[target] = Path(source).read_bytes()

            agent = SimpleNamespace(ensure_system_dependencies=AsyncMock(), exec_as_root=AsyncMock(),
                exec_as_agent=AsyncMock(), _upload_config_text=AsyncMock(), environment_logs_dir=PurePosixPath('/logs/agent'))
            with patch.dict(os.environ, {'BERRY_BENCH_PACKAGE': str(package)}):
                asyncio.run(BerryAgent.install(agent, SimpleNamespace(upload_file=upload)))
            self.assertEqual(uploaded['/tmp/berry-node.tar.gz'], b'fixture runtime')

    def test_deadline_matches_pinned_harbor_precedence(self):
        task = TaskConfig.model_validate({"agent": {"timeout_sec": 100}})
        config = TrialConfig.model_validate({"task": {"path": "/task"}, "timeout_multiplier": 3,
                                          "agent": {"override_timeout_sec": 200, "max_timeout_sec": 150}})
        self.assertEqual(timeout_seconds(config, task), 450)
        config.agent_timeout_multiplier = 2
        self.assertEqual(timeout_seconds(config, task), 300)
        config.agent.override_timeout_sec = None
        self.assertEqual(timeout_seconds(config, task), 200)
        config.agent_timeout_multiplier = 0.01
        with self.assertRaises(ValueError):
            timeout_seconds(config, task)

    def test_snapshot_covers_new_runtime_without_legacy_state_or_keys(self):
        files = source_files(ROOT)
        self.assertIn("machine/machine.ts", files)
        self.assertIn("bench/terminal-bench/src/task.ts", files)
        self.assertIn("bundles/workspace/main.md", files)
        # The host imports installed components and the terminal page they serve.
        self.assertIn("components/openrouter/component.ts", files)
        self.assertIn("components/computer/terminal.html", files)
        # Code routines import packaged modules beside their sources.
        self.assertIn("bundles/agent-builder/continuation.mjs", files)
        self.assertFalse(any(name.startswith(("berry/", ".berry/", "workspace/", "node_modules/")) for name in files))
        self.assertFalse(any(".env" in name or "datasets/" in name for name in files))
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary)
            first = write_source(path / "first.tar", files)
            self.assertEqual(first, write_source(path / "second.tar", dict(reversed(list(files.items())))))
            files["bench/terminal-bench/src/task.ts"] += b"\n// changed runner\n"
            self.assertNotEqual(first, write_source(path / "third.tar", files))

    def test_task_text_is_uploaded_as_data_and_credentials_are_only_in_env(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            task = root / "task"
            task.mkdir()
            (task / "task.toml").write_text('[agent]\ntimeout_sec = 90\n')
            logs = root / "agent"
            logs.mkdir()
            (root / "config.json").write_text(json.dumps({"task": {"path": str(task)}}))
            agent = SimpleNamespace(logs_dir=logs, environment_logs_dir=PurePosixPath('/logs/agent'),
                model_name='deepseek/deepseek-v4-flash',
                _get_env=lambda key: 'secret-fixture' if key == 'OPENROUTER_API_KEY' else None,
                _upload_config_text=AsyncMock(), exec_as_agent=AsyncMock(return_value=SimpleNamespace(stdout='/app\n')))
            instruction = 'literal $(touch /tmp/never) `echo never` "quotes"\nnew line'
            asyncio.run(BerryAgent.run(agent, instruction, object(), object()))
            config = json.loads(agent._upload_config_text.call_args_list[0].kwargs['content'])
            self.assertEqual(config['instruction'], instruction)
            self.assertEqual(config['workspace'], '/app')
            self.assertNotIn('secret-fixture', str(agent._upload_config_text.call_args_list))
            launched = agent.exec_as_agent.call_args.kwargs
            self.assertNotIn(instruction, launched['command'])
            self.assertEqual(launched['env'], {'OPENROUTER_API_KEY': 'secret-fixture'})

    def test_missing_task_metadata_is_an_error_not_an_invented_timeout(self):
        with tempfile.TemporaryDirectory() as temporary:
            agent = SimpleNamespace(logs_dir=Path(temporary) / 'agent')
            with self.assertRaises(FileNotFoundError):
                asyncio.run(BerryAgent.run(agent, 'task', object(), object()))


if __name__ == '__main__':
    unittest.main()

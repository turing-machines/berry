import asyncio
import io
import json
import os
from pathlib import Path, PurePosixPath
import tempfile
import subprocess
import shutil
import shlex
import sys
import tarfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

from harbor.models.task.config import TaskConfig
from harbor.models.trial.config import TrialConfig

from berry_terminal_bench.agent import BerryAgent, timeout_seconds
from berry_terminal_bench import agent as adapter
from berry_terminal_bench.environment import PrebuiltEnvironment
from berry_terminal_bench.prepare import source_files, write_source, sha256, prepare, ROOT, SOURCE_DIRS, SOURCE_FILES


class AgentTests(unittest.TestCase):
    def test_prebuilt_image_reconciles_missing_content_before_retrying(self):
        missing = SimpleNamespace(return_code=1, stderr="No such image")
        lost = SimpleNamespace(return_code=1, stderr="lease does not exist: not found")
        bad_layer = SimpleNamespace(return_code=1, stderr="failed to extract layer: archive/tar: invalid tar header")
        net_reset = SimpleNamespace(return_code=1, stderr="failed to copy: read: connection reset by peer")
        denied = SimpleNamespace(return_code=1, stderr="pull access denied")
        ready = SimpleNamespace(return_code=0)
        for responses, operations, failure in [
            ([missing, missing, lost, ready], ["image", "image", "pull", "image"], None),
            ([missing, missing, bad_layer, missing, ready], ["image", "image", "pull", "image", "pull"], None),
            ([missing, missing, net_reset, missing, ready], ["image", "image", "pull", "image", "pull"], None),
            ([missing, missing, denied], ["image", "image", "pull"], "pull access denied"),
            ([missing, missing, *(lost, missing) * 5], ["image", "image", *("pull", "image") * 5], "lease does not exist"),
        ]:
            with self.subTest(operations=operations), patch("asyncio.sleep", new_callable=AsyncMock):
                env = SimpleNamespace(_docker=AsyncMock(side_effect=responses), logger=Mock())
                work = PrebuiltEnvironment._ensure_image(env, "published:task")
                if failure:
                    with self.assertRaisesRegex(RuntimeError, failure):
                        asyncio.run(work)
                else:
                    asyncio.run(work)
                self.assertEqual([call.args[0] for call in env._docker.await_args_list], operations)

    def test_prebuilt_image_serializes_concurrent_pulls(self):
        active = 0
        peak = 0
        pulled = set()

        async def run():
            nonlocal active, peak

            async def fake_docker(op, *args, **_kwargs):
                nonlocal active, peak
                if op == "image":
                    return SimpleNamespace(return_code=0 if args[-1] in pulled else 1, stderr="")
                active += 1
                peak = max(peak, active)
                await asyncio.sleep(0.02)
                pulled.add(args[-1])
                active -= 1
                return SimpleNamespace(return_code=0, stderr="")

            envs = [SimpleNamespace(_docker=fake_docker, logger=Mock()) for _ in range(3)]
            await asyncio.gather(*(PrebuiltEnvironment._ensure_image(env, f"img:{i}") for i, env in enumerate(envs)))

        asyncio.run(run())
        self.assertEqual(peak, 1)
        self.assertEqual(pulled, {"img:0", "img:1", "img:2"})

    def test_frozen_adapter_imports_without_the_build_checkout(self):
        with tempfile.TemporaryDirectory() as temporary:
            frozen = Path(temporary) / 'berry_terminal_bench'
            shutil.copytree(Path(adapter.__file__).parent, frozen, ignore=shutil.ignore_patterns('__pycache__'))
            result = subprocess.run([sys.executable, '-c',
                'from berry_terminal_bench import agent; print(agent.__file__)'],
                cwd=temporary, env={**os.environ, 'PYTHONPATH': temporary}, capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(Path(result.stdout.strip()), frozen / 'agent.py')

    def test_runner_records_normal_and_abnormal_process_exit_without_retry_or_secrets(self):
        for ending, code in [('process.exit(0)', 0), ('process.exit(7)', 7),
                             ('process.kill(process.pid, "SIGKILL")', 137), ('throw new Error("witness")', 1)]:
            with self.subTest(ending=ending), tempfile.TemporaryDirectory() as temporary:
                root = Path(temporary)
                logs = root / "logs with spaces"
                logs.mkdir()
                runtime = root / '.berry-bench/node/bin'
                runtime.mkdir(parents=True)
                (runtime / 'node').symlink_to(subprocess.check_output(['node', '-p', 'process.execPath'], text=True).strip())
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
            self.assertNotIn('error', context.metadata['berry'])
            self.assertEqual(context.metadata['berry']['git_head'], 'commit')

            (logs / 'summary.json').write_text(json.dumps({
                'sessionId': 'session', 'outcome': {'status': 'failed', 'value': None},
                'error': 'Call budget is exhausted', 'elapsed_ms': 1, 'calls': 3,
                'dispatched_models': [], 'usage': {'measuredRequests': 0},
            }))
            BerryAgent.populate_context_post_run(SimpleNamespace(logs_dir=root), context)
            self.assertEqual(context.metadata['berry']['outcome'], 'failed')
            self.assertEqual(context.metadata['berry']['error'], 'Call budget is exhausted')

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
            for name in SOURCE_FILES:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text('{}')
            cache = Path(temporary) / 'cache'
            def pin(version):
                name = f'node-v{version}-linux-x64'
                node = Path(temporary) / (name + '.tar.gz')
                with tarfile.open(node, 'w:gz') as archive:
                    content = b'#!/bin/sh\nexit 0\n'
                    entry = tarfile.TarInfo(name + '/bin/node')
                    entry.size, entry.mode = len(content), 0o755
                    archive.addfile(entry, io.BytesIO(content))
                checksum = sha256(node.read_bytes())
                destination = cache / checksum / node.name
                destination.parent.mkdir(parents=True)
                node.rename(destination)
                (root / 'mise.lock').write_text(f'[[tools.node]]\nversion="{version}"\n[tools.node."platforms.linux-x64"]\n'
                                                f'url="https://nodejs.org/dist/v{version}/{node.name}"\nchecksum="sha256:{checksum}"\n')
                return checksum
            original = pin('20.0.0')
            git('add', '.')
            git('commit', '-qm', 'First')
            first = git('rev-parse', 'HEAD')
            # Uncommitted and untracked files cannot enter a commit-pinned run.
            (root / 'runtime/fixture.ts').write_text('dirty bytes')
            (root / 'runtime/untracked.ts').write_text('untracked bytes')
            files = source_files(root)
            self.assertEqual(files['runtime/fixture.ts'], b'committed bytes')
            self.assertNotIn('runtime/untracked.ts', files)
            a = prepare(root, cache)
            git('commit', '--allow-empty', '-qm', 'Same source, new commit')
            second = git('rev-parse', 'HEAD')
            b = prepare(root, cache)
            ma, mb = [json.loads((p / 'manifest.json').read_text()) for p in (a, b)]
            self.assertEqual(ma['git_head'], first)
            self.assertEqual(mb['git_head'], second)
            self.assertEqual(ma['source_sha256'], mb['source_sha256'])
            self.assertNotEqual(a, b)
            replacement = pin('22.0.0')
            git('add', 'mise.lock')
            git('commit', '-qm', 'Select another Node version')
            previous = prepare(root, cache, first)
            current = prepare(root, cache)
            for path, version, checksum in ((previous, '20.0.0', original), (current, '22.0.0', replacement)):
                manifest = json.loads((path / 'manifest.json').read_text())
                self.assertEqual((manifest['node_version'], manifest['node_sha256']), (version, checksum))
                self.assertEqual(sha256((path / 'node.tar.gz').read_bytes()), checksum)
            self.assertEqual(previous, a)
            (b / 'agent.tar.gz').write_bytes(b'corrupt cache')
            with self.assertRaisesRegex(RuntimeError, 'checksum'):
                prepare(root, cache, second)

    def test_install_uploads_and_extracts_runtime_bytes_without_a_host_cache_symlink(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            node = root / 'cached-node.tar.gz'
            package = root / 'package'
            package.mkdir()
            for path, name, content, mode in [(node, 'node-fixture/bin/node', b'#!/bin/sh\nexec node "$@"\n', 0o755),
                    (package / 'agent.tar.gz', 'payload', b'fixture source', 0o644)]:
                with tarfile.open(path, 'w:gz') as archive:
                    entry = tarfile.TarInfo(name)
                    entry.size, entry.mode = len(content), mode
                    archive.addfile(entry, io.BytesIO(content))
            node.chmod(0o600)
            (package / 'node.tar.gz').symlink_to(node)
            (package / 'manifest.json').write_text(json.dumps({'source_sha256': 'source-id',
                'archive_sha256': sha256((package / 'agent.tar.gz').read_bytes()), 'node_sha256': sha256(node.read_bytes())}))
            uploaded = {}

            async def upload(source, target):
                # Docker cp preserves a link, so accepting one would leave the
                # container pointing to an unavailable host cache path.
                self.assertFalse(Path(source).is_symlink())
                uploaded[target] = Path(source).read_bytes()

            async def upload_config(_environment, *, content, remote_path, filename):
                Path(remote_path).write_text(content)

            logs = root / 'agent logs'
            (logs / 'berry').mkdir(parents=True)
            agent = SimpleNamespace(ensure_system_dependencies=AsyncMock(), exec_as_root=AsyncMock(),
                exec_as_agent=AsyncMock(), _upload_config_text=upload_config, environment_logs_dir=logs)
            with patch.dict(os.environ, {'BERRY_BENCH_PACKAGE': str(package)}):
                asyncio.run(BerryAgent.install(agent, SimpleNamespace(upload_file=upload)))
            self.assertEqual(uploaded['/tmp/berry-node.tar.gz'], node.read_bytes())
            # Keep container paths private here, but run the actual extraction
            # command with the system tar rather than accepting any shell text.
            command = agent.exec_as_agent.call_args_list[0].kwargs['command']
            for remote, content in uploaded.items():
                local = root / Path(remote).name
                local.write_bytes(content)
                command = command.replace(remote, shlex.quote(str(local)))
            home = root / 'home'
            env = {'HOME': str(home), 'PATH': os.environ['PATH']}
            result = subprocess.run(['bash', '-c', command], env=env,
                                    capture_output=True, text=True, timeout=10)
            self.assertEqual(result.returncode, 0, result.stderr)
            version = subprocess.check_output(['bash', '-c', BerryAgent.get_version_command(agent)], env=env, text=True, timeout=10)
            self.assertEqual(version.strip(), 'source-id')
            self.assertEqual((home / '.berry-bench/app/payload').read_text(), 'fixture source')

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
        for path, content in files.items():
            if Path(path).name == 'package-lock.json':
                for package in json.loads(content)['packages'].values():
                    resolved = package.get('resolved', '')
                    if resolved.startswith('file:'):
                        self.assertIn((Path(path).parent / resolved.removeprefix('file:')).as_posix(), files)
        self.assertIn("host/runtime-host.ts", files)
        self.assertIn("bench/terminal-bench/src/task.ts", files)
        self.assertIn("bench/terminal-bench/fixtures/workspace/main.md", files)
        self.assertIn("adapters/models/openrouter/models.yaml", files)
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

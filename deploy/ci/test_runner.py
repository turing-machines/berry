import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from unittest.mock import Mock, call
import io
import shutil
import subprocess

import runner
import common
import install
import windows
import linux
from common import HERE, digest


class RunnerLifetime(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.state = self.root / 'state'
        forge = patch.object(runner, 'forge_configuration', return_value=('https://gitea.test', 'operator-token'))
        forge.start()
        self.addCleanup(forge.stop)
        configuration = patch.object(runner, 'host_configuration', return_value={'windowsDirectory': str(self.root / 'telemetry')})
        configuration.start()
        self.addCleanup(configuration.stop)
        environment = patch.dict(runner.os.environ, {'BERRY_WORKLOAD_SESSION': 'test-session', 'BERRY_WORKLOAD_ID': 'owned-job'})
        environment.start()
        self.addCleanup(environment.stop)
        configuration = patch.object(linux, 'host_configuration', return_value={'wsl': 'fixture-wsl', 'distribution': 'fixture'})
        configuration.start()
        self.addCleanup(configuration.stop)
        native_command = linux.command
        def command(argv, **kwargs):
            if argv[0] == 'fixture-wsl':
                self.assertEqual(argv[1:6], ['-d', 'fixture', '-u', 'root', '--'])
                linux.remove_runtime(argv[-1])
                return b''
            return native_command(argv, **kwargs)
        cleanup = patch.object(linux, 'command', side_effect=command)
        cleanup.start()
        self.addCleanup(cleanup.stop)

    def test_changed_linux_archive_never_registers_a_runner(self):
        cache = self.root / 'downloads'
        cache.mkdir()
        archive = cache / 'tool.tar.gz'
        archive.write_bytes(b'qualified input')
        runner.write_json(self.root / 'tools.json', {'recipe': 'tools', 'inputs': {'runner': {'sha256': digest(archive)}}, 'archives': {'runner': str(archive)}})
        archive.write_bytes(b'changed input')
        with patch.object(linux, 'recipe', return_value='tools'), patch.object(runner, 'gitea') as gitea:
            with self.assertRaisesRegex(ValueError, 'archive changed'):
                runner.run(self.state, 'example', platform='linux', tools=self.root)
        gitea.assert_not_called()

    def test_job_cleanup_waits_for_the_next_fenced_invocation(self):
        for platform, adapter in runner.PLATFORMS.items():
            with self.subTest(platform=platform):
                registration = {}
                def gitea(path, method='GET', body=None):
                    if method == 'POST':
                        self.assertEqual(path, 'orgs/example/actions/runners/registration-token')
                        return {'token': 'private-registration-token'}
                    if method == 'GET':
                        return {'total_count': 1, 'runners': [registration]}
                    self.assertEqual((path, method), ('orgs/example/actions/runners/42', 'DELETE'))
                def execute_native(tools, name, evidence, **kwargs):
                    registration.update(id=42, name=name, busy=False)
                    (evidence / 'native.log').write_text('BERRY_CI_RUNNER_REGISTERED 42\n')
                    raise RuntimeError('native failed')
                with patch.object(runner, 'gitea', gitea), patch.object(adapter, 'verify', return_value={'recipe': 'tools'}), patch.object(adapter, 'execute', side_effect=execute_native) as execute, patch.object(adapter, 'cleanup') as cleanup:
                    with self.assertRaisesRegex(RuntimeError, 'native failed'):
                        runner.run(self.state, 'example', platform=platform, tools=self.root)
                    cleanup.assert_not_called()
                    record = self.state / registration['name'] / 'run.json'
                    self.assertEqual(json.loads(record.read_text())['phase'], 'interrupted')
                    self.assertNotIn('retired', json.loads(record.read_text()))
                    self.assertNotIn('private-registration-token', record.read_text())
                    self.assertEqual(execute.call_args.kwargs['registration']['token'], 'private-registration-token')
                    runner.reconcile(self.state, 'example')
                    cleanup.assert_called_once_with(registration['name'], record.parent)
                    self.assertTrue(json.loads(record.read_text())['retired'])
                    self.assertTrue((record.parent / 'usage.json').is_file(), 'Retirement captures accounting before another job can wait idle')

    def test_uncertain_registration_is_observed_before_another_post(self):
        self.state.mkdir()
        name = 'berry-linux-' + 'a' * 32
        directory = self.state / name
        directory.mkdir()
        runner.write_json(directory / 'run.json', {'name': name, 'organization': 'example', 'origin': 'https://gitea.test', 'phase': 'registering'})
        (directory / 'runtime').mkdir()
        (directory / 'runtime/private').write_text('private input')
        with patch.object(linux, 'verify', return_value={'recipe': 'tools'}), patch.object(runner, 'gitea', return_value={'total_count': 1, 'runners': [{'id': 99, 'name': name, 'busy': True}]}) as gitea:
            with self.assertRaisesRegex(RuntimeError, 'still reports.*busy'):
                runner.run(self.state, 'example', platform='linux', tools=self.root)
        self.assertEqual(gitea.call_count, 1)
        self.assertFalse((directory / 'runtime').exists())
        self.assertNotIn('retired', json.loads((directory / 'run.json').read_text()))

    def test_linux_cleanup_preserves_diagnostics_and_shared_inputs(self):
        name = 'berry-linux-' + 'a' * 32
        evidence = self.root / name
        diagnostics = evidence / 'runtime/runner/_diag'
        diagnostics.mkdir(parents=True)
        (diagnostics / 'worker.log').write_text('retained result')
        cache = self.root / 'cache'
        cache.mkdir()
        (cache / 'input').write_text('retained input')
        (evidence / 'runtime/cache').symlink_to(cache, target_is_directory=True)
        work = evidence.parent / 'work'
        scratch = work / ('1' * 16)
        scratch.mkdir(parents=True)
        (scratch / 'private').write_text('interrupted job credentials')
        for retained in ['tool_cache', 'a' * 64]:
            (work / retained).mkdir()
            (work / retained / 'input').write_text('retained tool or action')
        release = evidence / 'runtime/release/runtime'
        release.mkdir(parents=True)
        (release / 'source.ts').write_text('sealed source')
        (release / 'source.ts').chmod(0o444)
        release.chmod(0o555)
        release.parent.chmod(0o555)
        cache.chmod(0o555)
        self.addCleanup(cache.chmod, 0o755)
        linux.cleanup(name, evidence)
        self.assertEqual((evidence / 'diagnostics/worker.log').read_text(), 'retained result')
        self.assertEqual((cache / 'input').read_text(), 'retained input')
        self.assertEqual(cache.stat().st_mode & 0o777, 0o555)
        self.assertFalse((evidence / 'runtime').exists())
        self.assertFalse(scratch.exists())
        for retained in ['tool_cache', 'a' * 64]:
            self.assertEqual((work / retained / 'input').read_text(), 'retained tool or action')
        (evidence / 'runtime').symlink_to(cache, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'cannot be a link'):
            linux.cleanup(name, evidence)
        with self.assertRaisesRegex(ValueError, 'Invalid owned'):
            linux.cleanup('../unrelated', evidence)

    def test_linux_cleanup_refuses_live_storage_and_linked_parents(self):
        directory = self.root / ('berry-linux-' + 'a' * 32) / 'runtime'
        directory.mkdir(parents=True)
        retained = directory / 'disk.ext4'
        retained.write_bytes(b'accepted work')
        for mounts, loops in [([{'target': str(directory / 'mount')}], []),
                              ([], [{'back-file': str(retained)}])]:
            with self.subTest(mounts=mounts, loops=loops), patch.object(linux, 'command', side_effect=[
                json.dumps({'filesystems': mounts}), json.dumps({'loopdevices': loops})
            ]):
                with self.assertRaisesRegex(RuntimeError, 'mounted storage'):
                    linux.remove_runtime(directory)
            self.assertEqual(retained.read_bytes(), b'accepted work')
        linked = self.root / ('berry-linux-' + 'b' * 32)
        linked.symlink_to(directory.parent, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'Invalid owned'):
            linux.remove_runtime(linked / 'runtime')
        self.assertEqual(retained.read_bytes(), b'accepted work')

    def test_native_job_keeps_workload_custody_without_operator_credentials(self):
        name = 'berry-linux-' + 'b' * 32
        evidence = self.root / name
        evidence.mkdir()
        receipt = {'recipe': 'tools', 'archives': {'node': 'node.tar.gz', 'runner': 'runner.tar.gz'}}
        host = {'configPath': '/host/workloads.json', 'dockerHost': 'unix:///owned/docker.sock'}
        child = Mock()
        child.wait.return_value = 0
        child.poll.return_value = 0
        def register(args, **kwargs):
            if 'register' in args:
                (evidence / 'runtime/runner/.runner').write_text('{"id":42}')
        def copy(source, target):
            Path(target).write_text('qualified fixture')
        with patch.object(linux, 'verify', return_value=receipt), patch.object(linux, 'command'), patch.object(linux.shutil, 'copyfile', side_effect=copy), patch.object(linux.subprocess, 'run', side_effect=register) as run, patch.object(linux, 'host_configuration', return_value=host), patch.object(linux.subprocess, 'Popen', return_value=child) as launch, patch.dict(linux.os.environ, {'GITEA_TOKEN': 'private-operator-token', 'AWS_SECRET_ACCESS_KEY': 'private-provider-key'}):
            linux.execute(self.root, name, evidence, registration={'instance': 'https://gitea.test', 'name': name, 'labels': 'berry-linux:host', 'organization': 'example', 'token': 'private-registration'})
        environment = launch.call_args.kwargs['env']
        probe = run.call_args_list[0]
        self.assertEqual(probe.args[0], ['docker', 'compose', 'version'])
        self.assertEqual(probe.kwargs['env'], environment)
        self.assertTrue(probe.kwargs['check'])
        self.assertNotIn('GITEA_TOKEN', environment)
        self.assertNotIn('GITEA_RUNNER_REGISTRATION_TOKEN', environment)
        self.assertNotIn('AWS_SECRET_ACCESS_KEY', environment)
        self.assertEqual(environment['BERRY_WORKLOAD_SESSION'], 'test-session')
        self.assertEqual(environment['BERRY_WORKLOAD_ID'], 'owned-job')
        self.assertEqual(environment['DOCKER_HOST'], host['dockerHost'])
        self.assertEqual(environment['BERRY_WORKLOAD_CONFIG'], host['configPath'])
        self.assertEqual(Path(environment['HOME']), evidence / 'runtime/home')
        self.assertEqual(list(Path(environment['HOME']).iterdir()), [])
        configuration = json.loads((evidence / 'runtime/runner/config.json').read_text())
        self.assertEqual(configuration['host']['workdir_parent'], str(evidence.parent / 'work'))
        self.assertEqual(configuration['runner']['tool_cache_mode'], 'shared')
        child.wait.assert_called_once_with()

    def test_retirement_never_deletes_a_different_registration(self):
        record = {'name': 'berry-linux-' + 'a' * 32, 'organization': 'example', 'runner': 42}
        other = {'id': 44, 'name': record['name'], 'busy': False}
        with patch.object(runner, 'gitea', return_value={'total_count': 1, 'runners': [other]}) as gitea:
            with self.assertRaisesRegex(RuntimeError, 'identity changed'):
                runner.retire(self.root, record)
        self.assertEqual(gitea.call_count, 1)

    def test_writer_exclusion_prevents_reconciliation_of_a_live_worker(self):
        with runner.writer(self.state):
            with self.assertRaises(BlockingIOError):
                with runner.writer(self.state):
                    self.fail('A live worker lost writer exclusion')

    def test_native_admission_refuses_untrusted_refs_and_events(self):
        environment = {**runner.os.environ, 'GITEA_ACTIONS': 'true', 'GITHUB_REPOSITORY': 'example/berry',
                       'GITHUB_REF': 'refs/heads/main', 'GITHUB_EVENT_NAME': 'push', 'GITHUB_SHA': 'a' * 40}
        for changed in [{}, {'GITHUB_REF': 'refs/heads/topic'}, {'GITHUB_EVENT_NAME': 'pull_request'},
                        {'GITHUB_REPOSITORY': 'other/berry'}, {'GITEA_ACTIONS': 'false'}]:
            with self.subTest(changed=changed):
                result = subprocess.run(['node', str(HERE / 'admit.ts'), 'example'], env={**environment, **changed},
                                        capture_output=True, timeout=10)
                self.assertEqual(result.returncode == 0, not changed)

    def test_installed_runner_recipes_cover_transitive_node_sources_and_recorded_tool_inputs(self):
        captured = self.root / 'installed'
        shutil.copytree(HERE, captured / 'deploy/ci')
        for name in common.node_inputs():
            target = captured / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(common.SOURCE / name, target)
        entry = captured / 'adapters/computer/node-distribution.ts'
        entry.write_text(entry.read_text() + "\nexport {version} from './fixture.ts'\n")
        leaf = entry.with_name('fixture.ts')
        leaf.write_text('export const version = 1\n')
        with patch.object(common, 'SOURCE', captured):
            self.assertIn(leaf.relative_to(captured).as_posix(), common.node_inputs())
            for recipe in (linux.recipe, windows.recipe):
                with self.subTest(platform=recipe.__module__):
                    original = recipe({'node': 'first'})
                    self.assertNotEqual(recipe({'node': 'other'}), original)
                    leaf.write_text(leaf.read_text() + '// revised module\n')
                    self.assertNotEqual(recipe({'node': 'first'}), original)

    def test_windows_archive_tampering_is_rejected_before_native_execution(self):
        cache = self.root / 'downloads'
        cache.mkdir()
        archive = cache / 'tool.zip'
        archive.write_bytes(b'qualified tool')
        runner.write_json(self.root / 'tools.json', {'recipe': 'tools', 'inputs': {'runner': {'sha256': digest(archive)}}, 'archives': {'runner': str(archive)}})
        archive.write_bytes(b'changed tool')
        with patch.object(windows, 'recipe', return_value='tools'), patch.object(windows, 'native_root', return_value=self.root):
            with self.assertRaisesRegex(ValueError, 'archive changed'):
                windows.verify(self.root)

    def test_windows_cleanup_hands_fenced_workspaces_to_maintenance_without_deleting_shared_inputs(self):
        name = 'berry-windows-' + 'a' * 32
        directory = self.root / 'jobs' / ('a' * 32)
        diagnostics = directory / 'runner/_diag'
        diagnostics.mkdir(parents=True)
        (diagnostics / 'worker.log').write_text('retained job result')
        outside = self.root / 'unrelated'
        outside.mkdir()
        (outside / 'retained').write_text('user data')
        (directory / 'link').symlink_to(outside, target_is_directory=True)
        deep = directory / ('a' * 100) / ('b' * 100) / ('c' * 100)
        deep.mkdir(parents=True)
        (deep / 'file').write_text('owned')
        evidence = self.root / 'evidence'
        evidence.mkdir()
        with patch.object(windows, 'native_root', return_value=self.root):
            work = windows.work_directory(evidence)
            scratch = work / ('1' * 16)
            scratch.mkdir(parents=True)
            (scratch / 'private').write_text('interrupted job credentials')
            for retained in ['tool_cache', 'a' * 64]:
                (work / retained).mkdir()
                (work / retained / 'input').write_text('retained tool or action')
            with self.assertRaises(ValueError):
                windows.cleanup('../unrelated', evidence)
            windows.cleanup(name, evidence)
            windows.cleanup(name, evidence)
            directory.symlink_to(outside, target_is_directory=True)
            with self.assertRaisesRegex(ValueError, 'cannot be a link'):
                windows.cleanup(name, evidence)
            directory.unlink()
        self.assertFalse(directory.exists())
        retired = self.root / 'retired' / name
        self.assertEqual((retired / deep.relative_to(directory) / 'file').read_text(), 'owned')
        self.assertTrue((retired / 'link').is_symlink())
        self.assertEqual((outside / 'retained').read_text(), 'user data')
        self.assertEqual((evidence / 'diagnostics/worker.log').read_text(), 'retained job result')
        self.assertFalse(scratch.exists())
        self.assertEqual((retired / 'work' / scratch.name / 'private').read_text(), 'interrupted job credentials')
        for retained in ['tool_cache', 'a' * 64]:
            self.assertEqual((work / retained / 'input').read_text(), 'retained tool or action')

    def test_windows_native_cancellation_closes_lifetime_pipe_before_cleanup(self):
        helper = self.root / 'job.exe'
        helper.write_bytes(b'qualified helper')
        runner.write_json(self.root / 'windows-job.json', {'protocol': 'berry-workload-job/v1', 'hostExecutable': str(helper), 'sha256': digest(helper)})
        host = {'windowsDirectory': str(self.root), 'powershell': 'powershell.exe', 'windowsPath': 'telemetry'}
        for timeout in [180, None]:
            with self.subTest(timeout=timeout):
                child = Mock(stdin=io.BytesIO())
                child.wait.side_effect = [KeyboardInterrupt(), 125]
                child.poll.return_value = None
                with patch.dict(windows.os.environ, {'BERRY_WORKLOAD_SESSION': 'owned-test'}), patch.object(windows, 'host_configuration', return_value=host), patch.object(windows, 'windows_path', side_effect=str), patch.object(windows.subprocess, 'Popen', return_value=child) as launch:
                    with self.assertRaises(KeyboardInterrupt):
                        windows.run_native(['powershell.exe'], self.root, self.root / 'native.log', timeout)
                self.assertEqual(launch.call_args.args[0][1], '180000' if timeout is not None else '0')
                self.assertEqual(launch.call_args.args[0][-1], 'owned-test')
                self.assertTrue(child.stdin.closed)
                self.assertEqual(child.wait.call_args_list, [call(timeout=210 if timeout is not None else None), call(timeout=30)])
                child.kill.assert_not_called()

    def test_installation_refuses_unintegrated_sources_before_host_mutations(self):
        config = self.root / '.config/berry/workloads.json'
        config.parent.mkdir(parents=True)
        config.write_text('{}')
        with patch.object(Path, 'home', return_value=self.root), patch.object(install, 'command', side_effect=[b'branch', b'main']) as command:
            with self.assertRaisesRegex(ValueError, 'clean main'):
                install.install(self.state, 'example', platform='linux')
        self.assertTrue(all(call.args[0][0] == 'git' for call in command.call_args_list))


if __name__ == '__main__':
    unittest.main()

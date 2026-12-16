import copy
from datetime import datetime, timezone
import os
from pathlib import Path
import tempfile
import unittest
import json
import shutil
import subprocess
import time
from contextlib import ExitStack, contextmanager
from types import SimpleNamespace
from unittest.mock import patch

from settings import LIMITS
from storage import image_candidates, retain_reports
import storage
from snapshot_cache import active_paths, maintain_caches, fences, leases
from worktrees import retire_worktrees
from records import retire_records
import importlib.util
installer = importlib.util.spec_from_file_location('install_storage', Path(__file__).with_name('install-storage.py'))
install_storage = importlib.util.module_from_spec(installer); installer.loader.exec_module(install_storage)


class StorageTests(unittest.TestCase):
    def test_low_windows_space_queues_trim_without_waiting_for_cleanup(self):
        threshold = LIMITS['storage']['trimMinimumFreeBytes']
        self.assertEqual(threshold, 15 * 1024**3)
        for free in (threshold - 1, threshold, threshold + 1):
            with self.subTest(free=free), patch.object(storage.shutil, 'disk_usage', return_value=SimpleNamespace(free=free)) as usage, patch.object(storage.subprocess, 'run') as run:
                result = storage.trim_if_low()
                usage.assert_called_once_with('/mnt/c')
                self.assertEqual(result, {'freeBytes': free, 'trimRequested': free < threshold})
                if free < threshold:
                    run.assert_called_once_with(['/usr/bin/systemctl', '--no-block', 'start', 'fstrim.service'],
                                                check=True, timeout=LIMITS['lifecycle']['commandSeconds'])
                else:
                    run.assert_not_called()

    def complete_native(self, args):
        path = Path(args[4])
        (path/'claimed').touch()
        (path/'result.json').write_text(json.dumps({name: {'errors': []} for name in ('dumps', 'swap', 'ci', 'downloads')}))
        return SimpleNamespace(returncode=0, stdout='', stderr='')

    @contextmanager
    def maintenance(self, execute):
        with tempfile.TemporaryDirectory() as directory, ExitStack() as patches:
            root = Path(directory)
            config = root/'.config/berry/workloads.json'
            config.parent.mkdir(parents=True)
            config.write_text(json.dumps({'client': 'native-client', 'dockerHost': 'unix:///isolated-docker', 'windowsDirectory': str(root/'local/diagnostics/workloads')}))
            patches.enter_context(patch.object(storage.Path, 'home', return_value=root))
            patches.enter_context(patch.object(storage.shutil, 'disk_usage', return_value=SimpleNamespace(free=1000)))
            patches.enter_context(patch.object(storage.subprocess, 'check_output', side_effect=lambda args, **kw: args[-1]))
            patches.enter_context(patch.object(storage.subprocess, 'run', side_effect=execute))
            patches.enter_context(patch.object(storage, 'active_paths', return_value=[]))
            for owner in ('retire_records', 'maintain_linux_files', 'maintain_caches', 'retire_worktrees', 'retire_build_artifacts'):
                patches.enter_context(patch.object(storage, owner, return_value={'errors': []}))
            yield root

    def test_ci_archive_expiry_preserves_active_sources_and_evidence_and_finishes_physical_cleanup(self):
        now = time.time()
        runs = [{'id': number, 'head_sha': sha*40, 'status': status} for number, sha, status in
                [(1, 'a', 'completed'), (2, 'b', 'in_progress'), (3, 'b', 'completed'),
                 (4, 'c', 'completed'), (5, 'd', 'completed'), (6, 'e', 'completed')]]
        artifacts = [{'id': run['id'], 'workflow_run': run, 'name': 'berry-cli-linux-' + run['head_sha'],
                      'expired': False, 'updated_at': datetime.fromtimestamp(now - 4*3600, timezone.utc).isoformat(),
                      'size_in_bytes': 100} for run in runs]
        artifacts[4]['name'] = 'berry-cli-linux-evidence-' + runs[4]['head_sha']
        artifacts[5]['updated_at'] = datetime.fromtimestamp(now, timezone.utc).isoformat()
        artifacts.append({**artifacts[0], 'id': 7, 'name': 'berry-packages-windows-x64-' + 'a'*40})
        mutations = []
        def api(path, method='GET'):
            if method == 'POST':
                self.assertEqual(path, 'admin/cron/cleanup_actions')
                mutations.append('cleanup'); return
            if method == 'DELETE':
                number = int(path.rsplit('/', 1)[1])
                mutations.append(number)
                next(a for a in artifacts if a['id'] == number)['expired'] = True
                return
            if '/artifacts?' in path:
                page = int(path.rsplit('=', 1)[1])
                return {'artifacts': artifacts[(page-1)*3:page*3]}
            if '/runs?' in path: return {'workflow_runs': runs if path.endswith('page=1') else []}
            number = int(path.rsplit('/', 1)[1])
            return {'status': 'in_progress' if number == 4 else 'completed'}
        with patch.object(storage, 'forge_repository', return_value='owner/berry'):
            preview = storage.retire_build_artifacts([Path('/project')], LIMITS['storage'], api=api, now=now)
            self.assertEqual(preview['errors'], [])
            self.assertEqual([a['id'] for a in preview['eligible']], [1, 7])
            self.assertEqual(mutations, [])
            result = storage.retire_build_artifacts([Path('/project')], LIMITS['storage'], True, api, now)
            self.assertEqual(result['errors'], [])
            self.assertEqual(mutations, [1, 7, 'cleanup'])
            self.assertEqual(result['bytes'], 200)
            # Accepted DELETEs can outlive a lost reply or interrupted sweep.
            # A subsequent pass still asks Gitea to remove pending objects.
            storage.retire_build_artifacts([Path('/project')], LIMITS['storage'], True, api, now)
            self.assertEqual(mutations, [1, 7, 'cleanup', 'cleanup'])

    def test_native_launch_recovery_reconciles_acceptance_and_never_replays_other_failures(self):
        interop = '<3>WSL (123 - ) ERROR: UtilAcceptVsock:271: accept4 failed 110'
        for failure in ('before-start', 'lost-reply', 'delayed-owner', 'unavailable', 'accepted-error', 'bad-result'):
            with self.subTest(failure=failure):
                launches, effects, requests, docker = [], [], [], []
                def execute(args, **options):
                    if args[1] != 'native-client':
                        docker.append(args)
                        return SimpleNamespace(returncode=0, stdout='', stderr='')
                    launches.append(args)
                    path = Path(args[4]); requests.append(path)
                    if failure == 'bad-result':
                        (path/'result.json').write_text('incomplete-json')
                        return SimpleNamespace(returncode=0, stdout='', stderr='')
                    if failure in ('lost-reply', 'delayed-owner', 'accepted-error') and len(launches) == 1:
                        (path/'claimed').touch(); effects.append('accepted')
                    if failure == 'lost-reply' or len(launches) == 2 and failure != 'unavailable':
                        self.complete_native(args)
                        if not effects: effects.append('accepted')
                    if failure == 'accepted-error':
                        return SimpleNamespace(returncode=1, stdout='', stderr='native cleanup failed')
                    return SimpleNamespace(returncode=1 if len(launches) == 1 or failure == 'unavailable' else 0,
                                           stdout='', stderr=interop)
                with self.maintenance(execute): result = storage.maintain('node.exe', apply=True)
                recovered = failure in ('before-start', 'lost-reply', 'delayed-owner')
                self.assertEqual(bool(result['errors']), not recovered)
                self.assertEqual(len(effects), 1 if recovered or failure == 'accepted-error' else 0)
                self.assertEqual(len(launches), 1 if failure in ('lost-reply', 'accepted-error', 'bad-result') else 2)
                self.assertEqual(len(set(requests)), 1, 'Recovery retains the original request identity')
                self.assertTrue(all(not path.exists() for path in requests), 'Late launches are revoked after completion or failure')
                self.assertTrue(docker, 'Windows failure must not prevent independent Linux cleanup')
                if failure != 'bad-result': self.assertTrue(result['windows']['launchErrors'], 'Keep the original failure even after recovery')

    def test_lost_native_owner_is_bounded_and_its_request_is_revoked(self):
        clock, requests = {'elapsed': 0}, []
        def execute(args, **options):
            if args[1] != 'native-client':
                self.assertFalse(requests, 'Cache pressure must be relieved before a native sweep can exhaust the pass')
                self.assertIn('--max-used-space', args)
                return SimpleNamespace(returncode=0, stdout='reclaimed', stderr='')
            path = Path(args[4]); requests.append(path)
            (path/'claimed').touch()
            return SimpleNamespace(returncode=1 if len(requests) == 1 else 0, stdout='',
                stderr='<3>WSL (123 - ) ERROR: UtilAcceptVsock:271: accept4 failed 110')
        def sleep(seconds): clock['elapsed'] += LIMITS['storage']['maximumRunSeconds']
        with self.maintenance(execute), patch.object(storage.shutil, 'which', return_value=None), patch.object(storage, 'time', SimpleNamespace(
                time=time.time, monotonic=lambda: clock['elapsed'], time_ns=time.time_ns, sleep=sleep)):
            result = storage.maintain('node.exe', apply=True)
        self.assertEqual(result['dockerBuildCachePressure'], 'reclaimed')
        self.assertEqual(len(requests), 2)
        self.assertTrue(all(not path.exists() for path in requests))
        self.assertEqual({error['owner'] for error in result['errors']}, {'windows', 'linux-files', 'docker-cache'})
        self.assertIn('time budget', result['errors'][0]['message'])

    def test_docker_inventory_races_preserve_remaining_references_and_real_errors_stop_retirement(self):
        images = [{'Id': 'sha256:' + str(i)*64, 'Created': f'2026-01-0{i}T00:00:00Z',
                   'RepoTags': ['berry-example:' + str(i)*40]} for i in range(1, 5)]
        images[1]['RepoTags'].append('berry-other:' + '2'*40)
        tags = {tag: image['Id'] for image in images for tag in image['RepoTags']}
        missing_image, present_container, missing_container = 'sha256:' + '5'*64, 'a'*64, 'b'*64
        for error in ['error: no such object: ' + missing_container,
                      'error: no such object: ' + 'c'*64, 'permission denied']:
            with self.subTest(error=error):
                removed = []
                def execute(args, **options):
                    stdout, stderr, code = '', '', 0
                    command = args[3:]
                    if args[1] == 'native-client': return self.complete_native(args)
                    elif command[:2] == ['image', 'ls']: stdout = '\n'.join([image['Id'] for image in images] + [missing_image])
                    elif command[0] == 'ps' and '--filter' not in command: stdout = present_container + '\n' + missing_container
                    elif command[:3] == ['inspect', '--format', '{{json .Mounts}}']: stdout = '[]\n[]'
                    elif command[:3] == ['inspect', '--format', '{{.Id}}']: stdout = tags[command[-1]]
                    elif command[0] == 'inspect':
                        code = 1
                        if '--format' in command: stdout, stderr = images[0]['Id'] + '\n', error + '\n'
                        else: stdout, stderr = json.dumps(images), 'error: no such object: ' + missing_image + '\n'
                    elif command[:2] == ['image', 'rm']: removed.append(command[-1])
                    elif command[:2] == ['builder', 'prune']:
                        self.assertEqual(command[command.index('--filter') + 1], 'until=12h')
                        self.assertEqual(command[command.index('--min-free-space') + 1], str(LIMITS['storage']['trimMinimumFreeBytes']))
                        self.assertEqual(command[command.index('--max-used-space') + 1], str(LIMITS['storage']['dockerBuildCacheBytes']))
                        self.assertEqual(command[command.index('--reserved-space') + 1], '1')
                        # The cache layer is pinned until its image is removed.
                        stdout = 'reclaimed layer' if all(tag in removed for tag in images[1]['RepoTags']) else 'layer still referenced'
                    return SimpleNamespace(returncode=code, stdout=stdout, stderr=stderr)
                with self.maintenance(execute): result = storage.maintain('node.exe', apply=True)
                if error.endswith(missing_container):
                    self.assertEqual(result['errors'], [])
                    self.assertEqual(result['dockerDisappeared'], 2)
                    self.assertCountEqual(removed, [tag for image in images[1:] for tag in image['RepoTags']], 'Retire every expired tag, preserving container references')
                    self.assertEqual(result['dockerBuildCache'], 'reclaimed layer')
                else:
                    self.assertEqual(removed, [])
                    self.assertEqual(result['errors'], [{'owner': 'docker-cache', 'message': error + '\n'}])

    def test_finished_containers_release_references_without_removing_live_work_or_volumes(self):
        old = '2020-01-01T00:00:00.123456789Z'
        recent = datetime.now(timezone.utc).isoformat()
        def container(number, **changes):
            return {'id': f'{number:064x}', 'job': f'{number:032x}', 'parent': 'berry-workloads.slice',
                    'status': 'exited', 'created': old, 'finished': old, **changes}
        rows = [container(1), container(2, status='created'), container(3),
                container(4, status='running'), container(5, job=f'{4:032x}', status='created'),
                container(6, finished=recent), container(7, status='created', created=recent),
                container(8, job=None), container(9, job='../other'), container(10, parent='other.slice')]
        for apply in (False, True):
            with self.subTest(apply=apply), tempfile.TemporaryDirectory() as directory:
                work, calls = Path(directory), []
                (work/rows[2]['job']).mkdir()
                def docker(args, missing=()):
                    calls.append(args)
                    if args[0] == 'ps': return '\n'.join(row['id'] for row in rows)
                    if args[0] == 'inspect': return '\n'.join(json.dumps(row) for row in rows)
                    return ''
                result = storage.retire_containers(docker, work, LIMITS['storage'], apply)
                self.assertEqual([row['id'] for row in result['retired']], [row['id'] for row in rows[:2]])
                self.assertEqual(result['kept'], {'active': 3, 'recent': 2, 'unowned': 3})
                self.assertEqual(result['errors'], [])
                self.assertEqual([call for call in calls if call[0] == 'rm'],
                                 [['rm', row['id']] for row in rows[:2]] if apply else [])

    def test_container_retirement_rechecks_owner_and_reports_daemon_refusal(self):
        row = {'id': 'a'*64, 'job': 'b'*32, 'parent': 'berry-workloads.slice',
               'status': 'exited', 'created': '2020-01-01T00:00:00Z', 'finished': '2020-01-01T00:00:00Z'}
        for acquired in (False, True):
            with self.subTest(acquired=acquired):
                calls = []
                def docker(args, missing=()):
                    calls.append(args)
                    if args[0] == 'ps': return row['id']
                    if args[0] == 'inspect': return json.dumps(row)
                    raise RuntimeError('container is running')
                with patch.object(Path, 'exists', side_effect=[False, acquired]):
                    result = storage.retire_containers(docker, Path('/isolated/work'), LIMITS['storage'], True)
                self.assertEqual(result['retired'], [])
                self.assertEqual(result['errors'], [] if acquired else [{'id': row['id'], 'message': 'container is running'}])
                self.assertEqual([call for call in calls if call[0] == 'rm'], [] if acquired else [['rm', row['id']]])

    def test_refused_image_retirement_is_reported_as_incomplete_maintenance(self):
        images = [{'Id': str(i), 'Created': f'2026-01-0{i}T00:00:00Z',
                   'RepoTags': ['berry-example:a' + str(i)*11]} for i in range(1, 4)]
        def execute(args, **options):
            command = args[3:]
            stdout, stderr, code = '', '', 0
            if args[1] == 'native-client': return self.complete_native(args)
            elif command[:2] == ['image', 'ls']: stdout = '\n'.join(image['Id'] for image in images)
            elif command[:3] == ['inspect', '--format', '{{.Id}}']: stdout = next(image['Id'] for image in images if command[-1] in image['RepoTags'])
            elif command[0] == 'inspect': stdout = json.dumps(images)
            elif command[:2] == ['image', 'rm']: stderr, code = 'image is in use', 1
            return SimpleNamespace(returncode=code, stdout=stdout, stderr=stderr)
        with self.maintenance(execute): result = storage.maintain('node.exe', apply=True)
        self.assertCountEqual(result['errors'], [{'owner': 'docker-image', 'message': image['RepoTags'][0] + ': image is in use'} for image in images])

    def test_image_retirement_preserves_replaced_tags_and_new_container_references(self):
        images = [{'Id': str(i), 'Created': f'2026-01-0{i}T00:00:00Z',
                   'RepoTags': ['berry-example:a' + str(i)*11]} for i in range(1, 3)]
        removed = []
        def execute(args, **options):
            command, stdout = args[3:], ''
            if args[1] == 'native-client': return self.complete_native(args)
            if command[:2] == ['image', 'ls']: stdout = '\n'.join(image['Id'] for image in images)
            elif command[:3] == ['inspect', '--format', '{{.Id}}']: stdout = 'replacement' if command[-1] == images[0]['RepoTags'][0] else '2'
            elif command[0] == 'inspect': stdout = json.dumps(images)
            elif command[0] == 'ps' and 'ancestor=2' in command: stdout = 'new-container'
            elif command[:2] == ['image', 'rm']: removed.append(command[-1])
            return SimpleNamespace(returncode=0, stdout=stdout, stderr='')
        with self.maintenance(execute): result = storage.maintain('node.exe', apply=True)
        self.assertEqual(removed, [])
        self.assertEqual(result['errors'], [])
        self.assertCountEqual([image['kept'] for image in result['dockerImages']], ['changed', 'active'])

    def test_maintenance_budget_ignores_wall_clock_jumps_but_bounds_elapsed_work(self):
        for jump, work_seconds in [(32400, 1), (-32400, 1), (0, LIMITS['storage']['maximumRunSeconds'] + 1)]:
            with self.subTest(jump=jump, work_seconds=work_seconds), ExitStack() as patches:
                clock = {'wall': time.time(), 'elapsed': 0}
                native = []
                def execute(args, **options):
                    self.assertGreater(options['timeout'], 0)
                    self.assertLessEqual(options['timeout'], LIMITS['storage']['maximumRunSeconds'])
                    clock['wall'] += jump
                    clock['elapsed'] += work_seconds
                    if args[1] == 'native-client':
                        native.append(args[4])
                        return self.complete_native(args)
                    return SimpleNamespace(returncode=0, stdout='', stderr='')
                patches.enter_context(self.maintenance(execute))
                patches.enter_context(patch.object(storage, 'time', SimpleNamespace(
                    time=lambda: clock['wall'], monotonic=lambda: clock['elapsed'], time_ns=time.time_ns)))
                result = storage.maintain('node.exe')
                self.assertEqual(result['elapsedSeconds'], clock['elapsed'])
                if work_seconds == 1:
                    self.assertEqual(result['errors'], [])
                    self.assertEqual(len(native), 1)
                else:
                    self.assertEqual(len(native), 1)
                    self.assertEqual({error['owner'] for error in result['errors']}, {'linux-files', 'docker-cache'})

    def test_installed_maintenance_modules_follow_relative_imports(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, text in {
                'evals/host/entry.ts': "import {a} from './a.ts'\nimport {\n  b,\n  type B,\n} from '../b.ts'\nimport {x} from 'node:fs'\nexport const label = './not-a-module.ts'\n",
                'evals/host/a.ts': "export {b} from '../b.ts'\n",
                'evals/b.ts': "import {c} from '../utils/c.ts'\n",
                'utils/c.ts': "import './d.ts'\nexport const c = 1\n",
                'utils/d.ts': "export {}\n",
                'utils/unused.ts': "export const unused = 1\n",
            }.items():
                (root/name).parent.mkdir(parents=True, exist_ok=True); (root/name).write_text(text)
            self.assertEqual(install_storage.module_closure(root, ['evals/host/entry.ts']),
                             ['evals/b.ts', 'evals/host/a.ts', 'evals/host/entry.ts', 'utils/c.ts', 'utils/d.ts'])

    def test_only_quiet_clean_merged_worktrees_retire_and_their_branches_remain(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); main = root/'main'; main.mkdir()
            old = str(int(time.time()) - 3*86400)
            environment = {**os.environ, 'GIT_AUTHOR_DATE': old, 'GIT_COMMITTER_DATE': old}
            def git(cwd, *args):
                return subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-C', str(cwd), *args],
                                      check=True, capture_output=True, text=True, env=environment).stdout.strip()
            git(main, 'init', '-q', '-b', 'main')
            (main/'.gitignore').write_text('node_modules/\nvendor/\n.state/\n.env*\n'); git(main, 'add', '.'); git(main, 'commit', '-qm', 'base')
            for name in ('merged', 'changed', 'unmerged', 'nested', 'active', 'recent', 'retained', 'configured', 'installed'):
                git(main, 'worktree', 'add', '-q', '-b', name, str(root/name))
            (root/'retained/.state').mkdir()
            (root/'retained/.state/state.json').write_text('{"id":"retained"}')
            (root/'configured/.env.development').write_text('PRIVATE_CONFIGURATION=retained\n')
            git(main, 'worktree', 'lock', str(root/'installed'), '--reason', 'Installed service')
            (root/'merged/node_modules').mkdir(); (root/'merged/node_modules/derived').write_text('derived')
            sealed = root/'merged/node_modules/sealed'; sealed.mkdir(); (sealed/'built').write_text('derived')
            external = root/'external'; external.mkdir(); (external/'retained').write_text('keep')
            (sealed/'link').symlink_to(external, target_is_directory=True)
            sealed.chmod(0o555); external.chmod(0o555)
            (root/'changed/draft.ts').write_text('unsaved work')
            (root/'unmerged/feature.ts').write_text('feature'); git(root/'unmerged', 'add', '.'); git(root/'unmerged', 'commit', '-qm', 'feature')
            (root/'nested/vendor/repo/.git').mkdir(parents=True)
            # Fresh Git activity without a new commit; gc-style reflog rewrites are not activity.
            subprocess.run(['git', '-C', str(root/'recent'), 'checkout', '-q', '--detach'], check=True)
            for name in ('merged', 'changed', 'unmerged', 'nested', 'active'):
                reflog = Path(git(root/name, 'rev-parse', '--path-format=absolute', '--git-path', 'logs/HEAD'))
                os.utime(reflog)
            head = git(root/'merged', 'rev-parse', 'HEAD')
            result = retire_worktrees([main], LIMITS['storage'], True, [(root/'active', False)])
            self.assertEqual([entry['path'] for entry in result['retired']], [str(root/'merged')])
            self.assertEqual(result['kept'], {'changed': 1, 'unmerged': 1, 'nested-repository': 1, 'active': 1, 'recent': 1,
                                             'retained-state': 1, 'private-configuration': 1, 'locked-or-missing': 1})
            self.assertEqual(result['errors'], [])
            self.assertFalse((root/'merged').exists())
            self.assertEqual(git(main, 'rev-parse', 'merged'), head)
            self.assertEqual((root/'changed/draft.ts').read_text(), 'unsaved work')
            self.assertEqual(external.stat().st_mode & 0o777, 0o555)
            self.assertEqual((external/'retained').read_text(), 'keep')
            self.assertEqual((root/'retained/.state/state.json').read_text(), '{"id":"retained"}')
            self.assertEqual((root/'configured/.env.development').read_text(), 'PRIVATE_CONFIGURATION=retained\n')
            self.assertTrue((root/'installed/.git').exists())

    def test_detached_repository_retires_into_main_and_preserves_registered_and_nested_checkouts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); repository = root/'repository'; repository.mkdir()
            old = str(int(time.time()) - 3*86400)
            environment = {**os.environ, 'GIT_AUTHOR_DATE': old, 'GIT_COMMITTER_DATE': old}
            def git(*args):
                return subprocess.run(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', '-C', str(repository), *args],
                                      check=True, capture_output=True, text=True, env=environment).stdout.strip()
            git('init', '-q', '-b', 'main')
            git('commit', '--allow-empty', '-qm', 'base')
            git('checkout', '-q', '--detach')
            for name in ('registered', 'retired', 'capture', 'capture/nested'):
                git('worktree', 'add', '-q', '--detach', str(root/name))
            git('worktree', 'add', '-q', str(root/'trunk'), 'main')
            result = retire_worktrees([root/'registered'], LIMITS['storage'], True)
            self.assertEqual([entry['path'] for entry in result['retired']], [str(root/'retired')])
            self.assertEqual(result['errors'], [])
            for name in ('repository', 'registered', 'capture', 'capture/nested', 'trunk'):
                self.assertTrue((root/name).is_dir(), name)

    def test_only_quiet_unnamed_unleased_records_retire_whole(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); project = root/'project'; home = project/'.tmp/qualifications'
            experiments = project/'.tmp/experiments'
            dependencies = root/'node_modules'; dependencies.mkdir(); (dependencies/'kept.js').write_text('dependency')
            old = time.time() - 3*86400
            for record in (*(home/name for name in ('old', 'recent', 'active', 'continued', 'partial')), experiments/'old', experiments/'recent'):
                (record/'source').mkdir(parents=True)
                if record.name != 'partial':
                    (record/(record.parent.name[:-1] + '.json')).write_text('{"status":"pass"}')
                (record/'source/node_modules').symlink_to(dependencies)
                if record.name != 'recent':
                    for path in [*record.iterdir(), record]:
                        os.utime(path, (old, old), follow_symlinks=False)
            with fences(home/'continued/source'):
                preview = retire_records([experiments, home], LIMITS['storage'], processes=[(home/'active/source', False)])
                self.assertEqual(preview['retired'], [])
                self.assertTrue((home/'old/source').is_dir())
                result = retire_records([experiments, home], LIMITS['storage'], True, [(home/'active/source', False)])
            self.assertEqual(result['retired'], [str(experiments/'old'), str(home/'old'), str(home/'partial')])
            self.assertEqual(result['kept'], {'active': 1, 'continued': 1, 'recent': 2})
            self.assertEqual(result['errors'], [])
            self.assertEqual(sorted(path.name for path in home.iterdir()), ['active', 'continued', 'recent'])
            self.assertEqual([path.name for path in experiments.iterdir()], ['recent'])
            self.assertEqual((dependencies/'kept.js').read_text(), 'dependency')

    def test_record_cleanup_never_follows_a_linked_ancestor(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); home = root/'real/qualifications'
            (home/'keep/source').mkdir(parents=True)
            old = time.time() - 3*86400
            for path in [home/'keep/source', home/'keep']:
                os.utime(path, (old, old))
            (root/'link').symlink_to(root/'real')
            result = retire_records([root/'link/qualifications'], LIMITS['storage'], True)
            self.assertEqual(result['retired'], [])
            self.assertTrue((home/'keep/source').is_dir())

    def test_hidden_cwd_is_unknown_but_an_unreadable_command_line_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); proc = root/'proc'; named = root/'named cache'; named.mkdir()
            hidden = root/'hidden'; (hidden/'cwd').mkdir(parents=True)
            visible = proc/'101'; visible.mkdir(parents=True)
            (named/'run.mjs').write_text('evaluation')
            (visible/'cwd').symlink_to(root)
            # Like systemd's "(sd-pam)": readable command line, cwd denied.
            masked = proc/'102'; masked.mkdir()
            (masked/'cmdline').write_bytes(b'(sd-pam)\0relative\0')
            (masked/'cwd').symlink_to(hidden/'cwd')
            hidden.chmod(0)
            try:
                for command in (str(named/'run.mjs'), '--input-type=module\0-e\0import "' + str(named/'run.mjs') + '"'):
                    (visible/'cmdline').write_bytes(b'node\0' + command.encode() + b'\0')
                    self.assertEqual(sorted(active_paths(proc)), [(root, False), (named, True)])
                (masked/'cmdline').chmod(0)
                with self.assertRaisesRegex(RuntimeError, 'Cannot inspect active process ownership'):
                    active_paths(proc)
            finally:
                hidden.chmod(0o700); (masked/'cmdline').chmod(0o600)

    def test_build_cache_expiry_preserves_publishers_recent_objects_and_link_targets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); cache = root/'cache'; stage = cache/'stages/runtime'
            before = time.time(); now = before + 4*3600
            for name in ('a'*64, 'b'*64, 'unknown'):
                path = stage/name; path.mkdir(parents=True)
                (path/'receipt.json').write_text(json.dumps({'input': name}))
                (path/'built').write_text('reproducible')
            os.utime(stage/('b'*64)/'receipt.json', (now, now))
            external = root/'source'; external.mkdir(); (external/'keep').write_text('source')
            (stage/('c'*64)).symlink_to(external, target_is_directory=True)
            compile_cache = root/'compile'; compile_cache.mkdir()
            (compile_cache/'old').write_text('compiled'); (compile_cache/'recent').write_text('compiled')
            os.utime(compile_cache/'recent', (now, now))
            (compile_cache/'link').symlink_to(external/'keep')
            with leases([(cache/'locks', 'build-cache:publish')]):
                self.assertEqual(maintain_caches([cache], [], LIMITS['storage'], True, now)['deleted'], [])
            preview = maintain_caches([cache], [compile_cache], LIMITS['storage'], now=now)
            self.assertEqual(preview['deleted'], [])
            self.assertEqual(preview['eligible'], [str(stage/('a'*64))])
            self.assertEqual(preview['compileFiles'], 1)
            result = maintain_caches([cache], [compile_cache], LIMITS['storage'], True, now)
            self.assertEqual(result['errors'], [])
            self.assertEqual(result['deleted'], preview['eligible'])
            self.assertFalse((compile_cache/'old').exists())
            self.assertTrue((compile_cache/'recent').exists())
            self.assertTrue((stage/('b'*64)/'built').exists())
            self.assertTrue((stage/'unknown/built').exists())
            self.assertEqual((external/'keep').read_text(), 'source')

    def test_only_unreferenced_old_immutable_berry_generations_are_selected(self):
        limits = copy.deepcopy(LIMITS['storage'])
        def entry(day, repository='berry-example', tag=None):
            return {'Id': str(day), 'Created': f'2026-10-{day:02}T00:00:00Z',
                    'RepoTags': [repository+':'+(tag or str(day)*40)][:1]}
        # Fixed 40-byte names independent of one/two digit dates.
        images = [entry(day, tag=hex(day)[2:]*40) for day in range(1, 10)]
        images += [entry(1, 'other-project', 'a'*40), entry(1, 'registry.example/berry-project/other-project', 'a'*40), entry(1, tag='latest'), entry(1, tag='20261101'),
                   entry(1, tag='a'*42), {'Id':'dangling','Created':images[0]['Created'],'RepoTags':None}]
        now = datetime(2026, 10, 15, tzinfo=timezone.utc).timestamp()
        selected = image_candidates(images, {'1', '2'}, limits, now)
        self.assertEqual({item['id'] for item in selected}, {'3','4','5','6','7','8','9'})
        self.assertTrue(all(item['tag'].startswith('berry-example:') for item in selected))
        for image in images:
            image['Created'] = datetime.fromtimestamp(now - 3600, timezone.utc).isoformat()
        self.assertEqual({item['id'] for item in image_candidates(images, {'1', '2'}, limits, now)},
                         {'3','4','5','6','7','8','9'})
        for image in images:
            image['Created'] = datetime.fromtimestamp(now - 300, timezone.utc).isoformat()
        self.assertEqual(image_candidates(images, set(), limits, now), [])

    def test_registry_generation_and_every_container_state_are_protected_by_id(self):
        now = datetime(2026,10,15,tzinfo=timezone.utc).timestamp()
        for repository, prefix, length in [('berry-next-worker', '', 64), ('registry.example:3000/turing-machines/berry-documentation', 'sha-', 40), ('berry-evaluation-sandbox', '', 12), ('berry-local-acceptance-pool', '', 9)]:
            with self.subTest(repository=repository):
                images = [{'Id': str(i), 'Created':f'2026-09-{i:02}T00:00:00Z',
                           'RepoTags':[repository+':'+prefix+'a'+str(i)*(length-1)]} for i in range(1,5)]
                self.assertEqual(image_candidates(images, {'1','2','3','4'}, LIMITS['storage'], now), [])
                self.assertEqual({item['id'] for item in image_candidates(images, set(), LIMITS['storage'], now)}, {'1','2','3','4'})
                images[0]['Created']='2026-09-01T00:00:00.078197479+03:00'
                self.assertEqual({item['tag'] for item in image_candidates(images, {'1'}, LIMITS['storage'], now)}, {image['RepoTags'][0] for image in images[1:]})

    def test_report_retention_bounds_bytes_and_age_without_touching_other_evidence(self):
        with tempfile.TemporaryDirectory() as root:
            directory=Path(root); limits={**LIMITS['storage'], 'reportBytes':20,'reportDays':1}
            now=200000
            for name, age in [('storage-a.json',1),('storage-b.json',2),('storage-c.json',3),('storage-d.json',90000),('crash.log',90000)]:
                p=directory/name;p.write_text('x'*10);os.utime(p,(now-age,now-age))
            retain_reports(directory,limits,now)
            self.assertEqual({p.name for p in directory.iterdir()}, {'storage-a.json','storage-b.json','crash.log'})


if __name__ == '__main__': unittest.main()

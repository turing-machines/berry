#!/usr/bin/python3
"""Bounded maintenance of reproducible caches, expired evaluation records, and retired task worktrees."""
import argparse
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

from settings import load
from records import KINDS, retire_records
from snapshot_cache import active_paths, maintain_caches
from worktrees import retire_worktrees

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from deploy.ci.common import forge_repository, gitea


def trim_if_low():
    policy, _ = load()
    free = shutil.disk_usage('/mnt/c').free
    requested = free < policy['storage']['trimMinimumFreeBytes']
    if requested:
        # Queue the same TRIM owner used after cleanup. An active discard is
        # coalesced, and its duration must not delay deletion of more garbage.
        subprocess.run(['/usr/bin/systemctl', '--no-block', 'start', 'fstrim.service'],
                       check=True, timeout=policy['lifecycle']['commandSeconds'])
    return {'freeBytes': free, 'trimRequested': requested}


def retire_build_artifacts(projects, limits, apply=False, api=gitea, now=None):
    before = (time.time() if now is None else now) - limits['windowsCacheDays'] * 86400
    end = time.monotonic() + limits['worktreeSeconds']
    result = {'eligible': [], 'deleted': [], 'bytes': 0, 'errors': [], 'bounded': False}
    def request(path, method='GET'):
        if time.monotonic() >= end:
            result['bounded'] = True
            raise TimeoutError('Artifact maintenance time budget exhausted')
        return api(path, method=method)
    def pages(endpoint, key):
        rows, page = [], 1
        while True:
            batch = request(f'{endpoint}?limit=100&page={page}')[key]
            if not batch: return rows
            rows.extend(batch)
            page += 1
    for project in projects:
        try:
            repository = forge_repository(project)
            endpoint = f'repos/{repository}/actions'
            runs = pages(endpoint + '/runs', 'workflow_runs')
            active = {run['head_sha'] for run in runs if run['status'] != 'completed'}
            completed = {run['id'] for run in runs if run['status'] == 'completed'}
            for artifact in pages(endpoint + '/artifacts', 'artifacts'):
                run = artifact['workflow_run']
                if (artifact['expired'] or run['id'] not in completed or run['head_sha'] in active
                        or timestamp(artifact['updated_at']) >= before
                        or not re.fullmatch(r'berry-(packages-windows-x64|cli(?:-(?:linux|win32|darwin))?)-[a-f0-9]{40}', artifact['name'])):
                    continue
                # A rerun can become active after inventory. Never retire its
                # intermediate archive while its dependent jobs still need it.
                if request(f"{endpoint}/runs/{run['id']}")['status'] != 'completed': continue
                item = {'repository': repository, 'id': artifact['id'], 'name': artifact['name']}
                result['eligible'].append(item)
                if apply:
                    request(f"{endpoint}/artifacts/{artifact['id']}", method='DELETE')
                    result['deleted'].append(item)
                result['bytes'] += artifact['size_in_bytes']
        except Exception as error:
            result['errors'].append({'project': str(project), 'message': str(error)})
    if apply:
        try:
            # DELETE marks artifacts; Gitea's cleanup owns physical removal.
            # Also reconcile a previous pass interrupted after accepted DELETE.
            request('admin/cron/cleanup_actions', method='POST')
        except Exception as error:
            result['errors'].append({'message': str(error)})
    return result


def timestamp(value):
    # Go services emit nanoseconds; Python 3.10 accepts microseconds.
    return datetime.fromisoformat(re.sub(r'(\.\d{6})\d+', r'\1', value).replace('Z', '+00:00')).timestamp()


def retire_containers(docker, work, limits, apply):
    """An ended workload's stopped containers must not pin its disposable data."""
    report = {'retired': [], 'kept': {}, 'errors': []}
    ids = docker(['ps', '-aq', '--no-trunc', '--filter', 'label=berry.workload']).split()
    if not ids:
        return report
    # Never inventory commands, environment or mounted user data.
    fields = '{"id":{{json .Id}},"job":{{json (index .Config.Labels "berry.workload")}},"parent":{{json .HostConfig.CgroupParent}},"status":{{json .State.Status}},"created":{{json .Created}},"finished":{{json .State.FinishedAt}}}'
    rows = [json.loads(line) for line in docker(['inspect', '--format', fields, *ids], missing=ids).splitlines() if line]
    stopped = {'exited', 'created'}
    live = {row['job'] for row in rows if row['status'] not in stopped}
    now = time.time()
    for row in rows:
        job = row['job']
        reason = None
        if not isinstance(job, str) or not re.fullmatch('[a-f0-9]{32}', job) or row['parent'] != 'berry-workloads.slice':
            reason = 'unowned'
        elif job in live or (work/job).exists():
            reason = 'active'
        elif now - timestamp(row['finished'] if row['status'] == 'exited' else row['created']) < limits['dockerDanglingHours'] * 3600:
            reason = 'recent'
        if reason:
            report['kept'][reason] = report['kept'].get(reason, 0) + 1
            continue
        try:
            # Job identities are never reused. The supervisor creates this
            # cgroup before execution and removes it only after final fencing.
            # Recheck at mutation; Docker also refuses a concurrent start.
            if (work/job).exists():
                report['kept']['active'] = report['kept'].get('active', 0) + 1
                continue
            if apply:
                docker(['rm', row['id']])  # No force and no volume deletion.
            report['retired'].append({'id': row['id'], 'job': job})
        except Exception as error:
            report['errors'].append({'id': row['id'], 'message': str(error)})
    return report


def image_candidates(images, used, limits, now):
    """Old Berry generations; container references win."""
    groups = {}
    for image in images:
        for tag in image.get('RepoTags') or []:
            repository, _, version = tag.rpartition(':')
            # Registry placement does not change a Berry generation's ownership.
            if not repository.rsplit('/', 1)[-1].startswith('berry-'):
                continue
            if not re.fullmatch('(?:(?:sha-)?[a-f0-9]{7,40}|[a-f0-9]{64})', version):
                continue
            # Bare numeric short tags can name dates, not source identities.
            if version.isdigit() and len(version) < 40:
                continue
            groups.setdefault(repository, []).append((image, tag))
    candidates = []
    for entries in groups.values():
        entries.sort(key=lambda entry: entry[0]['Created'], reverse=True)
        for index, (image, tag) in enumerate(entries):
            created = timestamp(image['Created'])
            age = now - created
            if (image['Id'] not in used and age > limits['dockerImageDays'] * 86400
                    and (index >= int(limits['dockerImagesKeep']) or age > limits['windowsCacheDays'] * 86400)):
                candidates.append({'id': image['Id'], 'tag': tag})
    return candidates


def retain_reports(directory, limits, now):
    total = 0
    paths = sorted(directory.glob('storage-*.json'), key=lambda path: path.stat().st_mtime, reverse=True)
    for path in paths:
        size = path.stat().st_size
        if now - path.stat().st_mtime > limits['reportDays'] * 86400 or total + size > limits['reportBytes']:
            path.unlink()
        else:
            total += size


def maintain_linux_files(run, config, mounts, limits, apply):
    downloads = Path.home()/'.local/state/berry/ci-gitea/linux/cache/packages'
    protected = [str(path) for path, _ in active_paths()]
    if any(downloads.is_relative_to(mount) or mount.is_relative_to(downloads) for mount in mounts):
        protected.append(str(downloads))
    script = Path(__file__).with_name('storage-files.ts').as_uri()
    return json.loads(run(['node', '--input-type=module', '--eval', '''
import {readFileSync} from 'node:fs'
const {cleanDownloads, windowsProcessPaths} = await import(process.argv[1])
const {downloads, powershell, options} = JSON.parse(readFileSync(0, 'utf8'))
options.activePaths.push(...windowsProcessPaths(powershell, options.seconds))
console.log(JSON.stringify(await cleanDownloads(downloads, options)))
''', script], input=json.dumps({'powershell': config['powershell'], 'downloads': str(downloads),
        'options': {'expireAgeMs': limits['windowsCacheDays'] * 86400000,
                    'activePaths': protected, 'seconds': limits['worktreeSeconds'], 'apply': apply}})))


def maintain(native, apply=False, projects=()):
    policy, identity = load()
    limits = policy['storage']
    config = json.loads((Path.home()/'.config/berry/workloads.json').read_text())
    directory = Path.home()/'.local/state/berry-workloads/storage'
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory/'maintenance.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'skipped': 'maintenance-running'}
        # Host clock corrections must not spend or extend the execution budget.
        started = time.monotonic()
        report = {'at': datetime.now(timezone.utc).isoformat(), 'apply': apply,
                  'policySha256': identity, 'before': {}, 'after': {}, 'errors': []}
        for root in ['/', '/mnt/c']:
            report['before'][root] = shutil.disk_usage(root).free

        def run(args, missing=(), input=None):
            remaining = limits['maximumRunSeconds'] - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError('Maintenance time budget exhausted')
            result = subprocess.run(args, text=True, capture_output=True, timeout=remaining, input=input)
            if result.returncode:
                # Docker inspect retains successful rows when another observed
                # object disappears. Accept only absence of these exact IDs;
                # permission, transport and parsing failures still stop pruning.
                absent = {'error: no such object: ' + identifier for identifier in missing}
                errors = result.stderr.strip().lower().splitlines()
                if result.returncode != 1 or not errors or any(error not in absent for error in errors):
                    raise RuntimeError(result.stderr[-int(limits['reportFileBytes']):]
                                       or 'Maintenance command exited with status ' + str(result.returncode))
                report['dockerDisappeared'] = report.get('dockerDisappeared', 0) + len(errors)
            return result.stdout

        def docker(args, missing=()):
            return run(['/usr/bin/docker', '--host', config['dockerHost'], *args], missing)

        def prune_build_cache():
            target = limits['trimMinimumFreeBytes']
            pressure = shutil.disk_usage('/').free < target
            budget = limits['dockerBuildCacheBytes']
            return docker(['builder', 'prune', '--all', '--force',
                '--reserved-space', '1' if pressure else str(budget),
                '--max-used-space', str(budget), '--min-free-space', str(target),
                *(['--filter', 'until=12h'] if pressure else [])])

        # Enforce the cache budget before potentially large Windows trees and
        # retained trial inventories consume this pass. Docker protects builds
        # still in use; expiry below can later release image-pinned records.
        if apply:
            try:
                report['dockerBuildCachePressure'] = prune_build_cache()
            except Exception as error:
                report['errors'].append({'owner': 'docker-cache', 'message': str(error)})

        report['ciArtifacts'] = retire_build_artifacts(projects, limits, apply)
        report['errors'].extend({'owner': 'ci-artifacts', 'message': str(error)} for error in report['ciArtifacts']['errors'])

        # Use native filesystem operations for Windows temporary trees. Crash
        # dumps and crashed VMs' swap disks expire; the user explicitly chose
        # their deletion (2026-10-12, 2026-10-26). The maintenance installer owns
        # the runtime independently of the product being updated.
        script = Path(__file__).with_name('storage-files.ts')
        report['windows'] = {'attempts': 0, 'launchErrors': []}
        try:
            windows_script = subprocess.check_output(['wslpath', '-w', str(script)], text=True).strip()
            # One exclusive claim survives a lost interop reply. Both launch
            # attempts use that claim; even a delayed first process cannot replay
            # accepted work. Removing the request also revokes a late launch.
            with tempfile.TemporaryDirectory(prefix='native-', dir=directory) as request:
                path = Path(request)
                remaining = limits['maximumRunSeconds'] - (time.monotonic() - started)
                (path/'request.json').write_text(json.dumps({'storage': limits, 'apply': apply,
                    'expiresAt': (time.time() + remaining) * 1000,
                    'commandSeconds': policy['lifecycle']['commandSeconds']}))
                windows_request = subprocess.check_output(['wslpath', '-w', request], text=True).strip()
                command = ['/usr/bin/python3', config['client'], str(native), windows_script, windows_request]
                for attempt in range(2):
                    report['windows']['attempts'] += 1
                    try:
                        run(command)
                        break
                    except RuntimeError as error:
                        message = str(error)
                        report['windows']['launchErrors'].append(message)
                        if (path/'result.json').is_file():
                            break
                        if not re.search(r'WSL .*ERROR: UtilAcceptVsock:\d+: accept4 failed 110', message):
                            raise
                        if attempt and not (path/'claimed').is_file():
                            raise
                # A lost relay may leave the already accepted process running.
                # Reconcile its receipt instead of repeating its deletions.
                while not (path/'result.json').is_file():
                    if not (path/'claimed').is_file():
                        raise RuntimeError('Windows maintenance exited without accepting its request')
                    if time.monotonic() - started >= limits['maximumRunSeconds']:
                        raise TimeoutError('Windows maintenance did not finish within its time budget')
                    time.sleep(limits['lockPollMilliseconds'] / 1000)
                results = json.loads((path/'result.json').read_text())
                for operation, details in results.items():
                    report[operation] = details if apply else {'preview': details}
                    report['errors'].extend({'owner': operation, 'message': str(error)}
                                            for error in details.get('errors', []))
        except Exception as error:
            report['errors'].append({'owner': 'windows', 'message': str(error)})

        try:
            report['records'] = retire_records([Path(project).resolve()/'.tmp'/kind for project in projects for kind in KINDS], limits, apply, active_paths())
            report['errors'].extend({'owner': 'records', 'message': error['path'] + ': ' + error['message']}
                                    for error in report['records']['errors'])
        except Exception as error:
            report['errors'].append({'owner': 'records', 'message': str(error)})

        try:
            mounts = []
            ids = docker(['ps', '-aq', '--no-trunc']).split()
            if ids:
                rows = docker(['inspect', '--format', '{{json .Mounts}}', *ids], missing=ids)
                mounts = [Path(mount['Source']) for row in rows.splitlines() for mount in json.loads(row) if mount.get('Type') == 'bind']
            report['linuxFiles'] = maintain_linux_files(run, config, mounts, limits, apply)
            report['errors'].extend({'owner': 'linux-files', 'message': str(error)}
                                    for error in report['linuxFiles']['errors'])
        except Exception as error:
            report['errors'].append({'owner': 'linux-files', 'message': str(error)})

        try:
            caches = [Path.home()/'.local/state/berry/ci-gitea/linux/cache/build']
            caches.append(Path(config['windowsDirectory']).parents[1]/'BerryCI/cache/build')
            caches += [Path(project).resolve()/suffix for project in projects for suffix in ('.git/berry-build-cache', '.tmp/build-cache')]
            compile_caches = [path/'node-compile' for path in caches]
            compile_caches += [Path(tempfile.gettempdir())/'node-compile-cache', *Path(tempfile.gettempdir()).glob('berry-test-compile-*')]
            report['buildCaches'] = maintain_caches(caches, compile_caches, limits, apply)
            report['errors'].extend({'owner': 'build-caches', 'message': str(error)} for error in report['buildCaches']['errors'])
        except Exception as error:
            report['errors'].append({'owner': 'build-caches', 'message': str(error)})

        try:
            report['worktrees'] = retire_worktrees([Path(project).resolve() for project in projects], limits, apply, active_paths())
            report['errors'].extend({'owner': 'worktrees', 'message': error['path'] + ': ' + error['message']}
                                    for error in report['worktrees']['errors'])
        except Exception as error:
            report['errors'].append({'owner': 'worktrees', 'message': str(error)})

        try:
            report['dockerContainers'] = retire_containers(docker,
                Path('/sys/fs/cgroup/berry.slice/berry-workloads.slice/berry-workloads.service/work'), limits, apply)
            report['errors'].extend({'owner': 'docker-container', 'message': error['id'] + ': ' + error['message']}
                                    for error in report['dockerContainers']['errors'])
            if apply:
                # A rebuild that moves a tag leaves the previous image dangling:
                # nameless, its layers keep the build cache records it shares.
                # The daemon keeps every image a container references.
                report['dockerDanglingImages'] = docker(['image', 'prune', '--force',
                    '--filter', 'until='+str(limits['dockerDanglingHours'])+'h'])
            ids = list(dict.fromkeys(docker(['image', 'ls', '-aq', '--no-trunc']).split()))
            images = json.loads(docker(['inspect', *ids], missing=ids)) if ids else []
            containers = docker(['ps', '-aq', '--no-trunc']).split()
            # Avoid reading or retaining container credentials and commands.
            used = set(docker(['inspect', '--format', '{{.Image}}', *containers], missing=containers).split()) if containers else set()
            candidates = image_candidates(images, used, limits, time.time())
            report['dockerImages'] = []
            for candidate in candidates:
                result = dict(candidate)
                if apply:
                    try:
                        # Several expired development tags can share one image.
                        # Recheck the retention root and container references;
                        # removing its tag leaves every other reference intact.
                        observed = docker(['inspect', '--format', '{{.Id}}', candidate['tag']], missing=[candidate['tag']]).strip()
                        if observed != candidate['id']:
                            result['kept'] = 'changed'
                        elif docker(['ps', '-aq', '--filter', 'ancestor=' + observed]).strip():
                            result['kept'] = 'active'
                        else:
                            result['output'] = docker(['image', 'rm', candidate['tag']])
                    except Exception as error:
                        result['error'] = str(error)
                        report['errors'].append({'owner': 'docker-image', 'message': candidate['tag'] + ': ' + str(error)})
                report['dockerImages'].append(result)
            if apply:
                # Released image references make more cache reclaimable. Keep
                # reusable downloads and layers within the same size budget.
                report['dockerBuildCache'] = prune_build_cache()
        except Exception as error:
            report['errors'].append({'owner': 'docker-cache', 'message': str(error)})
        uv = shutil.which('uv') or str(Path.home()/'.local/bin/uv')
        if apply and Path(uv).is_file():
            try:
                # uv owns its in-use checks. Never use --force or remove cache
                # directories behind an active package installer.
                report['uvCache'] = run([uv, 'cache', 'prune', '--ci'])
            except Exception as error:
                report['errors'].append({'owner': 'uv-cache', 'message': str(error)})
        for root in ['/', '/mnt/c']:
            report['after'][root] = shutil.disk_usage(root).free
        report['elapsedSeconds'] = time.monotonic() - started
        # Fixed per-file and directory budgets: maintenance must not become the
        # next unbounded diagnostic producer. No raw container configuration.
        raw = json.dumps(report, indent=2)
        if len(raw.encode()) > limits['reportFileBytes']:
            had_errors = bool(report['errors'])
            report = {key: report[key] for key in ('at','apply','policySha256','before','after','elapsedSeconds')}
            report['errors'] = ['Detail exceeded the report budget'] if had_errors else []
            report['detailsOmitted'] = 'report byte budget'
            raw = json.dumps(report, indent=2)
        path = directory/('storage-'+str(time.time_ns())+'.json')
        path.write_text(raw+'\n'); path.chmod(0o600)
        retain_reports(directory, limits, time.time())
        return report


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    operation = parser.add_mutually_exclusive_group(required=True)
    operation.add_argument('--node', help='maintenance-owned native Node executable')
    operation.add_argument('--trim-if-low', action='store_true', help='queue TRIM when Windows disk space is low')
    parser.add_argument('--apply', action='store_true', help='delete eligible derived caches; default is preview')
    parser.add_argument('--brief', action='store_true', help='avoid duplicating the retained report in systemd journal')
    parser.add_argument('--project', action='append', default=[], help='project whose captured build outputs may expire')
    args = parser.parse_args()
    if args.trim_if_low:
        print(json.dumps(trim_if_low()))
        raise SystemExit(0)
    projects = args.project
    manifest = Path.cwd()/'package.json'
    if not projects and manifest.is_file() and json.loads(manifest.read_text()).get('name') == 'berry-runtime':
        projects = [str(Path.cwd())]
    result = maintain(args.node, args.apply, projects)
    shown = {key: result[key] for key in ('at','apply','before','after','elapsedSeconds','errors','skipped') if key in result} if args.brief else result
    if args.brief:
        shown['bounded'] = [owner for owner, details in result.items() if isinstance(details, dict) and details.get('bounded')]
    print(json.dumps(shown, indent=2))
    raise SystemExit(1 if result.get('errors') else 0)

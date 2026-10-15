#!/usr/bin/python3
"""Bounded maintenance of reproducible caches, expired trials and retired task worktrees."""
import argparse
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time

from settings import load
from snapshot_cache import active_paths, maintain_snapshots
from worktrees import retire_worktrees


def image_candidates(images, used, limits, now):
    """Only old immutable Berry generations; all container references win."""
    groups = {}
    for image in images:
        for tag in image.get('RepoTags') or []:
            repository, _, version = tag.rpartition(':')
            if not repository.startswith(('berry-', 'ghcr.io/turing-machines/berry-')):
                continue
            if not re.fullmatch('(?:[a-f0-9]{40}|[a-f0-9]{64})', version):
                continue
            groups.setdefault(repository, []).append((image, tag))
    candidates = []
    for entries in groups.values():
        entries.sort(key=lambda entry: entry[0]['Created'], reverse=True)
        for image, tag in entries[int(limits['dockerImagesKeep']):]:
            # Docker timestamps may have nanoseconds; Python 3.10 accepts only
            # microseconds. Preserve the timezone while truncating precision.
            stamp = re.sub(r'(\.\d{6})\d+', r'\1', image['Created']).replace('Z', '+00:00')
            created = datetime.fromisoformat(stamp).timestamp()
            if image['Id'] not in used and now - created > limits['dockerImageDays'] * 86400:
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


def maintain(apply=False, projects=()):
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
        started = time.time()
        report = {'at': datetime.now(timezone.utc).isoformat(), 'apply': apply,
                  'policySha256': identity, 'before': {}, 'after': {}, 'errors': []}
        for root in ['/', '/mnt/c']:
            report['before'][root] = shutil.disk_usage(root).free

        def run(args):
            remaining = limits['maximumRunSeconds'] - (time.time() - started)
            if remaining <= 0:
                raise TimeoutError('Maintenance time budget exhausted')
            result = subprocess.run(args, text=True, capture_output=True, timeout=remaining)
            if result.returncode:
                raise RuntimeError(result.stderr[-int(limits['reportFileBytes']):])
            return result.stdout

        # Use native filesystem operations for Windows temporary trees. Crash
        # dumps expire without compression; the user explicitly chose deletion.
        native = Path('/mnt/c/Berry/resources/runtime/node/node.exe')
        if apply and native.is_file():
            script = Path(__file__).with_name('storage-files.ts')
            windows_script = subprocess.check_output(['wslpath', '-w', str(script)], text=True).strip()
            for operation in ('dumps', 'trials'):
                try:
                    report[operation] = json.loads(run(['/usr/bin/python3', config['client'], str(native), windows_script, operation]))
                    report['errors'].extend({'owner': operation, 'message': str(error)}
                                            for error in report[operation].get('errors', []))
                except Exception as error:
                    report['errors'].append({'owner': operation, 'message': str(error)})

        try:
            roots = [Path(project).resolve()/suffix for project in projects
                     for suffix in ('.tmp', 'node_modules/.cache')]
            report['snapshotBuilds'] = maintain_snapshots(roots, limits, apply)
            report['errors'].extend({'owner': 'snapshot-builds', 'message': str(error)}
                                   for error in report['snapshotBuilds']['errors'])
        except Exception as error:
            report['errors'].append({'owner': 'snapshot-builds', 'message': str(error)})

        try:
            report['worktrees'] = retire_worktrees([Path(project).resolve() for project in projects], limits, apply, active_paths())
            report['errors'].extend({'owner': 'worktrees', 'message': error['path'] + ': ' + error['message']}
                                    for error in report['worktrees']['errors'])
        except Exception as error:
            report['errors'].append({'owner': 'worktrees', 'message': str(error)})

        try:
            script = Path(__file__).with_name('windows-cache.ps1')
            windows = lambda path: subprocess.check_output(['wslpath', '-w', str(path)], text=True).strip()
            report['windows'] = json.loads(run([config['powershell'], '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
                '-ExecutionPolicy', 'Bypass', '-File', windows(script), '-Policy', windows(Path(__file__).with_name('limits.json')),
                *(['-Apply'] if apply else [])]))
            for error in report['windows'].get('errors', []):
                report['errors'].append({'owner': 'windows-cache', 'message': str(error)})
        except Exception as error:
            report['errors'].append({'owner': 'windows-cache', 'message': str(error)})
        try:
            docker = ['/usr/bin/docker', '--host', config['dockerHost']]
            # Build cache is owned by the daemon. It excludes in-use build records.
            if apply:
                report['dockerBuildCache'] = run([*docker, 'builder', 'prune', '--all', '--force',
                    '--filter', 'until='+str(limits['dockerBuildCacheHours'])+'h',
                    '--keep-storage', str(limits['dockerBuildCacheBytes'])])
            ids = list(dict.fromkeys(run([*docker, 'image', 'ls', '-aq', '--no-trunc']).split()))
            images = json.loads(run([*docker, 'image', 'inspect', *ids])) if ids else []
            containers = run([*docker, 'ps', '-aq']).split()
            # Avoid reading or retaining container credentials and commands.
            used = set(run([*docker, 'inspect', '--format', '{{.Image}}', *containers]).split()) if containers else set()
            candidates = image_candidates(images, used, limits, time.time())
            report['dockerImages'] = []
            for candidate in candidates:
                result = dict(candidate)
                if apply:
                    try:
                        # No --force: the daemon refuses images acquired by a
                        # concurrent container after the observation above.
                        result['output'] = run([*docker, 'image', 'rm', candidate['tag']])
                    except Exception as error:
                        result['error'] = str(error)
                report['dockerImages'].append(result)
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
        report['elapsedSeconds'] = time.time() - started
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
    parser.add_argument('--apply', action='store_true', help='delete eligible derived caches; default is preview')
    parser.add_argument('--brief', action='store_true', help='avoid duplicating the retained report in systemd journal')
    parser.add_argument('--project', action='append', default=[], help='project whose captured build outputs may expire')
    args = parser.parse_args()
    projects = args.project
    manifest = Path.cwd()/'package.json'
    if not projects and manifest.is_file() and json.loads(manifest.read_text()).get('name') == 'berry-language-machine':
        projects = [str(Path.cwd())]
    result = maintain(args.apply, projects)
    shown = {key: result[key] for key in ('at','apply','before','after','errors','skipped') if key in result} if args.brief else result
    print(json.dumps(shown, indent=2))
    raise SystemExit(1 if result.get('errors') else 0)

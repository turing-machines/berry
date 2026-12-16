"""Retire finished task worktrees (explicit user decision, 2026-10-15).

A linked worktree is removed only when nothing in it is unique: its HEAD is
contained in main, `git status` reports no tracked or
untracked change, it holds no nested repository (an initialized submodule may
keep unpublished commits), no process of this account names it, and neither its
HEAD commit nor its reflog changed within the quiet period. Persistent state and
private configuration are not disposable outputs, even while no process runs.
The branch stays. Git itself refuses a worktree that changed."""
import os
from pathlib import Path
import re
import subprocess
import time

from snapshot_cache import prepare_removal


def git(cwd, *args):
    return subprocess.run(['git', '-C', str(cwd), *args], capture_output=True, text=True, timeout=300)


def listed(project):
    result = git(project, 'worktree', 'list', '--porcelain')
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or 'git worktree list failed')
    entries, current = [], {}
    for line in result.stdout.splitlines() + ['']:
        if not line:
            if current:
                entries.append(current)
            current = {}
            continue
        key, _, value = line.partition(' ')
        current[key] = value
    return entries


def nested_repository(root):
    for directory, children, files in os.walk(root):
        children[:] = [name for name in children if name != 'node_modules']
        if directory != str(root) and ('.git' in children or '.git' in files):
            return True
    return False


def quiet_since(path):
    """Latest Git activity: the HEAD commit or the newest HEAD reflog entry.

    Reflog file mtimes are not activity: gc rewrites every worktree's reflog."""
    commit = git(path, 'log', '-1', '--format=%ct')
    stamps = [int(commit.stdout.strip())] if commit.returncode == 0 and commit.stdout.strip() else []
    reflog = git(path, 'log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD')
    entry = re.fullmatch(r'HEAD@\{(\d+)\}', reflog.stdout.strip())
    if reflog.returncode == 0 and entry:
        stamps.append(int(entry.group(1)))
    return max(stamps) if stamps else time.time()


def retire_worktrees(projects, limits, apply=False, processes=(), now=None):
    now = time.time() if now is None else now
    started = time.monotonic()
    result = {'eligible': [], 'retired': [], 'kept': {}, 'errors': []}
    def keep(reason):
        result['kept'][reason] = result['kept'].get(reason, 0) + 1
    for project in projects:
        entries = listed(project)
        branch = 'refs/heads/main'
        if git(project, 'rev-parse', '--verify', branch).returncode:
            raise RuntimeError('Project has no main branch to retire into')
        for entry in entries[1:]:
            if time.monotonic() - started >= limits['worktreeSeconds']:
                result['bounded'] = True
                return result
            path = Path(entry['worktree'])
            try:
                if path == project or entry.get('branch') == branch:
                    keep('project-or-main'); continue
                if 'locked' in entry or 'prunable' in entry or not path.is_dir() or path.is_symlink():
                    keep('locked-or-missing'); continue
                if (path/'.state').exists() or (path/'.state').is_symlink():
                    keep('retained-state'); continue
                private = git(path, 'ls-files', '--others', '--ignored', '--exclude-standard', '--', '.env', '.env.*')
                if private.returncode or private.stdout.strip():
                    keep('private-configuration'); continue
                if any(named == path or named.is_relative_to(path) for named, _ in processes):
                    keep('active'); continue
                if now - quiet_since(path) < limits['worktreeQuietHours'] * 3600:
                    keep('recent'); continue
                if git(project, 'merge-base', '--is-ancestor', entry['HEAD'], branch).returncode:
                    keep('unmerged'); continue
                status = git(path, 'status', '--porcelain', '--untracked-files=normal')
                if status.returncode or status.stdout.strip():
                    keep('changed'); continue
                # A nested checkout belongs to its enclosing source capture;
                # its individual Git history cannot authorize dismantling it.
                if any((parent/'.git').exists() for parent in path.parents) or nested_repository(path):
                    keep('nested-repository'); continue
                result['eligible'].append(str(path))
                if not apply:
                    continue
                # Git unregisters a worktree even when deleting a sealed build
                # inside it fails. Unseal admitted outputs before that boundary.
                prepare_removal(path)
                removed = git(project, 'worktree', 'remove', str(path))
                if removed.returncode:
                    raise RuntimeError(removed.stderr.strip()[-int(limits['reportFileBytes']):])
                result['retired'].append({'path': str(path), 'head': entry['HEAD'], 'branch': entry.get('branch')})
            except (OSError, RuntimeError, subprocess.SubprocessError) as error:
                result['errors'].append({'path': str(path), 'message': str(error)})
    return result

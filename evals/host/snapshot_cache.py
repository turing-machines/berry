"""Retire reproducible outputs, preserving every captured input and test record."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import time
import uuid


def prepare_removal(path, apply=True):
    """Measure an admitted disposable tree and unseal only this user's directories.

    Pool releases are read-only. Unlinking their files needs writable parent
    directories; following a dependency link would change someone else's tree.
    The caller owns retirement admission before requesting this mutation.
    """
    size = 0
    for directory, _, files in os.walk(path, followlinks=False):
        directory = Path(directory)
        info = directory.lstat()
        if apply and info.st_uid == os.getuid() and not directory.is_symlink() and info.st_mode & 0o700 != 0o700:
            directory.chmod(info.st_mode | 0o700)
        size += sum((directory/name).lstat().st_blocks * 512 for name in files)
    return size


def active_paths(proc=Path('/proc')):
    """Paths this account's processes name; other users are irrelevant.

    A non-dumpable process hides its cwd even from its own user. systemd's
    "(sd-pam)" lives for the whole session, so failing closed on it disabled
    every sweep. Such a cwd is unknown, not a protection; the owners' exclusive
    leases taken before deletion still guard their outputs. An unreadable
    command line still fails closed."""
    paths = []
    for process in proc.glob('[0-9]*'):
        try:
            if process.stat().st_uid != os.getuid() or int(process.name) == os.getpid():
                continue
            arguments = (process/'cmdline').read_bytes().split(b'\0')[1:]
            try:
                cwd = (process/'cwd').resolve(strict=True)
                paths.append((cwd, False))
            except PermissionError:
                cwd = None
            for raw in arguments:
                argument = raw.decode(errors='replace')
                # Inline programs also own the absolute module/data paths they
                # quote, even though the whole argument is not a filesystem path.
                named = [argument, *re.findall(r'''["'](/[^\0\n"']+)["']''', argument)]
                for name in named:
                    if not name or name.startswith('-') or '\n' in name or len(name) >= 4096:
                        continue
                    path = Path(name)
                    if not path.is_absolute():
                        if cwd is None:
                            continue
                        path = cwd/path
                    try:
                        if path.exists():
                            # Evaluators commonly name run.mjs, not its record
                            # directory. The script's parent is still in use.
                            resolved = path.resolve()
                            paths.append((resolved if resolved.is_dir() else resolved.parent, True))
                    except OSError:
                        continue  # Shell/code arguments are not filesystem paths.
        except FileNotFoundError:
            continue
        except (PermissionError, OSError):
            raise RuntimeError('Cannot inspect active process ownership')
    return paths


@contextmanager
def leases(resources):
    """Use the evaluator/build owners' existing exclusive lease protocol."""
    held = []
    try:
        for root, resource in resources:
            if root.is_symlink():
                raise RuntimeError('Cleanup lease directory cannot be a link')
            root.mkdir(exist_ok=True)
            path = root/('berry-eval-lease-' + hashlib.sha256(resource.encode()).hexdigest() + '.json')
            with path.open('x') as stream:
                identity = str(uuid.uuid4())
                json.dump({'id': identity, 'resource': resource, 'directory': str(root),
                           'pid': os.getpid(), 'at': time.time()}, stream)
            held.append((path, identity))
        yield
    finally:
        for path, identity in reversed(held):
            if json.loads(path.read_text())['id'] != identity:
                raise RuntimeError('Cleanup lease ownership changed')
            path.unlink()


def fences(source):
    return leases([(Path(tempfile.gettempdir()), 'qualification-source:' + str(source))])


def maintain_caches(caches, compile_caches, limits, apply=False, now=None):
    """Expire reproducible objects through the build publisher's existing lock.

    Readers already tolerate cache eviction and verify their copied output.
    Node compilation entries are atomically replaced disposable regular files;
    never remove a cache directory underneath a live compiler.
    """
    before = (time.time() if now is None else now) - limits['windowsCacheDays'] * 86400
    end = time.monotonic() + limits['worktreeSeconds']
    result = {'deleted': [], 'eligible': [], 'compileFiles': 0, 'bytes': 0, 'errors': [], 'bounded': False}
    def plain(path):
        return not any(part.is_symlink() for part in [path, *path.parents])
    for cache in caches:
        try:
            stages = cache/'stages'
            if not plain(stages) or not stages.is_dir(): continue
            with leases([(cache/'locks', 'build-cache:publish')]):
                for stage in sorted(stages.iterdir()):
                    if not re.fullmatch('[a-z0-9-]+', stage.name) or not plain(stage) or not stage.is_dir(): continue
                    for path in sorted(stage.iterdir()):
                        if time.monotonic() >= end:
                            result['bounded'] = True; return result
                        if not re.fullmatch('[a-f0-9]{64}', path.name) or not plain(path) or not path.is_dir(): continue
                        receipt = path/'receipt.json'
                        if not plain(receipt) or not receipt.is_file() or receipt.stat().st_mtime >= before: continue
                        if json.loads(receipt.read_text()).get('input') != path.name: continue
                        result['eligible'].append(str(path))
                        size = prepare_removal(path, apply)
                        if apply:
                            shutil.rmtree(path); result['deleted'].append(str(path))
                        result['bytes'] += size
        except FileExistsError:
            continue  # An admitted publisher owns this cache.
        except (OSError, ValueError, RuntimeError) as error:
            result['errors'].append({'path': str(cache), 'message': str(error)})
    for cache in compile_caches:
        if not plain(cache) or not cache.is_dir(): continue
        try:
            for directory, children, files in os.walk(cache, followlinks=False):
                children[:] = [name for name in children if not (Path(directory)/name).is_symlink()]
                for name in files:
                    if time.monotonic() >= end:
                        result['bounded'] = True; return result
                    path = Path(directory)/name
                    try:
                        info = path.lstat()
                        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or max(info.st_mtime, info.st_ctime) >= before: continue
                        if apply:
                            current = path.lstat()
                            if (current.st_ino, current.st_mtime_ns, current.st_ctime_ns) != (info.st_ino, info.st_mtime_ns, info.st_ctime_ns): continue
                            path.unlink()
                        result['compileFiles'] += 1; result['bytes'] += info.st_blocks * 512
                    except FileNotFoundError:
                        continue
        except OSError as error:
            result['errors'].append({'path': str(cache), 'message': str(error)})
    return result

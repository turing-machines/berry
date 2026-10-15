"""Retire reproducible outputs, preserving every captured input and test record."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import time
import uuid


OUTPUTS = ('clients/desktop/release', 'clients/desktop/runtime', 'clients/app/dist',
           'clients/desktop/.downloads')
STAGES = ('runtime', 'renderer', *(f'package-{platform}-{arch}'
          for platform in ('win32', 'linux', 'darwin') for arch in ('x64', 'arm64')))


def snapshots(roots):
    for root in roots:
        if root.is_symlink() or not root.is_dir():
            continue
        for directory, children, files in os.walk(root, followlinks=False):
            children[:] = sorted(name for name in children if name not in
                                 ('.git', 'node_modules', 'release', 'runtime', 'dist'))
            if 'snapshot.json' in files:
                children[:] = []
                yield Path(directory)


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
                if argument and not argument.startswith('-') and '\n' not in argument and len(argument) < 4096:
                    path = Path(argument)
                    if not path.is_absolute():
                        if cwd is None:
                            continue
                        path = cwd/path
                    try:
                        if path.is_dir():
                            paths.append((path.resolve(), True))
                    except OSError:
                        continue  # Shell/code arguments are not filesystem paths.
        except FileNotFoundError:
            continue
        except (PermissionError, OSError):
            raise RuntimeError('Cannot inspect active process ownership')
    return paths


@contextmanager
def fences(source, temporary=None):
    """Use the evaluator/build owners' existing exclusive lease protocol."""
    held = []
    resources = [(Path(temporary or tempfile.gettempdir()), 'qualification-source:' + str(source))]
    resources += [(source/'.build-cache', 'build:' + stage) for stage in STAGES]
    try:
        for root, resource in resources:
            if root.is_symlink():
                raise RuntimeError('Cleanup lease directory cannot be a link')
            root.mkdir(exist_ok=True)
            path = root/('berry-eval-lease-' + hashlib.sha256(resource.encode()).hexdigest() + '.json')
            with path.open('x') as stream:
                identity = str(uuid.uuid4())
                json.dump({'id': identity, 'resource': resource, 'directory': str(source),
                           'pid': os.getpid(), 'at': time.time()}, stream)
            held.append((path, identity))
        yield
    finally:
        for path, identity in reversed(held):
            if json.loads(path.read_text())['id'] != identity:
                raise RuntimeError('Cleanup lease ownership changed')
            path.unlink()


def candidates(source, minimum_age, now):
    marker = source/'snapshot.json'
    if marker.is_symlink():
        return []
    captured = json.loads(marker.read_text())
    files = captured.get('files')
    if (captured.get('directory') != str(source) or not isinstance(files, dict)
            or not files or any(not isinstance(name, str) for name in files)):
        return []
    if now - marker.stat().st_mtime < minimum_age:
        return []
    for receipt in source.parent.glob('*.json'):
        if now - receipt.stat().st_mtime < minimum_age:
            return []
    selected = []
    for name in OUTPUTS:
        path = source/name
        if not path.is_dir() or any(part.is_symlink() for part in [path, *path.parents]):
            continue
        if now - path.stat().st_mtime < minimum_age:
            continue
        if any(key == name or key.startswith(name + '/') for key in files):
            continue
        selected.append(path)
    return selected


def maintain_snapshots(roots, limits, apply=False, now=None, processes=None):
    now = time.time() if now is None else now
    started = time.monotonic()
    result = {'eligible': [], 'deleted': [], 'errors': [], 'skippedActive': 0}
    roots = [Path(os.path.abspath(root)) for root in roots]
    protected = active_paths() if processes is None else processes
    # The maintenance command and ordinary workspace tools name the repository
    # itself. Only a selected subtree can reserve captured outputs below it.
    protected = [(path, argument) for path, argument in protected if not argument
                 or any(path != root and path.is_relative_to(root) for root in roots)]
    for source in snapshots(roots):
        if time.monotonic() - started >= limits['windowsCacheSeconds']:
            result['bounded'] = True
            break
        if any(path.is_relative_to(source) or (argument and source.is_relative_to(path))
               for path, argument in protected):
            result['skippedActive'] += 1
            continue
        try:
            outputs = candidates(source, limits['windowsCacheMinimumHours'] * 3600, now)
            if not outputs:
                continue
            if not apply:
                result['eligible'].extend(map(str, outputs))
                continue
            with fences(source):
                # Recheck after admission, before the first filesystem change.
                outputs = candidates(source, limits['windowsCacheMinimumHours'] * 3600, now)
                for path in outputs:
                    result['eligible'].append(str(path))
                    # rmtree does not follow interior symlinks; dependency and
                    # profile targets outside the output remain untouched.
                    shutil.rmtree(path)
                    result['deleted'].append(str(path))
        except FileExistsError:
            result['skippedActive'] += 1
        except (OSError, ValueError, RuntimeError) as error:
            result['errors'].append({'source': str(source), 'message': str(error)})
    return result

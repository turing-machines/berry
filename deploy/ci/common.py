"""Shared custody, artifact integrity and admission for laptop CI workers."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit
import uuid

SOURCE = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(SOURCE))


def node_inputs():
    # Cache maintenance also consumes the forge client from this module. Only
    # runner installation and verification need the captured Node sources.
    from scripts.module_closure import module_closure
    return ['mise.toml', 'mise.lock', 'package-lock.json', 'scripts/module_closure.py',
            *module_closure(SOURCE, ['adapters/computer/node-distribution.ts'])]


def digest(path):
    result = hashlib.sha256()
    with Path(path).open('rb') as source:
        while chunk := source.read(1024 * 1024):
            result.update(chunk)
    return result.hexdigest()


def tool_recipe(inputs, platform_files):
    files = [*node_inputs(), *('deploy/ci/' + name for name in ['common.py', 'admit.ts', *platform_files])]
    sources = {name: digest(SOURCE / name) for name in files}
    return hashlib.sha256(json.dumps([inputs, sources], sort_keys=True).encode()).hexdigest()


def verify_tools(state, cache, recipe):
    receipt = json.loads((Path(state) / 'tools.json').read_text())
    if receipt['recipe'] != recipe(receipt['inputs']):
        raise ValueError('Prepare the CI tools from the current sources')
    for name, filename in receipt['archives'].items():
        path = Path(filename)
        if path.is_symlink() or path.parent != cache or digest(path) != receipt['inputs'][name]['sha256']:
            raise ValueError('A CI tool archive changed')
    return receipt


def retain_diagnostics(directory, evidence):
    diagnostics = directory / 'runner/_diag'
    if diagnostics.exists():
        destination = Path(evidence) / 'diagnostics'
        destination.mkdir(exist_ok=True)
        for path in diagnostics.glob('*.log'):
            if path.is_file() and not path.is_symlink():
                shutil.copyfile(path, destination / path.name)


def retire_workspaces(work, directory):
    # Gitea host jobs use 16-hex scratch directories beside action caches and
    # tool_cache. After the worker's fence, retire only scratch, including jobs
    # whose cancellation interrupted Gitea's own cleanup.
    if work.is_symlink() or work.resolve() != work:
        raise ValueError('The runner cache root cannot be a link')
    for path in work.glob('*'):
        if re.fullmatch(r'[a-f0-9]{16}', path.name):
            destination = directory / 'work' / path.name
            destination.parent.mkdir(parents=True, exist_ok=True)
            path.rename(destination)


def write_json(path, value):
    path = Path(path)
    temporary = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        with temporary.open('x') as output:
            os.chmod(temporary, 0o600)
            json.dump(value, output, indent=2)
            output.write('\n')
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, path)
        descriptor = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    finally:
        temporary.unlink(missing_ok=True)


def command(argv, timeout=120, data=None, cwd=None):
    result = subprocess.run([str(arg) for arg in argv], input=data, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=timeout, cwd=cwd)
    if result.returncode:
        # API output can contain runner credentials. Never interpolate it into
        # diagnostics or expose subprocess arguments containing private inputs.
        raise RuntimeError(Path(str(argv[0])).name + ' exited ' + str(result.returncode))
    return result.stdout


def forge_configuration():
    origin, token = os.environ.get('GITHUB_SERVER_URL'), os.environ.get('GITEA_TOKEN')
    if origin is not None or token is not None:
        if not origin or not token:
            raise ValueError('Gitea API requires both its origin and scoped token')
    else:
        directory = Path.home() / '.config/berry'
        origin = json.loads((directory / 'gitea.json').read_text())['origin']
        token = (directory / 'gitea-token').read_text().strip()
    url = urlsplit(origin)
    if (url.scheme not in ('https', 'http') or not url.hostname or url.username or url.password
            or url.path not in ('', '/') or url.query or url.fragment
            or url.scheme == 'http' and url.hostname not in ('127.0.0.1', 'localhost', '::1') or not token):
        raise ValueError('Invalid Gitea API custody')
    return origin.rstrip('/'), token


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, source, code, message, headers, newurl):
        return None


def forge_repository(directory):
    origin, _ = forge_configuration()
    remote = command(['git', 'remote', 'get-url', 'origin'], cwd=directory).decode().strip()
    if not remote.startswith(origin + '/'):
        raise ValueError('The repository origin must use the configured Gitea')
    repository = urlsplit(remote).path.strip('/').removesuffix('.git')
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', repository):
        raise ValueError('Invalid Gitea repository origin')
    return repository


def gitea(path, method='GET', body=None):
    if path.startswith('/') or urlsplit(path).scheme or '..' in path.split('/'):
        raise ValueError('Expected a relative Gitea API endpoint')
    origin, token = forge_configuration()
    request = urllib.request.Request(origin + '/api/v1/' + path, method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={'Authorization': 'token ' + token, 'Accept': 'application/json', 'Content-Type': 'application/json'})
    started = time.monotonic()
    try:
        with urllib.request.build_opener(NoRedirect()).open(request, timeout=60) as response:
            result = response.read()
            return json.loads(result) if result else None
    except urllib.error.HTTPError as error:
        # A mutating request is never retried here: a missing reply is not proof
        # that registration, dispatch or publication was rejected.
        raise RuntimeError('Gitea API HTTP ' + str(error.code)) from None
    finally:
        elapsed = round((time.monotonic() - started) * 1000)
        if elapsed >= 1000:
            print(json.dumps({'event': 'ci.api.slow', 'method': method, 'endpoint': path.split('?')[0], 'durationMs': elapsed}), file=sys.stderr)


def host_configuration():
    config = Path(os.environ.get('BERRY_WORKLOAD_CONFIG', str(Path.home() / '.config/berry/workloads.json')))
    if not config.exists():
        raise RuntimeError('Install the Berry workload host before running CI')
    return json.loads(config.read_text())


def guard(entry):
    config = host_configuration()
    if '/berry-workloads.service/work/' not in Path('/proc/self/cgroup').read_text():
        client = config['client']
        os.execv('/usr/bin/python3', ['/usr/bin/python3', client, sys.executable, str(entry), *sys.argv[1:]])


@contextmanager
def writer(directory):
    import fcntl
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory / 'writer.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield directory


def download(item, destination):
    command(['node', '--input-type=module', '-e',
        "import {downloadDistribution} from './adapters/distribution/download.ts'; "
        "await downloadDistribution(process.argv[1],process.argv[2],process.argv[3])",
        item['url'], item['sha256'], destination], timeout=600, cwd=SOURCE)
    destination.chmod(0o444)


def node_distribution(platform, cache):
    return json.loads(command(['node', '--input-type=module', '-e',
        "import {nodeDistribution} from './adapters/computer/node-distribution.ts'; "
        "console.log(JSON.stringify(await nodeDistribution(process.argv[1],'x64',process.argv[2])))",
        platform, cache], timeout=600, cwd=SOURCE))


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='Call the configured Gitea API without exposing credentials')
    parser.add_argument('path')
    parser.add_argument('--method', default='GET')
    parser.add_argument('--input')
    arguments = parser.parse_args()
    try:
        print(json.dumps(gitea(arguments.path, arguments.method,
                              None if arguments.input is None else json.load(sys.stdin) if arguments.input == '-'
                              else json.loads(Path(arguments.input).read_text()))))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)

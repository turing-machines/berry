"""One trusted main job in the user's Windows session, inside the existing job fence."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import uuid

from common import HERE, command, digest, download, guard, host_configuration, node_distribution, retain_diagnostics, retire_workspaces, tool_recipe, verify_tools, write_json, writer


def windows_path(path):
    return command(['wslpath', '-w', path]).decode().strip()


def native_root():
    host = host_configuration()
    return Path(host['windowsDirectory']).parent.parent / 'BerryCI'


def tool_inputs():
    pinned = json.loads((HERE / 'inputs.json').read_text())
    return {'runner': {**pinned['runner']['windows'], 'version': pinned['runner']['version']}, **pinned['windows']}


def recipe(inputs):
    return tool_recipe([inputs, tool_inputs()], ['windows.py', 'windows.ps1'])


def prepare(state):
    with writer(state) as state:
        cache = native_root() / 'downloads'
        cache.mkdir(parents=True, exist_ok=True)
        node = node_distribution('win32', cache)
        inputs = {'node': {'sha256': node['sha256'], 'version': node['version']}, **tool_inputs()}
        archives = {'node': node['download']}
        for name in tool_inputs():
            target = cache / (inputs[name]['sha256'] + ('.exe' if name == 'runner' else '.zip'))
            download(inputs[name], target)
            archives[name] = str(target)
        receipt = {'recipe': recipe(inputs), 'inputs': inputs, 'archives': archives, 'nodeName': node['name']}
        write_json(state / 'tools.json', receipt)
        return receipt


def verify(state):
    return verify_tools(state, native_root() / 'downloads', recipe)


def owned_directory(name):
    job = re.fullmatch(r'berry-windows-([a-f0-9]{32})', name)
    if not job:
        raise ValueError('Invalid owned Windows runner name')
    # Native tools inherit TEMP below this path. The jobs root already scopes
    # the runner, so only its unique ID belongs in their Windows path budget.
    return native_root() / 'jobs' / job[1]


def work_directory(evidence):
    worker = hashlib.sha256(str(Path(evidence).resolve().parent).encode()).hexdigest()
    return native_root() / 'cache' / 'workers' / worker


def cleanup(name, evidence):
    directory = owned_directory(name)
    if directory.is_symlink() or directory.resolve() != directory:
        raise ValueError('The owned Windows workspace cannot be a link')
    retire_workspaces(work_directory(evidence), directory)
    retain_diagnostics(directory, evidence)
    if directory.exists():
        # Reconciliation starts only after the workload owner fenced the job.
        # One same-volume rename releases this worker; the existing native
        # storage maintainer removes retired trees without blocking admission.
        retired = native_root() / 'retired'
        if retired.is_symlink() or retired.resolve() != retired:
            raise ValueError('The retired Windows workspace root cannot be a link')
        retired.mkdir(exist_ok=True)
        if (retired / name).exists():
            raise RuntimeError('The Windows workspace was already retired')
        directory.rename(retired / name)


def run_native(argv, directory, log, timeout):
    # Cleanup has descendants too. The same job owns every native process,
    # including timeout and cancellation, before reconciliation may proceed.
    host = host_configuration()
    helper = json.loads((Path(host['windowsDirectory']) / 'windows-job.json').read_text())
    if helper['protocol'] != 'berry-workload-job/v1' or digest(helper['hostExecutable']) != helper['sha256']:
        raise ValueError('The installed Windows workload helper changed')
    session = os.environ.get('BERRY_WORKLOAD_SESSION')
    if not session:
        raise RuntimeError('Windows CI must run through the workload host')
    arguments = [helper['hostExecutable'], str(timeout * 1000 if timeout is not None else 0), windows_path(directory), subprocess.list2cmdline(argv),
                 host['windowsPath'], session]
    with log.open('ab') as output:
        output.write(('[ci] invocation ' + uuid.uuid4().hex + '\n').encode())
        output.flush()
        child = subprocess.Popen(arguments, stdin=subprocess.PIPE, stdout=output, stderr=subprocess.STDOUT)
        try:
            code = child.wait(timeout=timeout + 30 if timeout is not None else None)
        finally:
            # EOF is the existing helper's cancellation contract. Closing
            # its job handle fences every Windows descendant, even on WSL loss.
            child.stdin.close()
            if child.poll() is None:
                try:
                    child.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=10)
    if code:
        raise RuntimeError('Windows CI exited ' + str(code) + '; inspect ' + str(log))


def execute(state, name, evidence, *, registration=None):
    receipt = verify(state)
    host = host_configuration()
    directory = owned_directory(name)
    directory.mkdir(parents=True)
    config = {'image': receipt['recipe'], 'nodeName': receipt['nodeName'], 'cache': windows_path(native_root() / 'cache'),
              'work': windows_path(work_directory(evidence)),
              'archives': {key: windows_path(path) for key, path in receipt['archives'].items()}}
    if registration is not None:
        config['registration'] = registration
    configuration = directory / 'config.json'
    configuration.write_text(json.dumps(config))
    script = directory / 'windows.ps1'
    shutil.copyfile(HERE / 'windows.ps1', script)
    shutil.copyfile(HERE / 'admit.ts', directory / 'admit.ts')
    operation = 'Probe' if registration is None else 'Run'
    argv = [windows_path(host['powershell']), '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', windows_path(script), '-Operation', operation, '-ConfigurationPath', windows_path(configuration)]
    # Gitea owns the accepted job's deadline. Idle listener time cannot spend
    # that budget; the workload lifetime pipe still cancels every descendant.
    timeout = 600 if registration is None else None
    log = Path(evidence) / 'native.log'
    run_native(argv, directory, log, timeout)
    text = log.read_text(errors='replace')
    if registration is None:
        matches = re.findall(r'BERRY_CI_WINDOWS_PROBE (\{[^\r\n]+\})', text)
        if len(matches) != 1:
            raise RuntimeError('The native runner probe was not acknowledged')
        result = json.loads(matches[0])
        if result['versions'] != {name: item['version'] for name, item in receipt['inputs'].items()}:
            raise ValueError('The native CI tools differ from their pinned versions')
        return {'recipe': receipt['recipe'], 'evidence': str(evidence), **result}
    if 'BERRY_CI_RUNNER_EXIT 0' not in text:
        raise RuntimeError('The Windows runner lifetime was not acknowledged')


def probe(state):
    with writer(state) as state:
        name = 'berry-windows-' + uuid.uuid4().hex
        evidence = state / 'probes' / name
        evidence.mkdir(parents=True)
        try:
            result = execute(state, name, evidence)
            write_json(state / 'probe.json', result)
            return result
        finally:
            cleanup(name, evidence)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('operation', choices=['prepare', 'probe'])
    parser.add_argument('--state', type=Path, required=True)
    args = parser.parse_args()
    guard(Path(__file__).resolve())
    result = prepare(args.state.resolve()) if args.operation == 'prepare' else probe(args.state.resolve())
    print(json.dumps(result))

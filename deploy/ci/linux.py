#!/usr/bin/python3
"""One trusted main job in WSL, fenced by the existing workload host."""
import argparse
import json
import os
from pathlib import Path
import platform
import re
import shutil
import shlex
import subprocess
import uuid

from common import HERE, command, download, guard, host_configuration, node_distribution, retain_diagnostics, retire_workspaces, tool_recipe, verify_tools, write_json, writer


def recipe(inputs):
    runner = json.loads((HERE / 'inputs.json').read_text())['runner']
    return tool_recipe([inputs, runner], ['linux.py'])


def prepare(state):
    with writer(state) as state:
        cache = state / 'downloads'
        cache.mkdir(exist_ok=True)
        node = node_distribution('linux', cache)
        runner = json.loads((HERE / 'inputs.json').read_text())['runner']
        inputs = {'node': {'sha256': node['sha256'], 'version': node['version']},
                  'runner': {'version': runner['version'], **runner['linux']}}
        archive = cache / (inputs['runner']['sha256'] + '.bin')
        download(inputs['runner'], archive)
        receipt = {'recipe': recipe(inputs),
                   'inputs': inputs, 'archives': {'node': node['download'], 'runner': str(archive)}}
        write_json(state / 'tools.json', receipt)
        return receipt


def verify(state):
    state = Path(state).resolve()
    return verify_tools(state, state / 'downloads', recipe)


def cleanup(name, evidence):
    if not re.fullmatch(r'berry-linux-[a-f0-9]{32}', name) or Path(evidence).name != name:
        raise ValueError('Invalid owned Linux runner directory')
    directory = Path(evidence) / 'runtime'
    if directory.is_symlink():
        raise ValueError('The owned Linux runtime cannot be a link')
    retire_workspaces(Path(evidence).parent / 'work', directory)
    retain_diagnostics(directory, evidence)
    if directory.exists():
        # The workload owner has fenced the job. Its private workspace can also
        # contain administrator-owned test disks, so removal needs host custody.
        host = host_configuration()
        command([host['wsl'], '-d', host['distribution'], '-u', 'root', '--', '/usr/bin/python3', '-c',
                 'import sys; sys.path.insert(0, sys.argv[1]); from linux import remove_runtime; remove_runtime(sys.argv[2])',
                 HERE, directory.absolute()])


def remove_runtime(directory):
    directory = Path(directory)
    if (directory.name != 'runtime' or not re.fullmatch(r'berry-linux-[a-f0-9]{32}', directory.parent.name)
            or not directory.is_absolute() or directory.resolve() != directory):
        raise ValueError('Invalid owned Linux runtime')
    # Never descend into a surviving mount or unlink a backing file still used
    # by a loop device. The caller retains diagnostics and owns writer exclusion.
    mounts = json.loads(command(['findmnt', '--json', '--list', '--output', 'TARGET']))['filesystems']
    loops = json.loads(command(['losetup', '--list', '--json', '--output', 'BACK-FILE']))['loopdevices']
    if any(Path(path).is_relative_to(directory) for path in
           [*(item['target'] for item in mounts), *(item['back-file'] for item in loops)]):
        raise RuntimeError('The owned Linux runtime still has mounted storage')
    for root, _, _ in os.walk(directory, followlinks=False):
        path = Path(root)
        info = path.lstat()
        if info.st_uid == os.getuid() and not path.is_symlink() and info.st_mode & 0o700 != 0o700:
            path.chmod(info.st_mode | 0o700)
    shutil.rmtree(directory)


def execute(state, name, evidence, *, registration=None):
    receipt = verify(state)
    runtime = Path(evidence) / 'runtime'
    runtime.mkdir(mode=0o700)
    for tool, archive in receipt['archives'].items():
        target = runtime / tool
        target.mkdir()
        if tool == 'runner':
            shutil.copyfile(archive, target / 'gitea-runner')
            (target / 'gitea-runner').chmod(0o500)
        else:
            command(['tar', '-xf', archive, '-C', target, '--strip-components=1'])
    home = runtime / 'home'
    home.mkdir(mode=0o700)
    cache = Path(state).resolve() / 'cache'
    cache.mkdir(exist_ok=True)
    host = host_configuration()
    # Only reusable input caches and workload custody cross jobs. A fresh HOME
    # excludes the operator's Gitea, SSH, npm and application configuration.
    environment = {key: value for key, value in os.environ.items() if key.startswith('BERRY_WORKLOAD_')}
    environment.update(PATH=str(runtime / 'node/bin') + ':' + os.environ['PATH'], HOME=str(home),
                       USER=os.environ.get('USER', ''), LANG='C.UTF-8',
                       BERRY_WORKLOAD_CONFIG=host['configPath'],
                       DOCKER_HOST=host['dockerHost'], BERRY_CI_CACHE_ROOT=str(cache),
                       PLAYWRIGHT_BROWSERS_PATH=str(cache / 'browsers'), PLAYWRIGHT_SKIP_BROWSER_GC='1',
                       ImageOS=platform.freedesktop_os_release()['ID'] + platform.freedesktop_os_release()['VERSION_ID'].split('.')[0],
                       ImageVersion=receipt['recipe'])
    executable = runtime / 'runner/gitea-runner'
    # Jobs resolve Compose from their private Docker configuration.
    subprocess.run(['docker', 'compose', 'version'], env=environment, stdout=subprocess.DEVNULL, check=True, timeout=30)
    if registration is None:
        version = command([executable, '--version']).decode().strip().split()[-1].removeprefix('v')
        node = command([runtime / 'node/bin/node', '--version']).decode().strip()
        subprocess.run(['docker', 'info'], env=environment, stdout=subprocess.DEVNULL, check=True, timeout=30)
        subprocess.run(['unshare', '-Ur', 'true'], env=environment, check=True, timeout=30)
        if not all(Path('/sys/module', name).exists() for name in ['dm_thin_pool', 'dm_snapshot']):
            raise RuntimeError('Linux CI requires the kernel dm_thin_pool and dm_snapshot modules')
        if version != receipt['inputs']['runner']['version'] or node != 'v' + receipt['inputs']['node']['version']:
            raise ValueError('The native CI tools differ from their pinned versions')
        return {'recipe': receipt['recipe'], 'evidence': str(evidence), 'node': node, 'runnerVersion': version,
                'docker': True, 'userNamespaces': True, 'thinPool': True}
    config = runtime / 'runner/config.json'
    shutil.copyfile(HERE / 'admit.ts', runtime / 'runner/admit.ts')
    hook = runtime / 'runner/admit'
    hook.write_text('#!/bin/sh\nexec ' + ' '.join(shlex.quote(str(value)) for value in
                    [runtime / 'node/bin/node', runtime / 'runner/admit.ts', registration['organization']]) + '\n')
    hook.chmod(0o500)
    config.write_text(json.dumps({'log': {'job': {'dir': str(runtime / 'runner/_diag')}},
        'runner': {'envs': environment, 'timeout': '3h', 'tool_cache_mode': 'shared', 'hooks': {'job_started': str(hook)}},
        'cache': {'dir': str(cache / 'actions'), 'size_limit': '5GB'},
        # The existing worker lock excludes writers to this tool/action cache;
        # separate workers remain concurrent. HOME and job scratch stay private.
        'host': {'workdir_parent': str(Path(evidence).parent / 'work')}}))
    register = [executable, '--config', config, 'register', '--ephemeral', '--no-interactive',
                '--instance', registration['instance'], '--name', registration['name'], '--labels', registration['labels']]
    subprocess.run(register, cwd=runtime / 'runner', env={**environment, 'GITEA_RUNNER_REGISTRATION_TOKEN': registration['token']},
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=60)
    with (Path(evidence) / 'native.log').open('ab') as log:
        registered = json.loads((runtime / 'runner/.runner').read_text())
        log.write(('BERRY_CI_RUNNER_REGISTERED ' + str(registered['id']) + '\n').encode())
        log.flush()
        child = subprocess.Popen([executable, '--config', config, 'daemon', '--once'], cwd=runtime / 'runner',
                                 env=environment, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        try:
            # Gitea bounds each accepted job; listener idle time is not job time.
            code = child.wait()
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=10)
        # The outer workload owner fences all descendants before reconciliation.
        if code:
            raise RuntimeError('The Linux runner failed; inspect ' + str(Path(evidence) / 'native.log'))


def probe(state):
    with writer(state) as state:
        name = 'berry-linux-' + uuid.uuid4().hex
        evidence = state / 'probes' / name
        evidence.mkdir(parents=True, mode=0o700)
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
    print(json.dumps({'prepare': prepare, 'probe': probe}[args.operation](args.state.resolve())))

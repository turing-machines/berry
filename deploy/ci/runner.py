#!/usr/bin/python3
"""Own one ephemeral Gitea registration and its workload-owned native job."""
import argparse
import json
import os
from pathlib import Path
import re
import signal
import uuid

from common import write_json, gitea, forge_configuration, guard, writer, host_configuration
from usage import collect
import linux
import windows

PLATFORMS = {'linux': linux, 'windows': windows}


def registration_receipt(directory, record):
    log = directory / 'native.log'
    if not log.exists():
        return
    registered = re.findall(r'BERRY_CI_RUNNER_REGISTERED (\d+)', log.read_text(errors='replace'))
    if len(registered) > 1 or registered and 'runner' in record and record['runner'] != int(registered[0]):
        raise ValueError('Native runner registration identity changed')
    if registered:
        record['runner'] = int(registered[0])
        write_json(directory / 'run.json', record)


def retire(directory, record):
    """Reconcile the exact owned registration before permitting another one."""
    if not re.fullmatch(r'berry-(linux|windows)-[a-f0-9]{32}', record['name']):
        raise ValueError('Invalid owned runner name')
    endpoint = 'orgs/' + record['organization'] + '/actions/runners'
    response = gitea(endpoint)
    matches = [item for item in response['runners'] if item['name'] == record['name']]
    if response['total_count'] != len(response['runners']) or len(matches) > 1:
        raise RuntimeError('The owned runner registration is ambiguous')
    if matches:
        runner = matches[0]
        if runner['name'] != record['name'] or ('runner' in record and runner['id'] != record['runner']):
            raise RuntimeError('Runner registration identity changed')
        record['runner'] = runner['id']
        write_json(directory / 'run.json', record)
        if runner['busy']:
            raise RuntimeError('Gitea still reports the stopped runner busy; wait for job cancellation')
        gitea(endpoint + '/' + str(runner['id']), 'DELETE')
    record['retired'] = True
    write_json(directory / 'run.json', record)


def reconcile(state, organization):
    # A new invocation starts after the workload host has fenced every process
    # and container of the previous one. Only then may its workspace be removed.
    for path in sorted(state.glob('berry-*/run.json')):
        record = json.loads(path.read_text())
        if record['organization'] != organization or record['origin'] != forge_configuration()[0]:
            raise ValueError('CI state belongs to a different Gitea organization')
        if record.get('retired'):
            continue
        registration_receipt(path.parent, record)
        name = record['name']
        if not re.fullmatch(r'berry-(linux|windows)-[a-f0-9]{32}', name):
            raise ValueError('Invalid owned runner name')
        PLATFORMS[name.split('-')[1]].cleanup(name, path.parent)
        retire(path.parent, record)
    collect(state, Path(host_configuration()['windowsDirectory']))


def run(state, organization, *, platform, tools):
    if not re.fullmatch(r'[A-Za-z0-9-]+', organization):
        raise ValueError('Select an organization')
    adapter = PLATFORMS[platform]
    identity = adapter.verify(tools)['recipe']
    with writer(state) as state:
        reconcile(state, organization)
        name = 'berry-' + platform + '-' + uuid.uuid4().hex
        directory = state / name
        directory.mkdir(mode=0o700)
        origin, _ = forge_configuration()
        record = {'name': name, 'organization': organization, 'origin': origin, 'image': identity, 'phase': 'registering',
                  'workload': {'session': os.environ['BERRY_WORKLOAD_SESSION'], 'id': os.environ['BERRY_WORKLOAD_ID']}}
        write_json(directory / 'run.json', record)
        try:
            response = gitea('orgs/' + organization + '/actions/runners/registration-token', 'POST')
            record['phase'] = 'running'
            write_json(directory / 'run.json', record)
            print(json.dumps({'event': 'ci.runner.start', 'name': name, 'image': identity}), flush=True)
            adapter.execute(tools, name, directory, registration={'instance': origin, 'name': name,
                            'labels': 'berry-' + platform + ':host', 'organization': organization, 'token': response['token']})
            record['phase'] = 'finished'
        except BaseException:
            record['phase'] = 'interrupted'
            raise
        finally:
            registration_receipt(directory, record)
            write_json(directory / 'run.json', record)
        return record


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--platform', choices=PLATFORMS, required=True)
    parser.add_argument('--tools', type=Path, required=True)
    parser.add_argument('--organization', default='turing-machines')
    args = parser.parse_args()
    guard(Path(__file__).resolve())
    def cancel(signum, frame):
        raise KeyboardInterrupt('CI runner cancelled')
    signal.signal(signal.SIGTERM, cancel)
    result = run(args.state.resolve(), args.organization, platform=args.platform, tools=args.tools)
    print(json.dumps(result), flush=True)


if __name__ == '__main__':
    main()

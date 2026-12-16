#!/usr/bin/python3
"""Run a command through the configured host. Environment stays on a private socket."""
import base64
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time
from policy import POLICY_REVISION
from settings import LIMITS, implementation


def configured():
    path = Path(os.environ.get('BERRY_WORKLOAD_CONFIG', str(Path.home() / '.config/berry/workloads.json')))
    return json.loads(path.read_text()) if path.exists() else None


def inside():
    try:
        return '/berry-workloads.service/work/' in Path('/proc/self/cgroup').read_text()
    except OSError:
        return False


def wait_for_policy(config):
    """Let an older host drain its accepted queue before submitting new work."""
    receipt = Path(config['windowsDirectory']) / 'host.json'
    deadline = time.monotonic() + LIMITS['lifecycle']['queueSeconds']
    announced = False
    while True:
        expected = implementation(config['bin'])
        try:
            host = json.loads(receipt.read_text())
        except FileNotFoundError:
            return
        except ValueError:
            # Only a crash leaves an unreadable receipt, and no host outlives
            # it; the next host publishes a complete one when it starts.
            return
        if host.get('stopped') or host.get('implementation') == expected:
            return
        # A delivery may explicitly qualify the existing owner's request
        # protocol for this exact installed implementation. This receipt never
        # authorizes a later or different code update.
        try:
            compatible = json.loads((Path(config['bin'])/'compatibility.json').read_text())
        except (OSError, ValueError):
            compatible = {}
        if compatible.get('installed') == expected and host.get('implementation') in compatible.get('accepted', []):
            return
        # A stale receipt cannot keep a dead service from starting anew.
        if subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', 'berry-workloads.service'],
                          timeout=LIMITS['lifecycle']['commandSeconds']).returncode != 0:
            return
        if time.monotonic() >= deadline:
            raise RuntimeError('Earlier workload policy has not drained; command was not submitted')
        if not announced:
            print('[host] policy update installed; waiting for existing work and its journal tail before submission', file=sys.stderr, flush=True)
            announced = True
        time.sleep(1)


def run(argv):
    config = configured()
    if not argv:
        raise ValueError('Expected a command')
    environment = dict(os.environ)
    if config and (Path(config['windowsDirectory'])/'windows-job.json').exists():
        environment['BERRY_WORKLOAD_WINDOWS_JOB'] = str(Path(config['windowsDirectory'])/'windows-job.json')
        option = '--require=' + json.dumps(str(Path(config['bin'])/'windows-job.cjs'))
        if option not in environment.get('NODE_OPTIONS', ''):
            environment['NODE_OPTIONS'] = (environment.get('NODE_OPTIONS', '') + ' ' + option).strip()
    if inside() or config is None:
        os.execvpe(argv[0], argv, environment)
    if config.get('version') != 1:
        raise ValueError('Unknown workload host configuration')
    wait_for_policy(config)
    address = config['socket']
    def connect():
        s = socket.socket(socket.AF_UNIX)
        s.connect(address)
        return s
    try:
        s = connect()
    except (FileNotFoundError, ConnectionRefusedError):
        # Only starts an installed, fixed service; never runs the submitted
        # command as root. The service itself runs as the configured user.
        subprocess.run([config['wsl'], '-d', config['distribution'], '-u', 'root', '--',
                        '/usr/bin/systemctl', 'start', 'berry-workloads.service'], check=True,
                       timeout=LIMITS['lifecycle']['commandSeconds'])
        deadline = time.monotonic() + LIMITS['lifecycle']['connectSeconds']
        while True:
            try:
                s = connect()
                break
            except (FileNotFoundError, ConnectionRefusedError):
                if time.monotonic() >= deadline:
                    raise RuntimeError('Workload host did not start; refusing an unguarded run')
                time.sleep(.1)
    request = {'command': argv, 'cwd': os.getcwd(), 'environment': environment,
               'label': os.environ.get('npm_lifecycle_event', Path(argv[0]).name)}
    s.sendall(json.dumps(request).encode() + b'\n')
    def cancel(signum, frame):
        try: s.sendall(b'{"cancel":true}\n')
        except OSError: pass
    signal.signal(signal.SIGINT, cancel)
    signal.signal(signal.SIGTERM, cancel)
    code = 125
    with s, s.makefile('rb') as reader:
        for line in reader:
            message = json.loads(line)
            kind = message['type']
            if kind in ('stdout', 'stderr'):
                stream = sys.stdout.buffer if kind == 'stdout' else sys.stderr.buffer
                stream.write(base64.b64decode(message['data']))
                stream.flush()
            elif kind == 'status':
                print('[host] ' + message['message'], file=sys.stderr, flush=True)
            elif kind == 'exit':
                code = message['code']
                break
    return code


if __name__ == '__main__':
    try: sys.exit(run(sys.argv[1:]))
    except Exception as error:
        print('Workload guard: ' + str(error), file=sys.stderr)
        sys.exit(125)

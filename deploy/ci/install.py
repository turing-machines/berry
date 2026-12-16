#!/usr/bin/python3
"""Install a qualified main revision as a workload-owned CI service."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import tarfile

from common import SOURCE, command, host_configuration, node_inputs, write_json
from runner import PLATFORMS


def startup(host):
    # A Windows logon process keeps WSL alive while the CI target is active.
    # Systemd services alone do not prevent WSL's idle shutdown.
    directory = command([host['powershell'], '-NoProfile', '-NonInteractive', '-Command',
                         '[Environment]::GetFolderPath("Startup")']).decode().strip()
    path = Path(command(['wslpath', '-u', directory]).decode().strip()) / 'Berry CI.vbs'
    if not re.fullmatch(r'[A-Za-z0-9_.-]+', host['distribution']):
        raise ValueError('Unsupported WSL distribution name')
    invocation = 'wsl.exe -d ' + host['distribution'] + ' -u root -- /usr/bin/systemctl start --wait berry-ci.target'
    contents = 'CreateObject("WScript.Shell").Run "' + invocation + '", 0, True\r\n'
    path.write_text(contents)
    native = command(['wslpath', '-w', path]).decode().strip().replace("'", "''")
    command([host['powershell'], '-NoProfile', '-NonInteractive', '-Command',
             "if (!(Get-CimInstance Win32_Process -Filter \"Name='wsl.exe'\" | Where-Object { $_.CommandLine -like '*" + invocation[8:] + "*' })) { "
             "Start-Process wscript.exe -ArgumentList '\"" + native + "\"' }"])
    return str(path)


def install(state, organization, *, platform):
    if os.getuid() == 0 or not re.fullmatch(r'[A-Za-z0-9-]+', organization):
        raise ValueError('Install as the ordinary WSL user with an organization')
    configuration = Path.home() / '.config/berry/workloads.json'
    host = host_configuration()
    revision = command(['git', 'rev-parse', 'HEAD'], cwd=SOURCE).decode().strip()
    main = command(['git', 'rev-parse', 'main'], cwd=SOURCE).decode().strip()
    if revision != main or command(['git', 'status', '--porcelain'], cwd=SOURCE).strip():
        raise ValueError('Install only from a clean main revision')
    probe = json.loads((state / 'probe.json').read_text())
    receipt = PLATFORMS[platform].verify(state)
    if probe['recipe'] != receipt['recipe']:
        raise ValueError('Qualify the exact native tools before installation')
    if platform == 'windows':
        if probe.get('session') != 0 or probe['versions'] != {name: item['version'] for name, item in receipt['inputs'].items()}:
            raise ValueError('Qualify the exact Windows tools before installation')
        adapter = PLATFORMS[platform]
        firewall = adapter.native_root() / 'windows-firewall.ps1'
        shutil.copyfile(SOURCE / 'deploy/ci/windows-firewall.ps1', firewall)
        command([host['powershell'], '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
                 adapter.windows_path(firewall), '-Program', adapter.windows_path(receipt['archives']['runner']),
                 '-Sha256', receipt['inputs']['runner']['sha256']], timeout=180)
    elif platform == 'linux':
        if probe['runnerVersion'] != receipt['inputs']['runner']['version'] or not all(probe[key] for key in ['docker', 'userNamespaces', 'thinPool']):
            raise ValueError('Qualify the exact Linux tools before installation')
    else:
        raise ValueError('Unsupported runner platform')
    target = state / 'releases' / revision
    inputs = ['deploy/ci', *node_inputs()]
    archive = command(['git', 'archive', revision, *inputs], cwd=SOURCE)
    with tarfile.open(fileobj=io.BytesIO(archive)) as source:
        for member in source.getmembers():
            if not member.isfile():
                continue
            path = target / member.name
            data = source.extractfile(member).read()
            if path.exists():
                if path.read_bytes() != data:
                    raise ValueError('The installed source capture changed')
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                path.chmod(0o444)
    username = pwd.getpwuid(os.getuid()).pw_name
    # Systemd executes no shell here. Reject specifiers and quote-sensitive
    # names rather than turn user paths into another command language.
    for value in [str(target), str(state), str(configuration), username]:
        if not re.fullmatch(r'[/A-Za-z0-9_.-]+', value):
            raise ValueError('Unsupported service path or user name')
    # WSL skips systemd-modules-load. Reestablish this prerequisite on every
    # Linux worker start, before the unprivileged runner can accept a job.
    prepare = 'ExecStartPre=+/sbin/modprobe -a dm_thin_pool dm_snapshot\n' if platform == 'linux' else ''
    unit = f'''[Unit]
Description=Berry {platform} CI worker %i
Wants=network-online.target
Requires=berry-workloads.service
After=network-online.target berry-workloads.service
PartOf=berry-ci.target
# Reconciliation is a bounded, fail-closed attempt. After a laptop restart,
# Gitea may still report the dead job busy beyond the normal start limit.
StartLimitIntervalSec=0

[Service]
Type=simple
User={username}
WorkingDirectory={target}
Environment=BERRY_WORKLOAD_CONFIG={configuration}
{prepare}ExecStart=/usr/bin/python3 {target}/deploy/ci/runner.py --state {state}/workers/%i --platform {platform} --tools {state} --organization {organization}
KillMode=control-group
TimeoutStartSec=30
TimeoutStopSec=30
Restart=always
RestartSec=60
UMask=0077

[Install]
WantedBy=berry-ci.target
'''
    # Host setup needs root. Job and API processes run as the ordinary user,
    # through the already installed workload host.
    script = '''import pathlib,subprocess,sys
name='berry-ci-'+sys.argv[1]
if sys.argv[1]=='linux':
    pathlib.Path('/etc/modules-load.d/berry-ci.conf').unlink(missing_ok=True)
    pathlib.Path('/etc/udev/rules.d/99-berry-ci-kvm.rules').unlink(missing_ok=True)
    subprocess.run(['udevadm','control','--reload-rules'],check=True,timeout=30)
path=pathlib.Path('/etc/systemd/system')/(name+'@.service')
path.write_text(sys.stdin.read())
path.chmod(0o644)
target=path.parent/'berry-ci.target'
target.write_text('[Unit]\\nDescription=Berry laptop CI\\n\\n[Install]\\nWantedBy=multi-user.target\\n')
target.chmod(0o644)
subprocess.run(['systemctl','daemon-reload'],check=True,timeout=30)
# The local forge is enabled in the operator's user manager, even on a headless WSL boot.
subprocess.run(['systemctl','add-wants','berry-ci.target','user@'+sys.argv[2]+'.service'],check=True,timeout=30)
subprocess.run(['systemctl','reenable',name+'@1.service'],check=True,timeout=30)
subprocess.run(['systemctl','enable','berry-ci.target'],check=True,timeout=30)
'''
    command([host['wsl'], '-d', host['distribution'], '-u', 'root', '--', '/usr/bin/python3', '-c', script, platform, str(os.getuid())], data=unit.encode())
    result = {'source': revision, 'image': receipt['recipe'], 'service': 'berry-ci-' + platform + '@1.service',
              'capture': str(target), 'organization': organization,
              'unitSha256': hashlib.sha256(unit.encode()).hexdigest(), 'startup': startup(host)}
    write_json(state / 'installation.json', result)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--platform', choices=PLATFORMS, required=True)
    parser.add_argument('--state', type=Path, required=True)
    parser.add_argument('--organization', default='turing-machines')
    args = parser.parse_args()
    print(json.dumps(install(args.state.resolve(), args.organization, platform=args.platform)))

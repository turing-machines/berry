#!/usr/bin/python3
"""Install the opt-in WSL host. Run as the ordinary development user."""
import json
import os
from pathlib import Path
import pwd
import subprocess
from settings import load


def install():
    limits, identity = load()
    home = Path.home()
    source = Path(__file__).resolve().parent
    wsl = '/mnt/c/Windows/System32/wsl.exe'
    powershell = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe'
    distribution = os.environ.get('WSL_DISTRO_NAME')
    if not distribution or os.getuid() == 0:
        raise ValueError('Run this installer as the ordinary user inside WSL')
    if subprocess.run(['systemctl', 'is-active', '--quiet', 'berry-workloads.service']).returncode == 0:
        raise ValueError('Wait for active workloads and their configured journal tail before updating the host')
    npmrc = home / '.npmrc'
    old = npmrc.read_text() if npmrc.exists() else ''
    setting = 'script-shell=/usr/local/lib/berry-workloads/npm-shell'
    if any(line.strip().startswith('script-shell=') and line.strip() != setting for line in old.splitlines()):
        raise ValueError('Existing npm script-shell needs explicit integration')
    config_path = home / '.config/berry/workloads.json'
    config_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    windows_profile = subprocess.check_output([powershell, '-NoProfile', '-NonInteractive', '-Command', '$env:LOCALAPPDATA'], text=True).strip()
    windows_path = windows_profile + '\\BerryDiagnostics\\workloads'
    windows_directory = subprocess.check_output(['wslpath', '-u', windows_path], text=True).strip()
    config = {'version': 1, 'configPath': str(config_path), 'client': '/usr/local/lib/berry-workloads/client.py',
              'socket': str(home / '.local/state/berry-workloads/host.sock'), 'bin': '/usr/local/lib/berry-workloads',
              'wsl': wsl, 'distribution': distribution, 'powershell': powershell,
              'windowsDirectory': windows_directory, 'windowsPath': windows_path,
              'dockerHost': 'unix:///var/run/docker-native.sock'}
    if config_path.exists() and json.loads(config_path.read_text()) != config:
        raise ValueError('Existing host configuration differs; inspect it before replacing')
    config_path.write_text(json.dumps(config, indent=2) + '\n'); config_path.chmod(0o600)
    directory = Path(windows_directory); directory.mkdir(parents=True, exist_ok=True)
    # The task executes a fixed script copied to an administrator-owned folder.
    # It has no startup trigger and stops when the Linux session heartbeat ends.
    staging = directory / 'install-windows.ps1'
    policy_windows = subprocess.check_output(['wslpath', '-w', str(source/'limits.json')], text=True).strip()
    source_windows = subprocess.check_output(['wslpath', '-w', str(source/'windows-telemetry.ps1')], text=True).strip()
    quote = lambda value: "'" + value.replace("'", "''") + "'"
    staging.write_text("""$ErrorActionPreference = 'Stop'
$target = Join-Path $env:ProgramData 'BerryWorkloads'
[IO.Directory]::CreateDirectory($target) | Out-Null
& icacls.exe $target /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-32-545:(OI)(CI)RX' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Cannot protect telemetry task files' }
Copy-Item -LiteralPath POLICY_SOURCE -Destination (Join-Path $target 'limits.json') -Force
$limits=Get-Content -Raw (Join-Path $target 'limits.json') | ConvertFrom-Json
Copy-Item -LiteralPath SOURCE -Destination (Join-Path $target 'telemetry.ps1') -Force
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Argument ('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $target + '\\telemetry.ps1" -Directory "' + DIRECTORY + '"')
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds $limits.windows.collectorLifetimeSeconds) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName BerryWorkloadTelemetry -Action $action -Principal $principal -Settings $settings -Force | Out-Null
[IO.File]::WriteAllText((Join-Path DIRECTORY 'installed.json'), '{"installed":true}')
""".replace('POLICY_SOURCE', quote(policy_windows)).replace('SOURCE', quote(source_windows)).replace('DIRECTORY', quote(windows_path)))
    staging_windows = subprocess.check_output(['wslpath', '-w', str(staging)], text=True).strip()
    receipt = directory / 'installed.json'; receipt.unlink(missing_ok=True)
    command = 'Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList ' + quote('-NoProfile -ExecutionPolicy Bypass -File "' + staging_windows + '"')
    subprocess.run([powershell, '-NoProfile', '-NonInteractive', '-Command', command], check=True)
    if not receipt.exists(): raise RuntimeError('Windows task installation did not complete')
    username = pwd.getpwuid(os.getuid()).pw_name
    root_script = '''set -eu
install -d -m 755 /usr/local/lib/berry-workloads
for name in limits.json settings.py client.py policy.py supervisor.py journal.py cleanup.py fence.py npm-shell docker windows-job.cjs; do install -m 755 "$1/$name" "/usr/local/lib/berry-workloads/$name"; done
python3 -c 'import json,sys;from pathlib import Path;Path("/usr/local/lib/berry-workloads/daemon.json").write_text(json.dumps({"dockerHost":json.loads(Path(sys.argv[1]).read_text())["dockerHost"]}))' "$3"
cat > /etc/systemd/system/berry-workloads.slice <<'UNIT'
[Unit]
Description=Berry development host budget
[Slice]
CPUAccounting=yes
CPUQuota=@INITIAL_CPU@%
MemoryAccounting=yes
MemoryMax=@MEMORY@
MemorySwapMax=@SWAP@
TasksMax=@TASKS@
UNIT
cat > /etc/systemd/system/berry-workloads.service <<UNIT
[Unit]
Description=On-demand Berry test and evaluation host
After=network.target
[Service]
Type=simple
User=$2
Slice=berry-workloads.slice
Delegate=cpu memory pids
Environment=BERRY_WORKLOAD_CONFIG=$3
ExecStartPre=+/usr/bin/chown $2 /sys/fs/cgroup/berry.slice/berry-workloads.slice/cpu.max /sys/fs/cgroup/berry.slice/berry-workloads.slice/memory.max /sys/fs/cgroup/berry.slice/berry-workloads.slice/memory.swap.max /sys/fs/cgroup/berry.slice/berry-workloads.slice/pids.max
ExecStart=/usr/bin/python3 /usr/local/lib/berry-workloads/supervisor.py
ExecStopPost=/usr/bin/python3 /usr/local/lib/berry-workloads/cleanup.py
ExecStopPost=+/usr/bin/python3 /usr/local/lib/berry-workloads/fence.py
KillMode=control-group
TimeoutStopSec=@STOP_SECONDS@
Restart=no
UNIT
systemctl daemon-reload
'''
    for token,value in {'@INITIAL_CPU@':limits['cpu']['initial']*100,'@MEMORY@':limits['linux']['memoryBytes'],'@SWAP@':limits['linux']['swapBytes'],'@TASKS@':limits['linux']['tasks'],'@STOP_SECONDS@':limits['lifecycle']['serviceStopSeconds']}.items():
        root_script=root_script.replace(token,str(value))
    subprocess.run([wsl, '-d', distribution, '-u', 'root', '--', '/bin/bash', '-s', '--', str(source), username, str(config_path)], input=root_script, text=True, check=True)
    npmrc = home / '.npmrc'
    old = npmrc.read_text() if npmrc.exists() else ''
    setting = 'script-shell=/usr/local/lib/berry-workloads/npm-shell'
    if any(line.strip().startswith('script-shell=') and line.strip() != setting for line in old.splitlines()):
        raise ValueError('Existing npm script-shell needs explicit integration')
    if setting not in old.splitlines():
        backup = config_path.parent / 'npmrc-before-workloads'
        if not backup.exists(): backup.write_text(old)
        npmrc.write_text(old.rstrip() + '\n' + setting + '\n')
    subprocess.run(['/usr/bin/python3', str(source/'install-storage.py')], check=True)
    print(json.dumps({'installed': True, 'config': str(config_path), 'journal': windows_path, 'starts': 'on demand only', 'policySha256': identity}, indent=2))


if __name__ == '__main__': install()

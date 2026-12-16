#!/usr/bin/python3
"""Install bounded cache maintenance without restarting admitted workloads."""
import base64
import json
import os
from pathlib import Path
import pwd
import subprocess
import sys
from capacity import cpu_quota
from settings import load

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from scripts.module_closure import module_closure


def install():
    policy, identity = load()
    config = json.loads((Path.home()/'.config/berry/workloads.json').read_text())
    source = Path(__file__).resolve().parent
    # The registered project is the main checkout, which holds the shared
    # evaluation records in .tmp, whichever of its worktrees installs this code.
    project = Path(subprocess.run(['git', '-C', str(source), 'rev-parse', '--path-format=absolute', '--git-common-dir'],
                                  check=True, capture_output=True, text=True).stdout.strip()).parent
    username = pwd.getpwuid(os.getuid()).pw_name
    linux_node = subprocess.check_output(['node', '-p', 'process.execPath'], text=True).strip()
    modules = module_closure(source.parents[1], ['evals/host/storage-files.ts'])
    # A private Node executable lets maintenance finish independently of a CLI update.
    native = subprocess.check_output(['node', '--input-type=module', '--eval', """
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, rename, rm} from 'node:fs/promises'
import {join} from 'node:path'
import {buildCacheDirectory} from './scripts/build-cache.ts'
import {buildHostRuntime} from './adapters/computer/build-host.ts'
import {nodeVersion} from './adapters/computer/node-distribution.ts'
const root = process.argv[1], target = join(root, nodeVersion)
await mkdir(root, {recursive: true})
if (!existsSync(join(target, 'runtime.json'))) {
  const staging = await mkdtemp(join(root, '.install-'))
  try {
    await buildHostRuntime('win32', 'x64', staging, join(process.env.BERRY_CI_CACHE_ROOT ?? buildCacheDirectory(process.cwd()), 'node'), AbortSignal.timeout(120000))
    await rename(staging, target).catch(error => {if (!existsSync(join(target, 'runtime.json'))) throw error})
  } finally {await rm(staging, {recursive: true, force: true})}
}
console.log(join(target, 'node.exe'))
""", str(Path(config['windowsDirectory']).parents[1]/'Programs/BerryStorage/runtime')],
        cwd=source.parents[1], text=True, timeout=150).strip()
    root_code = r"""
import json,sys,subprocess,shlex
from pathlib import Path
source=Path(sys.argv[1]);user=sys.argv[2];project=sys.argv[3];modules=json.loads(sys.argv[4]);native=sys.argv[5];linux_node=Path(sys.argv[6]);target=Path('/usr/local/lib/berry-workloads')
projects=[Path(project)]
policy=json.loads((source/'limits.json').read_text());limits=policy['storage']
for name in ['settings.py','limits.json']:
    temporary=target/(name+'.storage-new')
    temporary.write_bytes((source/name).read_bytes());temporary.chmod(0o644);temporary.replace(target/name)
for name in ['deploy/ci/common.py']+['evals/host/'+name for name in ['storage.py','records.py','snapshot_cache.py','worktrees.py']]+modules:
    destination=target/name;destination.parent.mkdir(parents=True,exist_ok=True)
    temporary=destination.with_suffix(destination.suffix+'.storage-new')
    temporary.write_bytes((source.parents[1]/name).read_bytes());temporary.chmod(0o644);temporary.replace(destination)
# Storage is the sole TypeScript entry point in this dedicated installation.
for path in target.rglob('*.ts'):
    if path.relative_to(target).as_posix() not in modules and path.is_file():
        path.unlink()
(target/'evals/host/qualifications.py').unlink(missing_ok=True)
for name in ['storage.py','qualifications.py','snapshot_cache.py','worktrees.py']:
    (target/name).unlink(missing_ok=True)
Path(target/'package.json').write_text('{"type":"module"}\n')
Path('/etc/systemd/system/berry-storage.service').write_text(f'''[Unit]
Description=Bounded Berry development cache maintenance
After=network.target
[Service]
Type=oneshot
User={user}
Slice=berry-workloads.slice
Environment=PYTHONPATH=/usr/local/lib/berry-workloads
Environment="PATH={linux_node.parent}:/usr/bin:/bin"
ExecStartPre=-+/usr/bin/python3 /usr/local/lib/berry-workloads/evals/host/storage.py --trim-if-low
ExecStart=/usr/bin/python3 /usr/local/lib/berry-workloads/evals/host/storage.py --node {shlex.quote(native)} --apply --brief {' '.join('--project '+shlex.quote(str(path)) for path in projects)}
ExecStopPost=+/usr/bin/systemctl --no-block start fstrim.service
Nice=19
IOSchedulingClass=idle
CPUQuota=@CPU_QUOTA@
MemoryMax={limits['memoryBytes']}
TimeoutStartSec={limits['maximumRunSeconds']}
KillMode=control-group
''')
Path('/etc/systemd/system/berry-storage.timer').write_text(f'''[Unit]
Description=Periodic cleanup of disposable Berry caches
[Timer]
OnActiveSec={limits['maintenanceSeconds']}
OnUnitInactiveSec={limits['maintenanceSeconds']}
Unit=berry-storage.service
[Install]
WantedBy=timers.target
''')
# WSL has a real ext4 block device, but systemd classifies it as a container.
# Ubuntu's default condition consequently disables both native TRIM units.
# Keep their execution owner and periodic schedule. Maintenance also discards
# freed extents after partial or successful cleanup, before a later compaction.
# Queue the existing TRIM unit without tying its lifetime to maintenance's
# shutdown timeout. systemd coalesces starts while that unit is already running.
if subprocess.run(['systemd-detect-virt'],capture_output=True,text=True).stdout.strip() == 'wsl':
    for name in ['fstrim.service','fstrim.timer']:
        directory=Path('/etc/systemd/system')/(name+'.d')
        directory.mkdir(parents=True,exist_ok=True)
        (directory/'berry-wsl.conf').write_text('[Unit]\nConditionVirtualization=\nConditionVirtualization=wsl\n')
subprocess.run(['systemctl','daemon-reload'],check=True)
subprocess.run(['systemctl','enable','--now','berry-storage.timer'],check=True)
subprocess.run(['systemctl','enable','--now','fstrim.timer'],check=True)
""".replace('@CPU_QUOTA@', cpu_quota(policy['storage']['cpuPercent']))
    subprocess.run([config['wsl'], '-d', config['distribution'], '-u', 'root', '--', '/usr/bin/python3', '-c',
                    root_code, str(source), username, str(project), json.dumps(modules), native, linux_node], check=True)
    compact = Path(config['windowsDirectory']).parents[1]/'Programs/BerryStorage/compact-wsl.ps1'
    compact.parent.mkdir(parents=True, exist_ok=True)
    temporary = compact.with_suffix('.ps1.new')
    temporary.write_bytes((source/'compact-wsl.ps1').read_bytes())
    temporary.replace(compact)
    compact_windows = subprocess.check_output(['wslpath', '-w', str(compact)], text=True).strip()
    shortcut_code = r"""
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
$shell=New-Object -ComObject WScript.Shell
$desktop=[Environment]::GetFolderPath('Desktop')
$path=Join-Path $desktop 'Berry WSL Maintenance.lnk'
$target=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut=$shell.CreateShortcut($path)
$shortcut.TargetPath=$target
$shortcut.Arguments='-NoProfile -NoExit -ExecutionPolicy Bypass -File "'+$compact+'" -Distribution "'+$distribution+'" -Apply'
$shortcut.WorkingDirectory=$env:SystemRoot
$shortcut.WindowStyle=1
$shortcut.Description='Reclaim WSL disk space and enable automatic reclaim, with visible progress and a retained result.'
$shortcut.Save()
# One desktop entry for this installed operation, including previously named links.
Get-ChildItem -LiteralPath $desktop -Filter '*.lnk' | Where-Object {$_.FullName -ne $path} | ForEach-Object {
  $other=$shell.CreateShortcut($_.FullName)
  if($other.TargetPath -eq $target -and $other.Arguments.Contains('"'+$compact+'"')) {
    Remove-Item -LiteralPath $_.FullName
  }
}
Write-Output $path
"""
    shortcut_code = ("$compact='"+compact_windows.replace("'", "''")+"'\n$distribution='"+
                     config['distribution'].replace("'", "''")+"'\n"+shortcut_code)
    shortcut = subprocess.check_output([config['powershell'], '-NoProfile', '-NonInteractive',
        '-EncodedCommand', base64.b64encode(shortcut_code.encode('utf-16le')).decode()],
        text=True, timeout=30).strip()
    print(json.dumps({'installed': True, 'policySha256': identity, 'timer': 'berry-storage.timer',
                      'modules': modules, 'node': native, 'shortcut': shortcut, 'workloadsRestarted': False}, indent=2))


if __name__ == '__main__': install()

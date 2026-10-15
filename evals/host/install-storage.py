#!/usr/bin/python3
"""Install bounded cache maintenance without restarting admitted workloads."""
import json
from pathlib import Path
import pwd
import subprocess
from settings import load


def install():
    policy, identity = load()
    config = json.loads((Path.home()/'.config/berry/workloads.json').read_text())
    source = Path(__file__).resolve().parent
    username = pwd.getpwuid(__import__('os').getuid()).pw_name
    root_code = r"""
import json,sys,subprocess,shlex
from pathlib import Path
source=Path(sys.argv[1]);user=sys.argv[2];target=Path('/usr/local/lib/berry-workloads')
policy=json.loads((source/'limits.json').read_text());limits=policy['storage']
for name in ['settings.py','storage.py','snapshot_cache.py','worktrees.py','storage-files.ts','windows-cache.ps1','limits.json']:
    temporary=target/(name+'.storage-new')
    temporary.write_bytes((source/name).read_bytes());temporary.chmod(0o644);temporary.replace(target/name)
Path(target/'package.json').write_text('{"type":"module"}\n')
Path('/etc/systemd/system/berry-storage.service').write_text(f'''[Unit]
Description=Bounded Berry development cache maintenance
After=network.target
[Service]
Type=oneshot
User={user}
Slice=berry-workloads.slice
ExecStart=/usr/bin/python3 /usr/local/lib/berry-workloads/storage.py --apply --brief --project {shlex.quote(str(source.parent.parent))}
Nice=19
IOSchedulingClass=idle
CPUQuota={limits['cpuPercent']}%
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
subprocess.run(['systemctl','daemon-reload'],check=True)
subprocess.run(['systemctl','enable','--now','berry-storage.timer'],check=True)
subprocess.run(['systemctl','restart','berry-storage.timer'],check=True)
"""
    subprocess.run([config['wsl'], '-d', config['distribution'], '-u', 'root', '--', '/usr/bin/python3', '-c',
                    root_code, str(source), username], check=True)
    print(json.dumps({'installed': True, 'policySha256': identity, 'timer': 'berry-storage.timer',
                      'workloadsRestarted': False}, indent=2))


if __name__ == '__main__': install()

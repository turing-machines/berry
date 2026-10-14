#!/usr/bin/python3
"""Publish the one policy document; optionally deliver updated host code.

No active service or collector is restarted. A policy-aware host reloads the
document, while older code drains accepted work before its normal retirement.
"""
import argparse
import base64
import json
import hashlib
from pathlib import Path
import subprocess
from settings import load


def apply(install_code=False, compatible_host=None):
    source = Path(__file__).resolve().parent
    limits, identity = load()
    config_path = Path.home()/'.config/berry/workloads.json'
    config = json.loads(config_path.read_text())
    if compatible_host and (not install_code or len(compatible_host)!=64 or any(c not in '0123456789abcdef' for c in compatible_host)):
        raise ValueError('A compatible running host requires --install-code and its exact implementation hash')
    wp = lambda path: subprocess.check_output(['wslpath', '-w', str(path)], text=True).strip()
    quote = lambda value: "'"+value.replace("'", "''")+"'"
    directory = Path(config['windowsDirectory'])
    candidate = directory/('limits-'+identity+'.json')
    candidate.write_bytes((source/'limits.json').read_bytes())
    if hashlib.sha256(candidate.read_bytes()).hexdigest()!=identity: raise RuntimeError('Policy changed while preparing delivery')
    receipt = directory/'policy-installed.json'
    receipt.unlink(missing_ok=True)
    script = directory/'apply-policy.ps1'
    body = r'''$ErrorActionPreference='Stop'
$folder=Join-Path $env:ProgramData 'BerryWorkloads'
$task=Get-ScheduledTask -TaskName BerryWorkloadTelemetry -ErrorAction Stop
if($task.Actions.Arguments -notlike ('*'+(Join-Path $folder 'telemetry.ps1')+'*')){throw 'Unexpected telemetry task action'}
function Publish($source,$name) {
  $target=Join-Path $folder $name;$temporary=$target+'.new'
  [IO.File]::WriteAllBytes($temporary,[IO.File]::ReadAllBytes($source))
  if(Test-Path -LiteralPath $target){[IO.File]::Replace($temporary,$target,$target+'.previous')}else{[IO.File]::Move($temporary,$target)}
}
Publish POLICY 'limits.json'
COLLECTOR
$limits=Get-Content -Raw (Join-Path $folder 'limits.json')|ConvertFrom-Json
$settings=$task.Settings
$settings.ExecutionTimeLimit=[Xml.XmlConvert]::ToString([TimeSpan]::FromSeconds($limits.windows.collectorLifetimeSeconds))
Set-ScheduledTask -TaskName BerryWorkloadTelemetry -Settings $settings|Out-Null
@{policySha256=(Get-FileHash (Join-Path $folder 'limits.json') -Algorithm SHA256).Hash.ToLowerInvariant();taskRestarted=$false;at=[DateTimeOffset]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath RECEIPT -Encoding UTF8
'''.replace('POLICY',quote(wp(candidate))).replace('COLLECTOR',
        'Publish '+quote(wp(source/'windows-telemetry.ps1'))+" 'telemetry.ps1'" if install_code else '').replace('RECEIPT',quote(wp(receipt)))
    body="try {\n"+body+"\n} catch {\n@{error=$_.Exception.ToString()}|ConvertTo-Json|Set-Content -LiteralPath "+quote(wp(receipt))+" -Encoding UTF8\nexit 1\n}\n"
    script.write_text(body)
    command='Start-Process powershell.exe -Verb RunAs -Wait -ArgumentList '+quote('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+wp(script)+'"')
    subprocess.run([config['powershell'],'-NoProfile','-NonInteractive','-EncodedCommand',base64.b64encode(command.encode('utf-16le')).decode()],check=True)
    installed=json.loads(receipt.read_text(encoding='utf-8-sig'))
    if 'error' in installed: raise RuntimeError(installed['error'])
    if installed['policySha256']!=identity: raise RuntimeError('Windows policy installation differs')
    # Environment/paths stay in the per-user installation configuration. The
    # former CPU override is removed so there is only one ceiling owner.
    config.pop('maximumCpus',None)
    temporary=config_path.with_suffix('.tmp');temporary.write_text(json.dumps(config,indent=2)+'\n');temporary.chmod(0o600);temporary.replace(config_path)
    names=['limits.json']
    if install_code: names+=['settings.py','policy.py','supervisor.py','journal.py','client.py','cleanup.py','fence.py','npm-shell','docker','windows-job.cjs']
    root_code=r'''
import json,os,sys,subprocess
from pathlib import Path
source=Path(sys.argv[1]);target=Path('/usr/local/lib/berry-workloads')
names=json.loads(sys.argv[2]);candidate=Path(sys.argv[3]);limits=json.loads(candidate.read_text())
for name in names:
    temporary=target/(name+'.new');temporary.write_bytes((candidate if name=='limits.json' else source/name).read_bytes());temporary.chmod(0o644 if name.endswith('.json') else 0o755);temporary.replace(target/name)
dropin=Path('/etc/systemd/system/berry-workloads.slice.d/policy.conf');dropin.parent.mkdir(parents=True,exist_ok=True)
dropin.write_text('[Slice]\nMemoryMax='+str(limits['linux']['memoryBytes'])+'\nMemorySwapMax='+str(limits['linux']['swapBytes'])+'\nTasksMax='+str(limits['linux']['tasks'])+'\n')
if 'supervisor.py' in names:
    unit=Path('/etc/systemd/system/berry-workloads.service')
    user=next(line.split('=',1)[1] for line in unit.read_text().splitlines() if line.startswith('User='))
    base='/sys/fs/cgroup/berry.slice/berry-workloads.slice/'
    controls=[base+name for name in ('cpu.max','memory.max','memory.swap.max','pids.max')]
    service=Path('/etc/systemd/system/berry-workloads.service.d/mode.conf');service.parent.mkdir(parents=True,exist_ok=True)
    service.write_text('[Service]\nExecStartPre=+/usr/bin/chown '+user+' '+' '.join(controls)+'\n')
    existing=[path for path in controls if Path(path).exists()]
    if existing: subprocess.run(['chown',user,*existing],check=True)
subprocess.run(['systemctl','daemon-reload'],check=True)
if sys.argv[4]:
    sys.path.insert(0,str(target))
    from settings import implementation
    receipt=target/'compatibility.json';temporary=receipt.with_suffix('.new')
    temporary.write_text(json.dumps({'installed':implementation(target),'accepted':[sys.argv[4]]})+'\n');temporary.chmod(0o644);temporary.replace(receipt)
'''
    subprocess.run([config['wsl'],'-d',config['distribution'],'-u','root','--','/usr/bin/python3','-c',root_code,str(source),json.dumps(names),str(candidate),compatible_host or ''],check=True)
    if install_code:
        subprocess.run(['/usr/bin/python3', str(source/'install-storage.py')], check=True)
    result={'installedRevision':limits['revision'],'policySha256':identity,'windows':installed,'hostCodeDelivered':install_code,'forcedRestart':False}
    print(json.dumps(result,indent=2))


if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--install-code',action='store_true')
    parser.add_argument('--compatible-running-host',help='Exact running implementation whose request contract was qualified with this delivery')
    options=parser.parse_args()
    apply(options.install_code, options.compatible_running_host)

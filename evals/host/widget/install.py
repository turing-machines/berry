"""Install a verified widget and the fixed, elevated sensor task's collector."""
from pathlib import Path
import base64,hashlib,json,subprocess,time,shutil,argparse,sys,tempfile
source=Path(__file__).resolve().parent;repo=source.parents[2]
parser=argparse.ArgumentParser();parser.add_argument('--output-dir',default=str(Path(tempfile.gettempdir())/'berry-temperature-widget'))
parser.add_argument('--collector-receipt',help='Reuse an unchanged collector qualification from an earlier widget delivery')
options=parser.parse_args();out=Path(options.output_dir).resolve()
build=json.loads((out/'build.json').read_text())
prior=Path(options.collector_receipt) if options.collector_receipt else out/'verified.json'
previous=json.loads(prior.read_text()) if prior.exists() else None
for name,digest in build['sourceSha256'].items():
 assert hashlib.sha256((repo/name).read_bytes()).hexdigest()==digest, 'Final sources changed: rebuild before installing'
exe=Path(build['executable']);assert hashlib.sha256(exe.read_bytes()).hexdigest()==build['exeSha256']
cfg=json.loads((Path.home()/'.config/berry/workloads.json').read_text());ps=cfg['powershell']
sys.path.insert(0,str(source.parent))
from windows_job import install as install_windows_job
windows_job=install_windows_job(cfg,out/'build.json')
wp=lambda p:subprocess.check_output(['wslpath','-w',str(p)],text=True).strip()
quote=lambda s:"'"+s.replace("'","''")+"'"
local=Path(cfg['windowsDirectory']).parent.parent
installed=local/'Programs/BerryTemperature/BerryTemperature.exe';installed.parent.mkdir(parents=True,exist_ok=True)
closer=Path(build['closer']);assert hashlib.sha256(closer.read_bytes()).hexdigest()==build['closerSha256']
subprocess.run([str(closer),wp(installed)],check=True,timeout=10)
shutil.copy2(exe,installed)
collector=source.parent/'windows-telemetry.ps1'
script=out/'install-collector.ps1';result=out/'collector-installed.json';log=out/'collector-witness.log'
for prior in [result,out/'installed-live.png.json']:
 if prior.exists():
  prior.rename(prior.with_name(prior.name+'.before-'+str(time.time_ns())))
body=r'''$ErrorActionPreference='Stop'
$result=RESULT
try {
    $target=Join-Path $env:ProgramData 'BerryWorkloads\telemetry.ps1'
    $task=Get-ScheduledTask -TaskName BerryWorkloadTelemetry -ErrorAction Stop
    if ($task.Actions.Arguments -notlike ('*'+$target+'*')) {throw 'Existing collector task differs'}
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath SOURCE).Hash.ToLowerInvariant() -ne HASH) {throw 'Collector source changed'}
    if ((Test-Path -LiteralPath $target) -and -not (Test-Path -LiteralPath BACKUP)) {Copy-Item -LiteralPath $target -Destination BACKUP}
    $policyTarget=Join-Path (Split-Path $target -Parent) 'limits.json'
    if ((Get-FileHash -LiteralPath $policyTarget -Algorithm SHA256).Hash.ToLowerInvariant() -ne POLICY_HASH) {throw 'Install the matching shared policy first'}
    if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -ne HASH) {throw 'Install the matching shared collector first'}
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $target).Hash.ToLowerInvariant() -ne HASH) {throw 'Installed collector hash differs'}
    # An isolated sensor session proves the widget can collect without any host.
    # The live task keeps its original session and current work uninterrupted.
    $probe=PROBE+'-'+[Guid]::NewGuid().ToString('N')
    $work=Join-Path $probe 'workloads';$widget=Join-Path $probe 'temperature-widget'
    [IO.Directory]::CreateDirectory($work)|Out-Null;[IO.Directory]::CreateDirectory($widget)|Out-Null
    $heartbeat=Join-Path $widget 'heartbeat.json'
    $started=([DateTimeOffset](Get-Process -Id $PID).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
    function Beat {
        [IO.File]::WriteAllText($heartbeat,(@{pid=$PID;startedUnixMs=$started;unixMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}|ConvertTo-Json -Compress))
    }
    Beat
    $arguments='-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+$target+'" -Directory "'+$work+'"'
    $start=New-Object Diagnostics.ProcessStartInfo
    $start.FileName="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
    $start.Arguments=$arguments;$start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardError=$true
    $sensor=[Diagnostics.Process]::Start($start)
    for($i=0;$i -lt 6;$i++){Beat;Start-Sleep -Seconds 2}
    Remove-Item -LiteralPath $heartbeat
    if(-not $sensor.WaitForExit(18000)){Stop-Process -Id $sensor.Id;throw 'Widget collector did not stop after its lease ended'}
    [IO.File]::WriteAllText(LOG,$sensor.StandardError.ReadToEnd())
    if($sensor.ExitCode -ne 0){throw ('Isolated collector failed: '+$sensor.ExitCode)}
    $rows=@(Get-ChildItem -LiteralPath $work -Filter 'windows-*.jsonl' | Get-Content | ForEach-Object {$_|ConvertFrom-Json})
    $samples=@($rows|Where-Object {$_.type -eq 'sample'})
    if($samples.Count -lt 3 -or -not ($samples|Where-Object {$_.cpuTemperatureValid -eq $true})){throw 'No independent CPU measurements'}
    if(-not ($samples|Where-Object {$null -ne $_.eppPercent -and $null -ne $_.systemDriveFreeBytes})){throw 'No EPP or system drive measurements'}
    if($samples|Where-Object {$null -ne $_.host -or $null -ne $_.hostSession}){throw 'Witness acquired an unexpected workload host'}
    if(Test-Path (Join-Path $work 'guard.txt')){throw 'Widget-only collection wrote a workload guard receipt'}
    @{installed=$true;collectorSha256=HASH;existingTaskWasStopped=$false;independentSamples=$samples.Count;independentCpuPeak=($samples.cpuC|Measure-Object -Maximum).Maximum;collectorExitedAfterWidget=$true;witnessDirectory=$probe;at=[DateTimeOffset]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath $result -Encoding UTF8
} catch {
    @{installed=$false;error=$_.Exception.Message;at=[DateTimeOffset]::UtcNow.ToString('o')}|ConvertTo-Json|Set-Content -LiteralPath $result -Encoding UTF8
    exit 1
}
'''
for key,value in {'POLICY_HASH':quote(hashlib.sha256((source.parent/'limits.json').read_bytes()).hexdigest()),'RESULT':quote(wp(result)),'SOURCE':quote(wp(collector)),'HASH':quote(hashlib.sha256(collector.read_bytes()).hexdigest()),'BACKUP':quote(wp(out/'installed-collector.before.ps1')),'PROBE':quote(wp(local/'BerryDiagnostics'/('widget-witness-'+build['identity'][:12]))),'LOG':quote(wp(log))}.items():
 body=body.replace(key,value)
script.write_text(body)
encoded=lambda s:base64.b64encode(s.encode('utf-16le')).decode()
command='Start-Process -FilePath powershell.exe -Verb RunAs -Wait -ArgumentList '+quote('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+wp(script)+'"')
reuse=previous and previous.get('collector',{}).get('collectorSha256')==hashlib.sha256(collector.read_bytes()).hexdigest() and previous.get('window',{}).get('policySha256')==hashlib.sha256((source.parent/'limits.json').read_bytes()).hexdigest()
if reuse:
 for installedSource,current in [(Path('/mnt/c/ProgramData/BerryWorkloads/telemetry.ps1'),collector),(Path('/mnt/c/ProgramData/BerryWorkloads/limits.json'),source.parent/'limits.json')]:
  assert hashlib.sha256(installedSource.read_bytes()).hexdigest()==hashlib.sha256(current.read_bytes()).hexdigest()
 witness=dict(previous['collector']);witness['reusedUnchangedCollectorQualification']=True
 result.write_text(json.dumps(witness))
else:
 subprocess.run([ps,'-NoProfile','-NonInteractive','-EncodedCommand',encoded(command)],check=True)
assert result.exists(),'Windows installation was not confirmed'
receipt=json.loads(result.read_text(encoding='utf-8-sig'));assert receipt.get('installed'),receipt
assert receipt['collectorSha256']==hashlib.sha256(collector.read_bytes()).hexdigest(),receipt
launch=r'''$ErrorActionPreference='Stop'
$exe=EXE
$shell=New-Object -ComObject WScript.Shell
$desktop=[Environment]::GetFolderPath('Desktop')
foreach($folder in @($desktop,[Environment]::GetFolderPath('Programs'))){
    $path=Join-Path $folder 'Berry Temperature.lnk'
    if ($folder -eq $desktop) {$desktopShortcut=$path}
    $shortcut=$shell.CreateShortcut($path)
    if ((Test-Path $path) -and $shortcut.TargetPath -ne $exe) {throw 'Existing shortcut belongs to another application'}
    $shortcut.TargetPath=$exe;$shortcut.WorkingDirectory=Split-Path $exe -Parent;$shortcut.Description='CPU/GPU temperature and the last 30 minutes';$shortcut.Save()
}
$p=Start-Process -FilePath $exe -ArgumentList CAPTUREARGS -PassThru
@{pid=$p.Id;exe=$exe;desktopShortcut=$desktopShortcut;at=[DateTimeOffset]::UtcNow.ToString('o')}|ConvertTo-Json -Compress
'''.replace('EXE',quote(wp(installed))).replace('CAPTUREARGS',quote('--capture "'+wp(out/'installed-live.png')+'"'))
r=subprocess.run([ps,'-NoProfile','-NonInteractive','-EncodedCommand',encoded(launch)],capture_output=True,text=True,check=True)
running=json.loads(r.stdout);print(json.dumps(running),flush=True)
for _ in range(20):
 p=out/'installed-live.png.json'
 if p.exists():break
 time.sleep(1)
assert p.exists(),'Installed widget did not produce a live window receipt'
window=json.loads(p.read_text());assert window['executable'].lower()==wp(installed).lower() and window['topMost'],window
assert window['cpuC'] is not None and window['source']=='live',window
assert window['policySha256']==hashlib.sha256((source.parent/'limits.json').read_bytes()).hexdigest(),window
installedHash=hashlib.sha256(installed.read_bytes()).hexdigest();assert installedHash==build['exeSha256']
verified={'build':build,'installedExecutable':str(installed),'installedSha256':installedHash,'running':running,'window':window,'collector':receipt,'windowsJob':windows_job,'desktopShortcut':running['desktopShortcut'],'autostartAdded':False,'berryUserRuntimeChanged':False}
(out/'verified.json').write_text(json.dumps(verified,indent=2,ensure_ascii=False)+'\n')
print(json.dumps({'installed':True,'running':True,'cpuC':window['cpuC'],'pid':window['pid'],'executable':str(installed)},ensure_ascii=False),flush=True)

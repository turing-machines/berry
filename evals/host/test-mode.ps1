param([Parameter(Mandatory=$true)][string]$Job,[Parameter(Mandatory=$true)][string]$Widget,
 [Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WorkloadModeProbe {
 [StructLayout(LayoutKind.Sequential)] struct Rate {public uint flags,rate;}
 [DllImport("kernel32",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr OpenJobObject(uint access,bool inherit,string name);
 [DllImport("kernel32",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int kind,out Rate rate,int size,IntPtr returned);
 [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);
 [DllImport("user32",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent,IntPtr after,string kind,string title);
 public static IntPtr Button(IntPtr parent,string title) {return FindWindowEx(parent,IntPtr.Zero,null,title);}
 [DllImport("user32")] public static extern IntPtr SendMessage(IntPtr window,uint message,IntPtr w,IntPtr l);
 delegate bool WindowVisitor(IntPtr window,IntPtr state);
 [DllImport("user32")] static extern bool EnumWindows(WindowVisitor visitor,IntPtr state);
 [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
 [DllImport("user32")] static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window,System.Text.StringBuilder text,int count);
 public static IntPtr Window(int process) {
  IntPtr found=IntPtr.Zero;
  EnumWindows(delegate(IntPtr window,IntPtr state){uint pid;GetWindowThreadProcessId(window,out pid);var title=new System.Text.StringBuilder(256);GetWindowText(window,title,256);if(pid==process && IsWindowVisible(window) && title.ToString().Contains("Berry")){found=window;return false;}return true;},IntPtr.Zero);
  return found;
 }
 public static uint[] Read(string name) {
  var job=OpenJobObject(4,false,name);if(job==IntPtr.Zero)throw new Exception("Missing workload budget");
  try {Rate rate;if(!QueryInformationJobObject(job,15,out rate,Marshal.SizeOf(typeof(Rate)),IntPtr.Zero))throw new Exception("Cannot read workload budget");return new[]{rate.flags,rate.rate};}
  finally {CloseHandle(job);}
 }
}
'@
$root=Join-Path $env:TEMP ('berry-mode-witness-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($root)|Out-Null
$utf8=New-Object Text.UTF8Encoding($false)
# The outer witness already owns the shared one-CPU Windows budget. Its nested
# fixture uses half that parent, avoiding a second division by machine cores.
$limits=Get-Content -Raw (Join-Path $env:ProgramData 'BerryWorkloads\limits.json')|ConvertFrom-Json
$limits.windows.maximumCpus=[Environment]::ProcessorCount/2
$fixturePolicy=Join-Path $root 'limits.json'
[IO.File]::WriteAllText($fixturePolicy,($limits|ConvertTo-Json -Depth 8),$utf8)
$jobProcess=$null;$widgetProcess=$null;$second=$null;$observations=@()
function Quote($value){return "'"+$value.Replace("'","''")+"'"}
function Receipt {
 [IO.File]::WriteAllText((Join-Path $root 'guard.txt'),([string][DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()+' 60 unknown witness'),$utf8)
}
function StartJob($name) {
 $started=Join-Path $root ($name+'.started');$release=Join-Path $root ($name+'.release')
 $body='[IO.File]::WriteAllText('+(Quote $started)+',[string]$PID);while(-not [IO.File]::Exists('+(Quote $release)+')){Start-Sleep -Milliseconds 100}'
 $command='"'+$PSHOME+'\powershell.exe" -NoProfile -NonInteractive -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($body))
 $argsText=@('25000',$root,$command,$root,'witness')|ForEach-Object {Quote $_}
 $entry='[Reflection.Assembly]::LoadFrom('+(Quote $Job)+')|Out-Null;[HostPolicy]::SourcePath='+(Quote $fixturePolicy)+';exit [EvaluationJob]::Main([string[]]@('+($argsText -join ',')+'))'
 $start=New-Object Diagnostics.ProcessStartInfo
 $start.FileName=Join-Path $PSHOME 'powershell.exe'
 $start.Arguments='-NoProfile -NonInteractive -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($entry))
 $start.UseShellExecute=$false;$start.CreateNoWindow=$true;$start.RedirectStandardInput=$true;$start.RedirectStandardError=$true
 return [Diagnostics.Process]::Start($start)
}
function WaitFor($condition,$message,$refresh=$false) {
 $clock=[Diagnostics.Stopwatch]::StartNew()
 while(-not (& $condition)) {if($refresh){Receipt};if($clock.ElapsedMilliseconds -gt 10000){throw $message};Start-Sleep -Milliseconds 20}
}
try {
 Receipt
 $jobProcess=StartJob 'original'
 WaitFor {Test-Path (Join-Path $root 'original.started')} 'Original job did not start' $true
 $originalPid=[int][IO.File]::ReadAllText((Join-Path $root 'original.started'))
 $sha=[Security.Cryptography.SHA256]::Create()
 $identity=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($root).TrimEnd('\').ToUpperInvariant()))).Replace('-','');$sha.Dispose()
 $budget='Local\BerryEvaluationCpuBudget-'+$identity
 if(([WorkloadModeProbe]::Read($budget))[0] -ne 5){throw 'Guarded job has no CPU cap'}
 $fixture=Join-Path $root 'fixture.jsonl'
 [IO.File]::WriteAllText($fixture,(@{unixMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();cpuC=60}|ConvertTo-Json -Compress),$utf8)
 $widgetProcess=Start-Process -FilePath $Widget -ArgumentList ('--state-dir "'+$root+'\state" --telemetry-dir "'+$root+'" --fixture "'+$fixture+'" --exit-after 22000') -PassThru
 WaitFor {[WorkloadModeProbe]::Window($widgetProcess.Id) -ne [IntPtr]::Zero} 'Widget did not show' $true
 foreach($mode in @('unrestricted','guarded','unrestricted')) {
  Receipt
  $label=if($mode -eq 'guarded'){'Guarded'}else{'Unrestricted'}
  WaitFor {[WorkloadModeProbe]::Button([WorkloadModeProbe]::Window($widgetProcess.Id),$label) -ne [IntPtr]::Zero} 'Policy button is missing' $true
  $button=[WorkloadModeProbe]::Button([WorkloadModeProbe]::Window($widgetProcess.Id),$label)
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $null=[WorkloadModeProbe]::SendMessage($button,0xf5,[IntPtr]::Zero,[IntPtr]::Zero)
  $rate=if($mode -eq 'guarded'){5000}else{10000}
  WaitFor {([WorkloadModeProbe]::Read($budget))[1] -eq $rate} 'Windows CPU rate did not adopt widget selection'
  if([IO.File]::ReadAllText((Join-Path $root 'mode')).Trim() -ne $mode){throw 'Widget did not publish selection'}
  $elapsed=$clock.ElapsedMilliseconds
  if($elapsed -gt 1500){throw ('Policy switch exceeded bounded live witness: '+$elapsed)}
  if(-not (Get-Process -Id $originalPid -ErrorAction SilentlyContinue)){throw 'Switch replaced the original child'}
  $observations+=@{mode=$mode;milliseconds=$elapsed;cpuRate=([WorkloadModeProbe]::Read($budget))[1];originalPid=$originalPid}
 }
 Remove-Item -LiteralPath (Join-Path $root 'guard.txt')
 $second=StartJob 'missing-sensor'
 WaitFor {Test-Path (Join-Path $root 'missing-sensor.started')} 'Unrestricted mode blocked a new job without sensors'
 Start-Sleep -Seconds 1
 if($jobProcess.HasExited -or $second.HasExited){throw 'Unrestricted mode cancelled accepted work'}
 foreach($name in @('original','missing-sensor')){[IO.File]::WriteAllText((Join-Path $root ($name+'.release')),'done')}
 foreach($process in @($jobProcess,$second)){
  if(-not $process.WaitForExit(5000) -or $process.ExitCode -ne 0){throw ('Workload failed: '+$process.StandardError.ReadToEnd())}
 }
 @{passed=$true;switches=$observations;missingSensorAdmission=$true;originalPid=$originalPid;fixture=$root;
   jobSha256=(Get-FileHash $Job).Hash.ToLowerInvariant();widgetSha256=(Get-FileHash $Widget).Hash.ToLowerInvariant()}|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $Output -Encoding UTF8
} catch {
 @{passed=$false;error=$_.Exception.ToString();switches=$observations;fixture=$root}|ConvertTo-Json -Depth 5|Set-Content -LiteralPath ($Output+'.failure.json') -Encoding UTF8
 throw
} finally {
 $index=0
 foreach($process in @($jobProcess,$second)){if($process){$process.StandardInput.Close();$null=$process.WaitForExit(5000);[IO.File]::WriteAllText(($Output+'.job-'+$index+'.log'),$process.StandardError.ReadToEnd());$process.Dispose();$index++}}
 if($widgetProcess){$window=[WorkloadModeProbe]::Window($widgetProcess.Id);if($window -ne [IntPtr]::Zero){$null=[WorkloadModeProbe]::SendMessage($window,0x10,[IntPtr]::Zero,[IntPtr]::Zero)};$null=$widgetProcess.WaitForExit(5000);$widgetProcess.Dispose()}
}

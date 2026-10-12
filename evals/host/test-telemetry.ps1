param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($Source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors|Out-String)}
foreach($name in @('Record','WriteDiagnostics')) {
 $function=$ast.FindAll({param($a) $a -is [Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq $name},$false)
 if($function.Count -ne 1){throw ('Missing bounded collector function: '+$name)}
 Invoke-Expression $function[0].Extent.Text
}
$Directory=Join-Path $env:TEMP ('berry-telemetry-test-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($Directory)|Out-Null
$utf8=New-Object Text.UTF8Encoding($false)
$queue=New-Object 'Collections.Concurrent.BlockingCollection[object]' 2
$diagnosticState=[hashtable]::Synchronized(@{dropped=0;error=$null})
$gate=New-Object Threading.ManualResetEvent($false)
$entered=New-Object Threading.ManualResetEvent($false)
$worker=[PowerShell]::Create(); $writing=$null; $count=0
function Assert($ok,$message){if(-not $ok){throw $message};$script:count++}
try {
 # Execute the collector's original heartbeat read. A host can publish between
 # the start of a sample and this read; it must not look like a future heartbeat.
 $heartbeat=$ast.FindAll({param($a)
  $a -is [Management.Automation.Language.TryStatementAst] -and
  $a.Body.Statements.Count -gt 0 -and
  $a.Body.Statements[0] -is [Management.Automation.Language.AssignmentStatementAst] -and
  $a.Body.Statements[0].Left.Extent.Text -eq '$candidate'
 },$true)
 Assert ($heartbeat.Count -eq 1) 'Missing original heartbeat reader'
 function ObserveHeartbeat($mode) {
  $now=[DateTimeOffset]::UtcNow;$hostState=$null
  $limits=@{lifecycle=@{heartbeatSeconds=6}}
  function Get-Content {
   Start-Sleep -Milliseconds 25
   if($mode -eq 'unreadable'){throw 'Unavailable heartbeat'}
   $stamp=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
   if($mode -eq 'stale'){$stamp-=7000}
   if($mode -eq 'future'){$stamp+=7000}
   @{unixMs=$stamp;stopped=($mode -eq 'stopped');session='live-host'}|ConvertTo-Json -Compress
  }
  Invoke-Expression $heartbeat[0].Extent.Text
  return $hostState
 }
 Assert ((ObserveHeartbeat 'fresh').session -eq 'live-host') 'Concurrent fresh heartbeat ended the collector'
 foreach($mode in @('stale','future','stopped','unreadable')) {
  Assert ($null -eq (ObserveHeartbeat $mode)) ('Invalid heartbeat was accepted: '+$mode)
 }
 $policyPath=Join-Path (Split-Path $Source) 'limits.json'
 # Block the real diagnostics function at its process census. Sensor publication
 # and the bounded handoff must remain live throughout this stall.
 # The extracted function body has a param block; wrap it in a named function.
 $code='param($queue,$state,$directory,$session,$policyPath,$gate,$entered)'+"`n"+
  'function Get-CimInstance { $null=$entered.Set();$null=$gate.WaitOne();return @{PercentProcessorTime=0} }'+"`n"+
  'function RunDiagnostics {'+${function:WriteDiagnostics}.ToString()+'}'+"`n"+
  'RunDiagnostics $queue $state $directory $session $policyPath'
 $null=$worker.AddScript($code).AddArgument($queue).AddArgument($diagnosticState).AddArgument($Directory).AddArgument('test').AddArgument($policyPath).AddArgument($gate).AddArgument($entered)
 $writing=$worker.BeginInvoke()
 $clock=[Diagnostics.Stopwatch]::StartNew()
 Record @{type='sample';unixMs=10000;cpuC=94.5;cpuTemperatureValid=$true;gpuLenovoC=71;hostSession='original-session';errors=@()}
 Assert ($entered.WaitOne(10000)) 'Diagnostic worker did not start'
 foreach($case in @(
  @{stamp=12000;cpu=95;valid=$true;gpu=$null;expected='12000 95 0 original-session'},
  @{stamp=14000;cpu=$null;valid=$false;gpu=70;expected='14000 0 70 original-session'},
  @{stamp=16000;cpu=97.5;valid=$true;gpu=72;expected='16000 97.5 72 original-session'})) {
  Record @{type='sample';unixMs=$case.stamp;cpuC=$case.cpu;cpuTemperatureValid=$case.valid;gpuLenovoC=$case.gpu;hostSession='original-session';errors=@()}
  Assert ((Get-Content -Raw (Join-Path $Directory 'guard.txt')) -eq $case.expected) 'Fresh original receipt blocked or altered'
  Assert ((Get-Content -Raw (Join-Path $Directory 'latest.json')|ConvertFrom-Json).unixMs -eq $case.stamp) 'Latest sensor observation blocked'
 }
 Assert ($queue.Count -eq 2) 'Diagnostic queue is not bounded'
 Assert ($diagnosticState.dropped -eq 1) 'Diagnostic loss was not accounted'
 Assert (-not $writing.IsCompleted) 'Blocking fixture failed to block diagnostics'
 Record @{type='sample';unixMs=18000;cpuC=90;cpuTemperatureValid=$true;gpuLenovoC=68;hostSession=$null;errors=@()}
 Assert ((Get-Content -Raw (Join-Path $Directory 'guard.txt')) -eq '16000 97.5 72 original-session') 'Widget-only observation invented host authority'
 $null=$gate.Set();$queue.CompleteAdding()
 Assert ($writing.AsyncWaitHandle.WaitOne(15000)) 'Diagnostic worker failed to drain'
 $worker.EndInvoke($writing)
 Assert ($worker.Streams.Error.Count -eq 0) ($worker.Streams.Error|Out-String)
 Assert ($null -eq $diagnosticState.error) ('Journal failed: '+$diagnosticState.error)
 $rows=@(Get-ChildItem $Directory -Filter 'windows-*.jsonl'|Get-Content|ForEach-Object {$_|ConvertFrom-Json})
 Assert ($rows.Count -ge 2 -and $rows[-1].unixMs -eq 18000) 'Original sensor measurements did not reach durable journal'
 Assert ($rows[0].unixMs -eq 10000) 'Diagnostic delay replaced the original timestamp'
 @{passed=$count;sourceSha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $Source).Hash.ToLowerInvariant();blockedDiagnostics=$true;dropped=$diagnosticState.dropped}|ConvertTo-Json|Set-Content -Encoding UTF8 -LiteralPath $Output
}finally {
 $null=$gate.Set()
 if(-not $queue.IsAddingCompleted){$queue.CompleteAdding()}
 if($writing -and -not $writing.IsCompleted){$null=$writing.AsyncWaitHandle.WaitOne(15000)}
 $worker.Dispose();$queue.Dispose();$gate.Dispose();$entered.Dispose()
 Remove-Item -LiteralPath $Directory -Recurse -Force
}

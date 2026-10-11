param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
$tokens=$null;$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($Source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors | Out-String)}
$record=$ast.FindAll({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $a.Name -eq 'Record'},$false)
if($record.Count -ne 1){throw 'Expected the existing collector Record owner'}
Invoke-Expression $record[0].Extent.Text
Add-Type -TypeDefinition @'
using System;
using System.IO;
public sealed class JournalWitness {
 public string Directory, Guard, Latest;
 public int Writes;
 public long Length {get {return 0;}}
 public bool Fail;
 public void Write(byte[] bytes,int offset,int count) {Writes++;}
 public void Flush(bool durable) {
  if(File.ReadAllText(Path.Combine(Directory,"guard.txt"))!=Guard) throw new Exception("Fresh guard observation is blocked behind journal IO");
  if(File.ReadAllText(Path.Combine(Directory,"latest.json"))!=Latest) throw new Exception("Fresh sensor observation is blocked behind journal IO");
  if(Fail) throw new IOException("Synthetic journal flush failure");
 }
}
'@
$Directory=Join-Path $env:TEMP ('berry-telemetry-publication-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($Directory) | Out-Null
$utf8=New-Object Text.UTF8Encoding($false)
$limits=@{journal=@{fileBytes=8388608}}
$script:stream=New-Object JournalWitness
$script:stream.Directory=$Directory
$count=0
function Assert($ok,$name){if(-not $ok){throw $name};$script:count++}
try {
 [IO.File]::WriteAllText((Join-Path $Directory 'guard.txt'),'old sample')
 [IO.File]::WriteAllText((Join-Path $Directory 'latest.json'),'old sample')
 foreach($case in @(
  @{stamp=10000;cpu=94;valid=$true;gpu=71;expected='10000 94 71 original-session'},
  @{stamp=12000;cpu=95;valid=$true;gpu=$null;expected='12000 95 0 original-session'},
  @{stamp=14000;cpu=$null;valid=$false;gpu=70;expected='14000 0 70 original-session'})) {
  $row=@{type='sample';unixMs=$case.stamp;cpuC=$case.cpu;cpuTemperatureValid=$case.valid;gpuLenovoC=$case.gpu;hostSession='original-session'}
  $stream.Guard=$case.expected;$stream.Latest=$row|ConvertTo-Json -Depth 12 -Compress
  Record $row
  Assert ((Get-Content -Raw (Join-Path $Directory 'guard.txt')) -eq $case.expected) 'Original timestamp or unknown sensor representation changed'
 }
 $before=$stream.Writes
 $row=@{type='sample';unixMs=16000;cpuC=90;cpuTemperatureValid=$true;gpuLenovoC=68;hostSession=$null}
 $stream.Latest=$row|ConvertTo-Json -Depth 12 -Compress
 Record $row
 Assert ($stream.Writes -eq $before+1) 'Widget-only observation must still reach the diagnostic journal'
 Record @{type='stop';reason='test'}
 Assert ($stream.Writes -eq $before+2) 'Non-sample records must remain journaled'
 $row=@{type='sample';unixMs=18000;cpuC=97;cpuTemperatureValid=$true;gpuLenovoC=72;hostSession='original-session'}
 $stream.Guard='18000 97 72 original-session';$stream.Latest=$row|ConvertTo-Json -Depth 12 -Compress;$stream.Fail=$true
 $failure=$null
 try{Record $row}catch{$failure=$_.Exception.Message}
 Assert ($failure -like '*Synthetic journal flush failure*') 'Journal failure was hidden or publication did not precede it'
 Assert ((Get-Content -Raw (Join-Path $Directory 'guard.txt')) -eq $stream.Guard) 'Fresh receipt was lost on journal failure'
 @{passed=$count;sourceSha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $Source).Hash.ToLowerInvariant()}|ConvertTo-Json|Set-Content -Encoding UTF8 -LiteralPath $Output
}finally {Remove-Item -LiteralPath $Directory -Recurse -Force}

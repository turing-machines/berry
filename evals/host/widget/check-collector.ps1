param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
$limits=Get-Content -Raw -LiteralPath (Join-Path (Split-Path $Source -Parent) 'limits.json') | ConvertFrom-Json
$tokens=$null;$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($Source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors | Out-String)}
foreach($fn in $ast.FindAll({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst]},$true)) {
    if($fn.Name -in @('ReadSnapshot','FreshWidget','Retain')) {Invoke-Expression $fn.Extent.Text}
}
$root=Join-Path $env:TEMP ('berry-widget-collector-check-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($root) | Out-Null
$Directory=$root;$widgetHeartbeat=Join-Path $root 'heartbeat.json';$count=0
function Assert($value,$name){if(-not $value){throw $name};$script:count++}
try {
    Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class SnapshotWriter {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern SafeFileHandle CreateFile(string path, uint access, uint sharing, System.IntPtr security, uint creation, uint flags, System.IntPtr template);
}
'@
    $snapshot=Join-Path $root 'host.json'
    [IO.File]::WriteAllText($snapshot,'{"session":"original"}')
    # A publisher's DELETE access requires every concurrent reader to share
    # deletion. This deterministically catches Get-Content's incompatible handle.
    $publisher=[SnapshotWriter]::CreateFile($snapshot,0x10000,7,[IntPtr]::Zero,3,0,[IntPtr]::Zero)
    try {
        Assert (-not $publisher.IsInvalid) 'Publisher could not open the status snapshot'
        Assert ((ReadSnapshot $snapshot).session -eq 'original') 'Snapshot reader conflicts with atomic publication'
        [IO.File]::WriteAllText($snapshot+'.new','{"session":"next"}')
        [IO.File]::Replace($snapshot+'.new',$snapshot,$snapshot+'.previous')
        Assert ((ReadSnapshot $snapshot).session -eq 'next') 'Snapshot reader retained the replaced name'
    } finally {$publisher.Dispose()}
    $now=[DateTimeOffset]::UtcNow
    $start=([DateTimeOffset](Get-Process -Id $PID).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
    [IO.File]::WriteAllText($widgetHeartbeat,(@{unixMs=$now.ToUnixTimeMilliseconds();pid=$PID;startedUnixMs=$start}|ConvertTo-Json -Compress))
    Assert (FreshWidget $now) 'Live widget lease refused'
    Assert (-not (FreshWidget ($now.AddSeconds(16)))) 'Stale lease accepted'
    Assert (-not (FreshWidget ($now.AddSeconds(-1)))) 'Future lease accepted'
    [IO.File]::WriteAllText($widgetHeartbeat,(@{unixMs=$now.ToUnixTimeMilliseconds();pid=$PID;startedUnixMs=1}|ConvertTo-Json -Compress))
    Assert (-not (FreshWidget $now)) 'Reused PID accepted'
    foreach($name in @('windows-old.jsonl','events-active.jsonl','unrelated.txt')) {
        $path=Join-Path $root $name;[IO.File]::WriteAllText($path,'keep');[IO.File]::SetLastWriteTimeUtc($path,[DateTime]::UtcNow.AddDays(-8))
    }
    $stream=[IO.File]::Open((Join-Path $root 'windows-current.jsonl'),'CreateNew','Write','Read')
    $nextRetention=[DateTime]::MinValue
    Retain @{session='active'}
    Assert (-not (Test-Path (Join-Path $root 'windows-old.jsonl'))) 'Old sensor log retained'
    Assert ((Test-Path (Join-Path $root 'events-active.jsonl')) -and (Test-Path (Join-Path $root 'windows-current.jsonl')) -and (Test-Path (Join-Path $root 'unrelated.txt'))) 'Active or unrelated file deleted'
    $nextRetention=[DateTime]::MinValue
    $large=[IO.File]::Open((Join-Path $root 'windows-large.jsonl'),'CreateNew','Write','Read');$large.SetLength(58MB);$large.Dispose()
    Retain @{session='active'}
    Assert (-not (Test-Path (Join-Path $root 'windows-large.jsonl'))) 'Byte retention failed'
    $collector=Join-Path $root 'collector'
    & $Source -Directory $collector
    $events=@(Get-ChildItem -LiteralPath $collector -Filter 'windows-*.jsonl' | Get-Content | ForEach-Object {$_ | ConvertFrom-Json})
    Assert (($events.type -contains 'start') -and ($events.type -contains 'stop')) 'Collector diagnostic worker did not start and drain'
    @{passed=$count;sourceSha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $Source).Hash.ToLowerInvariant()} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath $Output
} finally {if($stream){$stream.Dispose()};Remove-Item -LiteralPath $root -Recurse -Force}

param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
$limits=Get-Content -Raw -LiteralPath (Join-Path (Split-Path $Source -Parent) 'limits.json') | ConvertFrom-Json
$tokens=$null;$errors=$null
$ast=[System.Management.Automation.Language.Parser]::ParseFile($Source,[ref]$tokens,[ref]$errors)
if($errors.Count){throw ($errors | Out-String)}
foreach($fn in $ast.FindAll({param($a) $a -is [System.Management.Automation.Language.FunctionDefinitionAst]},$true)) {
    if($fn.Name -in @('FreshWidget','Retain')) {Invoke-Expression $fn.Extent.Text}
}
$root=Join-Path $env:TEMP ('berry-widget-collector-check-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($root) | Out-Null
$Directory=$root;$widgetHeartbeat=Join-Path $root 'heartbeat.json';$count=0
function Assert($value,$name){if(-not $value){throw $name};$script:count++}
try {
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
    @{passed=$count;sourceSha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $Source).Hash.ToLowerInvariant()} | ConvertTo-Json | Set-Content -Encoding UTF8 -LiteralPath $Output
} finally {if($stream){$stream.Dispose()};Remove-Item -LiteralPath $root -Recurse -Force}

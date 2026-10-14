param(
  [string]$Node, [string]$Prepare, [string]$Source, [string]$Dependencies,
  [string]$Policy,
  [switch]$Apply, [switch]$Library
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)

function Clear-DesktopCache($Root, $Limits, [bool]$Delete, $Now=[DateTime]::UtcNow) {
  $result=@{deleted=@();eligible=@();errors=@();skipped=$null}
  $clock=[Diagnostics.Stopwatch]::StartNew()
  # Each experiment pins its exact distribution, including between launches.
  # Older or unreadable leases remain a conservative whole-cache fence.
  $protected=@{}
  foreach($lease in @(Get-ChildItem -LiteralPath $Root -Filter 'berry-eval-lease-*.json' -ErrorAction SilentlyContinue)) {
    try {$resource=(Get-Content -Raw -LiteralPath $lease.FullName|ConvertFrom-Json).resource} catch {$resource=$null}
    if($resource -match '^desktop-cache-use:([a-f0-9]{64}):[a-f0-9-]+$') {$protected[$Matches[1]]=$true}
    else {$result.skipped='evaluation-lease';return $result}
  }
  $builds=Join-Path $Root 'desktop'
  $processes=@(Get-CimInstance Win32_Process -ErrorAction Stop)
  foreach($process in $processes) {
    if($process.ProcessId -eq $PID){continue}
    foreach($value in @($process.ExecutablePath,$process.CommandLine)) {
      if(-not $value -or $value.IndexOf($builds,[StringComparison]::OrdinalIgnoreCase) -lt 0){continue}
      $identities=[regex]::Matches($value,([regex]::Escape($builds)+'[\\/]([a-f0-9]{64})(?=[\\/"\s]|$)'),[Text.RegularExpressions.RegexOptions]::IgnoreCase)
      if(-not $identities.Count){$result.skipped='running-desktop-cache';return $result}
      foreach($identity in $identities){$protected[$identity.Groups[1].Value.ToLowerInvariant()]=$true}
    }
  }
  $entries=@(Get-ChildItem -LiteralPath $builds -Directory -ErrorAction SilentlyContinue |
    Where-Object {$_.Name -match '^[a-f0-9]{64}$' -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)} |
    Sort-Object LastWriteTimeUtc -Descending)
  for($i=0;$i -lt $entries.Count;$i++) {
    if($Delete -and ($result.eligible.Count -ge $Limits.windowsCacheBatch -or $clock.Elapsed.TotalSeconds -ge $Limits.windowsCacheSeconds)){break}
    $entry=$entries[$i]
    if($protected.ContainsKey($entry.Name)){continue}
    $age=($Now-$entry.LastWriteTimeUtc).TotalHours
    if($age -lt $Limits.windowsCacheMinimumHours){continue}
    if($i -lt $Limits.windowsCacheKeep -and $age -lt $Limits.windowsCacheDays*24){continue}
    $manifest=Join-Path $entry.FullName '.berry-desktop-files.json'
    if(-not (Test-Path -LiteralPath $manifest -PathType Leaf)){continue}
    $sha=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant()
    if($sha -ne $entry.Name){continue}
    # Refuse caches containing directory links; never traverse into user data.
    $linked=$false
    $pending=New-Object 'Collections.Generic.Stack[string]'
    $pending.Push('\\?\'+$entry.FullName)
    while($pending.Count -and -not $linked) {
      foreach($path in [IO.Directory]::EnumerateDirectories($pending.Pop())) {
        if([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint){$linked=$true;break}
        $pending.Push($path)
      }
    }
    if($linked){continue}
    $result.eligible+= $entry.Name
    if($Delete) {
      # Remove from the lookup namespace atomically. A failed deletion can be
      # retried as trash; it must never look like a complete prepared artifact.
      $trash=Join-Path $Root 'desktop-trash'
      [IO.Directory]::CreateDirectory($trash)|Out-Null
      $retired=Join-Path $trash ($entry.Name+'.'+[Guid]::NewGuid().ToString('N'))
      try {
        [IO.Directory]::Move($entry.FullName,$retired)
        [IO.Directory]::Delete(('\\?\'+$retired),$true)
        $result.deleted+= $entry.Name
      } catch {$result.errors+=@{identity=$entry.Name;message=$_.Exception.Message}}
    }
  }
  if($Delete) {
    foreach($entry in @(Get-ChildItem -LiteralPath (Join-Path $Root 'desktop-trash') -Directory -ErrorAction SilentlyContinue |
      Where-Object {$_.Name -match '^[a-f0-9]{64}\.[a-f0-9]{32}$' -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint)})) {
      if($clock.Elapsed.TotalSeconds -ge $Limits.windowsCacheSeconds){break}
      try {[IO.Directory]::Delete(('\\?\'+$entry.FullName),$true)}
      catch {$result.errors+=@{identity=$entry.Name;message=$_.Exception.Message}}
    }
  }
  return $result
}

function Write-DesktopCacheReceipt($Root, $Cleaned) {
  $receipt=Join-Path $Root 'desktop-cache-cleanup.json'
  $Cleaned.at=[DateTimeOffset]::UtcNow.ToString('o')
  [IO.File]::WriteAllText(($receipt+'.new'),($Cleaned|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
  # Windows PowerShell converts $null to an empty string for this .NET string
  # parameter. Use one bounded predecessor file, as the sensor publisher does.
  if(Test-Path -LiteralPath $receipt){[IO.File]::Replace(($receipt+'.new'),$receipt,($receipt+'.previous'))}else{[IO.File]::Move(($receipt+'.new'),$receipt)}
}

if($Library){return}
if(-not $Policy) {
  $Policy="$env:ProgramData\BerryWorkloads\limits.json"
  if(-not (Test-Path -LiteralPath $Policy)){$Policy=Join-Path $PSScriptRoot 'limits.json'}
}
$limits=Get-Content -Raw -LiteralPath $Policy | ConvertFrom-Json
if(-not $limits.storage){throw 'Missing shared storage policy'}
$root=Join-Path $env:TEMP 'berry-evaluations'
[IO.Directory]::CreateDirectory($root)|Out-Null
# A kernel-owned file lock is released on process death. Preparation and cleanup
# share this fence; no stale lock guessing or process termination is needed.
$lock=$null
$deadline=[DateTime]::UtcNow.AddSeconds($limits.lifecycle.queueSeconds)
do {
  try {$lock=[IO.File]::Open((Join-Path $root '.desktop-cache.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
  catch [IO.IOException] {
    if(($_.Exception.HResult -band 65535) -notin @(32,33)){throw}
    if(-not $Prepare){@{skipped='cache-preparation'}|ConvertTo-Json -Compress;exit 0}
    if([DateTime]::UtcNow -ge $deadline){throw}
    Start-Sleep -Milliseconds $limits.storage.lockPollMilliseconds
  }
} while(-not $lock)
try {
  try {
    $cleaned=Clear-DesktopCache $root $limits.storage ([bool]($Apply -or $Prepare))
    if(($Apply -or $Prepare) -and ($cleaned.deleted.Count -or $cleaned.errors.Count)) {
      Write-DesktopCacheReceipt $root $cleaned
    }
  }
  catch {
    if(-not $Prepare){throw}
    [Console]::Error.WriteLine('Cache maintenance skipped: '+$_.Exception.Message)
  }
  if($Prepare) {
    & $Node $Prepare $Source $Dependencies
    if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
  } else {$cleaned|ConvertTo-Json -Depth 5 -Compress}
} finally {$lock.Dispose()}

param([string]$Evidence)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
. (Join-Path $PSScriptRoot 'windows-cache.ps1') -Library
$limits=(Get-Content -Raw (Join-Path $PSScriptRoot 'limits.json')|ConvertFrom-Json).storage
$limits.windowsCacheKeep=2
$limits.windowsCacheBatch=2
$root=Join-Path $env:TEMP ('berry-cache-check-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory((Join-Path $root 'desktop'))|Out-Null
$now=[DateTime]::UtcNow
$script:observed=@()
function Get-CimInstance { return $script:observed }
function Assert($condition,$description) {if(-not $condition){throw $description};$script:checks+= $description}
function Cache($label,$hours) {
  $bytes=[Text.Encoding]::UTF8.GetBytes('{"fixture":"'+$label+'"}')
  $id=[BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
  $path=Join-Path (Join-Path $root 'desktop') $id
  [IO.Directory]::CreateDirectory($path)|Out-Null
  [IO.File]::WriteAllBytes((Join-Path $path '.berry-desktop-files.json'),$bytes)
  [IO.File]::WriteAllText((Join-Path $path 'Berry.exe'),'inert fixture')
  [IO.Directory]::SetLastWriteTimeUtc($path,$now.AddHours(-$hours))
  return $path
}
$script:checks=@()
try {
  $old=Cache 'expired' 100
  $older=Cache 'extra' 30
  $recent=Cache 'selected' 1
  $retained=Cache 'retained' 12
  $wrong=Cache 'wrong-manifest' 110
  [IO.File]::AppendAllText((Join-Path $wrong '.berry-desktop-files.json'),'changed')
  [IO.Directory]::SetLastWriteTimeUtc($wrong,$now.AddHours(-110))
  $long=Join-Path $old ('a'*120)
  $long=Join-Path $long ('b'*120)
  [IO.Directory]::CreateDirectory(('\\?\'+$long))|Out-Null
  [IO.File]::WriteAllText(('\\?\'+(Join-Path $long 'fixture.txt')),'long path')
  [IO.Directory]::SetLastWriteTimeUtc($old,$now.AddHours(-100))
  $linked=Cache 'linked' 120
  $external=Join-Path $root 'external-data'
  [IO.Directory]::CreateDirectory($external)|Out-Null
  [IO.File]::WriteAllText((Join-Path $external 'keep.txt'),'preserve')
  New-Item -ItemType Junction -Path (Join-Path $linked 'junction') -Target $external|Out-Null
  [IO.Directory]::SetLastWriteTimeUtc($linked,$now.AddHours(-120))
  $preview=Clear-DesktopCache $root $limits $false $now
  Assert ($preview.eligible.Count -eq 2 -and (Test-Path $old)) 'preview preserves bytes'
  $lease=Join-Path $root 'berry-eval-lease-fixture.json'
  [IO.File]::WriteAllText($lease,'{}')
  $leased=Clear-DesktopCache $root $limits $true $now
  Assert ($leased.skipped -eq 'evaluation-lease' -and (Test-Path $old)) 'lease protects cached predecessors between launches'
  [IO.File]::Delete($lease)
  $script:observed=@([pscustomobject]@{ProcessId=999999;ExecutablePath=(Join-Path $old 'Berry.exe');CommandLine=$null})
  $busy=Clear-DesktopCache $root $limits $true $now
  Assert ((Test-Path $old) -and -not (Test-Path $older)) 'running process protects its artifact without blocking unrelated eviction'
  $script:observed=@()
  $cleaned=Clear-DesktopCache $root $limits $true $now
  Assert ($cleaned.deleted.Count -eq 1 -and -not (Test-Path $old)) 'old cache including long paths is removed after its process exits'
  Assert ((Test-Path $recent) -and (Test-Path $retained)) 'recent selection and newest generations survive'
  Assert (Test-Path $wrong) 'identity mismatch is preserved'
  Assert ((Test-Path $linked) -and (Test-Path (Join-Path $external 'keep.txt'))) 'directory link cannot delete outside data'
  $batch=@(Cache 'batch-a' 101;Cache 'batch-b' 102;Cache 'batch-c' 103)
  $bounded=Clear-DesktopCache $root $limits $true $now
  Assert ($bounded.deleted.Count -eq $limits.windowsCacheBatch -and @($batch|Where-Object {Test-Path $_}).Count -eq 1) 'per-pass budget leaves excess candidates for a later pass'
  $pinned=Cache 'pinned' 110
  $peer=Cache 'unrelated' 111
  [IO.File]::WriteAllText($lease,('{"resource":"desktop-cache-use:'+[IO.Path]::GetFileName($pinned)+':12345678-abcd-1234-abcd-123456789012"}'))
  $scoped=Clear-DesktopCache $root $limits $true $now
  Assert ((Test-Path $pinned) -and -not (Test-Path $peer)) 'exact artifact lease permits unrelated cleanup between trial launches'
  [IO.File]::Delete($lease)
  # Kernel file lock survives attempted concurrent acquisition and releases
  # without deleting the lock file, so process death cannot leave a stale lease.
  $path=Join-Path $root '.desktop-cache.lock'
  $one=[IO.File]::Open($path,'OpenOrCreate','ReadWrite','None')
  $blocked=$false
  try {$two=[IO.File]::Open($path,'OpenOrCreate','ReadWrite','None');$two.Dispose()} catch [IO.IOException] {$blocked=$true}
  $one.Dispose()
  Assert $blocked 'concurrent cache mutation is fenced'
  $two=[IO.File]::Open($path,'OpenOrCreate','ReadWrite','None');$two.Dispose()
  Assert $true 'kernel fence is reusable after owner release'
  $receipt=Join-Path $root 'desktop-cache-cleanup.json'
  Write-DesktopCacheReceipt $root @{deleted=@('first');errors=@()}
  $first=[IO.File]::ReadAllBytes($receipt)
  Write-DesktopCacheReceipt $root @{deleted=@('second');errors=@()}
  Assert ((Get-Content -Raw -LiteralPath $receipt|ConvertFrom-Json).deleted[0] -eq 'second') 'repeated maintenance replaces the original receipt'
  Assert ([Convert]::ToBase64String([IO.File]::ReadAllBytes($receipt+'.previous')) -eq [Convert]::ToBase64String($first)) 'original receipt bytes survive atomic replacement'
  Write-DesktopCacheReceipt $root @{deleted=@('third');errors=@()}
  Assert ((Get-Content -Raw -LiteralPath ($receipt+'.previous')|ConvertFrom-Json).deleted[0] -eq 'second' -and -not (Test-Path ($receipt+'.new'))) 'receipt retention is bounded to one predecessor'
  $result=@{passed=$checks.Count;checks=$checks}
  if($Evidence){$result|ConvertTo-Json -Depth 5|Set-Content -LiteralPath $Evidence -Encoding UTF8}
  $result|ConvertTo-Json -Depth 5
} finally {
  # .NET Framework's recursive deletion refuses junctions; remove this fixture
  # link itself first, without recursing into its target.
  if($linked -and [IO.Directory]::Exists((Join-Path $linked 'junction'))) {
    [IO.Directory]::Delete((Join-Path $linked 'junction'),$false)
  }
  if(Test-Path $root){[IO.Directory]::Delete(('\\?\'+$root),$true)}
}

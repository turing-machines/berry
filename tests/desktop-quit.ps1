$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:TEMP ('berry-stop-test-' + [Guid]::NewGuid().ToString('N'))
$target = Join-Path $directory 'Berry'
$neighbor = Join-Path $directory 'Berry-neighbor'
$updater = Join-Path $PSScriptRoot '..\scripts\desktop-quit.ps1'
$children = @()
try {
    New-Item -ItemType Directory -Path $target, $neighbor, (Join-Path $target 'runtime') | Out-Null
    foreach ($path in @((Join-Path $target 'Berry.exe'), (Join-Path $target 'runtime\node.exe'), (Join-Path $neighbor 'Berry.exe'))) {
        Copy-Item "$env:SystemRoot\System32\ping.exe" $path
        $children += Start-Process $path -ArgumentList '-t', '127.0.0.1' -WindowStyle Hidden -PassThru
    }
    Start-Sleep -Milliseconds 300
    if (@($children | Where-Object HasExited).Count) { throw 'Fixture failed to start' }
    $receipt = & $updater -Installation $target | ConvertFrom-Json
    if ($receipt.remaining -ne 0 -or !$receipt.forced -or $receipt.stopped.Count -ne 2) { throw 'Expected both active target processes to stop' }
    foreach ($child in $children[0..1]) { if (!$child.WaitForExit(1000)) { throw 'Target process survived' } }
    if ($children[2].HasExited) { throw 'Neighbor application was stopped' }
    Remove-Item (Join-Path $target 'Berry.exe'), (Join-Path $target 'runtime\node.exe')
    $again = & $updater -Installation $target | ConvertFrom-Json
    if ($again.forced -or $again.stopped.Count) { throw 'Already closed application must be accepted' }
    $refused = $false
    try { & $updater -Installation ([IO.Path]::GetPathRoot($directory)) | Out-Null } catch { $refused = $true }
    if (!$refused -or $children[2].HasExited) { throw 'Drive-root scope was not refused before stopping processes' }
    [PSCustomObject]@{status = 'pass'; activeTargetProcessesStopped = 2; neighborPreserved = $true;
        replaceUnlockedFiles = $true; repeatedStop = 'pass'; driveRootRefused = $true} | ConvertTo-Json -Compress
} finally {
    foreach ($child in $children) { if (!$child.HasExited) { $child.Kill(); $child.WaitForExit() }; $child.Dispose() }
    Remove-Item $directory -Recurse -Force
}

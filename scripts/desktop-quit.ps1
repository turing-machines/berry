param([string]$DiagnosticDirectory, [string]$Installation = 'C:\Berry')
# User authorization (2026-10-12) permits interruption of running Berry work.
# The caller must verify the candidate before stopping the target installation.
$ErrorActionPreference = 'Stop'
$directory = [IO.Path]::GetFullPath($Installation).TrimEnd('\')
if ($directory -eq [IO.Path]::GetPathRoot($directory).TrimEnd('\')) { throw 'An installation must not be a drive root' }
$prefix = $directory + '\'
function InInstallation($path) { $path -and $path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) }
$parentId = (Get-CimInstance Win32_Process -Filter "ProcessId = $PID").ParentProcessId
$parent = Get-Process -Id $parentId -ErrorAction Stop
if (InInstallation $parent.Path) { throw 'Run the updater from outside the target installation' }
$stopped = @()
function StopExact($process) {
    # Retain the process handle so an exited process cannot become a reused PID.
    try {
        $null = $process.Handle
        if ($process.HasExited) { return }
        $script:stopped += $process.Id
        $process.Kill()
        if (!$process.WaitForExit(5000)) { throw "Berry process $($process.Id) did not exit" }
    } catch {
        if (!$process.HasExited) { throw }
    } finally { $process.Dispose() }
}
# Replacement stops Berry the way every quit does: the running shell's Quit
# stops its runtime, which stops each service and retains its termination
# receipt, so the next start restores what was running. Terminating the shell
# is not a quit. libuv puts the runtime the shell forks into the shell's
# kill-on-close job, so Windows ends that runtime with the shell before it
# records anything; the process owners it leaves were then forced here, and
# every service came back unknown. Forcing is only the fallback once the
# application's own bounds (its runtime stop forces after 10 s) have passed.
$requested = [bool]@(Get-Process | Where-Object { $_.Path -and $_.Path.Equals((Join-Path $directory 'Berry.exe'), [StringComparison]::OrdinalIgnoreCase) }).Count
if ($requested) {
    $null = & (Join-Path $PSScriptRoot 'desktop-launch.ps1') -Installation $directory -Arguments '--berry-quit'
    $grace = [DateTime]::UtcNow.AddSeconds(30)
    do {
        $remaining = @(Get-Process | Where-Object { InInstallation $_.Path })
        if (!$remaining.Count) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $grace)
}
$deadline = [DateTime]::UtcNow.AddSeconds(20)
do {
    $processes = @(Get-Process | Where-Object { InInstallation $_.Path })
    if (!$processes.Count) { break }
    foreach ($process in $processes) { StopExact $process }
    if ([DateTime]::UtcNow -ge $deadline) { throw 'Berry kept restarting during replacement' }
    Start-Sleep -Milliseconds 100
} while ($true)
[PSCustomObject]@{at = [DateTime]::UtcNow.ToString('o'); installation = $directory;
    action = 'Stop Berry for replacement'; quit = $requested; forced = [bool]$stopped.Count; stopped = @($stopped); remaining = 0} | ConvertTo-Json -Compress

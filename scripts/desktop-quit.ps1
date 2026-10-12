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
$deadline = [DateTime]::UtcNow.AddSeconds(20)
do {
    $processes = @(Get-Process | Where-Object { InInstallation $_.Path })
    if (!$processes.Count) { break }
    foreach ($process in $processes) {
        # Retain the process handle so an exited process cannot become a reused PID.
        try {
            $null = $process.Handle
            if ($process.HasExited) { continue }
            $stopped += $process.Id
            $process.Kill()
            if (!$process.WaitForExit(5000)) { throw "Berry process $($process.Id) did not exit" }
        } catch {
            if (!$process.HasExited) { throw }
        } finally { $process.Dispose() }
    }
    if ([DateTime]::UtcNow -ge $deadline) { throw 'Berry kept restarting during replacement' }
    Start-Sleep -Milliseconds 100
} while ($true)
[PSCustomObject]@{at = [DateTime]::UtcNow.ToString('o'); installation = $directory;
    action = 'Stop Berry for replacement'; forced = [bool]$stopped.Count; stopped = @($stopped); remaining = 0} | ConvertTo-Json -Compress

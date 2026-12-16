param(
    [Parameter(Mandatory=$true)][string]$Directory,
    [Parameter(Mandatory=$true)][string]$UserId,
    [switch]$Check
)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:ProgramData 'BerryWorkloads'
$limits = Get-Content -Raw -LiteralPath (Join-Path $folder 'limits.json') | ConvertFrom-Json
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $folder + '\telemetry.ps1" -Directory "' + $Directory + '"')
# Interactive tasks create a console before PowerShell can hide it. S4U runs
# this local-only collector on a noninteractive desktop without storing a password.
$principal = New-ScheduledTaskPrincipal -UserId $UserId -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Seconds $limits.windows.collectorLifetimeSeconds) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
if ($Check) {
    $task = Get-ScheduledTask -TaskName BerryWorkloadTelemetry -ErrorAction SilentlyContinue
    return ($null -ne $task -and $task.Actions.Count -eq 1 -and
        $task.Actions[0].Execute -eq $action.Execute -and $task.Actions[0].Arguments -eq $action.Arguments -and
        $task.Principal.UserId -eq $principal.UserId -and $task.Principal.LogonType -eq $principal.LogonType -and
        $task.Principal.RunLevel -eq $principal.RunLevel -and
        $task.Settings.MultipleInstances -eq $settings.MultipleInstances -and
        $task.Settings.ExecutionTimeLimit -eq $settings.ExecutionTimeLimit -and
        $task.Settings.DisallowStartIfOnBatteries -eq $settings.DisallowStartIfOnBatteries -and
        $task.Settings.StopIfGoingOnBatteries -eq $settings.StopIfGoingOnBatteries)
}
Register-ScheduledTask -TaskName BerryWorkloadTelemetry -Action $action -Principal $principal -Settings $settings -Force | Out-Null

param([string]$Node)
$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:TEMP ('berry-launch-test-' + [Guid]::NewGuid().ToString('N'))
$originalPath = $env:PATH
$originalHome = $env:HOME
$child = $null
$launcher = $null
function QuoteLiteral([string]$value) { "'" + $value.Replace("'", "''") + "'" }
try {
    New-Item -ItemType Directory -Path $directory | Out-Null
    Copy-Item -LiteralPath $Node -Destination (Join-Path $directory 'Berry.exe')
    $program = Join-Path $directory 'observe.cjs'
    $result = Join-Path $directory 'environment.json'
    [IO.File]::WriteAllText($program, "require('node:fs').writeFileSync(process.argv[2], JSON.stringify({pid:process.pid, path:process.env.PATH, home:process.env.HOME, profile:process.env.USERPROFILE, appdata:process.env.APPDATA})); setInterval(()=>{},1000)")
    $env:PATH = 'C:\berry-npm-path-sentinel;' + $env:PATH
    $env:HOME = 'C:\berry-npm-home-sentinel'
    $script = Join-Path $PSScriptRoot '..\scripts\desktop-launch.ps1'
    $launch = '& ' + (QuoteLiteral $script) + ' -Installation ' + (QuoteLiteral $directory) + ' -Arguments ' + (QuoteLiteral ('"' + $program + '" "' + $result + '"'))
    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $start.Arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($launch))
    $start.UseShellExecute = $false; $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true; $start.RedirectStandardError = $true
    $launcher = [Diagnostics.Process]::Start($start)
    $output = $launcher.StandardOutput.ReadToEndAsync(); $errors = $launcher.StandardError.ReadToEndAsync()
    if (!$launcher.WaitForExit(10000)) { throw 'Launcher did not exit while the application was running' }
    if (!$output.Wait(1000) -or !$errors.Wait(1000)) { throw 'Application retained the installer output pipes' }
    if ($launcher.ExitCode -ne 0) { throw $errors.Result }
    $receipt = $output.Result | ConvertFrom-Json
    $child = Get-Process -Id $receipt.pid
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (!(Test-Path -LiteralPath $result)) {
        if ($child.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw 'Launched witness did not report its environment' }
        Start-Sleep -Milliseconds 50
    }
    $observed = Get-Content -Raw -LiteralPath $result | ConvertFrom-Json
    if ($observed.path.Contains('berry-npm-path-sentinel') -or $observed.home -eq $env:HOME) { throw 'Installer environment leaked into the application' }
    if ($observed.profile -ne [Environment]::GetFolderPath('UserProfile') -or $observed.appdata -ne [Environment]::GetFolderPath('ApplicationData')) { throw 'User profile environment was not retained' }
    if (!$observed.path -or !$observed.path.ToLowerInvariant().Contains(($env:SystemRoot + '\System32').ToLowerInvariant())) { throw 'Windows system PATH was lost' }
    @{status='pass'; installerPathExcluded=$true; installerHomeExcluded=$true; userProfileRetained=$true; installerPipesReleased=$true} | ConvertTo-Json -Compress
} finally {
    $env:PATH = $originalPath; $env:HOME = $originalHome
    if (!$child -and $result -and (Test-Path -LiteralPath $result)) {
        $reported = Get-Content -Raw -LiteralPath $result | ConvertFrom-Json
        $candidate = Get-Process -Id $reported.pid -ErrorAction SilentlyContinue
        if ($candidate -and $candidate.Path -eq (Join-Path $directory 'Berry.exe')) { $child = $candidate }
    }
    if ($child) {if (!$child.HasExited) {$child.Kill(); $child.WaitForExit()}; $child.Dispose()}
    if ($launcher) {if (!$launcher.HasExited) {$launcher.Kill(); $launcher.WaitForExit()}; $launcher.Dispose()}
    Remove-Item -LiteralPath $directory -Recurse -Force
}

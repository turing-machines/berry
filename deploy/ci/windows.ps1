param(
    [Parameter(Mandatory=$true)][ValidateSet('Probe','Run')][string]$Operation,
    [Parameter(Mandatory=$true)][string]$ConfigurationPath
)
$ErrorActionPreference = 'Stop'
# Windows Terminal can open a tab outside the worker's desktop in the same
# logon session. Admit the runner only in the OS service session.
$session = [Diagnostics.Process]::GetCurrentProcess().SessionId
if ($session -ne 0) { throw 'Windows CI requires service session 0' }
$ProgressPreference = 'SilentlyContinue'
$configuration = Get-Content -LiteralPath $ConfigurationPath -Raw | ConvertFrom-Json
$directory = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($ConfigurationPath))
foreach ($name in @('temp','profile','tools','runner')) {
    [IO.Directory]::CreateDirectory((Join-Path $directory $name)) | Out-Null
}
$env:TEMP = Join-Path $directory 'temp'
$env:TMP = $env:TEMP
$ciProfile = Join-Path $directory 'profile'
$env:GIT_CONFIG_GLOBAL = Join-Path $ciProfile '.gitconfig'
$env:NPM_CONFIG_USERCONFIG = Join-Path $ciProfile '.npmrc'
$env:DOCKER_CONFIG = Join-Path $ciProfile 'docker'
$env:BERRY_CI_CACHE_ROOT = $configuration.cache
[IO.Directory]::CreateDirectory($env:BERRY_CI_CACHE_ROOT) | Out-Null
$env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
$git = (Get-Command git.exe -ErrorAction Stop).Source
$gitBin = Join-Path (Split-Path (Split-Path $git -Parent) -Parent) 'bin'
if (!(Test-Path -LiteralPath (Join-Path $gitBin 'bash.exe'))) { throw 'Install Git for Windows with its Bash shell' }
$gitTools = Join-Path (Split-Path $gitBin -Parent) 'usr\bin'
foreach ($tool in @('tar.exe','gzip.exe')) {
    if (!(Test-Path -LiteralPath (Join-Path $gitTools $tool))) { throw 'Install Git for Windows with its archive tools' }
}
foreach ($archive in $configuration.archives.PSObject.Properties) {
    if ($archive.Name -eq 'runner') { continue }
    $destination = Join-Path $directory ('tools\' + $archive.Name)
    [IO.Directory]::CreateDirectory($destination) | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xf $archive.Value -C $destination
    if ($LASTEXITCODE -ne 0) { throw 'Pinned CI tool extraction failed' }
}
$node = Join-Path $directory ('tools\node\' + $configuration.nodeName)
$runner = $configuration.archives.runner
$powershell = Join-Path $directory 'tools\powershell'
$env:Path = $node + ';' + $powershell + ';' + $gitBin + ';' + $gitTools + ';' + $env:Path
$build = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$env:ImageOS = 'windows'
$env:ImageVersion = $configuration.image + '-' + $build.CurrentBuildNumber + '.' + $build.UBR + '-' + (Get-FileHash -LiteralPath $git -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Location -LiteralPath (Join-Path $directory 'runner')
if ($Operation -eq 'Probe') {
    $nodeVersion = & (Join-Path $node 'node.exe') --version
    if ($LASTEXITCODE -ne 0) { throw 'Pinned Node did not start' }
    $runnerVersion = & $runner --version
    if ($LASTEXITCODE -ne 0) { throw 'Pinned Gitea runner did not start' }
    $powershellVersion = & (Join-Path $powershell 'pwsh.exe') -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()'
    if ($LASTEXITCODE -ne 0) { throw 'Pinned PowerShell did not start' }
    $versions = @{node=$nodeVersion.Trim().TrimStart('v'); runner=($runnerVersion.Trim() -split ' ')[-1].TrimStart('v'); powershell=$powershellVersion.Trim()}
    $evidence = @{versions=$versions; session=$session; image=$env:ImageVersion}
    Write-Output ('BERRY_CI_WINDOWS_PROBE ' + ($evidence | ConvertTo-Json -Compress))
    exit 0
}
if (!$configuration.registration) { throw 'Missing ephemeral runner registration' }
$hook = Join-Path $directory 'admit.cmd'
('@"' + (Join-Path $node 'node.exe') + '" "' + (Join-Path $directory 'admit.ts') + '" "' + $configuration.registration.organization + '"') | Set-Content -Encoding ASCII $hook
$jobEnvironment = @{}
foreach ($item in Get-ChildItem Env:) {
    if ($item.Name -match '^(BERRY_WORKLOAD_|BERRY_CI_|GIT_CONFIG_GLOBAL$|NPM_CONFIG_USERCONFIG$|DOCKER_CONFIG$|ImageOS$|ImageVersion$|PATH$)') {
        $jobEnvironment[$item.Name] = $item.Value
    }
}
$runnerConfiguration = @{
    log = @{job = @{dir = (Join-Path $directory 'runner\_diag')}}
    runner = @{envs = $jobEnvironment; timeout = '3h'; tool_cache_mode = 'shared'; hooks = @{job_started = $hook}}
    cache = @{dir = (Join-Path $configuration.cache 'actions'); size_limit = '5GB'}
    host = @{workdir_parent = $configuration.work}
}
$runnerConfiguration | ConvertTo-Json -Depth 10 | Set-Content -Encoding UTF8 'runner.json'
$env:GITEA_RUNNER_REGISTRATION_TOKEN = $configuration.registration.token
try {
    & $runner --config runner.json register --ephemeral --no-interactive --instance $configuration.registration.instance --name $configuration.registration.name --labels $configuration.registration.labels
    if ($LASTEXITCODE -ne 0) { throw 'Ephemeral Gitea registration failed' }
    $registered = Get-Content -LiteralPath '.runner' -Raw | ConvertFrom-Json
    Write-Output ('BERRY_CI_RUNNER_REGISTERED ' + $registered.id)
} finally {
    Remove-Item Env:GITEA_RUNNER_REGISTRATION_TOKEN -ErrorAction SilentlyContinue
    $configuration.registration.token = $null
    Remove-Item -LiteralPath $ConfigurationPath
}
& $runner --config runner.json daemon --once
$code = $LASTEXITCODE
Write-Output ('BERRY_CI_RUNNER_EXIT ' + $code)
exit $code

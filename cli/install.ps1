& {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    function Receive-BerryFile($url, $path, [switch]$Resume) {
        $transfer = @('--silent')
        if ($Resume) { $transfer = @('--progress-bar', '-C', '-') }
        for ($attempt = 0; ; $attempt++) {
            $effective = & "$env:SystemRoot\System32\curl.exe" -fSL --retry 3 --retry-connrefused --connect-timeout 30 --speed-time 120 --speed-limit 1 @transfer -w '%{url_effective}' -o $path $url
            if ($LASTEXITCODE -eq 0) { return $effective }
            if (-not $Resume -or $attempt -ge 3 -or $LASTEXITCODE -notin 18,55,56,92) { throw "Berry download failed (curl $LASTEXITCODE). Check your connection and run the installer again." }
            Start-Sleep -Seconds ($attempt + 1)
        }
    }
    $berryRepository = if ($env:BERRY_REPOSITORY) { $env:BERRY_REPOSITORY } else { '@@REPOSITORY@@' }
    $berryProcessor = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    $berryArch = switch ($berryProcessor) {
        'AMD64' { 'x64' }
        'ARM64' { 'arm64' }
        default { throw "Berry requires x64 or arm64 Windows; detected '$berryProcessor'." }
    }
    $previousBase = $null
    $berryBase = if ($env:BERRY_INSTALL_DIR) { $env:BERRY_INSTALL_DIR } else {
        $programs = (New-Object -ComObject Shell.Application).NameSpace('shell:UserProgramFiles')
        if ($programs) { $previousBase = Join-Path $programs.Self.Path 'Berry CLI' }
        Join-Path $env:LOCALAPPDATA 'Berry\cli'
    }
    # Windows already includes this per-user command directory in terminal PATHs.
    $berryBin = if ($env:BERRY_BIN_DIR) { $env:BERRY_BIN_DIR } else { Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps' }
    $berryBase = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($berryBase)
    $berryBin = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($berryBin)
    $parent = Split-Path -Parent $berryBase
    New-Item -ItemType Directory -Force $parent | Out-Null
    $berryTemporary = Join-Path $parent ([Guid]::NewGuid().ToString())
    New-Item -ItemType Directory $berryTemporary | Out-Null
    try {
        [Console]::Error.WriteLine('[1/7] Finding the latest Berry release...')
        $berryChecksum = Join-Path $berryTemporary 'expected'
        $berrySelected = Receive-BerryFile "$berryRepository/install?target=win32-$berryArch" $berryChecksum
        if (-not $berrySelected.EndsWith('/berry.tar.gz.sha256')) { throw 'Invalid Berry download location.' }
        $berryURL = $berrySelected.Substring(0, $berrySelected.Length - '/berry.tar.gz.sha256'.Length)
        $berryArchive = Join-Path $berryTemporary 'berry.tar.gz'
        [Console]::Error.WriteLine('[2/7] Downloading Berry...')
        Receive-BerryFile "$berryURL/berry.tar.gz" $berryArchive -Resume | Out-Null
        [Console]::Error.WriteLine('[3/7] Verifying archive checksum...')
        $berryExpected = [IO.File]::ReadAllText($berryChecksum).Trim()
        $berryDigest = (Get-FileHash -LiteralPath $berryArchive -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($berryExpected -cnotmatch '^[a-f0-9]{64}$' -or $berryDigest -cne $berryExpected) { throw 'Berry checksum mismatch.' }
        [Console]::Error.WriteLine('[4/7] Extracting Berry...')
        $berryPackage = Join-Path $berryTemporary 'package'
        New-Item -ItemType Directory $berryPackage | Out-Null
        & "$env:SystemRoot\System32\tar.exe" -xzf $berryArchive -C $berryPackage
        if ($LASTEXITCODE -ne 0) { throw 'Berry extraction failed.' }
        [Console]::Error.WriteLine('[5/7] Installing Berry...')
        if ($previousBase -and (Test-Path -LiteralPath (Join-Path $previousBase 'current'))) {
            & (Join-Path $berryPackage 'berry.cmd') --relocate-install $previousBase $berryBase
            if ($LASTEXITCODE -ne 0) { throw 'Could not move the existing Berry installation.' }
        }
        [IO.Directory]::CreateDirectory($berryBase) | Out-Null
        $berryDestination = Join-Path $berryBase $berryDigest
        # Move the verified tree before executing it. Windows scanners can hold
        # the extracted files briefly, and a concurrent installer can win the move.
        for ($delay = 25; -not [IO.Directory]::Exists($berryDestination); $delay *= 2) {
            try { [IO.Directory]::Move($berryPackage, $berryDestination); break }
            catch {
                if ([IO.Directory]::Exists($berryDestination)) { break }
                $code = $_.Exception.GetBaseException().HResult -band 0xffff
                if ($code -notin 5,32,33 -or $delay -gt 1600) { throw }
                Start-Sleep -Milliseconds $delay
            }
        }
        & (Join-Path $berryDestination 'berry.cmd') --help | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Berry could not start.' }
        & (Join-Path $berryDestination 'berry.cmd') --install $berryBin
        if ($LASTEXITCODE -ne 0) { throw 'Berry installation failed.' }
        [Console]::Error.WriteLine('[6/7] Setting up the berry command...')
        $previousBin = if ($previousBase) { Join-Path $previousBase 'bin' }
        function Add-BerryPath([string]$path) {
            if (-not $path) { return $berryBin }
            $entries = @($path -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_.Trim('"').TrimEnd('\')) -ne $previousBin })
            $directories = @($entries | ForEach-Object { [Environment]::ExpandEnvironmentVariables($_.Trim('"').TrimEnd('\')) })
            if ($directories -notcontains $berryBin) { $entries = @($berryBin) + $entries }
            return $entries -join ';'
        }
        # irm | iex runs in the calling PowerShell. Refresh its inherited PATH even
        # when a previous installer already registered the directory for new logins.
        $inherited = $env:Path
        $env:Path = Add-BerryPath $inherited
        if (-not $env:BERRY_BIN_DIR) {
            $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
            try {
                # Keep expandable entries and their registry type intact.
                $raw = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
                $path = Add-BerryPath $raw
                if ($path -cne $raw) {
                    $kind = if ($null -eq $raw) { 'ExpandString' } else { $key.GetValueKind('Path') }
                    $key.SetValue('Path', $path, $kind)
                }
                # A terminal host can still have an older environment after an
                # install from another session, even with the correct registry value.
                if ($path -cne $raw -or $env:Path -cne $inherited) {
                    if (-not ('Berry.EnvironmentChange' -as [type])) {
                        Add-Type -Namespace Berry -Name EnvironmentChange -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
'@
                    }
                    $result = [UIntPtr]::Zero
                    [void][Berry.EnvironmentChange]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$result)
                }
            } finally { $key.Dispose() }
        }
        $launcher = Join-Path $berryBin 'berry.cmd'
        if ((Get-Command berry).Path -ne $launcher) { throw "PowerShell resolves berry to another command. Installed launcher: $launcher" }
        [Console]::Error.WriteLine('[7/7] Cleaning up temporary files...')
    } finally { Remove-Item -LiteralPath "\\?\$berryTemporary" -Recurse -Force }
    Write-Host "Berry installed: $berryBase"
    if ($env:BERRY_BIN_DIR) { Write-Host "For future terminals, add your custom command directory to PATH: $berryBin" }
    Write-Host 'Run berry in your project directory to open Shell.'
}

$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
. (Join-Path $PSScriptRoot 'compact-wsl.ps1')
$directory=Join-Path $env:TEMP ('berry-maintenance-test-'+[guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($directory)|Out-Null
$receipt=Join-Path $directory 'receipt.json'
$log=Join-Path $directory 'progress.log'
try {
  Start-Transcript -LiteralPath $log|Out-Null
  foreach($expected in @(0,7)) {
    # Both streams must be drained, including output without a newline. stderr
    # is diagnostic output, not the command's success or failure decision.
    $child="[Console]::Out.Write('stdout-ready');[Console]::Error.Write('stderr-ready');exit $expected"
    $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($child))
    $state=@{stage='test'}
    $code=Invoke-MaintenanceCommand 'Native process test' "$PSHOME\powershell.exe" @('-NoProfile','-NonInteractive','-EncodedCommand',$encoded) 10 $state $receipt
    if($code -cne $expected){throw "Expected exit $expected, got $code"}
    $saved=Get-Content -LiteralPath $receipt -Raw|ConvertFrom-Json
    if($saved.pid -or $saved.processStartedAt -or $saved.nativeExitCode -cne $expected){throw 'Invalid completion receipt'}
  }
  # Exercise WSL's actual option parser without stopping or changing a distro.
  # PowerShell accepts quoted switches; that alone did not qualify this launcher.
  $registered=@(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction SilentlyContinue)
  if($registered.Count) {
    $code=Invoke-MaintenanceCommand 'WSL option parsing' "$env:SystemRoot\System32\wsl.exe" @('--version') 10 @{stage='test'} $receipt
    if($code -ne 0){throw "WSL options were not recognized (exit $code)"}
  }
  Stop-Transcript|Out-Null
  $output=Get-Content -LiteralPath $log -Raw
  if(-not $output.Contains('stdout-ready') -or -not $output.Contains('stderr-ready')){throw 'Native progress was not retained'}

  # The reclaim result measures physical allocation, not a sparse file's length.
  $file=Join-Path $directory 'allocation.bin'
  [IO.File]::WriteAllBytes($file,[byte[]]@(1,2,3))
  $ordinary=Get-MaintenanceDiskInfo $file
  if($ordinary.sparse -or $ordinary.lengthBytes -ne 3 -or $ordinary.allocatedBytes -lt 3){throw 'Invalid ordinary-file allocation'}
  & "$env:SystemRoot\System32\fsutil.exe" sparse setflag $file|Out-Null
  if($LASTEXITCODE -ne 0){throw 'Could not prepare the private sparse-file fixture'}
  $stream=[IO.File]::OpenWrite($file)
  try {$stream.SetLength(64MB)} finally {$stream.Dispose()}
  $sparse=Get-MaintenanceDiskInfo $file
  if(-not $sparse.sparse -or $sparse.lengthBytes -ne 64MB -or $sparse.allocatedBytes -ge 64MB){throw 'Sparse allocation was confused with logical length'}

  # Replace only the OS-command boundary. Never stop the person's WSL in a test.
  function Invoke-MaintenanceCommand {
    param($Label,$File,[string[]]$Arguments,$TimeoutSeconds,$State,$Receipt)
    $script:commands+=,@($Arguments)
    if($script:commands.Count -eq $script:failAt){return 7}
    return 0
  }
  foreach($case in @(
    @{sparse=$false;fail=0;count=4},
    @{sparse=$true;fail=0;count=1},
    @{sparse=$false;fail=1;count=1},
    @{sparse=$false;fail=2;count=2},
    @{sparse=$false;fail=3;count=3},
    @{sparse=$false;fail=4;count=4},
    @{sparse=$true;fail=1;count=1}
  )) {
    $script:commands=@();$script:failAt=$case.fail
    $failed=$false
    try {Invoke-WslDiskMaintenance 'private-wsl' 'Private Linux' $case.sparse @{} $receipt}
    catch {if($_.Exception.Message -notmatch 'exit 7'){throw};$failed=$true}
    if($failed -ne [bool]$case.fail -or $script:commands.Count -ne $case.count){throw 'A failed maintenance step continued or was hidden'}
    if($case.sparse) {
      if(($script:commands[0] -join '|') -ne '--distribution|Private Linux|--user|root|--exec|/usr/sbin/fstrim|--verbose|/'){throw 'Sparse reclaim must use online TRIM without shutdown, sparse conversion or PATH lookup'}
    } else {
      if(($script:commands[0] -join '|') -ne '--shutdown'){throw 'Offline compaction must stop WSL first'}
      if($case.count -ge 2 -and ($script:commands[1] -join '|') -ne '--manage|Private Linux|--compact'){throw 'Compaction must use WSL ownership'}
      if($case.count -ge 3 -and ($script:commands[2] -join '|') -ne '--manage|Private Linux|--set-sparse|true'){throw 'Automatic reclaim must follow successful compaction'}
      if($case.count -eq 4 -and ($script:commands[3] -join '|') -ne '--distribution|Private Linux|--user|root|--exec|/usr/sbin/fstrim|--verbose|/'){throw 'Enabling sparse must immediately return free ranges to Windows'}
    }
  }
  Write-Output 'Native maintenance process tests passed'
} finally {Remove-Item -LiteralPath $directory -Recurse -Force}

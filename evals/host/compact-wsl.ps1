param([string]$Distribution='Ubuntu-22.04', [switch]$Apply)

function Write-MaintenanceState([hashtable]$State, [string]$Receipt) {
  $State.updatedAt=[DateTimeOffset]::UtcNow.ToString('o')
  $State|ConvertTo-Json -Depth 4|Set-Content -LiteralPath ($Receipt+'.new') -Encoding UTF8
  Move-Item -LiteralPath ($Receipt+'.new') -Destination $Receipt -Force
}

function Invoke-MaintenanceCommand {
  param([string]$Label, [string]$File, [string[]]$Arguments, [int]$TimeoutSeconds,
    [hashtable]$State, [string]$Receipt)
  # Own the handle from creation. Start-Process + WaitForExit can lose ExitCode
  # in Windows PowerShell 5.1, treating a successful shutdown as a failure.
  $process=New-Object Diagnostics.Process
  $process.StartInfo.FileName=$File
  # WSL parses leading options before removing quotes. Quote only arguments
  # that need it, otherwise "--shutdown" becomes a Linux command.
  $process.StartInfo.Arguments=($Arguments|ForEach-Object {
    if($_ -match '^[^\s"]+$'){$_}
    else {'"'+($_ -replace '(\\*)"','$1$1\"' -replace '(\\+)$','$1$1')+'"'}
  }) -join ' '
  $process.StartInfo.WorkingDirectory=$env:SystemRoot
  $process.StartInfo.UseShellExecute=$false
  $process.StartInfo.CreateNoWindow=$true
  $process.StartInfo.RedirectStandardOutput=$true
  $process.StartInfo.RedirectStandardError=$true
  $elapsed=[Diagnostics.Stopwatch]::StartNew()
  $heartbeat=0
  Write-Host $Label
  try {
    if(-not $process.Start()){throw 'Could not start the maintenance command'}
    $State.pid=$process.Id
    $State.processStartedAt=$process.StartTime.ToUniversalTime().ToString('o')
    Write-MaintenanceState $State $Receipt
    $streams=@($process.StandardOutput,$process.StandardError)|ForEach-Object {
      $buffer=New-Object char[] 4096
      @{reader=$_;buffer=$buffer;pending=$_.ReadAsync($buffer,0,$buffer.Length)}
    }
    while(-not $process.HasExited -or @($streams|Where-Object {$null -ne $_.pending}).Count) {
      foreach($stream in $streams) {
        if($null -ne $stream.pending -and $stream.pending.IsCompleted) {
          $count=$stream.pending.GetAwaiter().GetResult()
          if($count -eq 0){$stream.pending=$null}
          else {
            $text=[string]::new([char[]]$stream.buffer,0,$count)
            Write-Host -NoNewline ($text.Replace([string][char]0,''))
            $stream.pending=$stream.reader.ReadAsync($stream.buffer,0,$stream.buffer.Length)
          }
        }
      }
      if($elapsed.Elapsed.TotalSeconds -ge $TimeoutSeconds) {
        throw "The command exceeded its wait limit. PID $($process.Id) may still be running; do not start another copy. See $Receipt."
      }
      if($elapsed.Elapsed.TotalSeconds -ge $heartbeat) {
        Write-Host ('[{0:hh\:mm\:ss}] {1} is running (PID {2}).' -f $elapsed.Elapsed,$Label,$process.Id)
        $heartbeat=$elapsed.Elapsed.TotalSeconds+10
      }
      Write-Progress -Activity $Label -Status ('Elapsed: {0:hh\:mm\:ss}. Keep this window open.' -f $elapsed.Elapsed)
      Start-Sleep -Milliseconds 100
    }
    $process.WaitForExit()
    $code=$process.ExitCode
    $State.nativeExitCode=$code
    $State.Remove('pid')
    $State.Remove('processStartedAt')
    Write-MaintenanceState $State $Receipt
    Write-Host ('{0} finished in {1:hh\:mm\:ss}; exit code: {2}.' -f $Label,$elapsed.Elapsed,$code)
    return $code
  } finally {
    Write-Progress -Activity $Label -Completed
    $elapsed.Stop()
    $process.Dispose()
  }
}

function Get-MaintenanceWslVersion([string]$Wsl) {
  $text=((& $Wsl --version) -join [Environment]::NewLine).Replace([string][char]0,'')
  if($LASTEXITCODE -ne 0){throw 'Could not inspect the WSL version'}
  $match=[regex]::Match($text,'\d+\.\d+\.\d+(?:\.\d+)?')
  if(-not $match.Success){throw 'WSL did not report its version'}
  return [version]$match.Value
}

function Get-MaintenanceDiskInfo([string]$Path) {
  # Sparse files keep their logical length after TRIM. Measure allocated bytes
  # so successful automatic reclamation cannot be reported as zero reclaimed.
  if(-not ('Berry.WslDiskAllocation' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace Berry {
  public static class WslDiskAllocation {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
    public static extern uint GetCompressedFileSizeW(string path, out uint high);
  }
}
'@
  }
  $file=Get-Item -LiteralPath $Path
  [uint32]$high=0
  $low=[Berry.WslDiskAllocation]::GetCompressedFileSizeW($file.FullName,[ref]$high)
  $errorCode=[Runtime.InteropServices.Marshal]::GetLastWin32Error()
  if($low -eq [uint32]::MaxValue -and $errorCode -ne 0){throw (New-Object ComponentModel.Win32Exception($errorCode))}
  return @{lengthBytes=$file.Length;allocatedBytes=([uint64]$high*4294967296+[uint64]$low);
    sparse=[bool]($file.Attributes -band [IO.FileAttributes]::SparseFile)}
}

function Invoke-WslDiskMaintenance {
  param([string]$Wsl, [string]$Distribution, [bool]$Sparse, [hashtable]$State, [string]$Receipt)
  if(-not $Sparse) {
    $State.stage='stopping-wsl'
    $code=Invoke-MaintenanceCommand 'Stopping WSL' $Wsl @('--shutdown') 120 $State $Receipt
    if($code -ne 0){throw "WSL shutdown failed (exit $code); compaction was not started"}
    $State.stage='compacting'
    # WSL owns exclusive conversion, offline filesystem preparation and compaction.
    $code=Invoke-MaintenanceCommand 'Checking and compacting the WSL disk' $Wsl @('--manage',$Distribution,'--compact') 7200 $State $Receipt
    if($code -ne 0){throw "WSL compaction failed (exit $code)"}
    $State.stage='enabling-automatic-reclaim'
    $code=Invoke-MaintenanceCommand 'Enabling automatic disk space reclaim' $Wsl @('--manage',$Distribution,'--set-sparse','true') 120 $State $Receipt
    if($code -ne 0){throw "Compaction completed, but automatic disk reclaim could not be enabled (exit $code)"}
  }
  # The sparse flag alone does not release existing allocations. Always TRIM
  # afterward; never turn sparse off and materialize those holes again.
  $State.stage='trimming'
  # Direct WSL execution must not depend on the launcher's executable search path.
  $code=Invoke-MaintenanceCommand 'Returning unused disk space to Windows' $Wsl @('--distribution',$Distribution,'--user','root','--exec','/usr/sbin/fstrim','--verbose','/') 1800 $State $Receipt
  if($code -ne 0){throw "WSL TRIM failed (exit $code)"}
}

# Dot-sourcing exposes the real process boundary to isolated native tests.
if($MyInvocation.InvocationName -eq '.'){return}
$ErrorActionPreference='Stop'
$ProgressPreference='Continue'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
if($Distribution -match '["\r\n]'){throw 'Invalid distribution name'}
$wsl="$env:SystemRoot\System32\wsl.exe"
$wslVersion=Get-MaintenanceWslVersion $wsl
if($wslVersion -lt [version]'3.0.3.0'){throw 'WSL 3.0.3 or later is required. This tool does not install or update WSL.'}
$entries=@(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' |
  ForEach-Object {Get-ItemProperty $_.PSPath} | Where-Object {$_.DistributionName -eq $Distribution})
if($entries.Count -ne 1){throw 'Expected exactly one registered WSL distribution'}
$base=$entries[0].BasePath -replace '^\\\\\?\\(?=[A-Za-z]:\\)',''
$vhd=[IO.Path]::Combine($base,'ext4.vhdx')
if(-not (Test-Path -LiteralPath $vhd -PathType Leaf)){throw 'Registered WSL disk does not exist'}
$drive=[IO.Path]::GetPathRoot($vhd).Substring(0,1)
$directory=Join-Path $env:LOCALAPPDATA 'BerryDiagnostics\storage'
if(-not $Apply) {
  $disk=Get-MaintenanceDiskInfo $vhd
  @{distribution=$Distribution;path=$vhd;disk=$disk;wslVersion=$wslVersion.ToString();
    operation=$(if($disk.sparse){'trim'}else{'compact-and-enable-automatic-reclaim'});apply=$false}|ConvertTo-Json
  exit 0
}
$admin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if(-not $admin) {
  $arguments='-NoProfile -NoExit -ExecutionPolicy Bypass -File "'+$PSCommandPath+'" -Distribution "'+$Distribution+'" -Apply'
  Start-Process powershell.exe -Verb RunAs -WorkingDirectory $env:SystemRoot -ArgumentList $arguments
  exit 0
}
Set-Location $env:SystemRoot
$Host.UI.RawUI.WindowTitle='Berry WSL Maintenance'
[IO.Directory]::CreateDirectory($directory)|Out-Null
$receipt=Join-Path $directory 'compact-latest.json'
$mutex=New-Object Threading.Mutex($false,'Local\BerryWslMaintenance')
$owned=$false
$transcribing=$false
$state=@{}
try {
  try {$owned=$mutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$owned=$true}
  if(-not $owned){throw 'WSL maintenance is already running. Use its existing window.'}
  if(Test-Path -LiteralPath $receipt) {
    $previous=Get-Content -LiteralPath $receipt -Raw|ConvertFrom-Json
    if($previous.pid -and $previous.processStartedAt) {
      $pending=Get-Process -Id $previous.pid -ErrorAction SilentlyContinue
      if($pending -and $pending.StartTime.ToUniversalTime().ToString('o') -eq $previous.processStartedAt) {
        throw "The previous command (PID $($previous.pid)) is still running. See $receipt."
      }
    }
  }
  $logs=Join-Path $directory ('wsl-'+[DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8))
  [IO.Directory]::CreateDirectory($logs)|Out-Null
  if(Test-Path -LiteralPath $receipt){Copy-Item -LiteralPath $receipt -Destination (Join-Path $logs 'previous-result.json')}
  $before=Get-MaintenanceDiskInfo $vhd
  Start-Transcript -LiteralPath (Join-Path $logs 'maintenance.log')|Out-Null
  $transcribing=$true
  $state=@{at=[DateTimeOffset]::UtcNow.ToString('o');distribution=$Distribution;path=$vhd;
    stage='preflight';wslVersion=$wslVersion.ToString();logs=$logs;
    before=$before;beforeFreeBytes=(Get-PSDrive $drive).Free}
  Write-MaintenanceState $state $receipt
  Write-Host ('WSL {0}. Free on {1}: {2:N1} GiB. Log: {3}' -f $wslVersion,$drive,($state.beforeFreeBytes/1GB),$logs)
  Write-Host 'This window runs in Windows. WSL will not be installed or updated.'
  if(-not $before.sparse) {
    Write-Host 'WSL will stop for compaction. Afterward, sparse mode will enable automatic disk space reclaim.'
    Write-Host 'Microsoft labels sparse VHD support experimental.' -ForegroundColor Yellow
  }
  Invoke-WslDiskMaintenance $wsl $Distribution $before.sparse $state $receipt
  if(-not (Get-MaintenanceDiskInfo $vhd).sparse){throw 'WSL did not enable sparse disk reclaim'}
  $state.stage='complete'
} catch {
  if($transcribing){$state.failedStage=$state.stage;$state.stage='failed';$state.error=$_.Exception.Message}
  Write-Host ('Maintenance stopped: '+$_.Exception.Message) -ForegroundColor Red
} finally {
  if($transcribing) {
    $state.after=Get-MaintenanceDiskInfo $vhd
    $state.afterFreeBytes=(Get-PSDrive $drive).Free
    $state.reclaimedBytes=[int64]$state.before.allocatedBytes-[int64]$state.after.allocatedBytes
    Write-MaintenanceState $state $receipt
    Write-Host ('Result: {0}. WSL: {1}. Disk reclaimed: {2:N1} GiB. Free on {3}: {4:N1} GiB.' -f $state.stage,$state.wslVersion,($state.reclaimedBytes/1GB),$drive,($state.afterFreeBytes/1GB))
    Write-Host ('Automatic disk reclaim enabled: {0}. Periodic Linux TRIM returns unused allocated blocks to Windows.' -f $state.after.sparse)
    Write-Host "Result file: $receipt"
    Write-Host 'This window stays open. You can close it after reading the result.'
    Stop-Transcript|Out-Null
  }
  if($owned){$mutex.ReleaseMutex()}
  $mutex.Dispose()
}

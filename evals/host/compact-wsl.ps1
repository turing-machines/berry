param([string]$Distribution='Ubuntu-22.04', [switch]$Apply)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if($Distribution -match '["\r\n]'){throw 'Invalid distribution name'}
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
$entries=@(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' |
  ForEach-Object {Get-ItemProperty $_.PSPath} | Where-Object {$_.DistributionName -eq $Distribution})
if($entries.Count -ne 1){throw 'Expected exactly one registered WSL distribution'}
$vhd=Join-Path $entries[0].BasePath 'ext4.vhdx'
if($vhd -match '["\r\n]' -or -not (Test-Path -LiteralPath $vhd -PathType Leaf)){throw 'Invalid registered VHD path'}
$running=((& "$env:SystemRoot\System32\wsl.exe" --list --running --quiet) -join "`n").Replace([string][char]0,'')
if($LASTEXITCODE -ne 0){throw 'Could not determine running WSL distributions'}
$active=@($running -split "`n" | Where-Object {$_.Trim() -eq $Distribution}).Count -gt 0
$plan=@{distribution=$Distribution;path=$vhd;bytes=(Get-Item -LiteralPath $vhd).Length;running=$active;apply=[bool]$Apply;stopsWork=$false}
if(-not $Apply){$plan|ConvertTo-Json;exit 0}
# This operation deliberately has no shutdown/terminate command. It is run by
# the user only after work has finished. Windows also refuses an attached VHD.
if($active){throw 'Ubuntu is still running. Finish agent work, close WSL applications, run wsl --shutdown in Windows, then launch this shortcut again.'}
$admin=([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if(-not $admin) {
  $arguments='-NoProfile -NoExit -ExecutionPolicy Bypass -File "'+$PSCommandPath+'" -Distribution "'+$Distribution+'" -Apply'
  Start-Process powershell.exe -Verb RunAs -ArgumentList $arguments
  exit 0
}
$directory=Join-Path $env:LOCALAPPDATA 'BerryDiagnostics\storage'
[IO.Directory]::CreateDirectory($directory)|Out-Null
$script=Join-Path $directory 'compact-diskpart.txt'
$before=(Get-Item -LiteralPath $vhd).Length
$drive=[IO.Path]::GetPathRoot($vhd.Replace('\\?\','')).Substring(0,1)
$free=(Get-PSDrive $drive).Free
try {
  [IO.File]::WriteAllLines($script,@(('select vdisk file="'+$vhd+'"'),'compact vdisk','exit'),[Text.Encoding]::Default)
  $output=& "$env:SystemRoot\System32\diskpart.exe" /s $script 2>&1
  $code=$LASTEXITCODE
  $output|Set-Content -LiteralPath (Join-Path $directory 'compact-latest.log') -Encoding UTF8
  $output|Out-Host
  $result=@{at=[DateTimeOffset]::UtcNow.ToString('o');path=$vhd;exitCode=$code;beforeBytes=$before;afterBytes=(Get-Item -LiteralPath $vhd).Length;beforeFreeBytes=$free;afterFreeBytes=(Get-PSDrive $drive).Free}
  $result|ConvertTo-Json|Set-Content -LiteralPath (Join-Path $directory 'compact-latest.json') -Encoding UTF8
  $result|ConvertTo-Json
  if($code -ne 0){throw 'DiskPart failed; retained log has the original result'}
} finally {Remove-Item -LiteralPath $script -Force -ErrorAction SilentlyContinue}

param([Parameter(Mandatory=$true)][string]$Browser, [Parameter(Mandatory=$true)][string]$Url)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class AccountWindow {
  public delegate bool Callback(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Callback f, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int height, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int command);
}
'@
function BrowserWindows {
  $script:windows = @{}
  [void][AccountWindow]::EnumWindows({ param($handle, $unused)
    [uint32]$owner = 0
    [void][AccountWindow]::GetWindowThreadProcessId($handle, [ref]$owner)
    if ([AccountWindow]::IsWindowVisible($handle)) {
      $process = Get-Process -Id $owner -ErrorAction SilentlyContinue
      if ($process -and $process.Path -eq $Browser) { $script:windows[$handle] = $owner }
    }
    return $true
  }, [IntPtr]::Zero)
  return $script:windows
}
# Chrome ignores geometry switches when another Chrome process already runs.
# Resize only the newly created top-level window, keeping its address bar/profile.
$before = BrowserWindows
Start-Process -FilePath $Browser -ArgumentList '--new-window', '--window-size=520,720', $Url
$deadline = [DateTime]::UtcNow.AddSeconds(10)
$window = [IntPtr]::Zero
while ([DateTime]::UtcNow -lt $deadline) {
  $current = BrowserWindows
  $added = @($current.Keys | Where-Object { -not $before.ContainsKey($_) })
  if ($added.Count -gt 1) { throw 'More than one browser window opened; refusing ambiguous ownership.' }
  if ($added.Count -eq 1) { $window = $added[0]; $windowOwner = $current[$window]; break }
  Start-Sleep -Milliseconds 150
}
if ($window -eq [IntPtr]::Zero) { throw 'The browser did not open a new window.' }
$area = [System.Windows.Forms.Screen]::FromHandle($window).WorkingArea
$width = [Math]::Min(520, $area.Width)
$height = [Math]::Min(720, $area.Height)
[void][AccountWindow]::ShowWindow($window, 9)
[void][AccountWindow]::SetWindowPos($window, [IntPtr]::Zero, $area.X + ($area.Width-$width)/2, $area.Y + ($area.Height-$height)/2, $width, $height, 0x0004)
$deadline = [DateTime]::UtcNow.AddSeconds(180)
while ([DateTime]::UtcNow -lt $deadline) {
  [uint32]$owner = 0
  [void][AccountWindow]::GetWindowThreadProcessId($window, [ref]$owner)
  if ($owner -ne $windowOwner -or -not [AccountWindow]::IsWindowVisible($window)) { exit 0 }
  Start-Sleep -Milliseconds 250
}
throw 'Sign-in window timed out.'

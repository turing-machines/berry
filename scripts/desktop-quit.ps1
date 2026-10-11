param([Parameter(Mandatory=$true)][string]$DiagnosticDirectory)
# Invoke through staged native Windows Node OUTSIDE C:\Berry with windowsHide:true
# and -WindowStyle Hidden, so the observer does not hold the installation open.
# The caller must first verify global Control and Usage quiescence. No forced stop.
$ErrorActionPreference='Stop'
$parentPid=(Get-CimInstance Win32_Process -Filter "ProcessId = $PID").ParentProcessId
$parent=Get-Process -Id $parentPid -ErrorAction Stop
if($parent.Path -like 'C:\Berry\*'){throw 'Run the delivery observer from the staged distribution outside C:\Berry'}
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class BerryQuitInput {
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] public static extern bool SetPhysicalCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
}
'@
[BerryQuitInput]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$main=@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -eq 'C:\Berry\Berry.exe' -and $_.CommandLine -notmatch '--type='})
if($main.Count -ne 1){throw 'Expected exactly one installed Berry main process'}
$berryPid=[int]$main[0].ProcessId
$root=[System.Windows.Automation.AutomationElement]::RootElement
$scope=[System.Windows.Automation.TreeScope]::Descendants
$all=[System.Windows.Automation.Condition]::TrueCondition
$name=New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty,'Show Hidden Icons')
$toggle=$root.FindFirst($scope,$name)
function VisibleBerryIcons {
 @($root.FindAll($scope,$all) | Where-Object {$_.Current.ClassName -eq 'SystemTray.NormalButton' -and $_.Current.Name.Trim() -match '^Berry . (Running|Stopped|Starting|Failed)$' -and !$_.Current.BoundingRectangle.IsEmpty -and $_.Current.BoundingRectangle.Width -gt 0 -and (![double]::IsInfinity($_.Current.BoundingRectangle.Left))})
}
$icons=VisibleBerryIcons
if(!$icons.Count -and $toggle){$toggle.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke(); Start-Sleep -Milliseconds 700;$icons=VisibleBerryIcons}
if(!$icons.Count){
 $root.FindAll($scope,$all) | Where-Object {$_.Current.ClassName -eq 'SystemTray.NormalButton' -and $_.Current.Name -match 'Berry'} | ForEach-Object {[PSCustomObject]@{Name=$_.Current.Name;Class=$_.Current.ClassName;Offscreen=$_.Current.IsOffscreen;Bounds=$_.Current.BoundingRectangle.ToString()}} | ConvertTo-Json -Compress
 throw 'Installed Berry notification icon was not found'
}
$old=[System.Windows.Forms.Cursor]::Position
$invoked=$false
try {
 foreach($icon in $icons){
  $bounds=$icon.Current.BoundingRectangle
  [PSCustomObject]@{Tray=$icon.Current.Name;Bounds=$bounds.ToString()} | ConvertTo-Json -Compress
  [BerryQuitInput]::SetPhysicalCursorPos([int]($bounds.Left+$bounds.Width/2),[int]($bounds.Top+$bounds.Height/2)) | Out-Null
  [BerryQuitInput]::mouse_event(8,0,0,0,[UIntPtr]::Zero)
  [BerryQuitInput]::mouse_event(16,0,0,0,[UIntPtr]::Zero)
  Start-Sleep -Milliseconds 1000
  $elements=$root.FindAll($scope,$all)
  $quit=@($elements | Where-Object {$_.Current.Name.Trim() -eq 'Quit Berry'})
  if($quit.Count -eq 1){
   $menuOwner=Get-Process -Id $quit[0].Current.ProcessId -ErrorAction SilentlyContinue
   if(!$menuOwner -or $menuOwner.Path -ne 'C:\Berry\Berry.exe'){
    [PSCustomObject]@{Skipped='Menu belongs to another application';ProcessId=$quit[0].Current.ProcessId} | ConvertTo-Json -Compress
    [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
    continue
   }
  }
  if($quit.Count -eq 1){$quit[0].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke();$invoked=$true;break}
  $elements | Where-Object {$_.Current.ControlType.ProgrammaticName -match 'Menu'} | ForEach-Object {[PSCustomObject]@{Name=$_.Current.Name;ProcessId=$_.Current.ProcessId;Class=$_.Current.ClassName;Type=$_.Current.ControlType.ProgrammaticName}} | ConvertTo-Json -Compress
  [System.Windows.Forms.SendKeys]::SendWait('{ESC}')
 }
 if(!$invoked){
  Add-Type -AssemblyName System.Drawing
  $screen=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $w=[Math]::Min(1200,$screen.Width);$h=[Math]::Min(450,$screen.Height)
  $bitmap=New-Object System.Drawing.Bitmap($w,$h)
  $graphics=[System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($screen.Right-$w,$screen.Bottom-$h,0,0,$bitmap.Size)
  $bitmap.Save((Join-Path $DiagnosticDirectory 'tray-diagnostic.png'))
  $graphics.Dispose();$bitmap.Dispose()
  throw 'No verified Quit Berry menu was found'
 }
 $deadline=[DateTime]::UtcNow.AddSeconds(45)
 do {
  $remaining=@(Get-Process | Where-Object {$_.Path -like 'C:\Berry\*'})
  if(!$remaining.Count){break}
  Start-Sleep -Milliseconds 250
 }while([DateTime]::UtcNow -lt $deadline)
 if($remaining.Count){throw 'Graceful Quit did not finish; no process was force-terminated'}
 [PSCustomObject]@{at=[DateTime]::UtcNow.ToString('o');mainPid=$berryPid;action='Quit Berry';forced=$false;remaining=0} | ConvertTo-Json -Compress
} finally {[BerryQuitInput]::SetPhysicalCursorPos($old.X,$old.Y) | Out-Null}

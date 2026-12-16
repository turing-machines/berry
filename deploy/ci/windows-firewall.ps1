param(
    [Parameter(Mandatory=$true)][string]$Program,
    [Parameter(Mandatory=$true)][string]$Sha256
)
$ErrorActionPreference = 'Stop'
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$administrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($administrator) { Start-Transcript -Path ($PSCommandPath + '.log') -Append | Out-Null }
if ($Sha256 -notmatch '^[a-f0-9]{64}$' -or (Get-FileHash -LiteralPath $Program -Algorithm SHA256).Hash.ToLowerInvariant() -ne $Sha256) {
    throw 'The firewall rule requires the verified Gitea runner binary'
}
$name = 'Berry-Gitea-Runner'
$rule = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
$configured = $rule -and $rule.Enabled -eq 'True' -and $rule.Direction -eq 'Inbound' -and $rule.Action -eq 'Allow' -and
    $rule.Profile -eq 'Any' -and ($rule | Get-NetFirewallApplicationFilter).Program -eq $Program -and
    ($rule | Get-NetFirewallPortFilter).Protocol -eq 'TCP' -and
    @(Compare-Object -ReferenceObject @('127.0.0.1','LocalSubnet') -DifferenceObject @(($rule | Get-NetFirewallAddressFilter).RemoteAddress)).Count -eq 0
if (!$configured) {
    if (!$administrator) {
        $arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Program "' + $Program + '" -Sha256 ' + $Sha256
        $child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -ArgumentList $arguments -Wait -PassThru
        if ($child.ExitCode -ne 0) { throw ('Windows firewall configuration failed; inspect ' + $PSCommandPath + '.log') }
    } else {
        if ($rule) { $rule | Remove-NetFirewallRule }
        New-NetFirewallRule -Name $name -DisplayName 'Berry Gitea runner' -Direction Inbound -Action Allow -Enabled True `
            -Program $Program -Protocol TCP -Profile Any -RemoteAddress '127.0.0.1','LocalSubnet' | Out-Null
        # Ephemeral jobs used to create a new executable path and prompt each time.
        Get-NetFirewallApplicationFilter | Where-Object {
            $_.Program -match '\\BerryCI\\jobs\\berry-windows-[a-f0-9]{32}\\runner\\gitea-runner\.exe$' -and !(Test-Path -LiteralPath $_.Program)
        } | Get-NetFirewallRule | Remove-NetFirewallRule
    }
}
$rule = Get-NetFirewallRule -Name $name
@{name=$rule.Name; program=($rule | Get-NetFirewallApplicationFilter).Program; action=$rule.Action.ToString()} | ConvertTo-Json -Compress

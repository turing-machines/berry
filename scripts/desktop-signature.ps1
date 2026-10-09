param(
  [Parameter(Mandatory = $true)][ValidateSet('catalog', 'verify')][string]$Operation,
  [Parameter(Mandatory = $true)][string]$Directory,
  [Parameter(Mandatory = $true)][string]$Catalog,
  [string]$Publisher
)
$ErrorActionPreference = 'Stop'
# A Windows PowerShell child can inherit PowerShell 7's PSModulePath in CI.
# Load this process's built-in module, never a different engine's binary module.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
$root = (Resolve-Path -LiteralPath $Directory).Path.TrimEnd('\')
$manifest = Join-Path $root '.berry-desktop-files.json'
$catalogPath = [IO.Path]::GetFullPath($Catalog)
if ($catalogPath.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'The signed catalog must remain outside the manifest-owned distribution.'
}
if (!(Test-Path -LiteralPath $manifest -PathType Leaf)) { throw 'The completed desktop manifest is missing.' }
if ($Operation -eq 'catalog') {
  if (Test-Path -LiteralPath $catalogPath) { throw 'Refusing to replace an existing release catalog.' }
  New-FileCatalog -Path $manifest -CatalogFilePath $catalogPath -CatalogVersion 2.0 | Out-Null
  if ((Test-FileCatalog -Path $manifest -CatalogFilePath $catalogPath) -ne 'Valid') {
    throw 'The catalog does not cover the completed manifest.'
  }
  exit 0
}
if ([string]::IsNullOrWhiteSpace($Publisher)) { throw 'Verification requires the independently configured publisher subject.' }
foreach ($path in @((Join-Path $root 'Berry.exe'), $catalogPath)) {
  $signature = Get-AuthenticodeSignature -LiteralPath $path
  if ($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or !$signature.TimeStamperCertificate) {
    throw "A trusted timestamped Authenticode signature is required: $path"
  }
  if (![string]::Equals($signature.SignerCertificate.Subject, $Publisher, [StringComparison]::Ordinal)) {
    throw "The signature does not belong to the configured publisher: $path"
  }
}
if ((Test-FileCatalog -Path $manifest -CatalogFilePath $catalogPath) -ne 'Valid') {
  throw 'The signed catalog does not match this desktop manifest.'
}
# Call inspectDesktop next to verify every payload digest against this now
# authenticated manifest, before starting any candidate runtime or evaluator.
Write-Output 'Publisher signatures and the completed manifest catalog are valid.'

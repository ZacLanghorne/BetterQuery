param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [Parameter(Mandatory = $true)]
    [string]$GitHubOwner,

    [string]$RepoName = "BetterQuery",
    [string]$NsisInstallerPath = "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/BetterQuery_${Version}_x64-setup.exe",
    [string]$MsiInstallerPath = "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msi/BetterQuery_${Version}_x64_en-US.msi"
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$manifestsDir = Join-Path $scriptDir "manifests"

if (-not (Test-Path $NsisInstallerPath)) {
    throw "NSIS installer not found at: $NsisInstallerPath"
}
if (-not (Test-Path $MsiInstallerPath)) {
    throw "MSI installer not found at: $MsiInstallerPath"
}

$nsisSha = (Get-FileHash -Path $NsisInstallerPath -Algorithm SHA256).Hash.ToUpperInvariant()
$msiSha = (Get-FileHash -Path $MsiInstallerPath -Algorithm SHA256).Hash.ToUpperInvariant()

$nsisUrl = "https://github.com/$GitHubOwner/$RepoName/releases/download/v$Version/BetterQuery_${Version}_x64-setup.exe"
$msiUrl = "https://github.com/$GitHubOwner/$RepoName/releases/download/v$Version/BetterQuery_${Version}_x64_en-US.msi"

$versionYaml = @"
# yaml-language-server: `$schema=https://aka.ms/winget-manifest.version.1.6.0.schema.json

PackageIdentifier: BetterQuery.BetterQuery
PackageVersion: $Version
DefaultLocale: en-US
ManifestType: version
ManifestVersion: 1.6.0
"@

$installerYaml = @"
# yaml-language-server: `$schema=https://aka.ms/winget-manifest.installer.1.6.0.schema.json

PackageIdentifier: BetterQuery.BetterQuery
PackageVersion: $Version
InstallerLocale: en-US
Platform:
  - Windows.Desktop
MinimumOSVersion: 10.0.17763.0
UpgradeBehavior: install
Installers:
  - Architecture: x64
    InstallerType: nullsoft
    Scope: user
    InstallerUrl: $nsisUrl
    InstallerSha256: $nsisSha
  - Architecture: x64
    InstallerType: wix
    Scope: machine
    InstallerUrl: $msiUrl
    InstallerSha256: $msiSha
ManifestType: installer
ManifestVersion: 1.6.0
"@

$localePath = Join-Path $manifestsDir "BetterQuery.BetterQuery.locale.en-US.yaml"
$localeContent = (Get-Content -Raw $localePath) `
    -replace "(?m)^PackageVersion: .*$", "PackageVersion: $Version" `
    -replace "github\.com/OWNER/BetterQuery", "github.com/$GitHubOwner/$RepoName"

Set-Content -Path (Join-Path $manifestsDir "BetterQuery.BetterQuery.yaml") -Value $versionYaml -Encoding UTF8
Set-Content -Path (Join-Path $manifestsDir "BetterQuery.BetterQuery.installer.yaml") -Value $installerYaml -Encoding UTF8
Set-Content -Path $localePath -Value $localeContent -Encoding UTF8

Write-Host "Updated Winget manifests for v$Version"
Write-Host "  NSIS SHA256: $nsisSha"
Write-Host "  MSI  SHA256: $msiSha"

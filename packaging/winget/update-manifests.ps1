param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [string]$GitHubOwner = "ZacLanghorne",
    [string]$RepoName = "BetterQuery",
    [switch]$FromGitHubRelease,
    [switch]$AllowUnsigned,
    [string]$NsisInstallerPath = "",
    [string]$MsiInstallerPath = ""
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$manifestsDir = Join-Path $scriptDir "manifests"

if ([string]::IsNullOrWhiteSpace($NsisInstallerPath)) {
    $NsisInstallerPath = "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/BetterQuery_${Version}_x64-setup.exe"
}
if ([string]::IsNullOrWhiteSpace($MsiInstallerPath)) {
    $MsiInstallerPath = "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msi/BetterQuery_${Version}_x64_en-US.msi"
}

$nsisUrl = "https://github.com/$GitHubOwner/$RepoName/releases/download/v$Version/BetterQuery_${Version}_x64-setup.exe"
$msiUrl = "https://github.com/$GitHubOwner/$RepoName/releases/download/v$Version/BetterQuery_${Version}_x64_en-US.msi"

$tempDir = $null
try {
    if ($FromGitHubRelease) {
        $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("betterquery-winget-" + [System.Guid]::NewGuid().ToString("N"))
        New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
        $NsisInstallerPath = Join-Path $tempDir "BetterQuery_${Version}_x64-setup.exe"
        $MsiInstallerPath = Join-Path $tempDir "BetterQuery_${Version}_x64_en-US.msi"
        Write-Host "Downloading signed release installers for v$Version from $GitHubOwner/$RepoName..."
        Invoke-WebRequest -Uri $nsisUrl -OutFile $NsisInstallerPath
        Invoke-WebRequest -Uri $msiUrl -OutFile $MsiInstallerPath
    }

    if (-not (Test-Path $NsisInstallerPath)) {
        throw "NSIS installer not found at: $NsisInstallerPath"
    }
    if (-not (Test-Path $MsiInstallerPath)) {
        throw "MSI installer not found at: $MsiInstallerPath"
    }

    foreach ($installer in @($NsisInstallerPath, $MsiInstallerPath)) {
        $sig = Get-AuthenticodeSignature -FilePath $installer
        if ($sig.Status -ne "Valid") {
            if ($AllowUnsigned) {
                Write-Warning "Installer is not Authenticode-verified ($($sig.Status)): $installer"
            } else {
                throw "Installer Authenticode signature is $($sig.Status) for $installer ($($sig.StatusMessage)). Pass -AllowUnsigned only for local unsigned testing."
            }
        } else {
            Write-Host "Verified signature on $(Split-Path -Leaf $installer): $($sig.SignerCertificate.Subject)"
        }
    }

    $nsisSha = (Get-FileHash -Path $NsisInstallerPath -Algorithm SHA256).Hash.ToUpperInvariant()
    $msiSha = (Get-FileHash -Path $MsiInstallerPath -Algorithm SHA256).Hash.ToUpperInvariant()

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

    $releaseNotesUrl = "https://github.com/$GitHubOwner/$RepoName/releases/tag/v$Version"
    $localePath = Join-Path $manifestsDir "BetterQuery.BetterQuery.locale.en-US.yaml"
    $localeContent = (Get-Content -Raw $localePath) `
        -replace "(?m)^PackageVersion: .*$", "PackageVersion: $Version" `
        -replace "(?m)^ReleaseNotesUrl: .*$", "ReleaseNotesUrl: $releaseNotesUrl" `
        -replace "github\.com/[^/]+/BetterQuery", "github.com/$GitHubOwner/$RepoName"

    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText((Join-Path $manifestsDir "BetterQuery.BetterQuery.yaml"), $versionYaml, $utf8NoBom)
    [System.IO.File]::WriteAllText((Join-Path $manifestsDir "BetterQuery.BetterQuery.installer.yaml"), $installerYaml, $utf8NoBom)
    [System.IO.File]::WriteAllText($localePath, $localeContent, $utf8NoBom)

    Write-Host "Updated Winget manifests for v$Version"
    Write-Host "  NSIS SHA256: $nsisSha"
    Write-Host "  MSI  SHA256: $msiSha"
}
finally {
    if ($tempDir -and (Test-Path $tempDir)) {
        Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
    }
}

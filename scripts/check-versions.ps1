param(
    [string]$ExpectedTag = ""
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (Resolve-Path (Join-Path $scriptDir "..")).Path

$packageJsonPath = Join-Path $repoRoot "package.json"
$tauriConfPath = Join-Path $repoRoot "src-tauri\tauri.conf.json"
$cargoTomlPath = Join-Path $repoRoot "src-tauri\Cargo.toml"
$appxManifestPath = Join-Path $repoRoot "packaging\msix\AppxManifest.xml"

$packageVersion = [string](Get-Content -Raw -Path $packageJsonPath | ConvertFrom-Json).version
$tauriVersion = [string](Get-Content -Raw -Path $tauriConfPath | ConvertFrom-Json).version

$cargoRaw = Get-Content -Raw -Path $cargoTomlPath
$cargoMatch = [regex]::Match(
    $cargoRaw,
    '(?ms)^\[package\].*?^version\s*=\s*"([^"]+)"'
)
if (-not $cargoMatch.Success) {
    throw "Could not locate [package] version in $cargoTomlPath"
}
$cargoVersion = $cargoMatch.Groups[1].Value

$manifestRaw = Get-Content -Raw -Path $appxManifestPath
$manifestMatch = [regex]::Match(
    $manifestRaw,
    '<Identity\b[^>]*\bVersion="([^"]+)"',
    [System.Text.RegularExpressions.RegexOptions]::Singleline
)
if (-not $manifestMatch.Success) {
    throw "Could not locate <Identity Version=...> in $appxManifestPath"
}
$msixFullVersion = $manifestMatch.Groups[1].Value
if ($msixFullVersion -notmatch '^(\d+\.\d+\.\d+)\.0$') {
    throw "AppxManifest Identity Version must have X.Y.Z.0 format, got '$msixFullVersion'"
}
$msixVersion = $Matches[1]

Write-Host "Version Alignment Check:"
Write-Host "  package.json                 : $packageVersion"
Write-Host "  src-tauri/tauri.conf.json    : $tauriVersion"
Write-Host "  src-tauri/Cargo.toml         : $cargoVersion"
Write-Host "  packaging/msix/AppxManifest  : $msixFullVersion ($msixVersion)"

$distinct = @($packageVersion, $tauriVersion, $cargoVersion, $msixVersion) | Select-Object -Unique
if ($distinct.Count -ne 1) {
    throw "Version mismatch detected across repository manifests! Expected all versions to match."
}

if ($packageVersion -notmatch '^\d+\.\d+\.\d+$') {
    throw "Version must be strict X.Y.Z semver, got '$packageVersion'"
}

if (-not [string]::IsNullOrWhiteSpace($ExpectedTag)) {
    $expected = "v$packageVersion"
    if ($ExpectedTag.Trim() -ne $expected) {
        throw "Git tag '$ExpectedTag' does not match repository version '$expected'."
    }
    Write-Host "  git tag                      : $ExpectedTag (matches $expected)"
}

Write-Host "All versions are aligned at $packageVersion."

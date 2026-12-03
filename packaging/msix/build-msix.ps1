param(
    [string]$Version = "",
    [string]$Target = "x86_64-pc-windows-msvc",
    [switch]$SkipBuild,
    [string]$OutputPath = ""
)

$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (Resolve-Path (Join-Path $scriptDir "..\..")).Path

$cargoBin = Join-Path $env:USERPROFILE ".cargo\bin"
if (Test-Path $cargoBin) {
    $env:PATH = "$cargoBin;$env:PATH"
}

if ([string]::IsNullOrWhiteSpace($Version)) {
    $tauriConfPath = Join-Path $repoRoot "src-tauri\tauri.conf.json"
    $tauriConf = Get-Content -Raw -Path $tauriConfPath | ConvertFrom-Json
    $Version = [string]$tauriConf.version
}

$Version = $Version.Trim()
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Expected semver Version in X.Y.Z format, got: '$Version'"
}
$MsixVersion = "$Version.0"
if ($MsixVersion -notmatch '^\d+\.\d+\.\d+\.0$') {
    throw "Microsoft Store MSIX version must be X.Y.Z.0, got: '$MsixVersion'"
}

if ([string]::IsNullOrWhiteSpace($OutputPath)) {
    $OutputPath = Join-Path $repoRoot "src-tauri\target\$Target\release\bundle\msix\BetterQuery_${Version}_x64.msix"
} elseif (-not [System.IO.Path]::IsPathRooted($OutputPath)) {
    $OutputPath = Join-Path $repoRoot $OutputPath
}

if (-not $SkipBuild) {
    Write-Host "Building release binary for $Target (v$Version)..."
    Push-Location $repoRoot
    try {
        pnpm tauri build --no-bundle --target $Target
        if ($LASTEXITCODE -ne 0) {
            throw "pnpm tauri build --no-bundle failed with exit code $LASTEXITCODE"
        }
    }
    finally {
        Pop-Location
    }
}

$exePath = Join-Path $repoRoot "src-tauri\target\$Target\release\betterquery.exe"
if (-not (Test-Path $exePath)) {
    throw "Built binary not found at: $exePath"
}

$makeappx = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\makeappx.exe" -ErrorAction SilentlyContinue |
    Sort-Object { [version](Split-Path (Split-Path (Split-Path $_.FullName -Parent) -Parent) -Leaf) } -Descending |
    Select-Object -First 1

if (-not $makeappx) {
    throw "makeappx.exe not found under C:\Program Files (x86)\Windows Kits\10\bin\*\x64\. Install Windows 10/11 SDK App Certification Kit."
}

$sdkArchDir = Split-Path $makeappx.FullName -Parent
$makepriPath = Join-Path $sdkArchDir "makepri.exe"
if (-not (Test-Path $makepriPath)) {
    $makepri = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\*\x64\makepri.exe" -ErrorAction SilentlyContinue |
        Sort-Object { [version](Split-Path (Split-Path (Split-Path $_.FullName -Parent) -Parent) -Leaf) } -Descending |
        Select-Object -First 1
    $makepriPath = if ($makepri) { $makepri.FullName } else { $null }
}

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("betterquery-msix-" + [System.Guid]::NewGuid().ToString("N"))
$stagingDir = Join-Path $tempRoot "stage"
$assetsDir = Join-Path $stagingDir "Assets"

try {
    New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null

    Copy-Item -Path $exePath -Destination (Join-Path $stagingDir "betterquery.exe") -Force

    $manifestTemplatePath = Join-Path $scriptDir "AppxManifest.xml"
    $manifestContent = Get-Content -Raw -Path $manifestTemplatePath
    $manifestContent = [regex]::Replace(
        $manifestContent,
        '(<Identity\b[^>]*\bVersion=")[^"]+(")',
        ('${1}' + $MsixVersion + '${2}'),
        [System.Text.RegularExpressions.RegexOptions]::Singleline
    )
    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    $stagedManifestPath = Join-Path $stagingDir "AppxManifest.xml"
    [System.IO.File]::WriteAllText($stagedManifestPath, $manifestContent, $utf8NoBom)

    $requiredIcons = @(
        "StoreLogo.png",
        "Square44x44Logo.png",
        "Square71x71Logo.png",
        "Square150x150Logo.png"
    )
    $iconsSourceDir = Join-Path $repoRoot "src-tauri\icons"
    foreach ($iconName in $requiredIcons) {
        $srcIcon = Join-Path $iconsSourceDir $iconName
        if (-not (Test-Path $srcIcon)) {
            throw "Required MSIX Store icon missing: $srcIcon"
        }
        Copy-Item -Path $srcIcon -Destination (Join-Path $assetsDir $iconName) -Force
    }

    if ($makepriPath) {
        $priConfigPath = Join-Path $tempRoot "priconfig.xml"
        $resourcesPriPath = Join-Path $stagingDir "resources.pri"
        & $makepriPath createconfig /cf $priConfigPath /dq en-US /pv 10.0.0 /o
        if ($LASTEXITCODE -ne 0) {
            throw "makepri createconfig failed with exit code $LASTEXITCODE"
        }
        & $makepriPath new /pr $stagingDir /cf $priConfigPath /mn $stagedManifestPath /of $resourcesPriPath /o
        if ($LASTEXITCODE -ne 0) {
            throw "makepri new failed with exit code $LASTEXITCODE"
        }
    } else {
        Write-Warning "makepri.exe not found; skipping resources.pri generation."
    }

    $outputDir = Split-Path -Parent $OutputPath
    if (-not (Test-Path $outputDir)) {
        New-Item -ItemType Directory -Force -Path $outputDir | Out-Null
    }

    Write-Host "Packing unsigned MSIX via $($makeappx.FullName)..."
    & $makeappx.FullName pack /o /d $stagingDir /p $OutputPath
    if ($LASTEXITCODE -ne 0) {
        throw "makeappx pack failed with exit code $LASTEXITCODE"
    }

    if (-not (Test-Path $OutputPath)) {
        throw "Expected MSIX output not created: $OutputPath"
    }

    $fileInfo = Get-Item $OutputPath
    $sha256 = (Get-FileHash -Path $OutputPath -Algorithm SHA256).Hash.ToUpperInvariant()

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($OutputPath)
    try {
        $entries = @($zip.Entries | ForEach-Object { $_.FullName } | Sort-Object)
    }
    finally {
        $zip.Dispose()
    }

    Write-Host "Created unsigned Microsoft Store MSIX:"
    Write-Host "  Path   : $OutputPath"
    Write-Host "  Size   : $([math]::Round($fileInfo.Length / 1MB, 2)) MB ($($fileInfo.Length) bytes)"
    Write-Host "  SHA256 : $sha256"
    Write-Host "  Entries:"
    foreach ($entry in $entries) {
        Write-Host "    - $entry"
    }
}
finally {
    if (Test-Path $tempRoot) {
        Remove-Item -Recurse -Force $tempRoot -ErrorAction SilentlyContinue
    }
}

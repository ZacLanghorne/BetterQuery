# Microsoft Store MSIX Packaging (`BetterQuery.BetterQuery`)

This directory contains the Microsoft Store `AppxManifest.xml` template and build script for producing an **unsigned** `x64` `.msix` package that Microsoft Partner Center certifies and signs with your Microsoft Store certificate.

## Microsoft Store Identity

- **Package/Identity/Name:** `BetterQuery.BetterQuery`
- **Package/Identity/Publisher:** `CN=3A7A7131-F0A7-454F-A31B-CD2C0B019F52`
- **Package/Properties/PublisherDisplayName:** `Better Query`
- **Package Family Name (PFN):** `BetterQuery.BetterQuery_1atccgc9b5jg0`
- **Package SID:** `S-1-15-2-260957685-3496021846-1421450324-2373818563-4267707996-2327071871-765587105`
- **Store ID:** `9PF8J6GW2Z0D`

## Building Locally

Requires the Windows 10/11 SDK (`makeappx.exe` and `makepri.exe`) plus the standard Rust/Node build tools:

```powershell
# Builds the release binary (unless -SkipBuild is passed) and outputs BetterQuery_<version>_x64.msix
.\packaging\msix\build-msix.ps1
```

Output path:

```text
src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msix/BetterQuery_<version>_x64.msix
```

To package an already-compiled release binary without re-running `pnpm tauri build --no-bundle`:

```powershell
.\packaging\msix\build-msix.ps1 -SkipBuild
```

## Partner Center Submission Notes

1. **Unsigned MSIX is expected:** Do **not** sign this `.msix` with an external certificate for Store submission; Microsoft Store replaces/applies its own Store signature upon certification.
2. **`runFullTrust` restricted capability justification:** Because BetterQuery is a Tauri Win32 desktop app (`EntryPoint="Windows.FullTrustApplication"`), Partner Center prompts for a restricted capability explanation under **Submission options**:
   > BetterQuery is a Win32 desktop SQL IDE built with Tauri and Microsoft Edge WebView2. It requires the `runFullTrust` capability to run the desktop executable, access user-selected local SQL workspace folders, invoke local Google Cloud ADC/service-account credentials if configured, and store OAuth refresh tokens in Windows Credential Manager.
3. **Privacy Policy URL:** Microsoft Store requires a Privacy Policy URL for apps declaring `runFullTrust`. Note that BetterQuery sends zero telemetry or user data to BetterQuery servers; network calls go directly to user-configured Google Cloud / BigQuery APIs.
4. **Version increments:** Store packages use 4-part `Major.Minor.Build.0` versions (for example `0.1.0.0`). Each new Store upload must have a strictly higher version ending in `.0`.

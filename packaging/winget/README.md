# Winget Packaging Guide (`BetterQuery.BetterQuery`)

This directory contains Winget v1.6.0 multi-file manifests ready for submission to [`microsoft/winget-pkgs`](https://github.com/microsoft/winget-pkgs).

## Release & Submission Checklist

1. Bump version consistently in:
   - `package.json`
   - `src-tauri/Cargo.toml`
   - `src-tauri/tauri.conf.json`
2. Tag and push (`git tag v0.1.0 && git push origin v0.1.0`) to trigger `.github/workflows/release.yml`, or build locally:
   ```powershell
   pnpm tauri build --target x86_64-pc-windows-msvc
   ```
3. Stamp the release URLs and SHA256 checksums into `packaging/winget/manifests/`:
   ```powershell
   .\packaging\winget\update-manifests.ps1 -Version 0.1.0 -GitHubOwner <your-github-username>
   ```
4. Validate manifests locally on Windows:
   ```powershell
   winget validate --manifest packaging\winget\manifests
   ```
5. Copy the three files under `packaging/winget/manifests/` into a fork of `microsoft/winget-pkgs` at:
   `manifests/b/BetterQuery/BetterQuery/<version>/`
   and open a pull request.

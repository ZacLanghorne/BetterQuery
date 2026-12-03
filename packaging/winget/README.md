# WinGet Packaging Guide (`BetterQuery.BetterQuery`)

This directory contains WinGet v1.6.0 multi-file manifests ready for submission to [`microsoft/winget-pkgs`](https://github.com/microsoft/winget-pkgs).

## 1. Cutting the Initial Release (`v0.1.0`)

1. Ensure `version` matches across `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` (`0.1.0`).
2. Commit, tag, and push:
   ```powershell
   git tag v0.1.0
   git push origin main --tags
   ```
3. Wait for `.github/workflows/release.yml` (`build-windows`) to build the `.msi` and `-setup.exe` installers, generate `SHA256SUMS.txt`, and publish the GitHub Release.

## 2. Initial Submission to `microsoft/winget-pkgs`

`vedantmgoyal9/winget-releaser@v2` can only update packages that already exist in `microsoft/winget-pkgs`. Submit `v0.1.0` once using the published GitHub Release assets:

```powershell
# Downloads the v0.1.0 installers from GitHub Releases and stamps their SHA256 hashes
.\packaging\winget\update-manifests.ps1 -Version 0.1.0 -FromGitHubRelease

# Validate manifests locally with WinGet
winget validate --manifest packaging\winget\manifests
```

Then copy the three files from `packaging/winget/manifests/` into a fork of `microsoft/winget-pkgs` at:

```text
manifests/b/BetterQuery/BetterQuery/0.1.0/
```

and open a pull request to `microsoft/winget-pkgs` (or install `wingetcreate` via `winget install Microsoft.WingetCreate` and run `wingetcreate submit`).

> **Note on unsigned installers:** Initial WinGet packages shipped before Microsoft Store / MSIX onboarding will trigger Windows SmartScreen warnings until signed or distributed via Microsoft Store.

## 3. Enabling Automated WinGet PRs for Future Releases (`v0.1.1+`)

Once the initial `v0.1.0` PR is merged into `microsoft/winget-pkgs`:

1. Create a GitHub **Classic** Personal Access Token with the `public_repo` scope.
2. Add repository secret `WINGET_TOKEN` with that PAT.
3. Add repository variable `ENABLE_WINGET_RELEASER` set to `true`.

From then on, pushing any `v*.*.*` tag will build the Windows installers, publish the GitHub Release, and automatically open a version update PR to `microsoft/winget-pkgs` via the `publish-winget` job.

# WinGet Packaging Guide (`BetterQuery.BetterQuery`)

This directory contains WinGet v1.6.0 multi-file manifests ready for submission to [`microsoft/winget-pkgs`](https://github.com/microsoft/winget-pkgs).

## 1. One-Time Setup: SignPath Foundation & GitHub Secrets

Signed releases run exclusively in `.github/workflows/release.yml` using **SignPath Foundation** (free HSM code signing for open-source GitHub repositories):

1. Apply for an open-source project on [SignPath Foundation](https://signpath.org/) (referencing `https://github.com/ZacLanghorne/BetterQuery` and [`docs/CODE_SIGNING_POLICY.md`](../../docs/CODE_SIGNING_POLICY.md)), and install the SignPath GitHub App on the repository.
2. In SignPath, create a project (`betterquery`) and signing policy (`release-signing`) using an Authenticode signing configuration that accepts `.exe` and `.msi` artifacts from GitHub Actions workflows triggered on `refs/tags/v*.*.*`.
3. Configure GitHub Repository **Secrets** and **Variables** under **Settings → Secrets and variables → Actions**:
   - Secret `SIGNPATH_API_TOKEN`: SignPath CI user API token.
   - Variable `SIGNPATH_ORGANIZATION_ID`: Your SignPath Organization UUID.
   - *(Optional)* Variables `SIGNPATH_PROJECT_SLUG` (defaults to `betterquery`) and `SIGNPATH_SIGNING_POLICY_SLUG` (defaults to `release-signing`).

## 2. Cutting the Initial Signed Release (`v0.1.0`)

1. Ensure `version` matches across `package.json`, `src-tauri/Cargo.toml`, and `src-tauri/tauri.conf.json` (`0.1.0`).
2. Commit, tag, and push:
   ```powershell
   git tag v0.1.0
   git push origin main --tags
   ```
3. Wait for `.github/workflows/release.yml` (`build-windows`) to sign `betterquery.exe`, bundle the MSI and NSIS installers (`--no-binary-patching`), sign both installers, verify `Get-AuthenticodeSignature`, compute `SHA256SUMS.txt`, and publish the GitHub Release.

## 3. Initial Submission to `microsoft/winget-pkgs`

`vedantmgoyal9/winget-releaser@v2` can only update packages that already exist in `microsoft/winget-pkgs`. Submit `v0.1.0` once using the signed GitHub Release assets:

```powershell
# Downloads both signed installers, verifies Authenticode signatures, and stamps SHA256 hashes
.\packaging\winget\update-manifests.ps1 -Version 0.1.0 -FromGitHubRelease

# Validate manifests locally with WinGet
winget validate --manifest packaging\winget\manifests
```

Then copy the three files from `packaging/winget/manifests/` into a fork of `microsoft/winget-pkgs` at:

```text
manifests/b/BetterQuery/BetterQuery/0.1.0/
```

and open a pull request to `microsoft/winget-pkgs` (or install `wingetcreate` via `winget install Microsoft.WingetCreate` and run `wingetcreate submit`).

## 4. Enabling Fully Automated WinGet PRs for Future Releases (`v0.1.1+`)

Once the initial `v0.1.0` PR is merged into `microsoft/winget-pkgs`:

1. Create a GitHub **Classic** Personal Access Token with the `public_repo` scope.
2. Add repository secret `WINGET_TOKEN` with that PAT.
3. Add repository variable `ENABLE_WINGET_RELEASER` set to `true`.

From then on, pushing any `v*.*.*` tag will build, SignPath-sign, publish the GitHub Release, and automatically open a version update PR to `microsoft/winget-pkgs` via the `publish-winget` job.

# Code Signing Policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

## Project Scope & Distribution

- **Project:** BetterQuery (`https://github.com/ZacLanghorne/BetterQuery`)
- **License:** MIT License (`LICENSE`) — OSI-approved open-source software, distributed free of charge with no proprietary plugins or closed-source components.
- **Target Platform:** Windows 10/11 (x64)
- **Official Distribution Channels:**
  - [GitHub Releases](https://github.com/ZacLanghorne/BetterQuery/releases)
  - Windows Package Manager (`winget install BetterQuery.BetterQuery`)

## Team Roles & Approval Model

- **Authors / Contributors:** Community contributors and maintainers opening pull requests against `main`.
- **Reviewers:** Maintainer (`@ZacLanghorne`) reviews all changes merged into `main`.
- **Approvers / Release Managers:** Maintainer (`@ZacLanghorne`) is the sole release approver authorized to tag `v*.*.*` releases and trigger signed builds.
- Repository administration, release triggers, and SignPath organization access are protected with multi-factor authentication (2FA) and protected branch rules requiring CI validation before merging.

## Build Provenance & Signing Scope

1. **CI-Only Builds:** All signed binaries and installers are built exclusively in automated GitHub Actions workflows (`.github/workflows/release.yml`) from tagged commits on protected history. No local developer builds are submitted for signing.
2. **Pre-Release Gates:** Every release build must pass TypeScript typechecking (`pnpm typecheck`), frontend tests (`pnpm test`), Rust unit tests (`cargo test`), and Clippy lints (`cargo clippy --all-targets -- -D warnings`) before compiling release artifacts.
3. **Signed Artifacts:**
   - The main application executable (`betterquery.exe`) is signed first via SignPath Foundation, then packaged using `pnpm tauri bundle --no-binary-patching` so the embedded Authenticode signature remains intact.
   - Both generated Windows installers (`BetterQuery_<version>_x64_en-US.msi` and `BetterQuery_<version>_x64-setup.exe`) are signed via SignPath Foundation and verified with `Get-AuthenticodeSignature` prior to publishing and computing `SHA256SUMS.txt`.

## Privacy Policy

BetterQuery is a local-first desktop client and does **not** transmit telemetry, analytics, usage metrics, SQL queries, schema metadata, or credentials to any BetterQuery-operated servers.

- All BigQuery API calls communicate directly with official Google Cloud endpoints using credentials explicitly configured by the user (Application Default Credentials, local Service Account JSON, or OAuth2 PKCE).
- Workspace state, cached metadata, and SQLite settings are stored locally under `%APPDATA%`.
- OAuth2 refresh tokens are stored locally in Windows Credential Manager.

# BetterQuery — Agent & Contributor Guidelines

BetterQuery is a fast, Windows 10/11 (x64) desktop IDE for Google BigQuery built with **Tauri v2** (Rust backend + React 19 + TypeScript + Vite + Tailwind CSS v4 + Monaco Editor + bundled SQLite via `rusqlite`).

---

## Architecture & Directory Map

### Frontend (`src/`)
- `src/types/ipc.ts` — TypeScript DTOs mirroring Rust IPC request/response payloads.
- `src/lib/` — Pure client utilities:
  - `tauri-api.ts` — Typed wrappers around `@tauri-apps/api/core` `invoke()`.
  - `format.ts` — IEC byte formatting (`KiB`/`MiB`/`GiB`/`TiB`), USD cost calculation (`$/TiB`), duration formatting.
  - `monaco.ts` — Selective Monaco ESM entrypoint (`edcore.main.js` + `markdown`, `yaml`, `json` only, avoiding ~80 unused grammars).
  - `bq-sql-language.ts` — Local Monaco worker setup (`?worker`) + BigQuery Standard SQL Monarch tokenizer & custom themes.
  - `bq-diagnostics.ts` — Maps backend `SqlDiagnostic` entries to Monaco `IMarkerData` squiggles.
- `src/store/` — Zustand state stores (`useAuthStore`, `useEditorStore`, `useSettingsStore`, and upcoming workspace/explorer stores).
- `src/components/` — Modular React UI grouped by feature (`editor/`, `results/`, `settings/`, `layout/`, `explorer/`).

### Rust Backend (`src-tauri/src/`)
Strict module boundaries — do not cross-couple layers:
- `error.rs` — Unified `AppError` enum serialized into structured `{ code, message, details }` IPC errors.
- `state.rs` — `AppState` holding shared database, `AuthManager`, `BigQueryClient`, active `JobRegistry`, and `ResultStore`.
- `db/` — Embedded SQLite (`%APPDATA%\com.betterquery.app\state.db`) with `WAL` mode, `rusqlite` (`bundled`), versioned `PRAGMA user_version` migrations (`migrations/001_initial.sql`), and repositories. **All raw SQL must live in `db/`.**
- `auth/` — Google credential resolution (ADC, Service Account JSON, Browser OAuth2 PKCE + Windows Credential Manager), single-flight token cache/refresh (`RwLock` + `Mutex`), and OAuth client config (defaults + user overrides). Knows nothing about BigQuery SQL or metadata.
- `bigquery/` — REST API v2 HTTP client (`reqwest` with `rustls-tls`), retry/backoff policy, job submission/polling/cancellation, dry-run validation, `[line:col]` error parser, and schema-aware `{f:[{v}]}` row value decoder. Never touches Tauri `Window` or SQLite directly.
- `results/` — In-memory/windowed `ResultStore` and streaming CSV/JSON exporters (Milestone 2+).
- `indexer/` — Bounded-concurrency background metadata sync into SQLite FTS5 (Milestone 3+).
- `commands/` — Thin Tauri IPC adapters (`#[tauri::command]`) validating input and delegating to core services.

---

## Core Domain Invariants

1. **Secrets Hygiene:** NEVER store OAuth refresh tokens, OAuth client secrets, or Service Account private keys in SQLite. Store only the Service Account JSON file path (or OAuth client ID / account email) in `profiles`; store OAuth refresh tokens and optional OAuth client secrets in Windows Credential Manager (`keyring`).
2. **Session Mode Lifecycle:** Session Mode (`session_enabled`, `session_id`, locked `location`) persists across tab switches in runtime memory during an active app session, **NOT across app restarts**. Do not persist `session_id` into SQLite `tabs` for restoration on boot.
3. **Session Consistency on Dry Runs:** Whenever a tab has an active `session_id`, attach `connectionProperties: [{ "key": "session_id", "value": "<id>" }]` and `jobReference.location` to **both** query executions and dry runs so `_SESSION` temp tables validate accurately.
4. **No CDN Monaco Assets:** Always bundle Monaco Editor selectively via `src/lib/monaco.ts` and its Web Workers locally via Vite `?worker` imports so BetterQuery works cleanly offline and under Tauri CSP.
5. **Large Result Safety:** Never serialize 50,000+ rows in a single Tauri IPC payload; serve grid rows via windowed fetches from `ResultStore` and stream CSV/JSON exports directly from Rust to disk.
6. **`maximumBytesBilled` Guard Convention:** `None` inherits `settings.defaultMaxBytesBilled`, a positive integer enforces a byte cap, and `-1` explicitly disables the guard (Unlimited) for that tab or run.
7. **Theme Sync:** UI CSS variables in `src/styles/globals.css` (`html.light` / `html.dark`) and Monaco themes (`betterquery-dark` / `betterquery-light`) stay synchronized via `useSettingsStore` and native DWM title bar coloring via `window_theme.rs`.
8. **Version Synchronization & Packaging:** Keep `"version"` synchronized across `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, and `packaging/msix/AppxManifest.xml` (verified by `pnpm check:versions` / `scripts/check-versions.ps1`). CI and release workflows live in `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `packaging/msix/`, and `packaging/winget/`.

---

## Dev, Build & Verification Commands (Windows PowerShell)

Ensure `%USERPROFILE%\.cargo\bin` is on `PATH` when invoking Cargo or Tauri CLI.

- **Install JS dependencies:**
  ```powershell
  pnpm install
  ```
- **Run full desktop app in dev mode:**
  ```powershell
  pnpm tauri dev
  ```
- **Frontend typecheck & unit tests:**
  ```powershell
  pnpm typecheck
  pnpm test
  ```
- **Frontend production bundle:**
  ```powershell
  pnpm build
  ```
- **Rust unit tests & Clippy lints:**
  ```powershell
  cargo test --manifest-path src-tauri/Cargo.toml
  cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
  ```
- **Build Windows x64 binary & installers (`.msi` + `-setup.exe`):**
  ```powershell
  pnpm tauri build --target x86_64-pc-windows-msvc
  ```

---

## Verification & Quality Rules

- Every parser, decoder, cost/byte calculation, credential parser, and SQLite migration must have unit tests.
- Never report a milestone or change complete until `cargo test`, `cargo clippy --all-targets -- -D warnings`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `cargo build` all succeed with exit code `0`.

# BetterQuery

A fast, modern **Windows 10/11 (x64)** desktop IDE for **Google BigQuery**, built with **Tauri v2** (Rust backend + React 19 + TypeScript + Vite + Tailwind CSS v4), **Monaco Editor**, and an embedded **SQLite** metadata & workspace cache.

---

## Features

### Authentication & Connection Management
- **Google Application Default Credentials (ADC):** Zero-friction default resolving `GOOGLE_APPLICATION_CREDENTIALS` or `%APPDATA%\gcloud\application_default_credentials.json` (supporting both `authorized_user` and `service_account` formats).
- **Service Account JSON:** Load any `.json` key file; only the file path is stored in SQLite while RS256 JWTs are signed on demand.
- **Browser OAuth2 (PKCE):** Built-in desktop OAuth2 flow with loopback callback, sensible default Client ID (overridable per profile in Connection Settings), and refresh tokens + custom client secrets stored securely in **Windows Credential Manager** via `keyring`.
- **Multiple Connection Profiles:** Create, duplicate, name, delete, and switch between Dev / Staging / Prod profiles directly from Connection Settings or the Header Bar quick switcher.
- **Multi-Project Configuration:** Configure your default billing project, default processing location (`US`, `EU`, regional locations), and a list of visible GCP projects.

### SQL Editor, Dry Runs & Cost Safety
- **Multi-Tab Monaco Editor:** Independent Monaco models per tab preserving cursor position, scroll state, and undo history, with BigQuery Standard SQL syntax highlighting and configurable `sql-formatter` beautification (`Ctrl+Shift+F`, including keyword/function casing, indent width, comma style, and advanced JSON config overrides with live preview).
- **Plain-Text SQL Markdown Notes (`/*md ... */`):** Write standalone `/*md ... */` Markdown blocks rendered as interactive cards (headings, tables, callouts, links, and toggleable checkboxes) while keeping scripts 100% plain-text SQL—click anywhere on a card to edit at the exact cursor offset, toggle with `Alt+M`, or wrap with `Ctrl+Shift+M`.
- **Named Query Parameters (`@param`) & Query Cache Toggle:** Auto-detects `@param` references in your SQL for one-click scalar and `ARRAY<T>` parameter configuration (applied to both dry runs and executions), paired with a per-tab **Cache On / No Cache** toggle for benchmarking.
- **Smart Execution (`Ctrl+Enter`):** Runs the highlighted selection if present, or automatically isolates and executes the single statement under your cursor (respecting strings, backticks, comments, `CASE ... END`, and `BEGIN ... END;` scripting blocks). Multi-`SELECT` scripts automatically open numbered result tabs (`Result 1`, `Result 2`, ...). Use `Ctrl+Shift+Enter` to run an entire multi-statement script, and cancel running jobs at any time.
- **Live Dry-Run Cost & Inline Diagnostics:** Automatic debounced dry runs (`dryRun: true`, `useQueryCache: false`) plus manual trigger (`Ctrl+Shift+D`) display formatted bytes processed and estimated on-demand USD cost (configurable `$/TiB`, defaulting to `$6.25/TiB`), surface BigQuery `[line:col]` errors as inline Monaco red squiggles, and offer 1-click error copying across dry runs, query results, and history.
- **Restricted Column / Policy-Tag Alerts:** Automatically parses BigQuery fine-grained access control errors into a scannable per-policy-tag breakdown with 1-click **Copy `EXCEPT(...)`** snippets and inline highlighting of restricted columns in the SQL editor.
- **`maximumBytesBilled` Safety Guard:** Configurable global default and per-tab override (including explicit `Unlimited` bypass) with dry-run warning indicators and a pre-flight confirmation dialog before scanning past your cap.
- **Default Row Limit Safety Net:** Configurable global and per-tab default row cap (defaulting to `200` rows) automatically appended to `SELECT` queries that lack an outer `LIMIT`, shown as an interactive `Auto LIMIT` badge in the toolbar with one-click **Run Unlimited** bypass.
- **Execution Telemetry & History:** Displays elapsed time, bytes processed, bytes billed, cache hit indicator, and a clickable Job ID linking directly to Google Cloud Console, backed by a filterable **History** tab (`All`, `Success`, `Failed`, `Cached`, `Cancelled`) and a **Job History Usage & Spend Stats** modal (hourly Today chart, multi-day trends, spend/GB totals, and heaviest queries).

### BigQuery Session Mode (Per Tab)
- Arm **Session Mode** per tab and choose a processing location; once the first query runs with `createSession: true`, the returned `session_id` is captured and the tab's location selector locks.
- Subsequent queries **and dry runs** in that tab automatically attach `connectionProperties: [{ "key": "session_id", "value": "<id>" }]` so temp tables and session variables persist across runs.
- Session Mode preference carries across new tabs during an active app session (and resets cleanly on app restart). Click **End Session** in the tab bar to run `CALL BQ.ABORT_SESSION();` and unlock the location.

### Virtualized Results Grid & Export
- **50,000+ Row Virtual Grid:** Powered by `@tanstack/react-table` v8 and `@tanstack/react-virtual` backed by windowed reads and server-side sorting from Rust's `ResultStore`.
- **Expandable `RECORD` / `STRUCT` Columns & Compact Type Headers:** Nested `STRUCT` columns appear initially as compact `RECORD` cells that expand inline into grouped multi-row headers, backed by path-aware sorting/filtering/stats, compact 2-line column type headers, and a slide-over drawer (`Tree`, `Table`, and `Raw JSON` views for `ARRAY` / `RECORD` / `JSON` values).
- **Clipboard, Calculations Drawer & Streaming Export:** Cell/range selection (`Ctrl+C` values-only TSV, `Ctrl+Shift+C` with headers, Copy JSON, and **Copy as Markdown** for pasting result tables into `/*md ... */` notes or PRs), a live **Calculations** drawer (`SUM`, `AVERAGE`, `MEDIAN`, `STD DEV`, `MIN`, `MAX`, `% of Column Total`, and counts), and native Save dialogs streaming CSV, JSON array, and NDJSON directly from Rust to disk.
- **Direct CSV / Excel / Parquet Uploader:** Stream local CSV, TSV, Excel (`.xlsx`/`.xls`/`.xlsb` with sheet selector), or Parquet files directly into permanent BigQuery tables or `_SESSION` temp tables with live progress, cancellation, and OS drag-and-drop.

### Scale-First Multi-Project Explorer, `Ctrl+K` Search, Object Inspector & Favourites
- **Built for Large Environments:** Two-phase bounded-concurrency background metadata indexer (`datasets.list` followed by `12`-worker `tables.list` + `routines.list` batched into SQLite transactions) with live progress and cancellation, designed for thousands of datasets and tens of thousands of objects.
- **Object Inspector (`Ctrl+Click`):** Inspect any table, view, materialized view, external table, snapshot, or routine from the Explorer context menu or by `Ctrl+Click`ing its name in the SQL editor—featuring expandable/collapsible `STRUCT` trees, parent-preserving column search, data types, partition/cluster/primary-key/policy-tag indicators, formatted DDL, and underlying tables for views.
- **Instant Cross-Project Search & Automatic Schema Prefetching:** External-content SQLite FTS5 (`search_catalog` + `resource_search_fts`) powers `<25ms` search across all indexed projects via both `Ctrl+K` Quick Search and Explorer filter. Referenced table schemas prefetch automatically when added to the SQL editor, with configurable schema vs. alphabetical column autocomplete order.
- **Dedicated Favourites & SQL Templates (`Ctrl+Alt+Space`):** Dedicated **Favourites** sidebar panel with search, folders/subfolders, reusable SQL template snippets (supporting trigger prefixes and Monaco `${1:...}` tabstops), and **Export / Import JSON** portability.

### Optional GitHub Copilot Integration
- **Unobtrusive, Metadata-Only AI Assistant:** Disabled by default with zero background overhead until enabled in **Settings → GitHub Copilot**, powered by the official `@github/copilot-language-server`.
- **Inline Ghost Text & Collapsible Chat (`Ctrl+Shift+I`):** Low-latency schema-aware inline SQL suggestions (`0ms` default debounce, `Tab` to accept, `Ctrl+Right` word-by-word, `Alt+\` manual trigger) plus a collapsible Markdown Chat drawer showing transparent context pills, quota `%` used, subtle per-message credits, side-by-side Monaco Diff Preview, pre-accept BigQuery Dry-Run byte/cost comparison, and 1-click **Ask Copilot** error fixes. **Table row data is never shared**—only SQL text and schema metadata.

### Local Files & Workspace Folders
- **VS Code–Style Files Explorer (`Ctrl+Shift+E`):** Separate **Explorer**, **Favourites**, and **Files** sidebar views with folder expand/collapse indicators, native folder picker (`Ctrl+Shift+O`), direct **Open Path** bar (supporting local drives and `\\server\share` UNC paths), remembered recent folders, and recursive file filtering.
- **File & Folder Operations:** Create new `.sql` scripts, arbitrary files, and folders inline; rename (`F2`) and delete entries with confirmation; copy full/relative paths; and reveal items directly in Windows Explorer.
- **Direct Disk Save & Dirty Tracking:** Click `.sql` and text files to open them in deduplicated editor tabs with dynamic Monaco language highlighting and a relative path breadcrumb, save directly to disk (`Ctrl+S` / `Ctrl+Shift+S`), reload external changes, and guard unsaved changes (`●`) before closing dirty tabs or exiting the app.

### Themes, Layout & Updates
- **Dark, Dark Modern, Light, and System Themes:** Synchronized Tailwind CSS v4 UI tokens, Monaco Editor themes, and native Windows title bar coloring, with persisted sidebar/editor layout and an on-demand **Check for Updates** panel under **Settings → About**.

---

## Project Structure

```text
BetterQuery/
├── AGENTS.md                           # Architecture invariants & dev/test conventions
├── package.json                        # Frontend scripts & dependencies (pnpm)
├── vite.config.ts                      # Vite 6 + Rollup vendor chunk configuration
├── scripts/
│   └── check-versions.ps1              # Cross-manifest version alignment verifier
├── .github/workflows/
│   ├── ci.yml                          # Push/PR verification workflow
│   └── release.yml                     # Windows x64 MSI/NSIS/MSIX release CI workflow
├── packaging/
│   ├── msix/                           # Microsoft Store AppxManifest.xml & build-msix.ps1
│   └── winget/                         # Winget v1.6.0 manifests & update-manifests.ps1
├── src/                                # React + TypeScript Frontend
│   ├── App.tsx                         # Main IDE shell, persisted layout & shortcuts
│   ├── types/ipc.ts                    # TypeScript DTOs mirroring Rust IPC payloads
│   ├── styles/globals.css              # Tailwind v4 + Light/Dark theme CSS variables
│   ├── lib/
│   │   ├── tauri-api.ts                # Typed invoke() wrappers
│   │   ├── format.ts                   # IEC bytes, USD cost, and duration formatters
│   │   ├── monaco.ts                   # Selective Monaco ESM entrypoint (SQL/JSON/YAML/MD)
│   │   ├── bq-sql-language.ts          # Local Monaco workers, tokenizer & themes
│   │   ├── bq-sql-context.ts           # SQL table-reference & cursor context parser
│   │   ├── bq-query-params.ts          # @param detection & parameter helpers
│   │   ├── bq-autocomplete.ts          # Schema-aware Monaco CompletionItemProvider
│   │   ├── bq-diagnostics.ts           # BigQuery error -> Monaco squiggle mapper
│   │   ├── bq-statement-splitter.ts    # BigQuery statement splitter for Ctrl+Enter
│   │   ├── bq-sql-formatter.ts         # sql-formatter BigQuery engine & custom JSON config
│   │   ├── copilot-quota.ts            # Copilot quota & per-message credit formatters
│   │   ├── explorer-filter-tree.ts     # Hierarchical Explorer search tree builder
│   │   ├── workspace-layout.ts         # Persisted sidebar & pane ratio helpers
│   │   └── path-utils.ts               # Windows drive/UNC path & language helpers
│   ├── store/
│   │   ├── useAuthStore.ts             # Multi-profile auth, ADC & OAuth2 actions
│   │   ├── useWorkspaceStore.ts        # Tabs, sessions, dry runs, @params, execution & closes
│   │   ├── useExplorerStore.ts         # Virtualized tree state, sync progress & favourites
│   │   ├── useFilesStore.ts            # Workspace folder tree, search & file CRUD state
│   │   ├── useCopilotStore.ts          # Optional GitHub Copilot LSP & chat drawer state
│   │   └── useSettingsStore.ts         # Pricing rate, guards, formatter, Copilot & theme state
│   └── components/
│       ├── HeaderBar.tsx               # Top bar (profile switcher, auth, Ctrl+K, Copilot, theme)
│       ├── ConnectionModal.tsx         # Multi-profile ADC / Service Account / OAuth2 setup
│       ├── SettingsModal.tsx           # Settings categories + About / Check for Updates
│       ├── ShortcutsModal.tsx          # Keyboard shortcuts reference
│       ├── ui/                         # ErrorBoundary, ContextMenu, ToastHost
│       ├── copilot/                    # CopilotChatPanel, SqlDiffPreviewOverlay
│       ├── editor/                     # TabBar, EditorToolbar (@params/Cache), SqlEditor,
│       │                               # CostGuardModal, UnsavedChangesModal
│       ├── files/                      # FileExplorer (folder tree, direct path bar & CRUD)
│       ├── results/                    # ResultsPanel, VirtualDataGrid, CellValueRenderer,
│       │                               # NestedValueDrawer, ExportMenu, QueryHistoryTab
│       └── explorer/                   # DatabaseExplorer, FavouritesSection, ResourceTree,
│                                       # SchemaPreviewPanel, QuickSearchModal, ObjectInspectorModal
└── src-tauri/                          # Rust Backend (Tauri v2)
    ├── Cargo.toml                      # Dependencies + optimized LTO release profile
    ├── tauri.conf.json                 # CSP, Windows x64 WiX MSI & NSIS configuration
    ├── capabilities/default.json
    ├── icons/
    └── src/
        ├── lib.rs, state.rs & window_theme.rs # Tauri setup, AppState & DWM titlebar sync
        ├── error.rs                    # Structured IPC error types
        ├── auth/                       # ADC, Service Account JWT, OAuth2 PKCE & keyring
        ├── bigquery/                   # REST v2 client, jobs, @params, metadata, decoder & limit rewriter
        ├── copilot/                    # Copilot LSP manager, chat streaming & schema context
        ├── fs_workspace/               # Local/UNC folder browsing, search & file I/O
        ├── results/                    # Buffered ResultStore & streaming CSV/JSON exporters
        ├── indexer/                    # Bounded-concurrency background metadata sync
        ├── db/                         # Bundled SQLite (%APPDATA%), migrations & repositories
        └── commands/                   # Thin Tauri IPC command adapters
```

---

## Building from Source (Windows 10/11 x64)

### Prerequisites
- **Windows 10 or Windows 11 (x64)**
- **Microsoft Visual Studio 2022 Build Tools** with the *Desktop development with C++* (`MSVC x64/x86`) workload
- **Microsoft Edge WebView2 Runtime** (pre-installed on Windows 11 and modern Windows 10)
- **Rust** (`stable-x86_64-pc-windows-msvc` via [rustup](https://rustup.rs/))
- **Node.js** (v20+) and **pnpm** (`npm i -g pnpm`)
- *(Optional)* **Google Cloud CLI (`gcloud`)** if using Application Default Credentials via `gcloud auth application-default login`

### Setup & Development

```powershell
# 1. Install JavaScript dependencies
pnpm install

# 2. Launch BetterQuery in development mode (Vite HMR + Rust backend)
pnpm tauri dev
```

### Running Tests & Checks

```powershell
# Verify manifest version alignment across package.json, Cargo.toml, tauri.conf.json & MSIX
pnpm check:versions

# Frontend TypeScript check & Vitest unit tests
pnpm typecheck
pnpm test

# Rust unit tests & Clippy lints
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

### Building Windows Installers (`.msi` & `-setup.exe`)

```powershell
pnpm tauri build --target x86_64-pc-windows-msvc
```

Installers are written to:
- `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msi/BetterQuery_<version>_x64_en-US.msi`
- `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/BetterQuery_<version>_x64-setup.exe`

*(Optional)* To bake custom default Browser OAuth2 desktop credentials into a release build, set `BETTERQUERY_OAUTH_CLIENT_ID` and `BETTERQUERY_OAUTH_CLIENT_SECRET` in the build environment before running `pnpm tauri build`.

See [packaging/winget/README.md](packaging/winget/README.md) for stamping installer checksums, validating Winget manifests (`winget validate --manifest packaging\winget\manifests`), and automated WinGet publishing.

## Installation (Windows 10/11 x64)

```powershell
winget install BetterQuery.BetterQuery -s msstore
```

If the above returns no package found, tye:

```powershell
winget install --id 9PF8J6GW2Z0D --exact -s msstore
```

`.msi` and `-setup.exe` installers (plus `SHA256SUMS.txt`) are also published on [GitHub Releases](https://github.com/ZacLanghorne/BetterQuery/releases). Note that initial GitHub/WinGet releases are currently unsigned while Microsoft Store (MSIX) publishing is pending, so Windows SmartScreen may show a warning on first run.

## Privacy Policy

See [PRIVACY.md](PRIVACY.md) for details on local-only storage (`%APPDATA%` / Windows Credential Manager) and direct Google Cloud API connections.

---

## Getting Started

1. **Authenticate with Google Cloud:**
   - **Fastest (ADC):** Run `gcloud auth application-default login` in a terminal, then launch BetterQuery.
   - **Service Account / OAuth2:** Click the connection button in the top bar (next to the BetterQuery logo) to pick a Service Account JSON key file or sign in with Google via Browser OAuth2.
2. **Configure Projects & Location:**
   - In Connection Settings, enter your **Default Billing Project ID**, choose your **Default Processing Location** (e.g., `US` or `EU`), and list any **Visible GCP Projects** (comma-separated, e.g. `my-analytics-prod, bigquery-public-data`).
   - Click **Test Connection** to verify access, then **Save Profile**.
3. **Index Metadata for Instant Search & Autocomplete:**
   - Click the **Refresh** icon in the Explorer sidebar header to sync datasets and tables across your configured projects into the local SQLite FTS5 cache.
4. **Run Your First Query:**
   - Write SQL in the editor (dry-run byte and USD estimates appear live in the toolbar) and press `Ctrl+Enter` to run the statement under your cursor or highlighted selection.

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl + Enter` | Run highlighted selection or statement under cursor |
| `Ctrl + Shift + Enter` | Run entire script in active tab |
| `Ctrl + Shift + D` | Trigger BigQuery dry-run estimate & validation |
| `Ctrl + Shift + F` | Format BigQuery Standard SQL |
| `Ctrl + Alt + Space` | Insert favourite SQL template / snippet at cursor |
| `Ctrl + Click` | Inspect table, view, or routine under cursor |
| `Ctrl + Shift + I` | Toggle GitHub Copilot Chat drawer |
| `Alt + \` | Trigger Copilot inline suggestion manually |
| `Ctrl + K` | Open cross-project fuzzy Quick Search |
| `Ctrl + B` | Toggle sidebar |
| `Ctrl + Shift + E` | Open / focus Local Files sidebar |
| `Ctrl + O` | Open SQL file from disk |
| `Ctrl + Shift + O` | Open workspace folder |
| `Ctrl + S` | Save active tab to disk |
| `Ctrl + Shift + S` | Save active tab as new file |
| `Ctrl + T` | Open a new query tab |
| `Ctrl + W` | Close the active query tab |
| `Ctrl + Tab` / `Ctrl + Shift + Tab` | Cycle to next / previous tab |
| `Ctrl + ,` | Open Workspace Settings |
| `Ctrl + /` | Open Keyboard Shortcuts reference |

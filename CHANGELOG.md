# Changelog

All notable changes to BetterQuery are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-10

### Added
- **Enterprise-Safe Update Alerts & WinGet Upgrade Flow**:
  - Added a 24-hour throttled background release check on startup (toggleable in **Settings → About**, silent when offline or airgapped).
  - Added a non-intrusive `Update vX.Y.Z` header pill and synchronized **Settings → About** card displaying release notes, current install channel (`WinGet / Store` vs `Standalone`, detected via `GetCurrentPackageFamilyName`), and a **Skip version** option.
  - Added an **Upgrade with WinGet** launcher that verifies `winget.exe` availability and opens a detached PowerShell terminal running `winget upgrade --id 9PF8J6GW2Z0D --source msstore` (or `BetterQuery.BetterQuery` for unpackaged installs), along with a one-click copyable WinGet command, unsaved-file **Save All** guardrail, and direct **GitHub Release** fallback for environments where the Microsoft Store UI is blocked.
- **In-App `gcloud` ADC Login**: Added **Run gcloud ADC Login** (`gcloud auth application-default login`) directly to the header connection dropdown menu and the Connection & Authentication modal, with live progress and automatic token cache refresh.
- **Cross-Project "Search all projects" Toggle**: Added a BigQuery Studio–style switch in the Data Explorer sidebar and Quick Search (`Ctrl+K`) to query Google Cloud Dataplex Universal Catalog alongside local caches, with standalone-project fallback and one-click `+ Add` / `+ Pin` for unadded projects.
- **Drag & Drop Files from Windows Explorer**: Drag local files directly from Windows Explorer into single or split editor panes to open them as disk-backed tabs (focusing already-open files in place without moving them across panes) via a native WebView2 file-drop bridge that preserves all in-app HTML5 drag-and-drop.
- **Middle-Click to Close Editor & Result Tabs**: Middle-clicking any editor tab closes it cleanly (preserving unsaved-changes confirmation prompts) without triggering autoscroll, matching result tab behavior.
- **Renameable Result Tabs**: Double-click any result tab or right-click → **Rename Result Tab** to set a custom tab label inline.
- **Locked Row Number Gutter**: Pinned the `#` select-all cell, filter gutter cell, and row number column to the left side of the results grid during horizontal scrolling, with updated keyboard `scrollCellIntoView` bounds.
- **Query Running Overlay & Grid Loading Bar**: Added a translucent grey-out overlay with a spinner, live elapsed timer, and inline **Cancel** button over the results pane while a query executes, plus a subtle top progress indicator during local sort/filter refreshes.
- **SQL IntelliSense Autocomplete Debounce**: Added **Auto-Complete Delay (ms)** (`0–2,000 ms`, default `0 ms`) under **Settings → Editor**, wired to Monaco `quickSuggestionsDelay` and cancellation-aware trigger-character debouncing while keeping manual `Ctrl+Space` instant.

### Changed
- **Results Grid Copy Shortcuts**: `Ctrl+C` now copies selected cell **values only** (TSV), while `Ctrl+Shift+C` copies selected cells **with column headers** (reflected across grid shortcuts, cell context menu, vertical tool rail, and the Keyboard Shortcuts modal).
- **Draft-First GitHub Release Workflow**: Tagged releases now build installers cleanly and upload a **Draft** GitHub Release populated from `CHANGELOG.md`, deferring automatic `microsoft/winget-pkgs` publication until the release is published after Microsoft Store certification.

### Fixed
- **GitHub Copilot Multi-Statement Diff Safety**: Scoped statement-level edits (`-- betterquery-edit: statement` / `lines`) to replace only the target statement range instead of overwriting preceding queries, increased script context retention to 24,000 characters, scrolled diff previews to the edited line, and added an amber warning banner when a full-script replacement drops more than 30% of lines.
- **Files Panel False "Already Exists" Error**: Guarded inline file creation and rename commits against `Enter` + `onBlur` double-submission races caused when opening a newly created file shifts focus to Monaco.
- **Dataplex Catalog `411 Length Required`**: Explicitly attached `Content-Length: 0` on empty-body `POST` requests to `locations/global:searchEntries`.

## [1.0.0] - 2026-12-04

### Added
- Split-pane SQL editor with drag-to-split tabs, BigQuery Standard SQL diagnostics, formatting, and dry-run byte/cost estimation.
- GitHub Copilot inline completions and Chat drawer with schema-aware context, Enterprise Server URI support, and quota summary.
- Local workspace Files explorer, Favorites folders/snippets, named query parameters, query cache toggle, multi-result tabs for SQL scripts, theme modes (`Dark`, `Dark Modern`, `Light`, `System`), and virtualized 50,000+ row results grid with CSV/JSON/NDJSON streaming export.
- CI & automated Windows MSI, NSIS, Microsoft Store MSIX, and WinGet release pipelines.

## [0.2.0] - 2026-11-28

### Added
- Microsoft Store MSIX packaging pipeline, `PRIVACY.md`, custom SQL formatter options, and Copilot / theme refinements.

## [0.1.0] - 2026-11-20

### Added
- Initial desktop release of BetterQuery built on Tauri v2, Rust, React, TypeScript, Monaco Editor, and SQLite.

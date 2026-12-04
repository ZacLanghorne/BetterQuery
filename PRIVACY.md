# Privacy Policy for Better Query

*Effective date: December 4, 2026*

Better Query (`BetterQuery.BetterQuery`) is a local-first Windows desktop IDE for Google BigQuery. Your privacy is straightforward: **Better Query does not collect, sell, rent, or transmit your personal data, SQL queries, query results, schemas, or credentials to the developer or any third-party analytics service.**

## 1. Data We Do Not Collect

Better Query operates no developer-hosted backend servers and includes **no** telemetry, crash-reporting trackers, usage analytics, or advertising SDKs.

## 2. Direct Connections to Google Cloud / BigQuery, GitHub Releases & Optional Copilot

- **Google Cloud / BigQuery:** When you authenticate and execute queries, browse datasets, or export schemas, Better Query communicates **directly** from your device with official Google Cloud and Google OAuth2 APIs (`*.googleapis.com`, `accounts.google.com`, `oauth2.googleapis.com`) using credentials you explicitly configure. Those requests are governed by your Google Cloud / Google Account agreements and [Google's Privacy Policy](https://policies.google.com/privacy).
- **On-Demand Update Check (Manual Only):** Only when you explicitly click **Check for Updates** under **Settings → About**, Better Query sends a read-only HTTPS GET request from the backend to GitHub's public Releases API (`https://api.github.com/repos/ZacLanghorne/BetterQuery/releases/latest`) containing only the `BetterQuery/<version>` User-Agent header. No background update checks or telemetry are sent.
- **Optional GitHub Copilot Integration (Disabled by Default):** If you explicitly enable GitHub Copilot and sign in with your GitHub account inside Better Query, the local `@github/copilot-language-server` connects directly to GitHub's Copilot services under your GitHub account and GitHub Enterprise settings. Better Query shares **only** active SQL script text, optional error diagnostics, and BigQuery **schema metadata** (column names, data types, descriptions, partitioning/clustering, and view definitions)—**query results and table row data are never sent to Copilot**. You can disable metadata sharing, view definitions, or Copilot entirely at any time in **Settings**.

## 3. Data Stored Locally on Your Device

All application state remains on your Windows PC:

- **Workspace, Settings & Metadata Cache (`%APPDATA%`):** Connection profile configuration (project IDs, default location, and optional Service Account JSON file path), editor tabs, favourites, query history, UI preferences, and cached BigQuery project/dataset/table metadata are stored in a local SQLite database inside your Windows application data folder.
- **Credentials & Tokens:**
  - **OAuth2 PKCE refresh tokens & custom OAuth2 client secrets** (when configured) are stored securely in **Windows Credential Manager** via the native OS keyring, never in SQLite.
  - **Application Default Credentials (ADC)** or **Service Account JSON keys** are read locally on demand only when selected by you. Neither private keys nor refresh tokens leave your machine except to authenticate directly with Google.
- **Local Workspace Files:** When you open a local folder or file in the Files sidebar or save/export `.sql`, `.csv`, `.json`, or `.ndjson` files, Better Query reads and writes only the paths you explicitly choose.

## 4. Deleting Your Data

You can remove all locally stored data at any time by:
1. Signing out of OAuth2 accounts inside **Connection Settings** (which removes saved tokens from Windows Credential Manager), and
2. Uninstalling Better Query or deleting its local application data directory under `%APPDATA%`.

## 5. Children's Privacy

Better Query is a developer tool intended for database engineers and analysts and does not knowingly collect personal information from anyone, including children under 13.

## 6. Changes to This Policy

Updates to this Privacy Policy will be published in this repository at `PRIVACY.md` alongside the updated effective date.

## 7. Contact

If you have questions about this Privacy Policy, please open an issue at:
https://github.com/ZacLanghorne/BetterQuery/issues

-- Initial SQLite schema for BetterQuery (v1)

CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

-- Connection profiles (secrets NEVER stored here; OAuth refresh tokens belong in Windows Credential Manager)
CREATE TABLE IF NOT EXISTS profiles (
    id                    TEXT PRIMARY KEY,
    name                  TEXT NOT NULL,
    auth_type             TEXT NOT NULL CHECK (auth_type IN ('adc', 'service_account', 'oauth_pkce')),
    service_account_path  TEXT,
    oauth_client_id       TEXT,
    oauth_client_secret   TEXT,
    oauth_account_email   TEXT,
    billing_project_id    TEXT NOT NULL DEFAULT '',
    default_location      TEXT NOT NULL DEFAULT 'US',
    visible_projects_json TEXT NOT NULL DEFAULT '[]',
    is_active             INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    updated_at            INTEGER NOT NULL
);

-- Multi-tab workspace state (Session Mode runtime state is intentionally NOT persisted across restarts)
CREATE TABLE IF NOT EXISTS tabs (
    id                 TEXT PRIMARY KEY,
    profile_id         TEXT REFERENCES profiles(id) ON DELETE CASCADE,
    title              TEXT NOT NULL,
    sql_content        TEXT NOT NULL DEFAULT '',
    sort_order         INTEGER NOT NULL,
    location           TEXT NOT NULL DEFAULT 'US',
    max_bytes_billed   INTEGER,
    is_active          INTEGER NOT NULL DEFAULT 0,
    updated_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS query_history (
    id                 TEXT PRIMARY KEY,
    profile_id         TEXT REFERENCES profiles(id) ON DELETE SET NULL,
    tab_id             TEXT,
    job_id             TEXT,
    billing_project_id TEXT NOT NULL,
    location           TEXT,
    session_id         TEXT,
    sql_text           TEXT NOT NULL,
    status             TEXT NOT NULL CHECK (status IN ('success', 'error', 'cancelled')),
    error_message      TEXT,
    elapsed_ms         INTEGER NOT NULL,
    bytes_processed    INTEGER,
    bytes_billed       INTEGER,
    cache_hit          INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL,
    row_count          INTEGER,
    started_at         INTEGER NOT NULL,
    finished_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_query_history_started_at ON query_history(started_at DESC);

CREATE TABLE IF NOT EXISTS cached_projects (
    project_id     TEXT PRIMARY KEY,
    friendly_name  TEXT,
    last_synced_at INTEGER,
    sync_status    TEXT NOT NULL DEFAULT 'idle',
    sync_error     TEXT
);

CREATE TABLE IF NOT EXISTS cached_datasets (
    project_id     TEXT NOT NULL REFERENCES cached_projects(project_id) ON DELETE CASCADE,
    dataset_id     TEXT NOT NULL,
    location       TEXT,
    description    TEXT,
    last_synced_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, dataset_id)
);

CREATE TABLE IF NOT EXISTS cached_resources (
    project_id        TEXT NOT NULL,
    dataset_id        TEXT NOT NULL,
    resource_name     TEXT NOT NULL,
    resource_type     TEXT NOT NULL CHECK (
        resource_type IN ('TABLE', 'VIEW', 'MATERIALIZED_VIEW', 'EXTERNAL', 'SNAPSHOT', 'ROUTINE')
    ),
    routine_type      TEXT,
    description       TEXT,
    num_rows          INTEGER,
    num_bytes         INTEGER,
    partitioning_info TEXT,
    clustering_fields TEXT,
    schema_loaded_at  INTEGER,
    last_synced_at    INTEGER NOT NULL,
    PRIMARY KEY (project_id, dataset_id, resource_name),
    FOREIGN KEY (project_id, dataset_id)
        REFERENCES cached_datasets(project_id, dataset_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS cached_columns (
    project_id    TEXT NOT NULL,
    dataset_id    TEXT NOT NULL,
    resource_name TEXT NOT NULL,
    column_path   TEXT NOT NULL,
    ordinal_pos   INTEGER NOT NULL,
    data_type     TEXT NOT NULL,
    mode          TEXT NOT NULL,
    description   TEXT,
    PRIMARY KEY (project_id, dataset_id, resource_name, column_path),
    FOREIGN KEY (project_id, dataset_id, resource_name)
        REFERENCES cached_resources(project_id, dataset_id, resource_name) ON DELETE CASCADE
);

CREATE VIRTUAL TABLE IF NOT EXISTS resource_search_fts USING fts5(
    fqn,
    project_id,
    dataset_id,
    resource_name,
    resource_type,
    description,
    tokenize = 'unicode61 tokenchars ''_-'''
);

CREATE TABLE IF NOT EXISTS favourites (
    id            TEXT PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('project', 'dataset', 'table', 'view', 'routine')),
    project_id    TEXT NOT NULL,
    dataset_id    TEXT,
    resource_name TEXT,
    label         TEXT,
    created_at    INTEGER NOT NULL,
    UNIQUE (kind, project_id, dataset_id, resource_name)
);
CREATE INDEX IF NOT EXISTS idx_favourites_created ON favourites(created_at DESC);

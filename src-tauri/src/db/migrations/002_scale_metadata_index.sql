-- Scale-first metadata indexes & external-content FTS5 search index (v2)

CREATE INDEX IF NOT EXISTS idx_cached_datasets_project
    ON cached_datasets(project_id, dataset_id);

CREATE INDEX IF NOT EXISTS idx_cached_resources_dataset
    ON cached_resources(project_id, dataset_id, resource_type, resource_name);

CREATE INDEX IF NOT EXISTS idx_cached_columns_resource
    ON cached_columns(project_id, dataset_id, resource_name, ordinal_pos);

-- Track when a dataset's table/routine list was last synced independently of dataset discovery
ALTER TABLE cached_datasets ADD COLUMN resources_synced_at INTEGER;

-- Replace standalone FTS5 table with external-content FTS5 backed by search_catalog
DROP TABLE IF EXISTS resource_search_fts;

CREATE TABLE IF NOT EXISTS search_catalog (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    fqn           TEXT NOT NULL,
    project_id    TEXT NOT NULL,
    dataset_id    TEXT NOT NULL,
    resource_name TEXT NOT NULL DEFAULT '',
    resource_type TEXT NOT NULL,
    description   TEXT NOT NULL DEFAULT '',
    UNIQUE (project_id, dataset_id, resource_name, resource_type)
);

CREATE INDEX IF NOT EXISTS idx_search_catalog_dataset
    ON search_catalog(project_id, dataset_id);

CREATE INDEX IF NOT EXISTS idx_search_catalog_name
    ON search_catalog(resource_name COLLATE NOCASE);

CREATE VIRTUAL TABLE resource_search_fts USING fts5(
    fqn,
    project_id,
    dataset_id,
    resource_name,
    resource_type,
    description,
    content = 'search_catalog',
    content_rowid = 'id',
    prefix = '2 3',
    tokenize = 'unicode61 tokenchars ''_-'''
);

CREATE TRIGGER trg_search_catalog_ai AFTER INSERT ON search_catalog BEGIN
    INSERT INTO resource_search_fts(rowid, fqn, project_id, dataset_id, resource_name, resource_type, description)
    VALUES (new.id, new.fqn, new.project_id, new.dataset_id, new.resource_name, new.resource_type, new.description);
END;

CREATE TRIGGER trg_search_catalog_ad AFTER DELETE ON search_catalog BEGIN
    INSERT INTO resource_search_fts(resource_search_fts, rowid, fqn, project_id, dataset_id, resource_name, resource_type, description)
    VALUES ('delete', old.id, old.fqn, old.project_id, old.dataset_id, old.resource_name, old.resource_type, old.description);
END;

CREATE TRIGGER trg_search_catalog_au AFTER UPDATE ON search_catalog BEGIN
    INSERT INTO resource_search_fts(resource_search_fts, rowid, fqn, project_id, dataset_id, resource_name, resource_type, description)
    VALUES ('delete', old.id, old.fqn, old.project_id, old.dataset_id, old.resource_name, old.resource_type, old.description);
    INSERT INTO resource_search_fts(rowid, fqn, project_id, dataset_id, resource_name, resource_type, description)
    VALUES (new.id, new.fqn, new.project_id, new.dataset_id, new.resource_name, new.resource_type, new.description);
END;

PRAGMA foreign_keys = OFF;
BEGIN;

CREATE TABLE favourites_new (
    id            TEXT PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('project', 'dataset', 'table', 'view', 'routine', 'query')),
    project_id    TEXT NOT NULL DEFAULT '',
    dataset_id    TEXT,
    resource_name TEXT,
    label         TEXT,
    folder_id     TEXT REFERENCES favourite_folders(id) ON DELETE SET NULL,
    sql_text      TEXT,
    created_at    INTEGER NOT NULL
);

INSERT INTO favourites_new (id, kind, project_id, dataset_id, resource_name, label, folder_id, sql_text, created_at)
SELECT id, kind, project_id, dataset_id, resource_name, label, folder_id, NULL, created_at
FROM favourites;

DROP TABLE favourites;
ALTER TABLE favourites_new RENAME TO favourites;

CREATE INDEX IF NOT EXISTS idx_favourites_created ON favourites(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_favourites_folder ON favourites(folder_id);

COMMIT;
PRAGMA foreign_keys = ON;

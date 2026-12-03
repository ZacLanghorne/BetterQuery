CREATE TABLE IF NOT EXISTS favourite_folders (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_favourite_folders_order
    ON favourite_folders(sort_order ASC, name ASC);

ALTER TABLE favourites
    ADD COLUMN folder_id TEXT REFERENCES favourite_folders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_favourites_folder ON favourites(folder_id);

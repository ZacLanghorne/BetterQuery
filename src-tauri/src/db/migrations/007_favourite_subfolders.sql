ALTER TABLE favourite_folders
    ADD COLUMN parent_id TEXT REFERENCES favourite_folders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_favourite_folders_parent
    ON favourite_folders(parent_id);

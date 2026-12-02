-- Associate persisted editor tabs with local filesystem paths when opened or saved
ALTER TABLE tabs ADD COLUMN file_path TEXT;

CREATE TABLE IF NOT EXISTS discovered_projects (
  profile_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  friendly_name TEXT,
  numeric_id TEXT,
  discovered_at INTEGER NOT NULL,
  PRIMARY KEY (profile_id, project_id)
);

CREATE INDEX IF NOT EXISTS idx_discovered_projects_profile
  ON discovered_projects (profile_id, project_id);

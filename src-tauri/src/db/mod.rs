pub mod favourites_repo;
pub mod metadata_repo;
pub mod workspace_repo;

use crate::error::AppError;
use rusqlite::Connection;
use std::path::Path;
use std::sync::{Arc, Mutex};

const MIGRATION_001: &str = include_str!("migrations/001_initial.sql");
const MIGRATION_002: &str = include_str!("migrations/002_scale_metadata_index.sql");
const MIGRATION_003: &str = include_str!("migrations/003_tab_row_limit.sql");
const MIGRATION_004: &str = include_str!("migrations/004_tab_file_path.sql");
const MIGRATION_005: &str = include_str!("migrations/005_favourite_folders.sql");
const MIGRATION_006: &str = include_str!("migrations/006_favourite_queries.sql");
const MIGRATION_007: &str = include_str!("migrations/007_favourite_subfolders.sql");
const MIGRATION_008: &str = include_str!("migrations/008_discovered_projects.sql");
const MIGRATION_009: &str = include_str!("migrations/009_favourite_trigger.sql");
const CURRENT_SCHEMA_VERSION: i64 = 9;

#[derive(Clone)]
pub struct Database {
    conn: Arc<Mutex<Connection>>,
}

impl Database {
    pub fn open_file(path: &Path) -> Result<Self, AppError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                AppError::Database(format!(
                    "Failed to create database directory {}: {e}",
                    parent.display()
                ))
            })?;
        }
        let conn = Connection::open(path)?;
        Self::configure_and_migrate(conn)
    }

    pub fn open_in_memory() -> Result<Self, AppError> {
        let conn = Connection::open_in_memory()?;
        Self::configure_and_migrate(conn)
    }

    fn configure_and_migrate(conn: Connection) -> Result<Self, AppError> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             PRAGMA synchronous = NORMAL;
             PRAGMA busy_timeout = 5000;",
        )?;

        let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version < 1 {
            conn.execute_batch(MIGRATION_001)?;
            conn.pragma_update(None, "user_version", 1_i64)?;
        }
        if version < 2 {
            conn.execute_batch(MIGRATION_002)?;
            conn.pragma_update(None, "user_version", 2_i64)?;
        }
        if version < 3 {
            conn.execute_batch(MIGRATION_003)?;
            conn.pragma_update(None, "user_version", 3_i64)?;
        }
        if version < 4 {
            conn.execute_batch(MIGRATION_004)?;
            conn.pragma_update(None, "user_version", 4_i64)?;
        }
        if version < 5 {
            conn.execute_batch(MIGRATION_005)?;
            conn.pragma_update(None, "user_version", 5_i64)?;
        }
        if version < 6 {
            conn.execute_batch(MIGRATION_006)?;
            conn.pragma_update(None, "user_version", 6_i64)?;
        }
        if version < 7 {
            conn.execute_batch(MIGRATION_007)?;
            conn.pragma_update(None, "user_version", 7_i64)?;
        }
        if version < 8 {
            conn.execute_batch(MIGRATION_008)?;
            conn.pragma_update(None, "user_version", 8_i64)?;
        }
        if version < 9 {
            conn.execute_batch(MIGRATION_009)?;
            conn.pragma_update(None, "user_version", CURRENT_SCHEMA_VERSION)?;
        }

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn with_conn<F, T>(&self, f: F) -> Result<T, AppError>
    where
        F: FnOnce(&Connection) -> Result<T, AppError>,
    {
        let guard = self
            .conn
            .lock()
            .map_err(|_| AppError::Database("SQLite connection mutex poisoned".to_string()))?;
        f(&guard)
    }

    pub fn with_conn_mut<F, T>(&self, f: F) -> Result<T, AppError>
    where
        F: FnOnce(&mut Connection) -> Result<T, AppError>,
    {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| AppError::Database("SQLite connection mutex poisoned".to_string()))?;
        f(&mut guard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initializes_schema_v9_and_external_fts5() {
        let db = Database::open_in_memory().expect("open in-memory db");
        db.with_conn(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(version, 9);

            let fk_enabled: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?;
            assert_eq!(fk_enabled, 1);

            let table_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('profiles', 'settings', 'tabs', 'query_history', 'favourites', 'favourite_folders', 'discovered_projects', 'search_catalog', 'resource_search_fts')",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(table_count, 9);
            Ok(())
        })
        .expect("query schema");
    }

    #[test]
    fn upgrades_v1_database_to_v9_preserving_profiles_and_favourites() {
        let conn = Connection::open_in_memory().expect("mem");
        conn.execute_batch(MIGRATION_001).expect("apply v1");
        conn.pragma_update(None, "user_version", 1_i64).expect("set v1");
        conn.execute(
            "INSERT INTO profiles (id, name, auth_type, billing_project_id, default_location, visible_projects_json, is_active, created_at, updated_at)
             VALUES ('p1', 'Prod', 'adc', 'my-billing', 'EU', '[]', 1, 10, 10)",
            [],
        )
        .expect("seed v1 profile");
        conn.execute(
            "INSERT INTO favourites (id, kind, project_id, dataset_id, resource_name, label, created_at)
             VALUES ('fav-old', 'table', 'my-billing', 'ds', 'tbl', NULL, 20)",
            [],
        )
        .expect("seed v1 favourite");

        let db = Database::configure_and_migrate(conn).expect("upgrade to v9");
        db.with_conn(|c| {
            let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(version, 9);
            let fk_enabled: i64 = c.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?;
            assert_eq!(fk_enabled, 1);
            let folder_table_count: i64 = c.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('favourite_folders', 'discovered_projects')",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(folder_table_count, 2);
            let proj: String =
                c.query_row("SELECT billing_project_id FROM profiles WHERE id = 'p1'", [], |r| r.get(0))?;
            assert_eq!(proj, "my-billing");
            let (preserved_fav, preserved_trigger): (String, Option<String>) =
                c.query_row("SELECT project_id, trigger FROM favourites WHERE id = 'fav-old'", [], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })?;
            assert_eq!(preserved_fav, "my-billing");
            assert_eq!(preserved_trigger, None);
            Ok(())
        })
        .expect("verify upgraded db");
    }
}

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
const CURRENT_SCHEMA_VERSION: i64 = 4;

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
    fn initializes_schema_v4_and_external_fts5() {
        let db = Database::open_in_memory().expect("open in-memory db");
        db.with_conn(|conn| {
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(version, 4);

            let table_count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('profiles', 'settings', 'tabs', 'query_history', 'favourites', 'search_catalog', 'resource_search_fts')",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(table_count, 7);
            Ok(())
        })
        .expect("query schema");
    }

    #[test]
    fn upgrades_v1_database_to_v4_preserving_profiles() {
        let conn = Connection::open_in_memory().expect("mem");
        conn.execute_batch(MIGRATION_001).expect("apply v1");
        conn.pragma_update(None, "user_version", 1_i64).expect("set v1");
        conn.execute(
            "INSERT INTO profiles (id, name, auth_type, billing_project_id, default_location, visible_projects_json, is_active, created_at, updated_at)
             VALUES ('p1', 'Prod', 'adc', 'my-billing', 'EU', '[]', 1, 10, 10)",
            [],
        )
        .expect("seed v1 profile");

        let db = Database::configure_and_migrate(conn).expect("upgrade to v4");
        db.with_conn(|c| {
            let version: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
            assert_eq!(version, 4);
            let proj: String =
                c.query_row("SELECT billing_project_id FROM profiles WHERE id = 'p1'", [], |r| r.get(0))?;
            assert_eq!(proj, "my-billing");
            Ok(())
        })
        .expect("verify upgraded db");
    }
}

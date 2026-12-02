use crate::db::Database;
use crate::error::AppError;
use chrono::Utc;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavouriteItem {
    pub id: String,
    pub kind: String,
    pub project_id: String,
    pub dataset_id: Option<String>,
    pub resource_name: Option<String>,
    pub label: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToggleFavouriteInput {
    pub kind: String,
    pub project_id: String,
    pub dataset_id: Option<String>,
    pub resource_name: Option<String>,
    pub label: Option<String>,
}

pub fn list_favourites(db: &Database) -> Result<Vec<FavouriteItem>, AppError> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, kind, project_id, dataset_id, resource_name, label, created_at
             FROM favourites
             ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(FavouriteItem {
                id: r.get(0)?,
                kind: r.get(1)?,
                project_id: r.get(2)?,
                dataset_id: r.get(3)?,
                resource_name: r.get(4)?,
                label: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    })
}

/// Toggles a favourite item. Returns `true` if starred, `false` if unstarred.
/// Uses explicit `IS` comparisons because SQLite UNIQUE treats NULL != NULL.
pub fn toggle_favourite(db: &Database, input: ToggleFavouriteInput) -> Result<bool, AppError> {
    let valid_kind = matches!(
        input.kind.as_str(),
        "project" | "dataset" | "table" | "view" | "routine"
    );
    if !valid_kind {
        return Err(AppError::Config(format!(
            "Invalid favourite kind: {}",
            input.kind
        )));
    }

    let ds = input
        .dataset_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let res = input
        .resource_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    db.with_conn(|conn| {
        let existing_id: Option<String> = conn
            .query_row(
                "SELECT id FROM favourites
                 WHERE kind = ?1 AND project_id = ?2 AND dataset_id IS ?3 AND resource_name IS ?4
                 LIMIT 1",
                params![input.kind, input.project_id, ds, res],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(id) = existing_id {
            conn.execute("DELETE FROM favourites WHERE id = ?1", params![id])?;
            return Ok(false);
        }

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO favourites (id, kind, project_id, dataset_id, resource_name, label, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, input.kind, input.project_id, ds, res, input.label, now],
        )?;
        Ok(true)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toggles_project_dataset_and_table_favourites_with_null_safety() {
        let db = Database::open_in_memory().expect("db");

        // Star project (dataset_id = NULL, resource_name = NULL)
        let starred = toggle_favourite(
            &db,
            ToggleFavouriteInput {
                kind: "project".into(),
                project_id: "proj-a".into(),
                dataset_id: None,
                resource_name: None,
                label: None,
            },
        )
        .expect("star project");
        assert!(starred);
        assert_eq!(list_favourites(&db).unwrap().len(), 1);

        // Toggle same project again -> should unstar (no duplicate NULL row!)
        let unstarred = toggle_favourite(
            &db,
            ToggleFavouriteInput {
                kind: "project".into(),
                project_id: "proj-a".into(),
                dataset_id: None,
                resource_name: None,
                label: None,
            },
        )
        .expect("unstar project");
        assert!(!unstarred);
        assert_eq!(list_favourites(&db).unwrap().len(), 0);

        // Star dataset & table
        assert!(toggle_favourite(
            &db,
            ToggleFavouriteInput {
                kind: "dataset".into(),
                project_id: "proj-a".into(),
                dataset_id: Some("ds_1".into()),
                resource_name: None,
                label: None,
            }
        )
        .unwrap());
        assert!(toggle_favourite(
            &db,
            ToggleFavouriteInput {
                kind: "table".into(),
                project_id: "proj-a".into(),
                dataset_id: Some("ds_1".into()),
                resource_name: Some("orders".into()),
                label: None,
            }
        )
        .unwrap());

        assert_eq!(list_favourites(&db).unwrap().len(), 2);
    }
}

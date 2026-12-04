use crate::db::Database;
use crate::error::AppError;
use chrono::Utc;
use rusqlite::{params, OptionalExtension, Row};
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
    pub folder_id: Option<String>,
    pub resource_type: Option<String>,
    pub sql_text: Option<String>,
    pub trigger: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavouriteFolder {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub sort_order: i64,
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
    #[serde(default)]
    pub folder_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateQueryFavouriteInput {
    pub label: String,
    pub sql_text: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub trigger: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateQueryFavouriteInput {
    pub id: String,
    pub label: String,
    pub sql_text: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub trigger: Option<String>,
}

fn normalize_trigger(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if trimmed.chars().any(char::is_whitespace) {
        return Err(AppError::Config(
            "Snippet trigger cannot contain spaces.".to_string(),
        ));
    }
    if trimmed.chars().count() > 40 {
        return Err(AppError::Config(
            "Snippet trigger must be 40 characters or fewer.".to_string(),
        ));
    }
    Ok(Some(trimmed.to_string()))
}

fn map_favourite_row(r: &Row<'_>) -> rusqlite::Result<FavouriteItem> {
    Ok(FavouriteItem {
        id: r.get(0)?,
        kind: r.get(1)?,
        project_id: r.get(2)?,
        dataset_id: r.get(3)?,
        resource_name: r.get(4)?,
        label: r.get(5)?,
        folder_id: r.get(6)?,
        resource_type: r.get(7)?,
        sql_text: r.get(8)?,
        created_at: r.get(9)?,
        trigger: r.get(10)?,
    })
}

fn get_favourite_by_id(conn: &rusqlite::Connection, id: &str) -> Result<FavouriteItem, AppError> {
    conn.query_row(
        "SELECT f.id, f.kind, f.project_id, f.dataset_id, f.resource_name, f.label, f.folder_id, cr.resource_type, f.sql_text, f.created_at, f.trigger
         FROM favourites f
         LEFT JOIN cached_resources cr
           ON cr.project_id = f.project_id
          AND cr.dataset_id = f.dataset_id
          AND cr.resource_name = f.resource_name
         WHERE f.id = ?1",
        params![id],
        map_favourite_row,
    )
    .optional()?
    .ok_or_else(|| AppError::Config(format!("Favourite not found: {id}")))
}

fn verify_folder_exists(
    conn: &rusqlite::Connection,
    folder_id: Option<&String>,
) -> Result<(), AppError> {
    if let Some(fid) = folder_id {
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM favourite_folders WHERE id = ?1",
                params![fid],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::Config(format!("Favourite folder not found: {fid}")));
        }
    }
    Ok(())
}

pub fn list_favourites(db: &Database) -> Result<Vec<FavouriteItem>, AppError> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT f.id, f.kind, f.project_id, f.dataset_id, f.resource_name, f.label, f.folder_id, cr.resource_type, f.sql_text, f.created_at, f.trigger
             FROM favourites f
             LEFT JOIN cached_resources cr
               ON cr.project_id = f.project_id
              AND cr.dataset_id = f.dataset_id
              AND cr.resource_name = f.resource_name
             ORDER BY f.created_at DESC",
        )?;
        let rows = stmt.query_map([], map_favourite_row)?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    })
}

/// Toggles a BigQuery object favourite. Returns `true` if starred, `false` if unstarred.
/// Uses explicit `IS` comparisons because SQLite treats NULL != NULL.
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
    let clean_label = input
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let clean_folder = input
        .folder_id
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

        verify_folder_exists(conn, clean_folder.as_ref())?;

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO favourites (id, kind, project_id, dataset_id, resource_name, label, folder_id, sql_text, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8)",
            params![id, input.kind, input.project_id, ds, res, clean_label, clean_folder, now],
        )?;
        Ok(true)
    })
}

pub fn create_query_favourite(
    db: &Database,
    input: CreateQueryFavouriteInput,
) -> Result<FavouriteItem, AppError> {
    let trimmed_label = input.label.trim();
    if trimmed_label.is_empty() {
        return Err(AppError::Config("Query favourite name cannot be empty".to_string()));
    }
    if input.sql_text.trim().is_empty() {
        return Err(AppError::Config("SQL query cannot be empty".to_string()));
    }

    let clean_folder = input
        .folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let clean_trigger = normalize_trigger(input.trigger.as_deref())?;

    db.with_conn(|conn| {
        verify_folder_exists(conn, clean_folder.as_ref())?;

        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO favourites (id, kind, project_id, dataset_id, resource_name, label, folder_id, sql_text, trigger, created_at)
             VALUES (?1, 'query', '', NULL, NULL, ?2, ?3, ?4, ?5, ?6)",
            params![id, trimmed_label, clean_folder, input.sql_text, clean_trigger, now],
        )?;
        get_favourite_by_id(conn, &id)
    })
}

pub fn update_query_favourite(
    db: &Database,
    input: UpdateQueryFavouriteInput,
) -> Result<FavouriteItem, AppError> {
    let trimmed_label = input.label.trim();
    if trimmed_label.is_empty() {
        return Err(AppError::Config("Query favourite name cannot be empty".to_string()));
    }
    if input.sql_text.trim().is_empty() {
        return Err(AppError::Config("SQL query cannot be empty".to_string()));
    }

    let clean_folder = input
        .folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let clean_trigger = normalize_trigger(input.trigger.as_deref())?;

    db.with_conn(|conn| {
        verify_folder_exists(conn, clean_folder.as_ref())?;

        let updated = conn.execute(
            "UPDATE favourites
             SET label = ?1, sql_text = ?2, folder_id = ?3, trigger = ?4
             WHERE id = ?5 AND kind = 'query'",
            params![trimmed_label, input.sql_text, clean_folder, clean_trigger, input.id],
        )?;
        if updated == 0 {
            return Err(AppError::Config(format!("Query favourite not found: {}", input.id)));
        }
        get_favourite_by_id(conn, &input.id)
    })
}

pub fn delete_favourite(db: &Database, id: &str) -> Result<(), AppError> {
    db.with_conn(|conn| {
        let deleted = conn.execute("DELETE FROM favourites WHERE id = ?1", params![id])?;
        if deleted == 0 {
            return Err(AppError::Config(format!("Favourite not found: {id}")));
        }
        Ok(())
    })
}

pub fn rename_favourite(
    db: &Database,
    id: &str,
    label: Option<String>,
) -> Result<FavouriteItem, AppError> {
    let clean_label = label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    db.with_conn(|conn| {
        let updated = conn.execute(
            "UPDATE favourites SET label = ?1 WHERE id = ?2",
            params![clean_label, id],
        )?;
        if updated == 0 {
            return Err(AppError::Config(format!("Favourite not found: {id}")));
        }
        get_favourite_by_id(conn, id)
    })
}

pub fn move_favourite(
    db: &Database,
    id: &str,
    folder_id: Option<String>,
) -> Result<FavouriteItem, AppError> {
    let clean_folder = folder_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    db.with_conn(|conn| {
        verify_folder_exists(conn, clean_folder.as_ref())?;

        let updated = conn.execute(
            "UPDATE favourites SET folder_id = ?1 WHERE id = ?2",
            params![clean_folder, id],
        )?;
        if updated == 0 {
            return Err(AppError::Config(format!("Favourite not found: {id}")));
        }
        get_favourite_by_id(conn, id)
    })
}

pub fn list_favourite_folders(db: &Database) -> Result<Vec<FavouriteFolder>, AppError> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, parent_id, sort_order, created_at
             FROM favourite_folders
             ORDER BY sort_order ASC, name COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(FavouriteFolder {
                id: r.get(0)?,
                name: r.get(1)?,
                parent_id: r.get(2)?,
                sort_order: r.get(3)?,
                created_at: r.get(4)?,
            })
        })?;
        let mut out = Vec::new();
        for folder in rows {
            out.push(folder?);
        }
        Ok(out)
    })
}

pub fn create_favourite_folder(
    db: &Database,
    name: &str,
    parent_id: Option<String>,
) -> Result<FavouriteFolder, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Config("Folder name cannot be empty".to_string()));
    }
    let clean_parent = parent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    db.with_conn(|conn| {
        verify_folder_exists(conn, clean_parent.as_ref())?;
        let next_order: i64 = conn.query_row(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM favourite_folders",
            [],
            |r| r.get(0),
        )?;
        let id = Uuid::new_v4().to_string();
        let now = Utc::now().timestamp();
        conn.execute(
            "INSERT INTO favourite_folders (id, name, parent_id, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, trimmed, clean_parent, next_order, now],
        )?;
        Ok(FavouriteFolder {
            id,
            name: trimmed.to_string(),
            parent_id: clean_parent,
            sort_order: next_order,
            created_at: now,
        })
    })
}

pub fn rename_favourite_folder(
    db: &Database,
    id: &str,
    name: &str,
) -> Result<FavouriteFolder, AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::Config("Folder name cannot be empty".to_string()));
    }

    db.with_conn(|conn| {
        let updated = conn.execute(
            "UPDATE favourite_folders SET name = ?1 WHERE id = ?2",
            params![trimmed, id],
        )?;
        if updated == 0 {
            return Err(AppError::Config(format!("Favourite folder not found: {id}")));
        }
        conn.query_row(
            "SELECT id, name, parent_id, sort_order, created_at FROM favourite_folders WHERE id = ?1",
            params![id],
            |r| {
                Ok(FavouriteFolder {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    parent_id: r.get(2)?,
                    sort_order: r.get(3)?,
                    created_at: r.get(4)?,
                })
            },
        )
        .map_err(Into::into)
    })
}

pub fn move_favourite_folder(
    db: &Database,
    id: &str,
    parent_id: Option<String>,
) -> Result<FavouriteFolder, AppError> {
    let clean_parent = parent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    if clean_parent.as_deref() == Some(id) {
        return Err(AppError::Config(
            "Cannot move a folder into itself.".to_string(),
        ));
    }

    db.with_conn(|conn| {
        verify_folder_exists(conn, clean_parent.as_ref())?;

        // Walk ancestors of clean_parent to prevent cycles
        let mut cursor = clean_parent.clone();
        while let Some(cur_id) = cursor {
            if cur_id == id {
                return Err(AppError::Config(
                    "Cannot move a folder into one of its own sub-folders.".to_string(),
                ));
            }
            cursor = conn
                .query_row(
                    "SELECT parent_id FROM favourite_folders WHERE id = ?1",
                    params![cur_id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten();
        }

        let updated = conn.execute(
            "UPDATE favourite_folders SET parent_id = ?1 WHERE id = ?2",
            params![clean_parent, id],
        )?;
        if updated == 0 {
            return Err(AppError::Config(format!("Favourite folder not found: {id}")));
        }

        conn.query_row(
            "SELECT id, name, parent_id, sort_order, created_at FROM favourite_folders WHERE id = ?1",
            params![id],
            |r| {
                Ok(FavouriteFolder {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    parent_id: r.get(2)?,
                    sort_order: r.get(3)?,
                    created_at: r.get(4)?,
                })
            },
        )
        .map_err(Into::into)
    })
}

pub fn delete_favourite_folder(db: &Database, id: &str) -> Result<(), AppError> {
    db.with_conn(|conn| {
        let parent_id: Option<String> = conn
            .query_row(
                "SELECT parent_id FROM favourite_folders WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| AppError::Config(format!("Favourite folder not found: {id}")))?;

        // Promote direct sub-folders and contained items up to the deleted folder's parent
        conn.execute(
            "UPDATE favourite_folders SET parent_id = ?1 WHERE parent_id = ?2",
            params![parent_id, id],
        )?;
        conn.execute(
            "UPDATE favourites SET folder_id = ?1 WHERE folder_id = ?2",
            params![parent_id, id],
        )?;
        conn.execute("DELETE FROM favourite_folders WHERE id = ?1", params![id])?;
        Ok(())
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
                folder_id: None,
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
                folder_id: None,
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
                folder_id: None,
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
                folder_id: None,
            }
        )
        .unwrap());

        assert_eq!(list_favourites(&db).unwrap().len(), 2);
    }

    #[test]
    fn manages_folders_custom_names_moves_and_resource_types() {
        let db = Database::open_in_memory().expect("db");

        // Seed cached_resources so list_favourites resolves exact resource_type
        db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO cached_projects (project_id) VALUES ('proj-a')",
                [],
            )?;
            conn.execute(
                "INSERT INTO cached_datasets (project_id, dataset_id, last_synced_at) VALUES ('proj-a', 'analytics', 100)",
                [],
            )?;
            conn.execute(
                "INSERT INTO cached_resources (project_id, dataset_id, resource_name, resource_type, last_synced_at)
                 VALUES ('proj-a', 'analytics', 'daily_mv', 'MATERIALIZED_VIEW', 100)",
                [],
            )?;
            Ok(())
        })
        .expect("seed cached resource");

        let folder = create_favourite_folder(&db, "Finance KPIs", None).expect("create folder");
        assert_eq!(folder.name, "Finance KPIs");

        let renamed_folder =
            rename_favourite_folder(&db, &folder.id, "Core Analytics").expect("rename folder");
        assert_eq!(renamed_folder.name, "Core Analytics");
        assert_eq!(list_favourite_folders(&db).unwrap().len(), 1);

        // Empty folder name is rejected
        assert!(create_favourite_folder(&db, "   ", None).is_err());

        toggle_favourite(
            &db,
            ToggleFavouriteInput {
                kind: "view".into(),
                project_id: "proj-a".into(),
                dataset_id: Some("analytics".into()),
                resource_name: Some("daily_mv".into()),
                label: None,
                folder_id: None,
            },
        )
        .expect("star mv");

        let items = list_favourites(&db).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].resource_type.as_deref(), Some("MATERIALIZED_VIEW"));
        assert_eq!(items[0].folder_id, None);
        assert_eq!(items[0].label, None);

        // Rename custom label & move into folder
        let renamed =
            rename_favourite(&db, &items[0].id, Some("  Revenue MV  ".into())).expect("rename");
        assert_eq!(renamed.label.as_deref(), Some("Revenue MV"));

        let moved =
            move_favourite(&db, &items[0].id, Some(folder.id.clone())).expect("move to folder");
        assert_eq!(moved.folder_id.as_deref(), Some(folder.id.as_str()));

        // Reset custom label with whitespace -> becomes NULL
        let cleared = rename_favourite(&db, &items[0].id, Some("   ".into())).expect("reset label");
        assert_eq!(cleared.label, None);

        // Deleting folder keeps favourite intact and sets folder_id back to NULL
        delete_favourite_folder(&db, &folder.id).expect("delete folder");
        assert_eq!(list_favourite_folders(&db).unwrap().len(), 0);
        let after_delete = list_favourites(&db).unwrap();
        assert_eq!(after_delete.len(), 1);
        assert_eq!(after_delete[0].folder_id, None);
    }

    #[test]
    fn creates_moves_and_deletes_multiple_query_favourites() {
        let db = Database::open_in_memory().expect("db");
        let folder = create_favourite_folder(&db, "Snippets", None).expect("create folder");

        // Reject empty name, empty SQL, or trigger with spaces
        assert!(create_query_favourite(
            &db,
            CreateQueryFavouriteInput {
                label: "   ".into(),
                sql_text: "SELECT 1".into(),
                folder_id: None,
                trigger: None,
            }
        )
        .is_err());
        assert!(create_query_favourite(
            &db,
            CreateQueryFavouriteInput {
                label: "Valid".into(),
                sql_text: "  ".into(),
                folder_id: None,
                trigger: None,
            }
        )
        .is_err());
        assert!(create_query_favourite(
            &db,
            CreateQueryFavouriteInput {
                label: "Bad Trigger".into(),
                sql_text: "SELECT 1".into(),
                folder_id: None,
                trigger: Some("ct table".into()),
            }
        )
        .is_err());

        let q1 = create_query_favourite(
            &db,
            CreateQueryFavouriteInput {
                label: "Daily Active Users".into(),
                sql_text: "SELECT COUNT(DISTINCT user_id) FROM `p.d.events`;".into(),
                folder_id: Some(folder.id.clone()),
                trigger: Some("  dau  ".into()),
            },
        )
        .expect("create q1");
        let q2 = create_query_favourite(
            &db,
            CreateQueryFavouriteInput {
                label: "Latest Orders".into(),
                sql_text: "SELECT * FROM `p.d.orders` ORDER BY created_at DESC LIMIT 50;".into(),
                folder_id: None,
                trigger: None,
            },
        )
        .expect("create q2");

        assert_eq!(q1.kind, "query");
        assert_eq!(q1.folder_id.as_deref(), Some(folder.id.as_str()));
        assert_eq!(q1.trigger.as_deref(), Some("dau"));
        assert_eq!(q2.kind, "query");
        assert_eq!(q2.trigger, None);
        assert_eq!(list_favourites(&db).unwrap().len(), 2);

        // Update query favourite + trigger
        let q1_updated = update_query_favourite(
            &db,
            UpdateQueryFavouriteInput {
                id: q1.id.clone(),
                label: "DAU Template".into(),
                sql_text: "SELECT COUNT(DISTINCT user_id) FROM `${1:p.d.events}`;".into(),
                folder_id: Some(folder.id.clone()),
                trigger: Some("ct_dau".into()),
            },
        )
        .expect("update q1");
        assert_eq!(q1_updated.label.as_deref(), Some("DAU Template"));
        assert_eq!(q1_updated.trigger.as_deref(), Some("ct_dau"));
        assert!(q1_updated.sql_text.as_deref().unwrap().contains("${1:p.d.events}"));

        // Deleting folder preserves q1 and resets folder_id to NULL after migration 006
        delete_favourite_folder(&db, &folder.id).expect("delete folder");
        let remaining = list_favourites(&db).unwrap();
        assert_eq!(remaining.len(), 2);
        assert!(remaining.iter().all(|f| f.folder_id.is_none()));

        // Rename and delete q1 by id
        let q1_renamed = rename_favourite(&db, &q1.id, Some("DAU Metric".into())).expect("rename");
        assert_eq!(q1_renamed.label.as_deref(), Some("DAU Metric"));
        delete_favourite(&db, &q1.id).expect("delete q1");
        assert_eq!(list_favourites(&db).unwrap().len(), 1);
    }

    #[test]
    fn supports_nested_subfolders_cycle_prevention_and_promotion_on_delete() {
        let db = Database::open_in_memory().expect("db");
        let root_f = create_favourite_folder(&db, "Analytics", None).expect("root folder");
        let mid_f =
            create_favourite_folder(&db, "Finance", Some(root_f.id.clone())).expect("mid folder");
        let leaf_f =
            create_favourite_folder(&db, "Revenue", Some(mid_f.id.clone())).expect("leaf folder");

        assert_eq!(mid_f.parent_id.as_deref(), Some(root_f.id.as_str()));
        assert_eq!(leaf_f.parent_id.as_deref(), Some(mid_f.id.as_str()));

        // Moving folder into itself or into a descendant is rejected
        assert!(move_favourite_folder(&db, &root_f.id, Some(root_f.id.clone())).is_err());
        assert!(move_favourite_folder(&db, &root_f.id, Some(leaf_f.id.clone())).is_err());

        let q = create_query_favourite(
            &db,
            CreateQueryFavouriteInput {
                label: "Q".into(),
                sql_text: "SELECT 1".into(),
                folder_id: Some(mid_f.id.clone()),
                trigger: None,
            },
        )
        .expect("query in mid folder");

        // Deleting mid folder promotes leaf_f and q to root_f!
        delete_favourite_folder(&db, &mid_f.id).expect("delete mid");
        let folders = list_favourite_folders(&db).unwrap();
        let updated_leaf = folders.iter().find(|f| f.id == leaf_f.id).unwrap();
        assert_eq!(updated_leaf.parent_id.as_deref(), Some(root_f.id.as_str()));

        let favs = list_favourites(&db).unwrap();
        let updated_q = favs.iter().find(|f| f.id == q.id).unwrap();
        assert_eq!(updated_q.folder_id.as_deref(), Some(root_f.id.as_str()));

        // Move leaf back to root
        let moved = move_favourite_folder(&db, &leaf_f.id, None).expect("move to root");
        assert_eq!(moved.parent_id, None);
    }
}

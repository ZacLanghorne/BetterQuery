use crate::bigquery::metadata::DiscoveredProjectUpsert;
use crate::db::Database;
use crate::error::AppError;
use chrono::Utc;
use rusqlite::{params, params_from_iter, types::Value, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredProject {
    pub project_id: String,
    pub friendly_name: Option<String>,
    pub numeric_id: Option<String>,
    pub discovered_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedProjectSummary {
    pub project_id: String,
    pub friendly_name: Option<String>,
    pub last_synced_at: Option<i64>,
    pub sync_status: String,
    pub sync_error: Option<String>,
    pub dataset_count: usize,
    pub resource_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedDatasetSummary {
    pub project_id: String,
    pub dataset_id: String,
    pub location: Option<String>,
    pub description: Option<String>,
    pub last_synced_at: i64,
    pub resources_synced_at: Option<i64>,
    pub resource_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedResourceSummary {
    pub project_id: String,
    pub dataset_id: String,
    pub resource_name: String,
    pub resource_type: String,
    pub routine_type: Option<String>,
    pub description: Option<String>,
    pub num_rows: Option<i64>,
    pub num_bytes: Option<i64>,
    pub partitioning_info: Option<String>,
    pub clustering_fields: Vec<String>,
    pub schema_loaded_at: Option<i64>,
    pub last_synced_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedColumnInfo {
    pub column_path: String,
    pub ordinal_pos: i64,
    pub data_type: String,
    pub mode: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSchemaDetail {
    pub resource: CachedResourceSummary,
    pub columns: Vec<CachedColumnInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub fqn: String,
    pub project_id: String,
    pub dataset_id: String,
    pub resource_name: String,
    pub resource_type: String,
    pub description: Option<String>,
    pub is_favourite: bool,
    pub score: i64,
}

#[derive(Debug, Clone)]
pub struct DatasetUpsert {
    pub dataset_id: String,
    pub location: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResourceUpsert {
    pub resource_name: String,
    pub resource_type: String,
    pub routine_type: Option<String>,
    pub description: Option<String>,
    pub num_rows: Option<i64>,
    pub num_bytes: Option<i64>,
    pub partitioning_info: Option<String>,
    pub clustering_fields: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PagedResult<T> {
    pub items: Vec<T>,
    pub total: usize,
    pub has_more: bool,
}

pub fn ensure_projects(db: &Database, project_ids: &[String]) -> Result<(), AppError> {
    db.with_conn_mut(|conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO cached_projects (project_id, sync_status)
                 VALUES (?1, 'idle')
                 ON CONFLICT(project_id) DO NOTHING",
            )?;
            for pid in project_ids {
                let clean = pid.trim();
                if !clean.is_empty() {
                    stmt.execute(params![clean])?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn set_project_sync_state(
    db: &Database,
    project_id: &str,
    status: &str,
    error: Option<&str>,
    last_synced_at: Option<i64>,
) -> Result<(), AppError> {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO cached_projects (project_id, last_synced_at, sync_status, sync_error)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(project_id) DO UPDATE SET
                last_synced_at = COALESCE(excluded.last_synced_at, cached_projects.last_synced_at),
                sync_status = excluded.sync_status,
                sync_error = excluded.sync_error",
            params![project_id, last_synced_at, status, error],
        )?;
        Ok(())
    })
}

pub fn upsert_datasets_batch(
    db: &Database,
    project_id: &str,
    datasets: &[DatasetUpsert],
    sync_ts: i64,
) -> Result<(), AppError> {
    db.with_conn_mut(|conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            tx.execute(
                "INSERT INTO cached_projects (project_id, sync_status)
                 VALUES (?1, 'syncing')
                 ON CONFLICT(project_id) DO NOTHING",
                params![project_id],
            )?;

            let mut ds_stmt = tx.prepare_cached(
                "INSERT INTO cached_datasets (project_id, dataset_id, location, description, last_synced_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(project_id, dataset_id) DO UPDATE SET
                    location = COALESCE(excluded.location, cached_datasets.location),
                    description = COALESCE(excluded.description, cached_datasets.description),
                    last_synced_at = excluded.last_synced_at",
            )?;

            let mut del_cat = tx.prepare_cached(
                "DELETE FROM search_catalog
                 WHERE project_id = ?1 AND dataset_id = ?2 AND resource_name = '' AND resource_type = 'DATASET'",
            )?;
            let mut ins_cat = tx.prepare_cached(
                "INSERT INTO search_catalog (fqn, project_id, dataset_id, resource_name, resource_type, description)
                 VALUES (?1, ?2, ?3, '', 'DATASET', ?4)",
            )?;

            for ds in datasets {
                ds_stmt.execute(params![
                    project_id,
                    ds.dataset_id,
                    ds.location,
                    ds.description,
                    sync_ts
                ])?;
                let fqn = format!("{project_id}.{}", ds.dataset_id);
                del_cat.execute(params![project_id, ds.dataset_id])?;
                ins_cat.execute(params![
                    fqn,
                    project_id,
                    ds.dataset_id,
                    ds.description.as_deref().unwrap_or("")
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn upsert_dataset_resources_batch(
    db: &Database,
    batches: &[(String, String, Vec<ResourceUpsert>)],
    sync_ts: i64,
) -> Result<(), AppError> {
    if batches.is_empty() {
        return Ok(());
    }
    db.with_conn_mut(|conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            let mut ensure_ds = tx.prepare_cached(
                "INSERT INTO cached_datasets (project_id, dataset_id, last_synced_at, resources_synced_at)
                 VALUES (?1, ?2, ?3, ?3)
                 ON CONFLICT(project_id, dataset_id) DO UPDATE SET
                    resources_synced_at = excluded.resources_synced_at",
            )?;
            let mut upsert_res = tx.prepare_cached(
                "INSERT INTO cached_resources (
                    project_id, dataset_id, resource_name, resource_type, routine_type,
                    description, num_rows, num_bytes, partitioning_info, clustering_fields,
                    last_synced_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(project_id, dataset_id, resource_name) DO UPDATE SET
                    resource_type = excluded.resource_type,
                    routine_type = COALESCE(excluded.routine_type, cached_resources.routine_type),
                    description = COALESCE(excluded.description, cached_resources.description),
                    num_rows = COALESCE(excluded.num_rows, cached_resources.num_rows),
                    num_bytes = COALESCE(excluded.num_bytes, cached_resources.num_bytes),
                    partitioning_info = COALESCE(excluded.partitioning_info, cached_resources.partitioning_info),
                    clustering_fields = COALESCE(excluded.clustering_fields, cached_resources.clustering_fields),
                    last_synced_at = excluded.last_synced_at",
            )?;
            let mut prune_ds_res = tx.prepare_cached(
                "DELETE FROM cached_resources
                 WHERE project_id = ?1 AND dataset_id = ?2 AND last_synced_at < ?3",
            )?;
            let mut del_cat_res = tx.prepare_cached(
                "DELETE FROM search_catalog
                 WHERE project_id = ?1 AND dataset_id = ?2 AND resource_type != 'DATASET'",
            )?;
            let mut ins_cat_res = tx.prepare_cached(
                "INSERT INTO search_catalog (fqn, project_id, dataset_id, resource_name, resource_type, description)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?;

            for (project_id, dataset_id, resources) in batches {
                ensure_ds.execute(params![project_id, dataset_id, sync_ts])?;
                del_cat_res.execute(params![project_id, dataset_id])?;

                for res in resources {
                    let cluster_json = if res.clustering_fields.is_empty() {
                        None
                    } else {
                        Some(serde_json::to_string(&res.clustering_fields)?)
                    };
                    upsert_res.execute(params![
                        project_id,
                        dataset_id,
                        res.resource_name,
                        res.resource_type,
                        res.routine_type,
                        res.description,
                        res.num_rows,
                        res.num_bytes,
                        res.partitioning_info,
                        cluster_json,
                        sync_ts,
                    ])?;

                    let fqn = format!("{project_id}.{dataset_id}.{}", res.resource_name);
                    ins_cat_res.execute(params![
                        fqn,
                        project_id,
                        dataset_id,
                        res.resource_name,
                        res.resource_type,
                        res.description.as_deref().unwrap_or(""),
                    ])?;
                }

                prune_ds_res.execute(params![project_id, dataset_id, sync_ts])?;
            }
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn prune_stale_project_metadata(
    db: &Database,
    project_id: &str,
    sync_started_at: i64,
) -> Result<(), AppError> {
    db.with_conn_mut(|conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "DELETE FROM search_catalog
             WHERE project_id = ?1
               AND dataset_id IN (
                   SELECT dataset_id FROM cached_datasets
                   WHERE project_id = ?1 AND last_synced_at < ?2
               )",
            params![project_id, sync_started_at],
        )?;
        tx.execute(
            "DELETE FROM cached_datasets WHERE project_id = ?1 AND last_synced_at < ?2",
            params![project_id, sync_started_at],
        )?;
        tx.commit()?;
        Ok(())
    })
}

pub struct SaveResourceSchemaParams<'a> {
    pub project_id: &'a str,
    pub dataset_id: &'a str,
    pub resource_name: &'a str,
    pub resource_type: &'a str,
    pub routine_type: Option<&'a str>,
    pub description: Option<&'a str>,
    pub num_rows: Option<i64>,
    pub num_bytes: Option<i64>,
    pub partitioning_info: Option<&'a str>,
    pub clustering_fields: &'a [String],
    pub columns: &'a [CachedColumnInfo],
}

pub fn save_resource_schema(
    db: &Database,
    input: SaveResourceSchemaParams<'_>,
) -> Result<(), AppError> {
    let now = Utc::now().timestamp();
    let cluster_json = if input.clustering_fields.is_empty() {
        None
    } else {
        Some(serde_json::to_string(input.clustering_fields)?)
    };

    db.with_conn_mut(|conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO cached_projects (project_id, sync_status) VALUES (?1, 'idle')
             ON CONFLICT(project_id) DO NOTHING",
            params![input.project_id],
        )?;
        tx.execute(
            "INSERT INTO cached_datasets (project_id, dataset_id, last_synced_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(project_id, dataset_id) DO NOTHING",
            params![input.project_id, input.dataset_id, now],
        )?;
        tx.execute(
            "INSERT INTO cached_resources (
                project_id, dataset_id, resource_name, resource_type, routine_type,
                description, num_rows, num_bytes, partitioning_info, clustering_fields,
                schema_loaded_at, last_synced_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
             ON CONFLICT(project_id, dataset_id, resource_name) DO UPDATE SET
                resource_type = excluded.resource_type,
                routine_type = COALESCE(excluded.routine_type, cached_resources.routine_type),
                description = excluded.description,
                num_rows = excluded.num_rows,
                num_bytes = excluded.num_bytes,
                partitioning_info = excluded.partitioning_info,
                clustering_fields = excluded.clustering_fields,
                schema_loaded_at = excluded.schema_loaded_at,
                last_synced_at = excluded.last_synced_at",
            params![
                input.project_id,
                input.dataset_id,
                input.resource_name,
                input.resource_type,
                input.routine_type,
                input.description,
                input.num_rows,
                input.num_bytes,
                input.partitioning_info,
                cluster_json,
                now,
            ],
        )?;

        tx.execute(
            "DELETE FROM cached_columns
             WHERE project_id = ?1 AND dataset_id = ?2 AND resource_name = ?3",
            params![input.project_id, input.dataset_id, input.resource_name],
        )?;

        {
            let mut col_stmt = tx.prepare_cached(
                "INSERT INTO cached_columns (
                    project_id, dataset_id, resource_name, column_path,
                    ordinal_pos, data_type, mode, description
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for col in input.columns {
                col_stmt.execute(params![
                    input.project_id,
                    input.dataset_id,
                    input.resource_name,
                    col.column_path,
                    col.ordinal_pos,
                    col.data_type,
                    col.mode,
                    col.description,
                ])?;
            }
        }

        tx.commit()?;
        Ok(())
    })
}

pub fn list_projects(
    db: &Database,
    configured_projects: &[String],
) -> Result<Vec<CachedProjectSummary>, AppError> {
    ensure_projects(db, configured_projects)?;

    let configured_set: HashSet<&str> = configured_projects
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();

    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT
                p.project_id,
                p.friendly_name,
                p.last_synced_at,
                p.sync_status,
                p.sync_error,
                (SELECT COUNT(*) FROM cached_datasets d WHERE d.project_id = p.project_id) AS ds_count,
                (SELECT COUNT(*) FROM cached_resources r WHERE r.project_id = p.project_id) AS res_count
             FROM cached_projects p
             ORDER BY p.project_id ASC",
        )?;

        let rows = stmt.query_map([], |r| {
            Ok(CachedProjectSummary {
                project_id: r.get(0)?,
                friendly_name: r.get(1)?,
                last_synced_at: r.get(2)?,
                sync_status: r.get(3)?,
                sync_error: r.get(4)?,
                dataset_count: r.get::<_, i64>(5)? as usize,
                resource_count: r.get::<_, i64>(6)? as usize,
            })
        })?;

        let mut list = Vec::new();
        for item in rows {
            let p = item?;
            if configured_set.is_empty() || configured_set.contains(p.project_id.as_str()) {
                list.push(p);
            }
        }
        Ok(list)
    })
}

pub fn replace_discovered_projects(
    db: &Database,
    profile_id: &str,
    items: &[DiscoveredProjectUpsert],
    discovered_at: i64,
) -> Result<(), AppError> {
    db.with_conn_mut(|conn| {
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            tx.execute(
                "DELETE FROM discovered_projects WHERE profile_id = ?1",
                params![profile_id],
            )?;

            let mut ins = tx.prepare_cached(
                "INSERT INTO discovered_projects (
                    profile_id, project_id, friendly_name, numeric_id, discovered_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(profile_id, project_id) DO UPDATE SET
                    friendly_name = excluded.friendly_name,
                    numeric_id = excluded.numeric_id,
                    discovered_at = excluded.discovered_at",
            )?;
            let mut update_cached = tx.prepare_cached(
                "UPDATE cached_projects
                 SET friendly_name = COALESCE(?2, friendly_name)
                 WHERE project_id = ?1",
            )?;

            for item in items {
                let clean_id = item.project_id.trim();
                if clean_id.is_empty() {
                    continue;
                }
                ins.execute(params![
                    profile_id,
                    clean_id,
                    item.friendly_name,
                    item.numeric_id,
                    discovered_at,
                ])?;
                if item.friendly_name.is_some() {
                    update_cached.execute(params![clean_id, item.friendly_name])?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    })
}

pub fn list_discovered_projects(
    db: &Database,
    profile_id: &str,
    filter: Option<&str>,
    limit: usize,
) -> Result<Vec<DiscoveredProject>, AppError> {
    let capped = limit.clamp(1, 5000) as i64;
    let clean_filter = filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_lowercase());
    let like_pattern = clean_filter.as_ref().map(|q| format!("%{q}%"));
    let prefix_pattern = clean_filter.as_ref().map(|q| format!("{q}%"));

    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT project_id, friendly_name, numeric_id, discovered_at
             FROM discovered_projects
             WHERE profile_id = ?1
               AND (
                 ?2 IS NULL
                 OR LOWER(project_id) LIKE ?2
                 OR LOWER(COALESCE(friendly_name, '')) LIKE ?2
               )
             ORDER BY
               CASE
                 WHEN ?3 IS NOT NULL AND LOWER(project_id) LIKE ?3 THEN 0
                 ELSE 1
               END,
               project_id ASC
             LIMIT ?4",
        )?;

        let rows = stmt.query_map(
            params![profile_id, like_pattern, prefix_pattern, capped],
            |r| {
                Ok(DiscoveredProject {
                    project_id: r.get(0)?,
                    friendly_name: r.get(1)?,
                    numeric_id: r.get(2)?,
                    discovered_at: r.get(3)?,
                })
            },
        )?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    })
}

pub fn list_datasets(
    db: &Database,
    project_id: &str,
    filter: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<PagedResult<CachedDatasetSummary>, AppError> {
    let capped = limit.clamp(1, 2000) as i64;
    let offset_i64 = offset as i64;
    let pattern = filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    db.with_conn(|conn| {
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM cached_datasets
             WHERE project_id = ?1 AND (?2 IS NULL OR dataset_id LIKE ?2)",
            params![project_id, pattern],
            |r| r.get(0),
        )?;

        let mut stmt = conn.prepare(
            "SELECT
                d.project_id,
                d.dataset_id,
                d.location,
                d.description,
                d.last_synced_at,
                d.resources_synced_at,
                (SELECT COUNT(*) FROM cached_resources r
                 WHERE r.project_id = d.project_id AND r.dataset_id = d.dataset_id) AS res_count
             FROM cached_datasets d
             WHERE d.project_id = ?1 AND (?2 IS NULL OR d.dataset_id LIKE ?2)
             ORDER BY d.dataset_id ASC
             LIMIT ?3 OFFSET ?4",
        )?;

        let rows = stmt.query_map(params![project_id, pattern, capped, offset_i64], |r| {
            Ok(CachedDatasetSummary {
                project_id: r.get(0)?,
                dataset_id: r.get(1)?,
                location: r.get(2)?,
                description: r.get(3)?,
                last_synced_at: r.get(4)?,
                resources_synced_at: r.get(5)?,
                resource_count: r.get::<_, i64>(6)? as usize,
            })
        })?;

        let mut items = Vec::new();
        for item in rows {
            items.push(item?);
        }
        let total_usize = total as usize;
        let has_more = offset + items.len() < total_usize;
        Ok(PagedResult {
            items,
            total: total_usize,
            has_more,
        })
    })
}

pub fn list_resources(
    db: &Database,
    project_id: &str,
    dataset_id: &str,
    filter: Option<&str>,
    offset: usize,
    limit: usize,
) -> Result<PagedResult<CachedResourceSummary>, AppError> {
    let capped = limit.clamp(1, 2000) as i64;
    let offset_i64 = offset as i64;
    let pattern = filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    db.with_conn(|conn| {
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM cached_resources
             WHERE project_id = ?1 AND dataset_id = ?2 AND (?3 IS NULL OR resource_name LIKE ?3)",
            params![project_id, dataset_id, pattern],
            |r| r.get(0),
        )?;

        let mut stmt = conn.prepare(
            "SELECT project_id, dataset_id, resource_name, resource_type, routine_type,
                    description, num_rows, num_bytes, partitioning_info, clustering_fields,
                    schema_loaded_at, last_synced_at
             FROM cached_resources
             WHERE project_id = ?1 AND dataset_id = ?2 AND (?3 IS NULL OR resource_name LIKE ?3)
             ORDER BY resource_name ASC
             LIMIT ?4 OFFSET ?5",
        )?;

        let rows = stmt.query_map(
            params![project_id, dataset_id, pattern, capped, offset_i64],
            row_to_resource_summary,
        )?;

        let mut items = Vec::new();
        for item in rows {
            items.push(item?);
        }
        let total_usize = total as usize;
        let has_more = offset + items.len() < total_usize;
        Ok(PagedResult {
            items,
            total: total_usize,
            has_more,
        })
    })
}

pub fn get_resource_schema(
    db: &Database,
    project_id: &str,
    dataset_id: &str,
    resource_name: &str,
) -> Result<Option<ResourceSchemaDetail>, AppError> {
    db.with_conn(|conn| {
        let resource: Option<CachedResourceSummary> = conn
            .query_row(
                "SELECT project_id, dataset_id, resource_name, resource_type, routine_type,
                        description, num_rows, num_bytes, partitioning_info, clustering_fields,
                        schema_loaded_at, last_synced_at
                 FROM cached_resources
                 WHERE project_id = ?1 AND dataset_id = ?2 AND resource_name = ?3",
                params![project_id, dataset_id, resource_name],
                row_to_resource_summary,
            )
            .optional()?;

        let Some(resource) = resource else {
            return Ok(None);
        };

        let mut col_stmt = conn.prepare(
            "SELECT column_path, ordinal_pos, data_type, mode, description
             FROM cached_columns
             WHERE project_id = ?1 AND dataset_id = ?2 AND resource_name = ?3
             ORDER BY ordinal_pos ASC",
        )?;
        let col_rows = col_stmt.query_map(params![project_id, dataset_id, resource_name], |r| {
            Ok(CachedColumnInfo {
                column_path: r.get(0)?,
                ordinal_pos: r.get(1)?,
                data_type: r.get(2)?,
                mode: r.get(3)?,
                description: r.get(4)?,
            })
        })?;
        let mut columns = Vec::new();
        for c in col_rows {
            columns.push(c?);
        }

        Ok(Some(ResourceSchemaDetail { resource, columns }))
    })
}

pub fn get_columns_for_tables(
    db: &Database,
    tables: &[(String, String, String)],
) -> Result<HashMap<String, Vec<CachedColumnInfo>>, AppError> {
    let mut map = HashMap::new();
    if tables.is_empty() {
        return Ok(map);
    }

    db.with_conn(|conn| {
        let mut stmt = conn.prepare_cached(
            "SELECT column_path, ordinal_pos, data_type, mode, description
             FROM cached_columns
             WHERE project_id = ?1 AND dataset_id = ?2 AND resource_name = ?3
             ORDER BY ordinal_pos ASC
             LIMIT 500",
        )?;
        for (p, d, t) in tables {
            let key = format!("{p}.{d}.{t}");
            let rows = stmt.query_map(params![p, d, t], |r| {
                Ok(CachedColumnInfo {
                    column_path: r.get(0)?,
                    ordinal_pos: r.get(1)?,
                    data_type: r.get(2)?,
                    mode: r.get(3)?,
                    description: r.get(4)?,
                })
            })?;
            let mut cols = Vec::new();
            for c in rows {
                cols.push(c?);
            }
            if !cols.is_empty() {
                map.insert(key, cols);
            }
        }
        Ok(map)
    })
}

pub fn load_favourite_keys(db: &Database) -> Result<HashSet<String>, AppError> {
    db.with_conn(load_favourite_key_set)
}

fn normalize_allowed_projects(allowed_projects: Option<&[String]>) -> Option<Vec<String>> {
    let raw = allowed_projects?;
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in raw {
        let trimmed = item.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    Some(out)
}

fn build_project_filter_clause(col_prefix: &str, count: usize, start_idx: usize) -> String {
    let placeholders: Vec<String> = (0..count)
        .map(|i| format!("?{}", start_idx + i))
        .collect();
    format!("{col_prefix}project_id IN ({})", placeholders.join(", "))
}

pub fn search_resources(
    db: &Database,
    query: &str,
    limit: usize,
    allowed_projects: Option<&[String]>,
) -> Result<Vec<SearchHit>, AppError> {
    let scoped_projects = normalize_allowed_projects(allowed_projects);
    if let Some(ref list) = scoped_projects {
        if list.is_empty() {
            return Ok(Vec::new());
        }
    }

    let capped = limit.clamp(1, 200);
    let trimmed = query.trim();

    db.with_conn(|conn| {
        let fav_keys = load_favourite_key_set(conn)?;

        if trimmed.is_empty() {
            let (sql, param_values): (String, Vec<Value>) = match &scoped_projects {
                Some(projects) => {
                    let clause = build_project_filter_clause("", projects.len(), 1);
                    let limit_idx = projects.len() + 1;
                    let mut vals: Vec<Value> = projects
                        .iter()
                        .map(|p| Value::Text(p.clone()))
                        .collect();
                    vals.push(Value::Integer(capped as i64));
                    (
                        format!(
                            "SELECT fqn, project_id, dataset_id, resource_name, resource_type, description
                             FROM search_catalog
                             WHERE {clause}
                             LIMIT ?{limit_idx}"
                        ),
                        vals,
                    )
                }
                None => (
                    "SELECT fqn, project_id, dataset_id, resource_name, resource_type, description
                     FROM search_catalog
                     LIMIT ?1"
                        .to_string(),
                    vec![Value::Integer(capped as i64)],
                ),
            };
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params_from_iter(param_values), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })?;
            let mut out = Vec::new();
            for row in rows {
                let (fqn, project_id, dataset_id, resource_name, resource_type, desc) = row?;
                let is_fav = fav_keys.contains(&fav_key(&project_id, &dataset_id, &resource_name));
                out.push(SearchHit {
                    fqn,
                    project_id,
                    dataset_id,
                    resource_name,
                    resource_type,
                    description: if desc.is_empty() { None } else { Some(desc) },
                    is_favourite: is_fav,
                    score: if is_fav { 100 } else { 0 },
                });
            }
            out.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.fqn.cmp(&b.fqn)));
            return Ok(out);
        }

        let tokens = tokenize_search_query(trimmed);
        let mut candidates: HashMap<String, (String, String, String, String, String, String)> =
            HashMap::new();

        if !tokens.is_empty() {
            let fts_query = tokens
                .iter()
                .map(|t| format!("{t}*"))
                .collect::<Vec<_>>()
                .join(" ");
            let (fts_sql, fts_params): (String, Vec<Value>) = match &scoped_projects {
                Some(projects) => {
                    let clause = build_project_filter_clause("c.", projects.len(), 2);
                    let mut vals = Vec::with_capacity(projects.len() + 1);
                    vals.push(Value::Text(fts_query));
                    for p in projects {
                        vals.push(Value::Text(p.clone()));
                    }
                    (
                        format!(
                            "SELECT c.fqn, c.project_id, c.dataset_id, c.resource_name, c.resource_type, c.description
                             FROM resource_search_fts f
                             JOIN search_catalog c ON c.id = f.rowid
                             WHERE resource_search_fts MATCH ?1 AND {clause}
                             LIMIT 250"
                        ),
                        vals,
                    )
                }
                None => (
                    "SELECT c.fqn, c.project_id, c.dataset_id, c.resource_name, c.resource_type, c.description
                     FROM resource_search_fts f
                     JOIN search_catalog c ON c.id = f.rowid
                     WHERE resource_search_fts MATCH ?1
                     LIMIT 250"
                        .to_string(),
                    vec![Value::Text(fts_query)],
                ),
            };
            let mut fts_stmt = conn.prepare(&fts_sql)?;
            if let Ok(rows) = fts_stmt.query_map(params_from_iter(fts_params), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            }) {
                for r in rows.flatten() {
                    let key = format!("{}:{}", r.4, r.0);
                    candidates.insert(key, r);
                }
            };
        }

        // Substring fallback when FTS prefix tokens return few results (e.g., mid-word substring)
        if candidates.len() < 30 {
            let like_pat = format!("%{trimmed}%");
            let (like_sql, like_params): (String, Vec<Value>) = match &scoped_projects {
                Some(projects) => {
                    let clause = build_project_filter_clause("", projects.len(), 2);
                    let mut vals = Vec::with_capacity(projects.len() + 1);
                    vals.push(Value::Text(like_pat));
                    for p in projects {
                        vals.push(Value::Text(p.clone()));
                    }
                    (
                        format!(
                            "SELECT fqn, project_id, dataset_id, resource_name, resource_type, description
                             FROM search_catalog
                             WHERE (resource_name LIKE ?1 OR fqn LIKE ?1) AND {clause}
                             LIMIT 150"
                        ),
                        vals,
                    )
                }
                None => (
                    "SELECT fqn, project_id, dataset_id, resource_name, resource_type, description
                     FROM search_catalog
                     WHERE resource_name LIKE ?1 OR fqn LIKE ?1
                     LIMIT 150"
                        .to_string(),
                    vec![Value::Text(like_pat)],
                ),
            };
            let mut like_stmt = conn.prepare(&like_sql)?;
            let rows = like_stmt.query_map(params_from_iter(like_params), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            })?;
            for r in rows.flatten() {
                let key = format!("{}:{}", r.4, r.0);
                candidates.entry(key).or_insert(r);
            }
        }

        let query_lower = trimmed.to_ascii_lowercase();
        let mut hits: Vec<SearchHit> = candidates
            .into_values()
            .map(|(fqn, project_id, dataset_id, resource_name, resource_type, desc)| {
                let is_fav = fav_keys.contains(&fav_key(&project_id, &dataset_id, &resource_name));
                let score = score_search_candidate(
                    &query_lower,
                    &tokens,
                    &fqn,
                    &dataset_id,
                    &resource_name,
                    &resource_type,
                    is_fav,
                );
                SearchHit {
                    fqn,
                    project_id,
                    dataset_id,
                    resource_name,
                    resource_type,
                    description: if desc.is_empty() { None } else { Some(desc) },
                    is_favourite: is_fav,
                    score,
                }
            })
            .collect();

        hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.fqn.cmp(&b.fqn)));
        hits.truncate(capped);
        Ok(hits)
    })
}

pub fn merge_search_hits(
    query: &str,
    local_hits: Vec<SearchHit>,
    remote_hits: Vec<SearchHit>,
    fav_keys: &HashSet<String>,
    limit: usize,
) -> Vec<SearchHit> {
    let trimmed = query.trim();
    let query_lower = trimmed.to_ascii_lowercase();
    let tokens = tokenize_search_query(trimmed);
    let mut merged: HashMap<(String, String), SearchHit> = HashMap::new();

    for mut hit in local_hits {
        let is_fav =
            hit.is_favourite || fav_keys.contains(&fav_key(&hit.project_id, &hit.dataset_id, &hit.resource_name));
        hit.is_favourite = is_fav;
        if !query_lower.is_empty() {
            hit.score = score_search_candidate(
                &query_lower,
                &tokens,
                &hit.fqn,
                &hit.dataset_id,
                &hit.resource_name,
                &hit.resource_type,
                is_fav,
            );
        }
        let key = (
            hit.resource_type.to_ascii_uppercase(),
            hit.fqn.to_ascii_lowercase(),
        );
        merged.insert(key, hit);
    }

    for mut hit in remote_hits {
        let is_fav = fav_keys.contains(&fav_key(&hit.project_id, &hit.dataset_id, &hit.resource_name));
        hit.is_favourite = is_fav;
        let remote_rank_bonus = (hit.score / 20).clamp(0, 25);
        if !query_lower.is_empty() {
            hit.score = score_search_candidate(
                &query_lower,
                &tokens,
                &hit.fqn,
                &hit.dataset_id,
                &hit.resource_name,
                &hit.resource_type,
                is_fav,
            ) + remote_rank_bonus;
        }
        let key = (
            hit.resource_type.to_ascii_uppercase(),
            hit.fqn.to_ascii_lowercase(),
        );
        merged
            .entry(key)
            .and_modify(|existing| {
                if existing.description.is_none() {
                    existing.description = hit.description.clone();
                }
                if hit.score > existing.score {
                    existing.score = hit.score;
                }
            })
            .or_insert(hit);
    }

    let mut out: Vec<SearchHit> = merged.into_values().collect();
    out.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.fqn.cmp(&b.fqn)));
    out.truncate(limit.clamp(1, 200));
    out
}

fn tokenize_search_query(input: &str) -> Vec<String> {
    input
        .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-'))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .take(6)
        .collect()
}

fn score_search_candidate(
    query_lower: &str,
    tokens: &[String],
    fqn: &str,
    dataset_id: &str,
    resource_name: &str,
    resource_type: &str,
    is_fav: bool,
) -> i64 {
    let mut score = if is_fav { 120 } else { 0 };
    let target = if resource_name.is_empty() {
        dataset_id
    } else {
        resource_name
    };
    let target_lower = target.to_ascii_lowercase();
    let fqn_lower = fqn.to_ascii_lowercase();

    if target_lower == query_lower {
        score += 1000;
    } else if target_lower.starts_with(query_lower) {
        score += 650;
    } else if target_lower.contains(query_lower) {
        score += 400;
    } else if fqn_lower.contains(query_lower) {
        score += 220;
    }

    for tok in tokens {
        if target_lower.starts_with(tok) {
            score += 120;
        } else if target_lower.contains(tok) {
            score += 75;
        } else if fqn_lower.contains(tok) {
            score += 35;
        }
    }

    if resource_type != "DATASET" {
        score += 20;
    }
    score
}

fn fav_key(project_id: &str, dataset_id: &str, resource_name: &str) -> String {
    format!("{project_id}.{dataset_id}.{resource_name}")
}

fn load_favourite_key_set(conn: &rusqlite::Connection) -> Result<HashSet<String>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT project_id, COALESCE(dataset_id, ''), COALESCE(resource_name, '') FROM favourites",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(fav_key(
            &r.get::<_, String>(0)?,
            &r.get::<_, String>(1)?,
            &r.get::<_, String>(2)?,
        ))
    })?;
    let mut set = HashSet::new();
    for item in rows {
        set.insert(item?);
    }
    Ok(set)
}

fn row_to_resource_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<CachedResourceSummary> {
    let cluster_raw: Option<String> = row.get(9)?;
    let clustering_fields = cluster_raw
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default();

    Ok(CachedResourceSummary {
        project_id: row.get(0)?,
        dataset_id: row.get(1)?,
        resource_name: row.get(2)?,
        resource_type: row.get(3)?,
        routine_type: row.get(4)?,
        description: row.get(5)?,
        num_rows: row.get(6)?,
        num_bytes: row.get(7)?,
        partitioning_info: row.get(8)?,
        clustering_fields,
        schema_loaded_at: row.get(10)?,
        last_synced_at: row.get(11)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn scales_to_50k_resources_across_1000_datasets_and_searches_fast() {
        let db = Database::open_in_memory().expect("db");
        let projects: Vec<String> = (0..5).map(|i| format!("corp-proj-{i}")).collect();
        ensure_projects(&db, &projects).expect("ensure projects");

        let sync_ts = 1_700_000_000_i64;
        for pid in &projects {
            let datasets: Vec<DatasetUpsert> = (0..200)
                .map(|d| DatasetUpsert {
                    dataset_id: format!("domain_ds_{d:03}"),
                    location: Some("US".into()),
                    description: None,
                })
                .collect();
            upsert_datasets_batch(&db, pid, &datasets, sync_ts).expect("upsert 200 datasets");
        }

        // Insert 50,000 resources (1,000 datasets * 50 tables) in batches of 50 datasets
        let mut batch = Vec::new();
        for p in 0..5 {
            let pid = format!("corp-proj-{p}");
            for d in 0..200 {
                let dsid = format!("domain_ds_{d:03}");
                let resources: Vec<ResourceUpsert> = (0..50)
                    .map(|t| {
                        let name = if p == 3 && d == 142 && t == 17 {
                            "customer_lifetime_revenue_gold".to_string()
                        } else {
                            format!("fact_events_{t:02}_daily")
                        };
                        ResourceUpsert {
                            resource_name: name,
                            resource_type: if t % 7 == 0 { "VIEW".into() } else { "TABLE".into() },
                            routine_type: None,
                            description: None,
                            num_rows: Some(1000),
                            num_bytes: Some(65536),
                            partitioning_info: None,
                            clustering_fields: vec![],
                        }
                    })
                    .collect();
                batch.push((pid.clone(), dsid, resources));
                if batch.len() >= 50 {
                    upsert_dataset_resources_batch(&db, &batch, sync_ts).expect("upsert batch");
                    batch.clear();
                }
            }
        }
        if !batch.is_empty() {
            upsert_dataset_resources_batch(&db, &batch, sync_ts).expect("upsert tail");
        }

        let projs = list_projects(&db, &projects).expect("list projects");
        assert_eq!(projs.len(), 5);
        assert_eq!(projs[0].dataset_count, 200);
        assert_eq!(projs[0].resource_count, 10_000);

        let t0 = Instant::now();
        let hits = search_resources(&db, "lifetime_revenue", 25, None).expect("search 50k");
        let elapsed = t0.elapsed();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].resource_name, "customer_lifetime_revenue_gold");
        assert_eq!(hits[0].project_id, "corp-proj-3");
        assert!(
            elapsed.as_millis() < 500,
            "search over 50k objects took too long: {elapsed:?}"
        );

        // Verify updating one dataset preserves cached schemas & prunes removed tables
        save_resource_schema(
            &db,
            SaveResourceSchemaParams {
                project_id: "corp-proj-0",
                dataset_id: "domain_ds_000",
                resource_name: "fact_events_01_daily",
                resource_type: "TABLE",
                routine_type: None,
                description: Some("keep schema"),
                num_rows: Some(42),
                num_bytes: Some(1024),
                partitioning_info: Some("DAY(ts)"),
                clustering_fields: &["user_id".into()],
                columns: &[CachedColumnInfo {
                    column_path: "user_id".into(),
                    ordinal_pos: 0,
                    data_type: "STRING".into(),
                    mode: "REQUIRED".into(),
                    description: None,
                }],
            },
        )
        .expect("save schema");

        upsert_dataset_resources_batch(
            &db,
            &[(
                "corp-proj-0".into(),
                "domain_ds_000".into(),
                vec![ResourceUpsert {
                    resource_name: "fact_events_01_daily".into(),
                    resource_type: "TABLE".into(),
                    routine_type: None,
                    description: None,
                    num_rows: None,
                    num_bytes: None,
                    partitioning_info: None,
                    clustering_fields: vec![],
                }],
            )],
            sync_ts + 10,
        )
        .expect("refresh single dataset");

        let ds_res = list_resources(&db, "corp-proj-0", "domain_ds_000", None, 0, 100).unwrap();
        assert_eq!(ds_res.total, 1);
        let detail = get_resource_schema(&db, "corp-proj-0", "domain_ds_000", "fact_events_01_daily")
            .unwrap()
            .unwrap();
        assert_eq!(detail.columns.len(), 1);
        assert_eq!(detail.resource.partitioning_info.as_deref(), Some("DAY(ts)"));
    }

    #[test]
    fn stores_and_filters_discovered_projects_and_syncs_friendly_names() {
        let db = Database::open_in_memory().expect("open mem db");
        ensure_projects(&db, &["analytics-prod".to_string()]).expect("ensure project");

        let items = vec![
            DiscoveredProjectUpsert {
                project_id: "analytics-prod".into(),
                friendly_name: Some("Analytics Production".into()),
                numeric_id: Some("1001".into()),
            },
            DiscoveredProjectUpsert {
                project_id: "finance-core".into(),
                friendly_name: Some("Finance Data Warehouse".into()),
                numeric_id: Some("1002".into()),
            },
            DiscoveredProjectUpsert {
                project_id: "marketing-analytics".into(),
                friendly_name: None,
                numeric_id: None,
            },
        ];
        replace_discovered_projects(&db, "prof-1", &items, 12345).expect("replace discovered");

        let all = list_discovered_projects(&db, "prof-1", None, 100).expect("list all");
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].project_id, "analytics-prod");

        let matched =
            list_discovered_projects(&db, "prof-1", Some("warehouse"), 100).expect("filter name");
        assert_eq!(matched.len(), 1);
        assert_eq!(matched[0].project_id, "finance-core");

        let cached =
            list_projects(&db, &["analytics-prod".to_string()]).expect("cached friendly name");
        assert_eq!(cached.len(), 1);
        assert_eq!(
            cached[0].friendly_name.as_deref(),
            Some("Analytics Production")
        );
    }

    #[test]
    fn scopes_local_search_to_allowed_projects_when_provided() {
        let db = Database::open_in_memory().expect("open mem db");
        ensure_projects(&db, &["starred-proj".into(), "other-proj".into()]).expect("projects");
        let sync_ts = 1_700_000_000_i64;
        upsert_datasets_batch(
            &db,
            "starred-proj",
            &[DatasetUpsert {
                dataset_id: "core".into(),
                location: Some("US".into()),
                description: None,
            }],
            sync_ts,
        )
        .expect("ds1");
        upsert_datasets_batch(
            &db,
            "other-proj",
            &[DatasetUpsert {
                dataset_id: "core".into(),
                location: Some("US".into()),
                description: None,
            }],
            sync_ts,
        )
        .expect("ds2");
        upsert_dataset_resources_batch(
            &db,
            &[
                (
                    "starred-proj".into(),
                    "core".into(),
                    vec![ResourceUpsert {
                        resource_name: "orders_daily".into(),
                        resource_type: "TABLE".into(),
                        routine_type: None,
                        description: None,
                        num_rows: None,
                        num_bytes: None,
                        partitioning_info: None,
                        clustering_fields: vec![],
                    }],
                ),
                (
                    "other-proj".into(),
                    "core".into(),
                    vec![ResourceUpsert {
                        resource_name: "orders_daily_archive".into(),
                        resource_type: "TABLE".into(),
                        routine_type: None,
                        description: None,
                        num_rows: None,
                        num_bytes: None,
                        partitioning_info: None,
                        clustering_fields: vec![],
                    }],
                ),
            ],
            sync_ts,
        )
        .expect("resources");

        let scoped = search_resources(&db, "orders", 25, Some(&["starred-proj".to_string()]))
            .expect("scoped search");
        assert!(scoped.iter().all(|h| h.project_id == "starred-proj"));
        assert_eq!(scoped.len(), 1);

        let empty_scope = search_resources(&db, "orders", 25, Some(&[]))
            .expect("empty scope search");
        assert!(empty_scope.is_empty());

        let unscoped = search_resources(&db, "orders", 25, None).expect("unscoped search");
        assert_eq!(unscoped.len(), 2);
    }

    #[test]
    fn merges_remote_and_local_search_hits_deduping_and_marking_favourites() {
        let local = vec![SearchHit {
            fqn: "proj-a.ds.orders".into(),
            project_id: "proj-a".into(),
            dataset_id: "ds".into(),
            resource_name: "orders".into(),
            resource_type: "TABLE".into(),
            description: None,
            is_favourite: false,
            score: 100,
        }];
        let remote = vec![
            SearchHit {
                fqn: "proj-a.ds.orders".into(),
                project_id: "proj-a".into(),
                dataset_id: "ds".into(),
                resource_name: "orders".into(),
                resource_type: "TABLE".into(),
                description: Some("From Dataplex".into()),
                is_favourite: false,
                score: 500,
            },
            SearchHit {
                fqn: "proj-b.mart.orders".into(),
                project_id: "proj-b".into(),
                dataset_id: "mart".into(),
                resource_name: "orders".into(),
                resource_type: "VIEW".into(),
                description: Some("Remote view".into()),
                is_favourite: false,
                score: 499,
            },
        ];
        let mut favs = HashSet::new();
        favs.insert(fav_key("proj-b", "mart", "orders"));

        let merged = merge_search_hits("orders", local, remote, &favs, 20);
        assert_eq!(merged.len(), 2);
        assert_eq!(merged[0].fqn, "proj-b.mart.orders");
        assert!(merged[0].is_favourite);
        assert_eq!(merged[1].fqn, "proj-a.ds.orders");
        assert_eq!(merged[1].description.as_deref(), Some("From Dataplex"));
    }
}

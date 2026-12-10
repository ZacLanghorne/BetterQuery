use crate::bigquery::metadata::{self, ObjectInspectorDetail};
use crate::bigquery::types::QueryExecutionResult;
use crate::db::metadata_repo::{
    ensure_projects, get_columns_for_tables, get_resource_schema, list_datasets,
    list_discovered_projects, list_projects, list_resources, load_favourite_keys,
    merge_search_hits, replace_discovered_projects, save_resource_schema, search_resources,
    CachedColumnInfo, CachedDatasetSummary, CachedProjectSummary, CachedResourceSummary,
    DiscoveredProject, PagedResult, ResourceSchemaDetail, SaveResourceSchemaParams, SearchHit,
};
use crate::db::workspace_repo::{get_or_create_active_profile, save_profile, ConnectionProfile};
use crate::error::AppError;
use crate::indexer;
use crate::state::AppState;
use chrono::Utc;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tauri::{AppHandle, State};

fn collect_configured_projects(profile: &ConnectionProfile) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in std::iter::once(&profile.billing_project_id).chain(profile.visible_projects.iter()) {
        let clean = raw.trim();
        if !clean.is_empty() && seen.insert(clean.to_string()) {
            out.push(clean.to_string());
        }
    }
    out
}

#[tauri::command]
pub async fn metadata_sync_all(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    let projects = collect_configured_projects(&profile);
    if projects.is_empty() {
        return Err(AppError::Config(
            "Configure a Billing Project ID or Visible Projects before syncing metadata."
                .to_string(),
        ));
    }

    state
        .indexer
        .start_sync(
            app,
            state.db.clone(),
            Arc::clone(&state.bq),
            profile,
            projects,
            "all".to_string(),
        )
        .await;
    Ok(())
}

#[tauri::command]
pub async fn metadata_sync_project(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    state
        .indexer
        .start_sync(
            app,
            state.db.clone(),
            Arc::clone(&state.bq),
            profile,
            vec![project_id],
            "project".to_string(),
        )
        .await;
    Ok(())
}

#[tauri::command]
pub async fn metadata_sync_dataset(
    state: State<'_, AppState>,
    project_id: String,
    dataset_id: String,
) -> Result<usize, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    indexer::sync_single_dataset(&state.db, &state.bq, &profile, &project_id, &dataset_id).await
}

#[tauri::command]
pub async fn metadata_sync_cancel(state: State<'_, AppState>) -> Result<bool, AppError> {
    Ok(state.indexer.cancel_sync().await)
}

#[tauri::command]
pub async fn explorer_list_projects(
    state: State<'_, AppState>,
) -> Result<Vec<CachedProjectSummary>, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    let configured = collect_configured_projects(&profile);
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || list_projects(&db, &configured))
        .await
        .map_err(|e| AppError::Internal(format!("Projects query failed: {e}")))?
}

#[tauri::command]
pub async fn explorer_list_discovered_projects(
    state: State<'_, AppState>,
    filter: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<DiscoveredProject>, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    let profile_id = profile.id.clone();
    let db = state.db.clone();
    let lim = limit.unwrap_or(2000);
    tokio::task::spawn_blocking(move || {
        list_discovered_projects(&db, &profile_id, filter.as_deref(), lim)
    })
    .await
    .map_err(|e| AppError::Internal(format!("Discovered projects query failed: {e}")))?
}

#[tauri::command]
pub async fn explorer_discover_projects(
    state: State<'_, AppState>,
) -> Result<Vec<DiscoveredProject>, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    let discovered = metadata::list_accessible_projects(&state.bq, &profile).await?;
    let now = Utc::now().timestamp();
    let db = state.db.clone();
    let profile_id = profile.id.clone();

    tokio::task::spawn_blocking(move || -> Result<Vec<DiscoveredProject>, AppError> {
        replace_discovered_projects(&db, &profile_id, &discovered, now)?;
        list_discovered_projects(&db, &profile_id, None, 5000)
    })
    .await
    .map_err(|e| AppError::Internal(format!("Failed saving discovered projects: {e}")))?
}

#[tauri::command]
pub async fn explorer_add_projects(
    app: AppHandle,
    state: State<'_, AppState>,
    project_ids: Vec<String>,
    sync_now: Option<bool>,
) -> Result<ConnectionProfile, AppError> {
    let mut profile = get_or_create_active_profile(&state.db)?;
    let mut seen: HashSet<String> = collect_configured_projects(&profile).into_iter().collect();

    let mut clean_visible = Vec::new();
    let mut seen_visible = HashSet::new();
    for existing in &profile.visible_projects {
        let trimmed = existing.trim();
        if !trimmed.is_empty() && seen_visible.insert(trimmed.to_string()) {
            clean_visible.push(trimmed.to_string());
        }
    }

    let mut newly_added = Vec::new();
    for raw in project_ids {
        let clean = raw.trim().to_string();
        if clean.is_empty() {
            continue;
        }
        if seen.insert(clean.clone()) {
            newly_added.push(clean.clone());
        }
        if clean != profile.billing_project_id.trim() && seen_visible.insert(clean.clone()) {
            clean_visible.push(clean);
        }
    }

    profile.visible_projects = clean_visible;
    let saved = save_profile(&state.db, profile)?;
    let configured = collect_configured_projects(&saved);
    ensure_projects(&state.db, &configured)?;

    if sync_now.unwrap_or(true) && !newly_added.is_empty() {
        state
            .indexer
            .start_sync(
                app,
                state.db.clone(),
                Arc::clone(&state.bq),
                saved.clone(),
                newly_added,
                "projects".to_string(),
            )
            .await;
    }

    Ok(saved)
}

#[tauri::command]
pub async fn explorer_remove_project(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<ConnectionProfile, AppError> {
    let target = project_id.trim();
    if target.is_empty() {
        return Err(AppError::Config(
            "Project ID cannot be empty.".to_string(),
        ));
    }

    let mut profile = get_or_create_active_profile(&state.db)?;
    if profile.billing_project_id.trim() == target {
        return Err(AppError::Config(
            "Cannot remove the active billing project from Explorer. Change your billing project in Connection Settings first.".to_string(),
        ));
    }

    profile
        .visible_projects
        .retain(|item| item.trim() != target);
    save_profile(&state.db, profile)
}

#[tauri::command]
pub async fn explorer_list_datasets(
    state: State<'_, AppState>,
    project_id: String,
    filter: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<PagedResult<CachedDatasetSummary>, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        list_datasets(
            &db,
            &project_id,
            filter.as_deref(),
            offset.unwrap_or(0),
            limit.unwrap_or(500),
        )
    })
    .await
    .map_err(|e| AppError::Internal(format!("Datasets query failed: {e}")))?
}

#[tauri::command]
pub async fn explorer_list_resources(
    state: State<'_, AppState>,
    project_id: String,
    dataset_id: String,
    filter: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<PagedResult<CachedResourceSummary>, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        list_resources(
            &db,
            &project_id,
            &dataset_id,
            filter.as_deref(),
            offset.unwrap_or(0),
            limit.unwrap_or(500),
        )
    })
    .await
    .map_err(|e| AppError::Internal(format!("Resources query failed: {e}")))?
}

#[tauri::command]
pub async fn explorer_get_resource_schema(
    state: State<'_, AppState>,
    project_id: String,
    dataset_id: String,
    resource_name: String,
    resource_type: Option<String>,
    force_refresh: Option<bool>,
) -> Result<ResourceSchemaDetail, AppError> {
    let force = force_refresh.unwrap_or(false);
    if !force {
        let db = state.db.clone();
        let p = project_id.clone();
        let d = dataset_id.clone();
        let r = resource_name.clone();
        let cached =
            tokio::task::spawn_blocking(move || get_resource_schema(&db, &p, &d, &r))
                .await
                .map_err(|e| AppError::Internal(format!("Schema cache lookup failed: {e}")))??;
        if let Some(detail) = cached {
            if detail.resource.schema_loaded_at.is_some() {
                return Ok(detail);
            }
        }
    }

    let profile = get_or_create_active_profile(&state.db)?;
    let is_routine = resource_type
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("ROUTINE"));

    let fetched = if is_routine {
        metadata::get_routine_schema(
            &state.bq,
            &profile,
            &project_id,
            &dataset_id,
            &resource_name,
        )
        .await?
    } else {
        metadata::get_table_schema(
            &state.bq,
            &profile,
            &project_id,
            &dataset_id,
            &resource_name,
        )
        .await?
    };

    let db_w = state.db.clone();
    let p = project_id.clone();
    let d = dataset_id.clone();
    let r = resource_name.clone();
    tokio::task::spawn_blocking(move || -> Result<ResourceSchemaDetail, AppError> {
        save_resource_schema(
            &db_w,
            SaveResourceSchemaParams {
                project_id: &p,
                dataset_id: &d,
                resource_name: &r,
                resource_type: &fetched.resource_type,
                routine_type: fetched.routine_type.as_deref(),
                description: fetched.description.as_deref(),
                num_rows: fetched.num_rows,
                num_bytes: fetched.num_bytes,
                partitioning_info: fetched.partitioning_info.as_deref(),
                clustering_fields: &fetched.clustering_fields,
                columns: &fetched.columns,
            },
        )?;
        get_resource_schema(&db_w, &p, &d, &r)?
            .ok_or_else(|| AppError::Database("Failed reloading saved schema".to_string()))
    })
    .await
    .map_err(|e| AppError::Internal(format!("Schema save worker failed: {e}")))?
}

#[tauri::command]
pub async fn explorer_inspect_object(
    state: State<'_, AppState>,
    project_id: String,
    dataset_id: String,
    resource_name: String,
    resource_type: Option<String>,
) -> Result<ObjectInspectorDetail, AppError> {
    let clean_project = project_id.trim().to_string();
    let clean_dataset = dataset_id.trim().to_string();
    let clean_resource = resource_name.trim().to_string();
    if clean_project.is_empty() || clean_dataset.is_empty() || clean_resource.is_empty() {
        return Err(AppError::Config(
            "Project ID, dataset ID, and object name are required to inspect an object."
                .to_string(),
        ));
    }

    let profile = get_or_create_active_profile(&state.db)?;
    let hint = if resource_type.is_some() {
        resource_type
    } else {
        let db = state.db.clone();
        let p = clean_project.clone();
        let d = clean_dataset.clone();
        let r = clean_resource.clone();
        tokio::task::spawn_blocking(move || get_resource_schema(&db, &p, &d, &r))
            .await
            .ok()
            .and_then(|res| res.ok())
            .flatten()
            .map(|detail| detail.resource.resource_type)
    };

    let (detail, fetched_cache) = metadata::inspect_object_detail(
        &state.bq,
        &profile,
        &clean_project,
        &clean_dataset,
        &clean_resource,
        hint.as_deref(),
    )
    .await?;

    let db_w = state.db.clone();
    let p = clean_project;
    let d = clean_dataset;
    let r = clean_resource;
    let _ = tokio::task::spawn_blocking(move || -> Result<(), AppError> {
        save_resource_schema(
            &db_w,
            SaveResourceSchemaParams {
                project_id: &p,
                dataset_id: &d,
                resource_name: &r,
                resource_type: &fetched_cache.resource_type,
                routine_type: fetched_cache.routine_type.as_deref(),
                description: fetched_cache.description.as_deref(),
                num_rows: fetched_cache.num_rows,
                num_bytes: fetched_cache.num_bytes,
                partitioning_info: fetched_cache.partitioning_info.as_deref(),
                clustering_fields: &fetched_cache.clustering_fields,
                columns: &fetched_cache.columns,
            },
        )
    })
    .await;

    Ok(detail)
}

#[tauri::command]
pub async fn explorer_get_columns_batch(
    state: State<'_, AppState>,
    tables: Vec<(String, String, String)>,
) -> Result<HashMap<String, Vec<CachedColumnInfo>>, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || get_columns_for_tables(&db, &tables))
        .await
        .map_err(|e| AppError::Internal(format!("Batch column lookup failed: {e}")))?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AllProjectsSearchResponse {
    pub hits: Vec<SearchHit>,
    pub source: String,
    pub notice: Option<String>,
}

#[tauri::command]
pub async fn explorer_search_resources(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    let configured = collect_configured_projects(&profile);
    let db = state.db.clone();
    let lim = limit.unwrap_or(60);
    tokio::task::spawn_blocking(move || {
        let allowed = if configured.is_empty() {
            None
        } else {
            Some(configured.as_slice())
        };
        search_resources(&db, &query, lim, allowed)
    })
    .await
    .map_err(|e| AppError::Internal(format!("Search worker failed: {e}")))?
}

#[tauri::command]
pub async fn explorer_search_all_projects(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<AllProjectsSearchResponse, AppError> {
    let lim = limit.unwrap_or(100).clamp(1, 200);
    let trimmed = query.trim().to_string();
    let profile = get_or_create_active_profile(&state.db)?;
    let profile_id = profile.id.clone();
    let db = state.db.clone();
    let query_for_db = trimmed.clone();

    let (local_hits, fav_keys, discovered_ids) = tokio::task::spawn_blocking(move || {
        let local = search_resources(&db, &query_for_db, lim, None)?;
        let favs = load_favourite_keys(&db)?;
        let discovered = list_discovered_projects(&db, &profile_id, None, 200)?
            .into_iter()
            .map(|p| p.project_id)
            .collect::<Vec<_>>();
        Ok::<_, AppError>((local, favs, discovered))
    })
    .await
    .map_err(|e| AppError::Internal(format!("Search worker failed: {e}")))??;

    if trimmed.len() < 2 {
        return Ok(AllProjectsSearchResponse {
            hits: local_hits,
            source: "local_only".to_string(),
            notice: None,
        });
    }

    if profile.billing_project_id.trim().is_empty() {
        return Ok(AllProjectsSearchResponse {
            hits: local_hits,
            source: "local_only".to_string(),
            notice: Some(
                "Set a Billing Project ID in Connection Settings to search across all projects."
                    .to_string(),
            ),
        });
    }

    match metadata::search_all_projects_dataplex(
        Arc::clone(&state.bq),
        &profile,
        &trimmed,
        lim,
        &discovered_ids,
    )
    .await
    {
        Ok(remote_hits) => {
            let merged = merge_search_hits(&trimmed, local_hits, remote_hits, &fav_keys, lim);
            Ok(AllProjectsSearchResponse {
                hits: merged,
                source: "dataplex".to_string(),
                notice: None,
            })
        }
        Err(notice) => Ok(AllProjectsSearchResponse {
            hits: local_hits,
            source: "local_only".to_string(),
            notice: Some(notice),
        }),
    }
}

#[tauri::command]
pub async fn explorer_preview_table(
    state: State<'_, AppState>,
    tab_id: String,
    project_id: String,
    dataset_id: String,
    table_name: String,
) -> Result<QueryExecutionResult, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    metadata::preview_table_data(
        &state.bq,
        &state.results,
        &profile,
        &tab_id,
        &project_id,
        &dataset_id,
        &table_name,
    )
    .await
}

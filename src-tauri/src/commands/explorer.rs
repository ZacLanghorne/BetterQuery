use crate::bigquery::metadata;
use crate::bigquery::types::QueryExecutionResult;
use crate::db::metadata_repo::{
    get_columns_for_tables, get_resource_schema, list_datasets, list_projects, list_resources,
    save_resource_schema, search_resources, CachedColumnInfo, CachedDatasetSummary,
    CachedProjectSummary, CachedResourceSummary, PagedResult, ResourceSchemaDetail,
    SaveResourceSchemaParams, SearchHit,
};
use crate::db::workspace_repo::{get_or_create_active_profile, ConnectionProfile};
use crate::error::AppError;
use crate::indexer;
use crate::state::AppState;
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
pub async fn explorer_get_columns_batch(
    state: State<'_, AppState>,
    tables: Vec<(String, String, String)>,
) -> Result<HashMap<String, Vec<CachedColumnInfo>>, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || get_columns_for_tables(&db, &tables))
        .await
        .map_err(|e| AppError::Internal(format!("Batch column lookup failed: {e}")))?
}

#[tauri::command]
pub async fn explorer_search_resources(
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<SearchHit>, AppError> {
    let db = state.db.clone();
    let lim = limit.unwrap_or(60);
    tokio::task::spawn_blocking(move || search_resources(&db, &query, lim))
        .await
        .map_err(|e| AppError::Internal(format!("Search worker failed: {e}")))?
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

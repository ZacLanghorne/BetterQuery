use crate::error::AppError;
use crate::results::{export, ResultWindowResponse, SortDirection};
use crate::state::AppState;
use std::path::PathBuf;
use tauri::State;

#[tauri::command]
pub async fn results_fetch_window(
    state: State<'_, AppState>,
    result_id: String,
    offset: usize,
    limit: usize,
    sort_col: Option<usize>,
    sort_dir: Option<SortDirection>,
) -> Result<ResultWindowResponse, AppError> {
    let clamped_limit = limit.clamp(1, 2000);
    state
        .results
        .fetch_window(&result_id, offset, clamped_limit, sort_col, sort_dir)
        .await
}

#[tauri::command]
pub async fn results_export_csv(
    state: State<'_, AppState>,
    result_id: String,
    path: String,
) -> Result<usize, AppError> {
    let buffered = state.results.get(&result_id).await?;
    let dest = PathBuf::from(path);
    tokio::task::spawn_blocking(move || export::export_to_csv(&buffered, &dest))
        .await
        .map_err(|e| AppError::Internal(format!("CSV export worker failed: {e}")))?
}

#[tauri::command]
pub async fn results_export_json(
    state: State<'_, AppState>,
    result_id: String,
    path: String,
    ndjson: bool,
) -> Result<usize, AppError> {
    let buffered = state.results.get(&result_id).await?;
    let dest = PathBuf::from(path);
    tokio::task::spawn_blocking(move || export::export_to_json(&buffered, &dest, ndjson))
        .await
        .map_err(|e| AppError::Internal(format!("JSON export worker failed: {e}")))?
}

#[tauri::command]
pub async fn results_evict_tab(
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<(), AppError> {
    state.results.evict_tab(&tab_id).await;
    Ok(())
}

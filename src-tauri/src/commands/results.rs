use crate::bigquery::jobs::{self, QueryResultsPageRequest};
use crate::db::workspace_repo::get_or_create_active_profile;
use crate::error::AppError;
use crate::results::export::{ExportFormat, ResultStreamWriter};
use crate::results::{
    ColumnFilter, ResultWindowQuery, ResultWindowResponse, SelectionStatsRequest,
    SelectionStatsResponse, SortDirection,
};
use crate::state::AppState;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::State;

const EXPORT_PAGE_SIZE: usize = 50_000;

async fn export_buffered_and_remote(
    state: &AppState,
    result_id: &str,
    dest: PathBuf,
    format: ExportFormat,
) -> Result<usize, AppError> {
    let buffered = state.results.get(result_id).await?;

    let Some(cont) = buffered.remote_continuation.clone() else {
        let fast_buffered = Arc::clone(&buffered);
        return tokio::task::spawn_blocking(move || {
            let mut writer =
                ResultStreamWriter::create(&dest, fast_buffered.schema.clone(), format)?;
            writer.write_rows(&fast_buffered.rows)?;
            writer.finish()
        })
        .await
        .map_err(|e| AppError::Internal(format!("Export worker failed: {e}")))?;
    };

    // Load active profile upfront so auth/config errors fail before opening any output file.
    let profile = get_or_create_active_profile(&state.db)?;
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<Vec<serde_json::Value>>>(4);

    let writer_buffered = Arc::clone(&buffered);
    let writer_dest = dest.clone();
    let writer_handle = tokio::task::spawn_blocking(move || {
        let mut writer =
            ResultStreamWriter::create(&writer_dest, writer_buffered.schema.clone(), format)?;
        writer.write_rows(&writer_buffered.rows)?;
        while let Some(batch) = rx.blocking_recv() {
            writer.write_rows(&batch)?;
        }
        writer.finish()
    });

    let mut next_token = Some(cont.next_page_token);
    let mut fetch_error: Option<AppError> = None;

    while let Some(tok) = next_token {
        let req = QueryResultsPageRequest {
            billing_project_id: &cont.billing_project_id,
            job_id: &cont.job_id,
            location: cont.location.as_deref(),
            page_token: &tok,
            page_size: EXPORT_PAGE_SIZE,
        };

        match jobs::fetch_query_results_page(&state.bq, &profile, &req, &buffered.schema).await {
            Ok((rows, next)) => {
                if !rows.is_empty() && tx.send(rows).await.is_err() {
                    break;
                }
                next_token = next;
            }
            Err(err) => {
                fetch_error = Some(err);
                break;
            }
        }
    }

    drop(tx);

    let writer_res = writer_handle
        .await
        .map_err(|e| AppError::Internal(format!("Export writer task panicked: {e}")));

    if let Some(err) = fetch_error {
        let _ = std::fs::remove_file(&dest);
        return Err(err);
    }

    match writer_res {
        Ok(Ok(total_written)) => Ok(total_written),
        Ok(Err(err)) => {
            let _ = std::fs::remove_file(&dest);
            Err(err)
        }
        Err(err) => {
            let _ = std::fs::remove_file(&dest);
            Err(err)
        }
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn results_fetch_window(
    state: State<'_, AppState>,
    result_id: String,
    offset: usize,
    limit: usize,
    sort_col: Option<usize>,
    sort_field_path: Option<Vec<String>>,
    sort_dir: Option<SortDirection>,
    filters: Option<Vec<ColumnFilter>>,
) -> Result<ResultWindowResponse, AppError> {
    let clamped_limit = limit.clamp(1, 2000);
    let query = ResultWindowQuery {
        result_id,
        offset,
        limit: clamped_limit,
        sort_col,
        sort_field_path: sort_field_path.unwrap_or_default(),
        sort_dir,
        filters: filters.unwrap_or_default(),
    };
    state.results.fetch_window(&query).await
}

#[tauri::command]
pub async fn results_compute_stats(
    state: State<'_, AppState>,
    request: SelectionStatsRequest,
) -> Result<SelectionStatsResponse, AppError> {
    state.results.compute_selection_stats(&request).await
}

#[tauri::command]
pub async fn results_export_csv(
    state: State<'_, AppState>,
    result_id: String,
    path: String,
) -> Result<usize, AppError> {
    export_buffered_and_remote(&state, &result_id, PathBuf::from(path), ExportFormat::Csv).await
}

#[tauri::command]
pub async fn results_export_json(
    state: State<'_, AppState>,
    result_id: String,
    path: String,
    ndjson: bool,
) -> Result<usize, AppError> {
    let format = if ndjson {
        ExportFormat::Ndjson
    } else {
        ExportFormat::JsonArray
    };
    export_buffered_and_remote(&state, &result_id, PathBuf::from(path), format).await
}

#[tauri::command]
pub async fn results_evict(
    state: State<'_, AppState>,
    result_id: String,
) -> Result<(), AppError> {
    state.results.evict_result(&result_id).await;
    Ok(())
}

#[tauri::command]
pub async fn results_evict_tab(
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<(), AppError> {
    state.results.evict_tab(&tab_id).await;
    Ok(())
}

use crate::bigquery::load::{
    execute_load_job, inspect_upload_file, resolve_dataset_location, upload_registry_key,
    InspectUploadFileRequest, UploadFilePreview, UploadTableRequest, UploadTableResult,
};
use crate::db::workspace_repo::get_or_create_active_profile;
use crate::error::AppError;
use crate::state::AppState;
use tauri::{AppHandle, Emitter, State};
use urlencoding::encode;

pub const UPLOAD_PROGRESS_EVENT: &str = "upload://progress";

#[tauri::command]
pub async fn upload_inspect_file(
    request: InspectUploadFileRequest,
) -> Result<UploadFilePreview, AppError> {
    tokio::task::spawn_blocking(move || inspect_upload_file(&request))
        .await
        .map_err(|e| AppError::Internal(format!("File inspection task failed: {e}")))?
}

#[tauri::command]
pub async fn upload_table_data(
    app: AppHandle,
    state: State<'_, AppState>,
    mut request: UploadTableRequest,
) -> Result<UploadTableResult, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;

    if request.destination_kind.trim() == "permanent"
        && request
            .location
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty)
    {
        let project_id = request
            .project_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(profile.billing_project_id.trim())
            .to_string();
        if let Some(dataset_id) = request
            .dataset_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Ok(Some(resolved_loc)) =
                resolve_dataset_location(&state.bq, &state.db, &profile, &project_id, dataset_id)
                    .await
            {
                request.location = Some(resolved_loc);
            }
        }
    }

    let app_handle = app.clone();
    execute_load_job(&state.bq, &state.jobs, &profile, request, move |progress| {
        let _ = app_handle.emit(UPLOAD_PROGRESS_EVENT, progress);
    })
    .await
}

#[tauri::command]
pub async fn upload_cancel(
    state: State<'_, AppState>,
    upload_id: String,
) -> Result<bool, AppError> {
    let key = upload_registry_key(upload_id.trim());
    let Some(active) = state.jobs.cancel(&key).await else {
        return Ok(false);
    };

    let profile = get_or_create_active_profile(&state.db)?;
    let path = format!(
        "/projects/{}/jobs/{}/cancel",
        encode(&active.billing_project_id),
        encode(&active.job_id)
    );
    let loc_owned = active.location.unwrap_or_default();
    let qp = if loc_owned.is_empty() {
        vec![]
    } else {
        vec![("location", loc_owned.as_str())]
    };
    let _ = state.bq.post_json::<()>(&profile, &path, &qp, None, false).await;
    Ok(true)
}

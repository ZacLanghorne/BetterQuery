use crate::bigquery::jobs::{self, ExecuteQueryParams};
use crate::bigquery::types::{
    build_bq_query_parameters, DryRunResponse, QueryExecutionResult, QueryParameterInput,
    SessionAbortResult,
};
use crate::db::workspace_repo::{get_or_create_active_profile, get_settings};
use crate::error::AppError;
use crate::state::AppState;
use serde::Deserialize;
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DryRunRequest {
    pub sql: String,
    pub location: Option<String>,
    pub session_id: Option<String>,
    #[serde(default)]
    pub query_parameters: Vec<QueryParameterInput>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteQueryRequest {
    pub tab_id: String,
    pub sql: String,
    pub location: Option<String>,
    pub max_bytes_billed: Option<i64>,
    pub row_limit: Option<i64>,
    pub create_session: Option<bool>,
    pub session_id: Option<String>,
    pub use_query_cache: Option<bool>,
    #[serde(default)]
    pub query_parameters: Vec<QueryParameterInput>,
}

/// Resolves the effective positive limit (`maximumBytesBilled` or default `row_limit`):
/// - `Some(v)` where `v < 0` explicitly disables the global cap for this tab/run (`None`).
/// - `Some(v)` where `v > 0` enforces the tab/run override.
/// - `None` or `Some(0)` inherits `global_default` if positive.
pub fn resolve_effective_positive_limit(
    tab_override: Option<i64>,
    global_default: Option<i64>,
) -> Option<i64> {
    match tab_override {
        Some(v) if v < 0 => None,
        Some(v) if v > 0 => Some(v),
        _ => global_default.filter(|&v| v > 0),
    }
}

#[tauri::command]
pub async fn query_dry_run(
    state: State<'_, AppState>,
    request: DryRunRequest,
) -> Result<DryRunResponse, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    let settings = get_settings(&state.db)?;
    let params = build_bq_query_parameters(&request.query_parameters)?;
    jobs::dry_run(
        &state.bq,
        &profile,
        &request.sql,
        request.location.as_deref(),
        request.session_id.as_deref(),
        &params,
        settings.cost_per_tib_usd,
    )
    .await
}

#[tauri::command]
pub async fn query_execute(
    state: State<'_, AppState>,
    request: ExecuteQueryRequest,
) -> Result<QueryExecutionResult, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    let settings = get_settings(&state.db)?;
    let effective_max_bytes =
        resolve_effective_positive_limit(request.max_bytes_billed, settings.default_max_bytes_billed);
    let effective_row_limit =
        resolve_effective_positive_limit(request.row_limit, settings.default_row_limit);
    let params = build_bq_query_parameters(&request.query_parameters)?;
    jobs::execute_query(
        &state.bq,
        &state.db,
        &state.jobs,
        &state.results,
        &profile,
        ExecuteQueryParams {
            tab_id: &request.tab_id,
            sql: &request.sql,
            location: request.location.as_deref(),
            max_bytes_billed: effective_max_bytes,
            row_limit: effective_row_limit,
            create_session: request.create_session.unwrap_or(false),
            session_id: request.session_id.as_deref(),
            use_query_cache: request.use_query_cache.unwrap_or(true),
            query_parameters: &params,
            cost_per_tib_usd: settings.cost_per_tib_usd,
        },
    )
    .await
}

#[tauri::command]
pub async fn query_cancel(state: State<'_, AppState>, tab_id: String) -> Result<bool, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    jobs::cancel_query(&state.bq, &state.jobs, &profile, &tab_id).await
}

#[tauri::command]
pub async fn session_abort(
    state: State<'_, AppState>,
    session_id: String,
    location: String,
) -> Result<SessionAbortResult, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    jobs::abort_session(&state.bq, &profile, &session_id, &location).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_limit_precedence_correctly() {
        assert_eq!(resolve_effective_positive_limit(None, None), None);
        assert_eq!(
            resolve_effective_positive_limit(None, Some(200)),
            Some(200)
        );
        assert_eq!(
            resolve_effective_positive_limit(Some(500), Some(200)),
            Some(500)
        );
        // -1 explicitly overrides global cap with Unlimited
        assert_eq!(
            resolve_effective_positive_limit(Some(-1), Some(200)),
            None
        );
    }
}

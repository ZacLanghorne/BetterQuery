use crate::db::workspace_repo::{get_or_create_active_profile, get_settings};
use crate::eda::local_engine::{
    drilldown_column_local, group_by_local, preview_local, profile_columns_local,
};
use crate::eda::remote_sql::{
    build_drilldown_sql, build_eject_sql, build_group_by_sql, build_preview_sql,
    build_profile_batch_sql, parse_histogram_rows, parse_profile_batch_row,
    parse_time_series_rows, parse_top_category_rows, DrilldownQueryKind,
};
use crate::eda::{
    estimate_remote_cost_internal, estimate_sql_cost_internal, is_bool_bq_type,
    make_error_summary, make_restricted_summary, parse_restricted_columns_from_error,
    run_preflight, run_remote_ephemeral, source_meta_from_preflight, source_query_context,
    CategoryFrequency, ColumnDrilldownResult, ColumnProfileSummary, EdaColumnDescriptor,
    EdaCostEstimate, EdaEjectSqlKind, EdaExecutionMode, EdaFilter, EdaGroupByRequest,
    EdaGroupByResult, EdaPreflightResponse, EdaPreviewResult, EdaProfileBatchEvent, EdaScope,
    EdaSource,
};
use crate::error::AppError;
use crate::state::AppState;
use std::collections::HashSet;
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};

const REMOTE_BATCH_SIZE: usize = 15;

#[tauri::command]
pub async fn eda_preflight(
    state: State<'_, AppState>,
    session_id: String,
    source: EdaSource,
) -> Result<EdaPreflightResponse, AppError> {
    let _ = session_id;
    run_preflight(&state.db, &state.bq, &state.results, &source).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn eda_estimate_cost(
    state: State<'_, AppState>,
    session_id: String,
    source: EdaSource,
    resource_type: Option<String>,
    location: Option<String>,
    scope: EdaScope,
    filters: Vec<EdaFilter>,
    all_columns: Vec<EdaColumnDescriptor>,
    selected_paths: Vec<String>,
) -> Result<EdaCostEstimate, AppError> {
    let _ = session_id;
    if scope.mode == EdaExecutionMode::Local {
        return Ok(EdaCostEstimate {
            valid: true,
            total_bytes_processed: Some(0),
            estimated_cost_usd: Some(0.0),
            error: None,
            required_partition_column: None,
            restricted_columns: Vec::new(),
        });
    }

    let settings = get_settings(&state.db)?;
    let profile = get_or_create_active_profile(&state.db)?;
    let (eff_type, eff_loc) =
        source_meta_from_preflight(&source, resource_type.as_deref(), location.as_deref());

    estimate_remote_cost_internal(
        &state.bq,
        &profile,
        &source,
        &eff_type,
        eff_loc.as_deref(),
        &scope,
        &filters,
        &all_columns,
        &selected_paths,
        settings.cost_per_tib_usd,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn eda_profile_columns(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
    generation_id: u64,
    source: EdaSource,
    resource_type: Option<String>,
    location: Option<String>,
    scope: EdaScope,
    filters: Vec<EdaFilter>,
    columns: Vec<EdaColumnDescriptor>,
) -> Result<Vec<ColumnProfileSummary>, AppError> {
    if columns.is_empty() {
        return Ok(Vec::new());
    }

    if scope.mode == EdaExecutionMode::Local {
        let EdaSource::QueryResult { ref result_id, .. } = source else {
            return Err(AppError::Config(
                "Local EDA mode requires an executed query result.".to_string(),
            ));
        };
        let buffered = state.results.get(result_id).await?;
        let cols_clone = columns.clone();
        let filters_clone = filters.clone();
        let (row_count, profiles) = tokio::task::spawn_blocking(move || {
            profile_columns_local(&buffered, &cols_clone, &filters_clone)
        })
        .await
        .map_err(|e| AppError::Internal(format!("Local EDA profiling failed: {e}")))?;

        let _ = app.emit(
            "eda://profile-batch",
            EdaProfileBatchEvent {
                session_id,
                generation_id,
                batch_index: 0,
                total_batches: 1,
                profiles: profiles.clone(),
                bytes_processed: Some(0),
                estimated_cost_usd: Some(0.0),
                row_count: Some(row_count),
            },
        );
        return Ok(profiles);
    }

    let settings = get_settings(&state.db)?;
    let profile = get_or_create_active_profile(&state.db)?;
    let (eff_type, eff_loc) =
        source_meta_from_preflight(&source, resource_type.as_deref(), location.as_deref());
    let (src_loc, bq_session_id, bq_params) = source_query_context(&source)?;
    let run_loc = eff_loc
        .or(src_loc)
        .or_else(|| Some(profile.default_location.clone()));

    let cancel_token = state.eda_jobs.begin_session_token(&session_id).await;

    let mut all_profiles: Vec<ColumnProfileSummary> = Vec::with_capacity(columns.len());
    let mut pre_restricted: Vec<ColumnProfileSummary> = Vec::new();
    let mut profilable: Vec<EdaColumnDescriptor> = Vec::new();

    for col in columns {
        if col.is_restricted {
            pre_restricted.push(make_restricted_summary(&col));
        } else {
            profilable.push(col);
        }
    }

    let chunks: Vec<Vec<EdaColumnDescriptor>> = profilable
        .chunks(REMOTE_BATCH_SIZE)
        .map(|c| c.to_vec())
        .collect();
    let total_batches = chunks.len().max(1);

    if !pre_restricted.is_empty() && chunks.is_empty() {
        let _ = app.emit(
            "eda://profile-batch",
            EdaProfileBatchEvent {
                session_id,
                generation_id,
                batch_index: 0,
                total_batches: 1,
                profiles: pre_restricted.clone(),
                bytes_processed: Some(0),
                estimated_cost_usd: Some(0.0),
                row_count: None,
            },
        );
        return Ok(pre_restricted);
    }

    for (batch_idx, mut batch_cols) in chunks.into_iter().enumerate() {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }

        let mut batch_profiles: Vec<ColumnProfileSummary> = Vec::new();
        if batch_idx == 0 && !pre_restricted.is_empty() {
            batch_profiles.extend(pre_restricted.clone());
        }

        let sql = build_profile_batch_sql(&source, &eff_type, &scope, &filters, &batch_cols)?;
        let task_key = format!("batch_{generation_id}_{batch_idx}");
        let res = run_remote_ephemeral(
            &state.bq,
            &state.jobs,
            &state.eda_jobs,
            &profile,
            &session_id,
            &task_key,
            &sql,
            run_loc.as_deref(),
            bq_session_id.as_deref(),
            &bq_params,
            settings.default_max_bytes_billed,
            settings.cost_per_tib_usd,
            10,
            &cancel_token,
        )
        .await;

        let exec = match res {
            Ok(ok) => ok,
            Err(AppError::BigQuery { message, .. }) => {
                let restricted_hits = parse_restricted_columns_from_error(&message);
                if restricted_hits.is_empty() {
                    return Err(AppError::BigQuery {
                        status: 400,
                        message,
                        details: None,
                    });
                }
                let restricted_set: HashSet<String> = restricted_hits
                    .into_iter()
                    .map(|s| s.to_ascii_lowercase())
                    .collect();
                let mut remaining = Vec::new();
                for col in batch_cols {
                    if restricted_set.contains(&col.column_path.to_ascii_lowercase()) {
                        batch_profiles.push(make_restricted_summary(&col));
                    } else {
                        remaining.push(col);
                    }
                }
                if remaining.is_empty() {
                    let _ = app.emit(
                        "eda://profile-batch",
                        EdaProfileBatchEvent {
                            session_id: session_id.clone(),
                            generation_id,
                            batch_index: batch_idx,
                            total_batches,
                            profiles: batch_profiles.clone(),
                            bytes_processed: Some(0),
                            estimated_cost_usd: Some(0.0),
                            row_count: None,
                        },
                    );
                    all_profiles.extend(batch_profiles);
                    continue;
                }
                batch_cols = remaining;
                let retry_sql =
                    build_profile_batch_sql(&source, &eff_type, &scope, &filters, &batch_cols)?;
                let retry_key = format!("batch_{generation_id}_{batch_idx}_retry");
                run_remote_ephemeral(
                    &state.bq,
                    &state.jobs,
                    &state.eda_jobs,
                    &profile,
                    &session_id,
                    &retry_key,
                    &retry_sql,
                    run_loc.as_deref(),
                    bq_session_id.as_deref(),
                    &bq_params,
                    settings.default_max_bytes_billed,
                    settings.cost_per_tib_usd,
                    10,
                    &cancel_token,
                )
                .await?
            }
            Err(other) => return Err(other),
        };

        let (row_count, parsed) = if let Some(first_row) = exec.rows.first() {
            parse_profile_batch_row(first_row, &exec.schema, &batch_cols, scope.approximate)
        } else {
            (
                0,
                batch_cols
                    .iter()
                    .map(|c| make_error_summary(c, "No summary row returned.".to_string()))
                    .collect(),
            )
        };
        batch_profiles.extend(parsed);

        let _ = app.emit(
            "eda://profile-batch",
            EdaProfileBatchEvent {
                session_id: session_id.clone(),
                generation_id,
                batch_index: batch_idx,
                total_batches,
                profiles: batch_profiles.clone(),
                bytes_processed: exec.total_bytes_processed,
                estimated_cost_usd: exec.estimated_cost_usd,
                row_count: Some(row_count),
            },
        );
        all_profiles.extend(batch_profiles);
    }

    Ok(all_profiles)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn eda_profile_column_drilldown(
    state: State<'_, AppState>,
    session_id: String,
    source: EdaSource,
    resource_type: Option<String>,
    location: Option<String>,
    scope: EdaScope,
    filters: Vec<EdaFilter>,
    column: EdaColumnDescriptor,
    existing_summary: Option<ColumnProfileSummary>,
    unnest_array: bool,
) -> Result<ColumnDrilldownResult, AppError> {
    if scope.mode == EdaExecutionMode::Local {
        let EdaSource::QueryResult { ref result_id, .. } = source else {
            return Err(AppError::Config(
                "Local EDA mode requires an executed query result.".to_string(),
            ));
        };
        let buffered = state.results.get(result_id).await?;
        let col_clone = column.clone();
        let filters_clone = filters.clone();
        return tokio::task::spawn_blocking(move || {
            drilldown_column_local(&buffered, &col_clone, &filters_clone, unnest_array)
        })
        .await
        .map_err(|e| AppError::Internal(format!("Local column drilldown failed: {e}")));
    }

    let timer = Instant::now();
    let settings = get_settings(&state.db)?;
    let profile = get_or_create_active_profile(&state.db)?;
    let (eff_type, eff_loc) =
        source_meta_from_preflight(&source, resource_type.as_deref(), location.as_deref());
    let (src_loc, bq_session_id, bq_params) = source_query_context(&source)?;
    let run_loc = eff_loc
        .or(src_loc)
        .or_else(|| Some(profile.default_location.clone()));

    let cancel_token = state.eda_jobs.begin_session_token(&session_id).await;

    let mut total_bytes: i64 = 0;
    let mut total_cost: f64 = 0.0;

    let summary = if let Some(s) = existing_summary {
        s
    } else {
        let sum_sql = build_profile_batch_sql(
            &source,
            &eff_type,
            &scope,
            &filters,
            std::slice::from_ref(&column),
        )?;
        let sum_exec = run_remote_ephemeral(
            &state.bq,
            &state.jobs,
            &state.eda_jobs,
            &profile,
            &session_id,
            "drill_summary",
            &sum_sql,
            run_loc.as_deref(),
            bq_session_id.as_deref(),
            &bq_params,
            settings.default_max_bytes_billed,
            settings.cost_per_tib_usd,
            5,
            &cancel_token,
        )
        .await?;
        total_bytes += sum_exec.total_bytes_processed.unwrap_or(0);
        total_cost += sum_exec.estimated_cost_usd.unwrap_or(0.0);
        if let Some(first_row) = sum_exec.rows.first() {
            let (_, mut parsed) = parse_profile_batch_row(
                first_row,
                &sum_exec.schema,
                std::slice::from_ref(&column),
                scope.approximate,
            );
            parsed
                .pop()
                .unwrap_or_else(|| make_error_summary(&column, "Empty profile result".into()))
        } else {
            make_error_summary(&column, "Empty profile result".into())
        }
    };

    if is_bool_bq_type(&column.data_type) && !unnest_array {
        return Ok(ColumnDrilldownResult {
            column_path: column.column_path.clone(),
            data_type: column.data_type.clone(),
            mode: column.mode.clone(),
            top_values: summary.top_values.clone(),
            other_count: 0,
            histogram: Vec::new(),
            time_series: Vec::new(),
            time_granularity: None,
            unnested: false,
            summary,
            bytes_processed: Some(total_bytes),
            estimated_cost_usd: Some(total_cost),
            elapsed_ms: timer.elapsed().as_millis() as i64,
        });
    }

    let (kind, drill_sql) =
        build_drilldown_sql(&source, &eff_type, &scope, &filters, &column, unnest_array)?;
    let drill_exec = run_remote_ephemeral(
        &state.bq,
        &state.jobs,
        &state.eda_jobs,
        &profile,
        &session_id,
        "drill_chart",
        &drill_sql,
        run_loc.as_deref(),
        bq_session_id.as_deref(),
        &bq_params,
        settings.default_max_bytes_billed,
        settings.cost_per_tib_usd,
        250,
        &cancel_token,
    )
    .await?;

    total_bytes += drill_exec.total_bytes_processed.unwrap_or(0);
    total_cost += drill_exec.estimated_cost_usd.unwrap_or(0.0);

    let mut histogram = Vec::new();
    let mut top_values: Vec<CategoryFrequency> = summary.top_values.clone();
    let mut other_count: u64 = 0;
    let mut time_series = Vec::new();
    let mut time_granularity = None;

    match kind {
        DrilldownQueryKind::NumericHistogram
        | DrilldownQueryKind::ArrayLengthHistogram
        | DrilldownQueryKind::UnnestedArrayHistogram => {
            histogram = parse_histogram_rows(&drill_exec.rows, &drill_exec.schema);
        }
        DrilldownQueryKind::TemporalSeries => {
            let (ts, gran) = parse_time_series_rows(&drill_exec.rows, &drill_exec.schema);
            time_series = ts;
            time_granularity = gran;
        }
        DrilldownQueryKind::TopCategories | DrilldownQueryKind::UnnestedArrayTopCategories => {
            let denom = if unnest_array {
                drill_exec
                    .rows
                    .iter()
                    .filter_map(|r| r.get(1).and_then(|v| v.as_u64()))
                    .sum::<u64>()
                    .max(1)
            } else {
                summary.non_null_count
            };
            let (cats, other) = parse_top_category_rows(&drill_exec.rows, &drill_exec.schema, denom);
            top_values = cats;
            other_count = other;
        }
    }

    Ok(ColumnDrilldownResult {
        column_path: column.column_path.clone(),
        data_type: column.data_type.clone(),
        mode: if unnest_array {
            "UNNESTED".to_string()
        } else {
            column.mode.clone()
        },
        summary,
        histogram,
        top_values,
        other_count,
        time_series,
        time_granularity,
        unnested: unnest_array,
        bytes_processed: Some(total_bytes),
        estimated_cost_usd: Some(total_cost),
        elapsed_ms: timer.elapsed().as_millis() as i64,
    })
}

#[tauri::command]
pub fn eda_build_sql(
    source: EdaSource,
    resource_type: Option<String>,
    scope: EdaScope,
    filters: Vec<EdaFilter>,
    kind: EdaEjectSqlKind,
) -> Result<String, AppError> {
    let (eff_type, _) = source_meta_from_preflight(&source, resource_type.as_deref(), None);
    build_eject_sql(&source, &eff_type, &scope, &filters, &kind)
}

#[tauri::command]
pub async fn eda_cancel(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<usize, AppError> {
    let profile = get_or_create_active_profile(&state.db).ok();
    let cancelled = state
        .eda_jobs
        .cancel_session(&session_id, &state.jobs, &state.bq, profile.as_ref())
        .await;
    Ok(cancelled)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn eda_estimate_group_by_cost(
    state: State<'_, AppState>,
    session_id: String,
    source: EdaSource,
    resource_type: Option<String>,
    location: Option<String>,
    scope: EdaScope,
    filters: Vec<EdaFilter>,
    request: EdaGroupByRequest,
) -> Result<EdaCostEstimate, AppError> {
    let _ = session_id;
    if scope.mode == EdaExecutionMode::Local {
        return Ok(EdaCostEstimate {
            valid: true,
            total_bytes_processed: Some(0),
            estimated_cost_usd: Some(0.0),
            error: None,
            required_partition_column: None,
            restricted_columns: Vec::new(),
        });
    }

    let settings = get_settings(&state.db)?;
    let profile = get_or_create_active_profile(&state.db)?;
    let (eff_type, eff_loc) =
        source_meta_from_preflight(&source, resource_type.as_deref(), location.as_deref());
    let sql = build_group_by_sql(&source, &eff_type, &scope, &filters, &request)?;
    estimate_sql_cost_internal(
        &state.bq,
        &profile,
        &source,
        eff_loc.as_deref(),
        &sql,
        settings.cost_per_tib_usd,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn eda_run_group_by(
    state: State<'_, AppState>,
    session_id: String,
    source: EdaSource,
    resource_type: Option<String>,
    location: Option<String>,
    scope: EdaScope,
    filters: Vec<EdaFilter>,
    request: EdaGroupByRequest,
) -> Result<EdaGroupByResult, AppError> {
    if scope.mode == EdaExecutionMode::Local {
        let EdaSource::QueryResult { ref result_id, .. } = source else {
            return Err(AppError::Config(
                "Local EDA mode requires an executed query result.".to_string(),
            ));
        };
        let buffered = state.results.get(result_id).await?;
        let filters_clone = filters.clone();
        let req_clone = request.clone();
        return tokio::task::spawn_blocking(move || {
            group_by_local(&buffered, &filters_clone, &req_clone)
        })
        .await
        .map_err(|e| AppError::Internal(format!("Local EDA group-by failed: {e}")))?;
    }

    let settings = get_settings(&state.db)?;
    let profile = get_or_create_active_profile(&state.db)?;
    let (eff_type, eff_loc) =
        source_meta_from_preflight(&source, resource_type.as_deref(), location.as_deref());
    let (src_loc, bq_session_id, bq_params) = source_query_context(&source)?;
    let run_loc = eff_loc
        .or(src_loc)
        .or_else(|| Some(profile.default_location.clone()));

    let sql = build_group_by_sql(&source, &eff_type, &scope, &filters, &request)?;
    let cancel_token = state.eda_jobs.begin_session_token(&session_id).await;
    let limit = request.limit.clamp(1, 500);
    let exec = run_remote_ephemeral(
        &state.bq,
        &state.jobs,
        &state.eda_jobs,
        &profile,
        &session_id,
        "group_by",
        &sql,
        run_loc.as_deref(),
        bq_session_id.as_deref(),
        &bq_params,
        settings.default_max_bytes_billed,
        settings.cost_per_tib_usd,
        limit,
        &cancel_token,
    )
    .await?;

    let row_count = exec.rows.len();
    let total_groups = usize::try_from(exec.total_rows).unwrap_or(row_count);
    Ok(EdaGroupByResult {
        columns: exec.schema,
        rows: exec.rows,
        total_groups,
        truncated: total_groups > row_count,
        sql,
        bytes_processed: exec.total_bytes_processed,
        estimated_cost_usd: exec.estimated_cost_usd,
        elapsed_ms: exec.elapsed_ms,
    })
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn eda_preview_rows(
    state: State<'_, AppState>,
    session_id: String,
    source: EdaSource,
    resource_type: Option<String>,
    location: Option<String>,
    scope: EdaScope,
    filters: Vec<EdaFilter>,
    columns: Vec<EdaColumnDescriptor>,
    limit: usize,
    offset: usize,
) -> Result<EdaPreviewResult, AppError> {
    if scope.mode == EdaExecutionMode::Local {
        let EdaSource::QueryResult { ref result_id, .. } = source else {
            return Err(AppError::Config(
                "Local EDA mode requires an executed query result.".to_string(),
            ));
        };
        let buffered = state.results.get(result_id).await?;
        let filters_clone = filters.clone();
        return tokio::task::spawn_blocking(move || {
            preview_local(&buffered, &filters_clone, limit, offset)
        })
        .await
        .map_err(|e| AppError::Internal(format!("Local EDA preview failed: {e}")));
    }

    let settings = get_settings(&state.db)?;
    let profile = get_or_create_active_profile(&state.db)?;
    let (eff_type, eff_loc) =
        source_meta_from_preflight(&source, resource_type.as_deref(), location.as_deref());
    let (src_loc, bq_session_id, bq_params) = source_query_context(&source)?;
    let run_loc = eff_loc
        .or(src_loc)
        .or_else(|| Some(profile.default_location.clone()));

    let clamped_limit = limit.clamp(1, 200);
    let sql = build_preview_sql(&source, &eff_type, &scope, &filters, &columns, clamped_limit)?;
    let cancel_token = state.eda_jobs.begin_session_token(&session_id).await;
    let exec = run_remote_ephemeral(
        &state.bq,
        &state.jobs,
        &state.eda_jobs,
        &profile,
        &session_id,
        "preview",
        &sql,
        run_loc.as_deref(),
        bq_session_id.as_deref(),
        &bq_params,
        settings.default_max_bytes_billed,
        settings.cost_per_tib_usd,
        clamped_limit,
        &cancel_token,
    )
    .await?;

    let returned = exec.rows.len() as u64;
    Ok(EdaPreviewResult {
        columns: exec.schema,
        rows: exec.rows,
        total_matching: Some(exec.total_rows.max(returned)),
        truncated: exec.total_rows > returned,
        bytes_processed: exec.total_bytes_processed,
        estimated_cost_usd: exec.estimated_cost_usd,
        elapsed_ms: exec.elapsed_ms,
    })
}

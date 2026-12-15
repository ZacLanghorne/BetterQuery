use crate::bigquery::error_parser::{diagnostics_from_job_errors, parse_rest_error_diagnostics};
use crate::bigquery::limit_rewriter;
use crate::bigquery::types::{
    build_query_job_request, estimate_cost_usd, BqJobListResponse, BqJobResponse, BqListedJob,
    BqProjectsListResponse, BqQueryParameter, BqQueryResultsResponse, ColumnSchema,
    ConnectionTestResult, DryRunResponse, EphemeralQueryResult, QueryExecutionResult,
    QueryJobRequestOptions, SessionAbortResult,
};
use crate::bigquery::value_decoder::decode_rows;
use crate::bigquery::BigQueryClient;
use crate::db::workspace_repo::{insert_query_history, ConnectionProfile, QueryHistoryInsert};
use crate::db::Database;
use crate::error::AppError;
use crate::results::{RemoteResultContinuation, ResultStore};
use crate::state::{ActiveJob, JobRegistry};
use chrono::Utc;
use reqwest::StatusCode;
use std::time::{Duration, Instant};
use tokio::time::sleep;
use tokio_util::sync::CancellationToken;
use urlencoding::encode;
use uuid::Uuid;

const INITIAL_PREVIEW_ROWS: usize = 200;
const RESULTS_PAGE_SIZE: usize = 10_000;
const MAX_LOADED_ROWS: usize = 100_000;

pub struct ExecuteQueryParams<'a> {
    pub tab_id: &'a str,
    pub sql: &'a str,
    pub location: Option<&'a str>,
    pub max_bytes_billed: Option<i64>,
    pub row_limit: Option<i64>,
    pub create_session: bool,
    pub session_id: Option<&'a str>,
    pub use_query_cache: bool,
    pub query_parameters: &'a [BqQueryParameter],
    pub cost_per_tib_usd: f64,
}

pub struct QueryResultsPageRequest<'a> {
    pub billing_project_id: &'a str,
    pub job_id: &'a str,
    pub location: Option<&'a str>,
    pub page_token: &'a str,
    pub page_size: usize,
}

/// Fetches and decodes a single BigQuery `jobs.getQueryResults` page for continuation streaming.
pub async fn fetch_query_results_page(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    req: &QueryResultsPageRequest<'_>,
    schema: &[ColumnSchema],
) -> Result<(Vec<Vec<serde_json::Value>>, Option<String>), AppError> {
    let qr = get_query_results_raw_page(
        client,
        profile,
        req.billing_project_id,
        req.job_id,
        req.location,
        Some(req.page_token),
        req.page_size,
    )
    .await?;

    let rows = decode_page_rows(&qr, schema);
    let next_token = qr.page_token.filter(|t| !t.is_empty());
    Ok((rows, next_token))
}

async fn get_query_results_raw_page(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    billing_project_id: &str,
    job_id: &str,
    location: Option<&str>,
    page_token: Option<&str>,
    page_size: usize,
) -> Result<BqQueryResultsResponse, AppError> {
    let results_path = format!(
        "/projects/{}/queries/{}",
        encode(billing_project_id),
        encode(job_id)
    );
    let page_limit_str = page_size.to_string();
    let mut query_params = vec![
        ("maxResults", page_limit_str.as_str()),
        ("timeoutMs", "10000"),
    ];
    if let Some(loc) = location {
        query_params.push(("location", loc));
    }
    if let Some(tok) = page_token {
        query_params.push(("pageToken", tok));
    }

    let (res_status, res_body) = client
        .get_json(profile, &results_path, &query_params)
        .await?;

    if !res_status.is_success() {
        let (msg, diags) = parse_rest_error_diagnostics(&res_body);
        return Err(AppError::BigQuery {
            status: res_status.as_u16(),
            message: msg,
            details: serde_json::to_value(diags).ok(),
        });
    }

    let qr: BqQueryResultsResponse = serde_json::from_str(&res_body)?;
    if !qr.errors.is_empty() {
        let diags = diagnostics_from_job_errors(None, &qr.errors);
        let msg = qr.errors[0]
            .message
            .clone()
            .unwrap_or_else(|| "BigQuery query result error".to_string());
        return Err(AppError::BigQuery {
            status: 400,
            message: msg,
            details: serde_json::to_value(diags).ok(),
        });
    }

    Ok(qr)
}

fn decode_page_rows(
    qr: &BqQueryResultsResponse,
    fallback_schema: &[ColumnSchema],
) -> Vec<Vec<serde_json::Value>> {
    let Some(ref raw_rows) = qr.rows else {
        return Vec::new();
    };
    if let Some(ref s) = qr.schema {
        decode_rows(&s.fields, raw_rows)
    } else {
        // Reconstruct lightweight BqTableFieldSchema from ColumnSchema when subsequent pages omit schema
        let fields: Vec<_> = fallback_schema.iter().map(column_to_bq_field).collect();
        decode_rows(&fields, raw_rows)
    }
}

pub fn build_console_url(project: &str, location: Option<&str>, job_id: &str) -> String {
    let loc = location.unwrap_or("US");
    format!(
        "https://console.cloud.google.com/bigquery?project={}&j=bq:{}:{}&page=queryresults",
        encode(project),
        encode(loc),
        encode(job_id)
    )
}

pub fn is_session_expired_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("session")
        && (lower.contains("not found")
            || lower.contains("expired")
            || lower.contains("aborted")
            || lower.contains("terminated")
            || lower.contains("invalid session"))
}

pub async fn test_connection(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
) -> Result<ConnectionTestResult, AppError> {
    let billing = profile.billing_project_id.trim();
    if billing.is_empty() {
        return Err(AppError::Config(
            "Billing Project ID is required before testing the connection.".to_string(),
        ));
    }

    let (status, body) = client
        .get_json(profile, "/projects", &[("maxResults", "50")])
        .await?;

    if !status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: None,
        });
    }

    let parsed: BqProjectsListResponse = serde_json::from_str(&body)?;
    Ok(ConnectionTestResult {
        ok: true,
        billing_project_id: billing.to_string(),
        message: format!(
            "Authenticated successfully. Discovered {} accessible project(s).",
            parsed.projects.len()
        ),
        visible_project_count: parsed.projects.len(),
    })
}

pub async fn dry_run(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    sql: &str,
    location: Option<&str>,
    session_id: Option<&str>,
    query_parameters: &[BqQueryParameter],
    cost_per_tib_usd: f64,
) -> Result<DryRunResponse, AppError> {
    let (resp, _) = dry_run_with_schema(
        client,
        profile,
        sql,
        location,
        session_id,
        query_parameters,
        cost_per_tib_usd,
    )
    .await?;
    Ok(resp)
}

pub async fn dry_run_with_schema(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    sql: &str,
    location: Option<&str>,
    session_id: Option<&str>,
    query_parameters: &[BqQueryParameter],
    cost_per_tib_usd: f64,
) -> Result<(DryRunResponse, Vec<ColumnSchema>), AppError> {
    let billing = require_billing_project(profile)?;
    if sql.trim().is_empty() {
        return Ok((
            DryRunResponse {
                valid: true,
                total_bytes_processed: Some(0),
                estimated_cost_usd: Some(0.0),
                statement_type: None,
                referenced_tables: vec![],
                diagnostics: vec![],
            },
            Vec::new(),
        ));
    }

    let req = build_query_job_request(QueryJobRequestOptions {
        billing_project_id: billing,
        job_id: None,
        location,
        sql,
        dry_run: true,
        use_query_cache: false,
        max_bytes_billed: None,
        create_session: false,
        session_id,
        query_parameters: query_parameters.to_vec(),
    });

    let path = format!("/projects/{}/jobs", encode(billing));
    let (status, body) = client.post_json(profile, &path, &[], Some(&req), true).await?;

    if status == StatusCode::BAD_REQUEST {
        let (_, diagnostics) = parse_rest_error_diagnostics(&body);
        return Ok((
            DryRunResponse {
                valid: false,
                total_bytes_processed: None,
                estimated_cost_usd: None,
                statement_type: None,
                referenced_tables: vec![],
                diagnostics,
            },
            Vec::new(),
        ));
    }

    if !status.is_success() {
        let (msg, diags) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: serde_json::to_value(diags).ok(),
        });
    }

    let job: BqJobResponse = serde_json::from_str(&body)?;
    let query_stats = job.statistics.as_ref().and_then(|s| s.query.as_ref());
    let bytes_str = query_stats
        .and_then(|q| q.total_bytes_processed.as_deref())
        .or_else(|| {
            job.statistics
                .as_ref()
                .and_then(|s| s.total_bytes_processed.as_deref())
        });
    let total_bytes = bytes_str.and_then(|s| s.parse::<i64>().ok()).unwrap_or(0);
    let cost = estimate_cost_usd(total_bytes, cost_per_tib_usd);

    let schema: Vec<ColumnSchema> = query_stats
        .and_then(|q| q.schema.as_ref())
        .map(|s| s.fields.iter().map(ColumnSchema::from).collect())
        .unwrap_or_default();

    let referenced_tables = query_stats
        .map(|q| {
            q.referenced_tables
                .iter()
                .filter_map(|t| {
                    Some(format!(
                        "{}.{}.{}",
                        t.project_id.as_deref()?,
                        t.dataset_id.as_deref()?,
                        t.table_id.as_deref()?
                    ))
                })
                .collect()
        })
        .unwrap_or_default();

    Ok((
        DryRunResponse {
            valid: true,
            total_bytes_processed: Some(total_bytes),
            estimated_cost_usd: Some(cost),
            statement_type: query_stats.and_then(|q| q.statement_type.clone()),
            referenced_tables,
            diagnostics: vec![],
        },
        schema,
    ))
}

pub struct EphemeralQueryParams<'a> {
    pub registry_key: &'a str,
    pub sql: &'a str,
    pub location: Option<&'a str>,
    pub session_id: Option<&'a str>,
    pub query_parameters: &'a [BqQueryParameter],
    pub max_bytes_billed: Option<i64>,
    pub cost_per_tib_usd: f64,
    pub max_rows: usize,
    pub external_cancel: Option<&'a CancellationToken>,
}

/// Executes an internal BigQuery query (e.g. for EDA profiling) without writing
/// to `query_history` or `ResultStore`, while still registering in `JobRegistry`
/// so it can be cancelled cleanly.
pub async fn execute_ephemeral_query(
    client: &BigQueryClient,
    jobs: &JobRegistry,
    profile: &ConnectionProfile,
    params: EphemeralQueryParams<'_>,
) -> Result<EphemeralQueryResult, AppError> {
    let billing = require_billing_project(profile)?;
    if params.sql.trim().is_empty() {
        return Err(AppError::Config("Query text cannot be empty.".to_string()));
    }
    if params
        .external_cancel
        .is_some_and(CancellationToken::is_cancelled)
    {
        return Err(AppError::Cancelled);
    }

    let effective_location = params
        .location
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(profile.default_location.as_str())
        .to_string();

    let job_id = format!("bq_eda_{}", Uuid::new_v4().simple());
    let cancel_token = CancellationToken::new();
    jobs.register(
        params.registry_key.to_string(),
        ActiveJob {
            job_id: job_id.clone(),
            billing_project_id: billing.to_string(),
            location: Some(effective_location.clone()),
            cancel_token: cancel_token.clone(),
        },
    )
    .await;

    let timer = Instant::now();
    let res = run_ephemeral_lifecycle(
        client,
        profile,
        billing,
        &job_id,
        &effective_location,
        &params,
        &cancel_token,
        timer,
    )
    .await;

    jobs.clear(params.registry_key, &job_id).await;
    res
}

async fn wait_cancelled(
    cancel_token: &CancellationToken,
    external_cancel: Option<&CancellationToken>,
) {
    if let Some(ext) = external_cancel {
        tokio::select! {
            _ = cancel_token.cancelled() => {}
            _ = ext.cancelled() => {}
        }
    } else {
        cancel_token.cancelled().await;
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_ephemeral_lifecycle(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    billing: &str,
    job_id: &str,
    location: &str,
    params: &EphemeralQueryParams<'_>,
    cancel_token: &CancellationToken,
    timer: Instant,
) -> Result<EphemeralQueryResult, AppError> {
    let req = build_query_job_request(QueryJobRequestOptions {
        billing_project_id: billing,
        job_id: Some(job_id),
        location: Some(location),
        sql: params.sql,
        dry_run: false,
        use_query_cache: true,
        max_bytes_billed: params.max_bytes_billed,
        create_session: false,
        session_id: params.session_id,
        query_parameters: params.query_parameters.to_vec(),
    });

    let insert_path = format!("/projects/{}/jobs", encode(billing));
    let (status, body) = tokio::select! {
        _ = wait_cancelled(cancel_token, params.external_cancel) => return Err(AppError::Cancelled),
        res = client.post_json(profile, &insert_path, &[], Some(&req), true) => res?,
    };

    if !status.is_success() {
        let (msg, diags) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: serde_json::to_value(diags).ok(),
        });
    }

    let mut job_resp: BqJobResponse = serde_json::from_str(&body)?;
    let job_path = format!("/projects/{}/jobs/{}", encode(billing), encode(job_id));
    let poll_intervals_ms = [150_u64, 300, 500, 1000];
    let mut poll_step = 0_usize;

    loop {
        if cancel_token.is_cancelled()
            || params
                .external_cancel
                .is_some_and(CancellationToken::is_cancelled)
        {
            return Err(AppError::Cancelled);
        }

        let state = job_resp
            .status
            .as_ref()
            .and_then(|s| s.state.as_deref())
            .unwrap_or("PENDING");

        if state.eq_ignore_ascii_case("DONE") {
            break;
        }

        let wait_ms = poll_intervals_ms[poll_step.min(poll_intervals_ms.len() - 1)];
        poll_step += 1;

        tokio::select! {
            _ = wait_cancelled(cancel_token, params.external_cancel) => return Err(AppError::Cancelled),
            _ = sleep(Duration::from_millis(wait_ms)) => {}
        }

        let (poll_status, poll_body) = client
            .get_json(profile, &job_path, &[("location", location)])
            .await?;

        if !poll_status.is_success() {
            let (msg, diags) = parse_rest_error_diagnostics(&poll_body);
            return Err(AppError::BigQuery {
                status: poll_status.as_u16(),
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }
        job_resp = serde_json::from_str(&poll_body)?;
    }

    if let Some(status_obj) = &job_resp.status {
        if let Some(err) = &status_obj.error_result {
            let diags = diagnostics_from_job_errors(Some(err), &status_obj.errors);
            let msg = err
                .message
                .clone()
                .unwrap_or_else(|| "BigQuery job failed".to_string());
            return Err(AppError::BigQuery {
                status: 400,
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }
    }

    let actual_location = job_resp
        .job_reference
        .as_ref()
        .and_then(|r| r.location.clone())
        .or_else(|| Some(location.to_string()));

    let query_stats = job_resp.statistics.as_ref().and_then(|s| s.query.as_ref());
    let total_bytes_processed = query_stats
        .and_then(|q| q.total_bytes_processed.as_deref())
        .or_else(|| {
            job_resp
                .statistics
                .as_ref()
                .and_then(|s| s.total_bytes_processed.as_deref())
        })
        .and_then(|s| s.parse::<i64>().ok());
    let total_bytes_billed = query_stats
        .and_then(|q| q.total_bytes_billed.as_deref())
        .and_then(|s| s.parse::<i64>().ok());
    let cache_hit = query_stats.and_then(|q| q.cache_hit).unwrap_or(false);
    let bytes_for_cost = total_bytes_billed.or(total_bytes_processed).unwrap_or(0);
    let estimated_cost_usd = Some(estimate_cost_usd(bytes_for_cost, params.cost_per_tib_usd));

    let max_rows = params.max_rows.max(1);
    let mut schema: Vec<ColumnSchema> = Vec::new();
    let mut rows: Vec<Vec<serde_json::Value>> = Vec::new();
    let mut total_rows: u64 = 0;
    let mut page_token: Option<String> = None;

    loop {
        let remaining = max_rows.saturating_sub(rows.len());
        if remaining == 0 {
            break;
        }
        let page_limit = RESULTS_PAGE_SIZE.min(remaining);
        let qr = tokio::select! {
            _ = wait_cancelled(cancel_token, params.external_cancel) => return Err(AppError::Cancelled),
            res = get_query_results_raw_page(
                client,
                profile,
                billing,
                job_id,
                actual_location.as_deref(),
                page_token.as_deref(),
                page_limit,
            ) => res?,
        };
        if schema.is_empty() {
            let raw_fields = qr.schema.as_ref().map(|s| s.fields.as_slice()).unwrap_or(&[]);
            schema = raw_fields.iter().map(ColumnSchema::from).collect();
        }
        if let Some(tr) = qr.total_rows.as_deref().and_then(|s| s.parse::<u64>().ok()) {
            total_rows = tr;
        }
        let decoded = decode_page_rows(&qr, &schema);
        rows.extend(decoded);
        match qr.page_token.filter(|t| !t.is_empty()) {
            Some(tok) if rows.len() < max_rows => page_token = Some(tok),
            _ => break,
        }
    }

    if total_rows == 0 && !rows.is_empty() {
        total_rows = rows.len() as u64;
    }

    Ok(EphemeralQueryResult {
        job_id: job_id.to_string(),
        schema,
        rows,
        total_rows,
        total_bytes_processed,
        total_bytes_billed,
        estimated_cost_usd,
        cache_hit,
        elapsed_ms: timer.elapsed().as_millis() as i64,
    })
}

pub async fn execute_query(
    client: &BigQueryClient,
    db: &Database,
    jobs: &JobRegistry,
    results: &ResultStore,
    profile: &ConnectionProfile,
    params: ExecuteQueryParams<'_>,
) -> Result<QueryExecutionResult, AppError> {
    let billing = require_billing_project(profile)?;
    if params.sql.trim().is_empty() {
        return Err(AppError::Config("Query text cannot be empty.".to_string()));
    }

    let effective_location = params
        .location
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(profile.default_location.as_str())
        .to_string();

    let job_id = format!("bq_{}", Uuid::new_v4().simple());
    let cancel_token = CancellationToken::new();
    jobs.register(
        params.tab_id.to_string(),
        ActiveJob {
            job_id: job_id.clone(),
            billing_project_id: billing.to_string(),
            location: Some(effective_location.clone()),
            cancel_token: cancel_token.clone(),
        },
    )
    .await;

    let rewritten = limit_rewriter::apply_default_row_limit(params.sql, params.row_limit);
    let effective_params = ExecuteQueryParams {
        sql: &rewritten.sql,
        ..params
    };

    let started_at = Utc::now().timestamp();
    let timer = Instant::now();

    let mut result = run_job_lifecycle(
        client,
        results,
        profile,
        billing,
        &job_id,
        &effective_location,
        &effective_params,
        &cancel_token,
        timer,
    )
    .await;

    if let Ok(ref mut res) = result {
        res.applied_row_limit = rewritten.applied_limit;
    }

    jobs.clear(params.tab_id, &job_id).await;
    let finished_at = Utc::now().timestamp();
    let elapsed_ms = timer.elapsed().as_millis() as i64;

    match &result {
        Ok(res) => {
            let _ = insert_query_history(
                db,
                &QueryHistoryInsert {
                    profile_id: Some(profile.id.clone()),
                    tab_id: Some(params.tab_id.to_string()),
                    job_id: Some(res.job_id.clone()),
                    billing_project_id: billing.to_string(),
                    location: res.location.clone(),
                    session_id: res.session_id.clone(),
                    sql_text: params.sql.to_string(),
                    status: "success".to_string(),
                    error_message: None,
                    elapsed_ms: res.elapsed_ms,
                    bytes_processed: res.total_bytes_processed,
                    bytes_billed: res.total_bytes_billed,
                    cache_hit: res.cache_hit,
                    estimated_cost_usd: res.estimated_cost_usd,
                    row_count: Some(res.total_rows as i64),
                    started_at,
                    finished_at,
                },
            );
        }
        Err(err) => {
            let status_str = if matches!(err, AppError::Cancelled) {
                "cancelled"
            } else {
                "error"
            };
            let _ = insert_query_history(
                db,
                &QueryHistoryInsert {
                    profile_id: Some(profile.id.clone()),
                    tab_id: Some(params.tab_id.to_string()),
                    job_id: Some(job_id),
                    billing_project_id: billing.to_string(),
                    location: Some(effective_location),
                    session_id: params.session_id.map(ToOwned::to_owned),
                    sql_text: params.sql.to_string(),
                    status: status_str.to_string(),
                    error_message: Some(err.to_string()),
                    elapsed_ms,
                    bytes_processed: None,
                    bytes_billed: None,
                    cache_hit: false,
                    estimated_cost_usd: None,
                    row_count: None,
                    started_at,
                    finished_at,
                },
            );
        }
    }

    result
}

#[allow(clippy::too_many_arguments)]
async fn run_job_lifecycle(
    client: &BigQueryClient,
    results: &ResultStore,
    profile: &ConnectionProfile,
    billing: &str,
    job_id: &str,
    location: &str,
    params: &ExecuteQueryParams<'_>,
    cancel_token: &CancellationToken,
    timer: Instant,
) -> Result<QueryExecutionResult, AppError> {
    let req = build_query_job_request(QueryJobRequestOptions {
        billing_project_id: billing,
        job_id: Some(job_id),
        location: Some(location),
        sql: params.sql,
        dry_run: false,
        use_query_cache: params.use_query_cache,
        max_bytes_billed: params.max_bytes_billed,
        create_session: params.create_session,
        session_id: params.session_id,
        query_parameters: params.query_parameters.to_vec(),
    });

    let insert_path = format!("/projects/{}/jobs", encode(billing));
    let (status, body) = tokio::select! {
        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
        res = client.post_json(profile, &insert_path, &[], Some(&req), true) => res?,
    };

    if !status.is_success() {
        let (msg, diags) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: serde_json::to_value(diags).ok(),
        });
    }

    let mut job_resp: BqJobResponse = serde_json::from_str(&body)?;
    let job_path = format!("/projects/{}/jobs/{}", encode(billing), encode(job_id));
    let poll_intervals_ms = [150_u64, 300, 500, 1000];
    let mut poll_step = 0_usize;

    loop {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }

        let state = job_resp
            .status
            .as_ref()
            .and_then(|s| s.state.as_deref())
            .unwrap_or("PENDING");

        if state.eq_ignore_ascii_case("DONE") {
            break;
        }

        let wait_ms = poll_intervals_ms[poll_step.min(poll_intervals_ms.len() - 1)];
        poll_step += 1;

        tokio::select! {
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            _ = sleep(Duration::from_millis(wait_ms)) => {}
        }

        let (poll_status, poll_body) = client
            .get_json(profile, &job_path, &[("location", location)])
            .await?;

        if !poll_status.is_success() {
            let (msg, diags) = parse_rest_error_diagnostics(&poll_body);
            return Err(AppError::BigQuery {
                status: poll_status.as_u16(),
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }
        job_resp = serde_json::from_str(&poll_body)?;
    }

    if let Some(status_obj) = &job_resp.status {
        if let Some(err) = &status_obj.error_result {
            let diags = diagnostics_from_job_errors(Some(err), &status_obj.errors);
            let msg = err
                .message
                .clone()
                .unwrap_or_else(|| "BigQuery job failed".to_string());
            return Err(AppError::BigQuery {
                status: 400,
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }
    }

    let actual_location = job_resp
        .job_reference
        .as_ref()
        .and_then(|r| r.location.clone())
        .or_else(|| Some(location.to_string()));

    let returned_session_id = job_resp
        .statistics
        .as_ref()
        .and_then(|s| s.session_info.as_ref())
        .and_then(|si| si.session_id.clone())
        .or_else(|| {
            params
                .session_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
        });

    let query_stats = job_resp.statistics.as_ref().and_then(|s| s.query.as_ref());
    let total_bytes_processed = query_stats
        .and_then(|q| q.total_bytes_processed.as_deref())
        .or_else(|| {
            job_resp
                .statistics
                .as_ref()
                .and_then(|s| s.total_bytes_processed.as_deref())
        })
        .and_then(|s| s.parse::<i64>().ok());
    let total_bytes_billed = query_stats
        .and_then(|q| q.total_bytes_billed.as_deref())
        .and_then(|s| s.parse::<i64>().ok());
    let cache_hit = query_stats.and_then(|q| q.cache_hit).unwrap_or(false);
    let statement_type = query_stats.and_then(|q| q.statement_type.clone());
    let bytes_for_cost = total_bytes_billed.or(total_bytes_processed).unwrap_or(0);
    let estimated_cost_usd = Some(estimate_cost_usd(bytes_for_cost, params.cost_per_tib_usd));
    let console_url = build_console_url(billing, actual_location.as_deref(), job_id);

    if statement_type
        .as_deref()
        .is_some_and(|s| s.eq_ignore_ascii_case("SCRIPT"))
    {
        if let Ok(all_children) =
            list_script_child_jobs(client, profile, billing, job_id, cancel_token).await
        {
            let select_jobs = select_ordered_script_select_jobs(job_id, all_children);
            if !select_jobs.is_empty() {
                let mut child_results = Vec::with_capacity(select_jobs.len());
                for child in select_jobs {
                    if cancel_token.is_cancelled() {
                        return Err(AppError::Cancelled);
                    }
                    let Some(child_ref) = child.job_reference.as_ref() else {
                        continue;
                    };
                    let Some(child_job_id) = child_ref.job_id.as_deref() else {
                        continue;
                    };
                    let child_loc = child_ref
                        .location
                        .clone()
                        .or_else(|| actual_location.clone());
                    let stored = fetch_and_store_job_results(
                        client,
                        results,
                        profile,
                        billing,
                        params.tab_id,
                        child_job_id,
                        child_loc.as_deref(),
                        cancel_token,
                    )
                    .await?;

                    let child_stats = child.statistics.as_ref();
                    let child_q = child_stats.and_then(|s| s.query.as_ref());
                    let child_bytes_processed = child_q
                        .and_then(|q| q.total_bytes_processed.as_deref())
                        .or_else(|| child_stats.and_then(|s| s.total_bytes_processed.as_deref()))
                        .and_then(|s| s.parse::<i64>().ok());
                    let child_bytes_billed = child_q
                        .and_then(|q| q.total_bytes_billed.as_deref())
                        .and_then(|s| s.parse::<i64>().ok());
                    let child_cache_hit = child_q.and_then(|q| q.cache_hit).unwrap_or(false);
                    let child_bytes_for_cost = child_bytes_billed
                        .or(child_bytes_processed)
                        .unwrap_or(0);
                    let child_cost = Some(estimate_cost_usd(
                        child_bytes_for_cost,
                        params.cost_per_tib_usd,
                    ));
                    let child_elapsed_ms = child_job_elapsed_ms(child_stats);
                    let child_sql = child
                        .configuration
                        .as_ref()
                        .and_then(|c| c.query.as_ref())
                        .and_then(|q| q.query.clone());

                    child_results.push(QueryExecutionResult {
                        result_id: stored.result_id,
                        job_id: child_job_id.to_string(),
                        billing_project_id: billing.to_string(),
                        location: child_loc.clone(),
                        session_id: returned_session_id.clone(),
                        elapsed_ms: child_elapsed_ms,
                        total_bytes_processed: child_bytes_processed,
                        total_bytes_billed: child_bytes_billed,
                        cache_hit: child_cache_hit,
                        estimated_cost_usd: child_cost,
                        statement_type: child_q.and_then(|q| q.statement_type.clone()),
                        console_url: build_console_url(
                            billing,
                            child_loc.as_deref(),
                            child_job_id,
                        ),
                        schema: stored.schema,
                        rows: stored.preview_rows,
                        total_rows: stored.total_rows,
                        loaded_rows: stored.loaded_rows,
                        truncated: stored.truncated,
                        applied_row_limit: None,
                        query_sql: child_sql,
                        child_results: Vec::new(),
                    });
                }

                if !child_results.is_empty() {
                    let first = &child_results[0];
                    let sum_total_rows = child_results.iter().map(|c| c.total_rows).sum();
                    let elapsed_ms = timer.elapsed().as_millis() as i64;
                    return Ok(QueryExecutionResult {
                        result_id: first.result_id.clone(),
                        job_id: job_id.to_string(),
                        billing_project_id: billing.to_string(),
                        location: actual_location,
                        session_id: returned_session_id,
                        elapsed_ms,
                        total_bytes_processed,
                        total_bytes_billed,
                        cache_hit,
                        estimated_cost_usd,
                        statement_type,
                        console_url,
                        schema: first.schema.clone(),
                        rows: first.rows.clone(),
                        total_rows: sum_total_rows,
                        loaded_rows: first.loaded_rows,
                        truncated: first.truncated,
                        applied_row_limit: None,
                        query_sql: None,
                        child_results,
                    });
                }
            }
        }
    }

    let stored = fetch_and_store_job_results(
        client,
        results,
        profile,
        billing,
        params.tab_id,
        job_id,
        actual_location.as_deref(),
        cancel_token,
    )
    .await?;
    let elapsed_ms = timer.elapsed().as_millis() as i64;

    Ok(QueryExecutionResult {
        result_id: stored.result_id,
        job_id: job_id.to_string(),
        billing_project_id: billing.to_string(),
        location: actual_location,
        session_id: returned_session_id,
        elapsed_ms,
        total_bytes_processed,
        total_bytes_billed,
        cache_hit,
        estimated_cost_usd,
        statement_type,
        console_url,
        schema: stored.schema,
        rows: stored.preview_rows,
        total_rows: stored.total_rows,
        loaded_rows: stored.loaded_rows,
        truncated: stored.truncated,
        applied_row_limit: None,
        query_sql: None,
        child_results: Vec::new(),
    })
}

struct StoredJobRows {
    result_id: String,
    schema: Vec<ColumnSchema>,
    preview_rows: Vec<Vec<serde_json::Value>>,
    total_rows: u64,
    loaded_rows: usize,
    truncated: bool,
}

#[allow(clippy::too_many_arguments)]
async fn fetch_and_store_job_results(
    client: &BigQueryClient,
    results: &ResultStore,
    profile: &ConnectionProfile,
    billing: &str,
    tab_id: &str,
    job_id: &str,
    location: Option<&str>,
    cancel_token: &CancellationToken,
) -> Result<StoredJobRows, AppError> {
    let mut schema: Vec<ColumnSchema> = Vec::new();
    let mut all_rows: Vec<Vec<serde_json::Value>> = Vec::new();
    let mut total_rows_reported: Option<u64> = None;
    let mut page_token: Option<String> = None;
    let mut has_more_remote_pages = false;
    let mut continuation_token: Option<String> = None;

    loop {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }

        let remaining_capacity = MAX_LOADED_ROWS.saturating_sub(all_rows.len());
        if remaining_capacity == 0 {
            continuation_token = page_token.take();
            has_more_remote_pages = continuation_token.is_some();
            break;
        }
        let page_limit = RESULTS_PAGE_SIZE.min(remaining_capacity);

        let qr = tokio::select! {
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            res = get_query_results_raw_page(
                client,
                profile,
                billing,
                job_id,
                location,
                page_token.as_deref(),
                page_limit,
            ) => res?,
        };

        if schema.is_empty() {
            let raw_fields = qr.schema.as_ref().map(|s| s.fields.as_slice()).unwrap_or(&[]);
            schema = raw_fields.iter().map(ColumnSchema::from).collect();
            let raw_rows = qr.rows.as_deref().unwrap_or(&[]);
            all_rows.extend(decode_rows(raw_fields, raw_rows));
        } else {
            all_rows.extend(decode_page_rows(&qr, &schema));
        }

        if total_rows_reported.is_none() {
            total_rows_reported = qr
                .total_rows
                .as_deref()
                .and_then(|s| s.parse::<u64>().ok());
        }

        match qr.page_token {
            Some(tok) if !tok.is_empty() => {
                if all_rows.len() >= MAX_LOADED_ROWS {
                    has_more_remote_pages = true;
                    continuation_token = Some(tok);
                    break;
                }
                page_token = Some(tok);
            }
            _ => break,
        }
    }

    let loaded_rows = all_rows.len();
    let total_rows = total_rows_reported.unwrap_or(loaded_rows as u64);
    let truncated = has_more_remote_pages || total_rows > loaded_rows as u64;
    let preview_rows: Vec<Vec<serde_json::Value>> =
        all_rows.iter().take(INITIAL_PREVIEW_ROWS).cloned().collect();

    let remote_continuation = continuation_token.map(|next_page_token| RemoteResultContinuation {
        billing_project_id: billing.to_string(),
        job_id: job_id.to_string(),
        location: location.map(ToOwned::to_owned),
        next_page_token,
    });

    let buffered = results
        .store_for_tab(
            tab_id,
            schema.clone(),
            all_rows,
            total_rows,
            truncated,
            remote_continuation,
        )
        .await;

    Ok(StoredJobRows {
        result_id: buffered.result_id.clone(),
        schema,
        preview_rows,
        total_rows,
        loaded_rows,
        truncated,
    })
}

async fn list_script_child_jobs(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    billing: &str,
    parent_job_id: &str,
    cancel_token: &CancellationToken,
) -> Result<Vec<BqListedJob>, AppError> {
    let list_path = format!("/projects/{}/jobs", encode(billing));
    let mut out = Vec::new();
    let mut page_token: Option<String> = None;

    for _ in 0..10 {
        if cancel_token.is_cancelled() {
            return Err(AppError::Cancelled);
        }
        let mut query_params = vec![
            ("parentJobId", parent_job_id),
            ("projection", "full"),
            ("maxResults", "100"),
        ];
        if let Some(ref tok) = page_token {
            query_params.push(("pageToken", tok.as_str()));
        }

        let (status, body) = tokio::select! {
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            res = client.get_json(profile, &list_path, &query_params) => res?,
        };
        if !status.is_success() {
            let (msg, _) = parse_rest_error_diagnostics(&body);
            return Err(AppError::BigQuery {
                status: status.as_u16(),
                message: msg,
                details: None,
            });
        }
        let page: BqJobListResponse = serde_json::from_str(&body)?;
        out.extend(page.jobs);

        match page.next_page_token {
            Some(tok) if !tok.is_empty() => page_token = Some(tok),
            _ => break,
        }
    }

    Ok(out)
}

fn child_job_elapsed_ms(stats: Option<&crate::bigquery::types::BqJobStatistics>) -> i64 {
    let Some(stats) = stats else {
        return 0;
    };
    let start = stats
        .start_time
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    let end = stats
        .end_time
        .as_deref()
        .and_then(|s| s.parse::<i64>().ok());
    match (start, end) {
        (Some(s), Some(e)) => (e - s).max(0),
        _ => 0,
    }
}

fn trailing_numeric_suffix(job_id: &str) -> u64 {
    job_id
        .rsplit('_')
        .next()
        .and_then(|part| part.parse::<u64>().ok())
        .unwrap_or(u64::MAX)
}

pub fn select_ordered_script_select_jobs(
    parent_job_id: &str,
    jobs: Vec<BqListedJob>,
) -> Vec<BqListedJob> {
    let mut selected: Vec<BqListedJob> = jobs
        .into_iter()
        .filter(|job| {
            let Some(job_id) = job
                .job_reference
                .as_ref()
                .and_then(|r| r.job_id.as_deref())
            else {
                return false;
            };
            if job_id == parent_job_id {
                return false;
            }
            if job
                .status
                .as_ref()
                .and_then(|s| s.error_result.as_ref())
                .is_some()
            {
                return false;
            }
            job.statistics
                .as_ref()
                .and_then(|s| s.query.as_ref())
                .and_then(|q| q.statement_type.as_deref())
                .is_some_and(|st| st.eq_ignore_ascii_case("SELECT"))
        })
        .collect();

    selected.sort_by(|a, b| {
        let a_stats = a.statistics.as_ref();
        let b_stats = b.statistics.as_ref();
        let a_created = a_stats
            .and_then(|s| s.creation_time.as_deref())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(u64::MAX);
        let b_created = b_stats
            .and_then(|s| s.creation_time.as_deref())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(u64::MAX);
        let a_started = a_stats
            .and_then(|s| s.start_time.as_deref())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(u64::MAX);
        let b_started = b_stats
            .and_then(|s| s.start_time.as_deref())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(u64::MAX);
        let a_id = a
            .job_reference
            .as_ref()
            .and_then(|r| r.job_id.as_deref())
            .unwrap_or("");
        let b_id = b
            .job_reference
            .as_ref()
            .and_then(|r| r.job_id.as_deref())
            .unwrap_or("");

        a_created
            .cmp(&b_created)
            .then_with(|| a_started.cmp(&b_started))
            .then_with(|| trailing_numeric_suffix(a_id).cmp(&trailing_numeric_suffix(b_id)))
            .then_with(|| a_id.cmp(b_id))
    });

    selected
}

pub async fn abort_session(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    session_id: &str,
    location: &str,
) -> Result<SessionAbortResult, AppError> {
    let billing = require_billing_project(profile)?;
    if session_id.trim().is_empty() {
        return Ok(SessionAbortResult {
            aborted: true,
            already_expired: true,
            message: "No active session ID to abort.".to_string(),
        });
    }

    let job_id = format!("bq_abort_{}", Uuid::new_v4().simple());
    let req = build_query_job_request(QueryJobRequestOptions {
        billing_project_id: billing,
        job_id: Some(&job_id),
        location: Some(location),
        sql: "CALL BQ.ABORT_SESSION();",
        dry_run: false,
        use_query_cache: false,
        max_bytes_billed: None,
        create_session: false,
        session_id: Some(session_id),
        query_parameters: Vec::new(),
    });

    let insert_path = format!("/projects/{}/jobs", encode(billing));
    let (status, body) = client.post_json(profile, &insert_path, &[], Some(&req), true).await?;

    if !status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&body);
        if is_session_expired_error(&msg) || status == StatusCode::NOT_FOUND {
            return Ok(SessionAbortResult {
                aborted: true,
                already_expired: true,
                message: "Session had already expired or been terminated.".to_string(),
            });
        }
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: None,
        });
    }

    let mut job_resp: BqJobResponse = serde_json::from_str(&body)?;
    let job_path = format!("/projects/{}/jobs/{}", encode(billing), encode(&job_id));
    for _ in 0..30 {
        let state = job_resp
            .status
            .as_ref()
            .and_then(|s| s.state.as_deref())
            .unwrap_or("PENDING");
        if state.eq_ignore_ascii_case("DONE") {
            break;
        }
        sleep(Duration::from_millis(200)).await;
        let (poll_status, poll_body) = client
            .get_json(profile, &job_path, &[("location", location)])
            .await?;
        if !poll_status.is_success() {
            let (msg, _) = parse_rest_error_diagnostics(&poll_body);
            if is_session_expired_error(&msg) {
                return Ok(SessionAbortResult {
                    aborted: true,
                    already_expired: true,
                    message: "Session had already expired or been terminated.".to_string(),
                });
            }
            return Err(AppError::BigQuery {
                status: poll_status.as_u16(),
                message: msg,
                details: None,
            });
        }
        job_resp = serde_json::from_str(&poll_body)?;
    }

    if let Some(err) = job_resp.status.and_then(|s| s.error_result) {
        let msg = err.message.unwrap_or_else(|| "Session abort failed".to_string());
        if is_session_expired_error(&msg) {
            return Ok(SessionAbortResult {
                aborted: true,
                already_expired: true,
                message: "Session had already expired or been terminated.".to_string(),
            });
        }
        return Err(AppError::BigQuery {
            status: 400,
            message: msg,
            details: None,
        });
    }

    Ok(SessionAbortResult {
        aborted: true,
        already_expired: false,
        message: "BigQuery session terminated via BQ.ABORT_SESSION().".to_string(),
    })
}

pub async fn cancel_job_direct(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    active: &ActiveJob,
) {
    let path = format!(
        "/projects/{}/jobs/{}/cancel",
        encode(&active.billing_project_id),
        encode(&active.job_id)
    );
    let loc_owned = active.location.as_deref().unwrap_or_default();
    let params: Vec<(&str, &str)> = if loc_owned.is_empty() {
        vec![]
    } else {
        vec![("location", loc_owned)]
    };

    let _ = client
        .post_json::<serde_json::Value>(profile, &path, &params, None, false)
        .await;
}

pub async fn cancel_query(
    client: &BigQueryClient,
    jobs: &JobRegistry,
    profile: &ConnectionProfile,
    tab_id: &str,
) -> Result<bool, AppError> {
    let Some(active) = jobs.cancel(tab_id).await else {
        return Ok(false);
    };
    cancel_job_direct(client, profile, &active).await;
    Ok(true)
}

fn column_to_bq_field(col: &ColumnSchema) -> crate::bigquery::types::BqTableFieldSchema {
    crate::bigquery::types::BqTableFieldSchema {
        name: col.name.clone(),
        field_type: col.field_type.clone(),
        mode: Some(col.mode.clone()),
        fields: col.fields.iter().map(column_to_bq_field).collect(),
        ..Default::default()
    }
}

fn require_billing_project(profile: &ConnectionProfile) -> Result<&str, AppError> {
    let billing = profile.billing_project_id.trim();
    if billing.is_empty() {
        return Err(AppError::Config(
            "Configure a Billing Project ID in Connection Settings before running queries."
                .to_string(),
        ));
    }
    Ok(billing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_cloud_console_job_url() {
        let url = build_console_url("my-proj", Some("EU"), "bq_12345");
        assert!(url.contains("project=my-proj"));
        assert!(url.contains("j=bq:EU:bq_12345"));
    }

    #[test]
    fn detects_expired_session_errors() {
        assert!(is_session_expired_error(
            "Not found: Session abc123 has expired"
        ));
        assert!(is_session_expired_error("Session xyz was aborted"));
        assert!(!is_session_expired_error("Syntax error at [1:5]"));
    }

    #[test]
    fn selects_and_orders_script_select_child_jobs_chronologically() {
        let json = r#"[
          {
            "jobReference": { "jobId": "parent_script" },
            "statistics": { "creationTime": "1000", "query": { "statementType": "SCRIPT" } }
          },
          {
            "jobReference": { "jobId": "script_job_abc_10" },
            "statistics": { "creationTime": "1005", "startTime": "1006", "query": { "statementType": "SELECT" } },
            "configuration": { "query": { "query": "SELECT 2;" } }
          },
          {
            "jobReference": { "jobId": "script_job_abc_3" },
            "status": { "errorResult": { "message": "failed" } },
            "statistics": { "creationTime": "1004", "query": { "statementType": "SELECT" } }
          },
          {
            "jobReference": { "jobId": "script_job_abc_2" },
            "statistics": { "creationTime": "1002", "startTime": "1003", "query": { "statementType": "SELECT" } },
            "configuration": { "query": { "query": "SELECT 1;" } }
          },
          {
            "jobReference": { "jobId": "script_job_abc_1" },
            "statistics": { "creationTime": "1001", "query": { "statementType": "DECLARE" } }
          },
          {
            "jobReference": { "jobId": "script_job_abc_11" },
            "statistics": { "creationTime": "1005", "startTime": "1006", "query": { "statementType": "SELECT" } },
            "configuration": { "query": { "query": "SELECT 3;" } }
          }
        ]"#;
        let listed: Vec<BqListedJob> = serde_json::from_str(json).expect("parse listed jobs");
        let ordered = select_ordered_script_select_jobs("parent_script", listed);
        let ids: Vec<&str> = ordered
            .iter()
            .filter_map(|j| j.job_reference.as_ref().and_then(|r| r.job_id.as_deref()))
            .collect();
        assert_eq!(
            ids,
            vec!["script_job_abc_2", "script_job_abc_10", "script_job_abc_11"]
        );
    }
}

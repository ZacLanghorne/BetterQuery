use crate::bigquery::error_parser::{diagnostics_from_job_errors, parse_rest_error_diagnostics};
use crate::bigquery::jobs::{build_console_url, is_session_expired_error};
use crate::bigquery::types::{
    build_load_job_request, build_query_job_request, BqJobResponse, LoadJobCsvConfig,
    LoadJobRequestOptions, QueryJobRequestOptions,
};
use crate::bigquery::{BigQueryClient, BQ_UPLOAD_API_BASE};
use crate::db::metadata_repo;
use crate::db::workspace_repo::ConnectionProfile;
use crate::db::Database;
use crate::error::AppError;
use crate::state::{ActiveJob, JobRegistry};
use calamine::{open_workbook_auto, Data, Reader};
use chrono::Timelike;
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::time::sleep;
use tokio_util::sync::CancellationToken;
use urlencoding::encode;
use uuid::Uuid;

// Multiple of 256 KiB as required by Google Cloud's resumable upload protocol.
const RESUMABLE_CHUNK_SIZE: usize = 4 * 1024 * 1024;
const MAX_PREVIEW_ROWS: usize = 5;
const MAX_CSV_INSPECT_BYTES: u64 = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvUploadOptions {
    #[serde(default = "default_csv_delimiter")]
    pub field_delimiter: String,
    #[serde(default = "default_skip_leading_rows")]
    pub skip_leading_rows: u32,
    #[serde(default = "default_csv_quote")]
    pub quote: String,
    #[serde(default = "default_true")]
    pub allow_quoted_newlines: bool,
    #[serde(default)]
    pub allow_jagged_rows: bool,
    #[serde(default)]
    pub max_bad_records: u32,
    #[serde(default = "default_encoding")]
    pub encoding: String,
}

fn default_csv_delimiter() -> String {
    ",".to_string()
}

fn default_skip_leading_rows() -> u32 {
    1
}

fn default_csv_quote() -> String {
    "\"".to_string()
}

fn default_true() -> bool {
    true
}

fn default_encoding() -> String {
    "UTF-8".to_string()
}

impl Default for CsvUploadOptions {
    fn default() -> Self {
        Self {
            field_delimiter: default_csv_delimiter(),
            skip_leading_rows: default_skip_leading_rows(),
            quote: default_csv_quote(),
            allow_quoted_newlines: true,
            allow_jagged_rows: false,
            max_bad_records: 0,
            encoding: default_encoding(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectUploadFileRequest {
    pub file_path: String,
    #[serde(default)]
    pub format_override: Option<String>,
    #[serde(default)]
    pub sheet_name: Option<String>,
    #[serde(default)]
    pub csv_options: Option<CsvUploadOptions>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadFilePreview {
    pub file_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub detected_format: String,
    pub suggested_table_name: String,
    pub sheet_names: Vec<String>,
    pub selected_sheet: Option<String>,
    pub headers: Vec<String>,
    pub preview_rows: Vec<Vec<String>>,
    pub truncated_preview: bool,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadTableRequest {
    pub upload_id: String,
    pub file_path: String,
    pub source_format: String,
    pub destination_kind: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub dataset_id: Option<String>,
    pub table_id: String,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub session_id: Option<String>,
    pub write_disposition: String,
    #[serde(default)]
    pub sheet_name: Option<String>,
    #[serde(default)]
    pub excel_has_header: Option<bool>,
    #[serde(default)]
    pub csv_options: Option<CsvUploadOptions>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadProgressEvent {
    pub upload_id: String,
    pub phase: String,
    pub bytes_uploaded: u64,
    pub total_bytes: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadTableResult {
    pub upload_id: String,
    pub job_id: String,
    pub billing_project_id: String,
    pub destination_kind: String,
    pub project_id: String,
    pub dataset_id: String,
    pub table_id: String,
    pub fqn: String,
    pub location: Option<String>,
    pub session_id: Option<String>,
    pub session_created: bool,
    pub output_rows: Option<u64>,
    pub output_bytes: Option<u64>,
    pub bad_records: Option<u64>,
    pub elapsed_ms: i64,
    pub console_url: String,
}

struct TempFileGuard {
    path: PathBuf,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path }
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub fn upload_registry_key(upload_id: &str) -> String {
    format!("__upload__:{upload_id}")
}

pub fn detect_upload_format_from_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.trim().to_ascii_lowercase());
    match ext.as_deref() {
        Some("parquet") => "parquet",
        Some("xlsx" | "xls" | "xlsb" | "ods") => "excel",
        _ => "csv",
    }
}

pub fn suggest_table_name_from_path(path: &Path) -> String {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("uploaded_table");

    let mut out = String::with_capacity(stem.len());
    let mut prev_underscore = false;
    for ch in stem.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_underscore = false;
        } else if !prev_underscore && !out.is_empty() {
            out.push('_');
            prev_underscore = true;
        }
    }
    let trimmed = out.trim_matches('_');
    let mut sanitized = if trimmed.is_empty() {
        "uploaded_table".to_string()
    } else if trimmed
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_digit())
    {
        format!("tbl_{trimmed}")
    } else {
        trimmed.to_string()
    };

    if sanitized.len() > 128 {
        sanitized.truncate(128);
        sanitized = sanitized.trim_end_matches('_').to_string();
    }
    if sanitized.is_empty() {
        "uploaded_table".to_string()
    } else {
        sanitized
    }
}

pub fn validate_table_id(raw: &str) -> Result<String, AppError> {
    let trimmed = raw.trim().trim_matches('`');
    if trimmed.is_empty() {
        return Err(AppError::Config(
            "Destination table name is required.".to_string(),
        ));
    }
    if trimmed.len() > 1024 {
        return Err(AppError::Config(
            "BigQuery table names cannot exceed 1024 characters.".to_string(),
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(AppError::Config(
            "Table name can only contain letters, numbers, and underscores (_).".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn validate_write_disposition(raw: &str) -> Result<String, AppError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "WRITE_EMPTY" => Ok("WRITE_EMPTY".to_string()),
        "WRITE_TRUNCATE" => Ok("WRITE_TRUNCATE".to_string()),
        "WRITE_APPEND" => Ok("WRITE_APPEND".to_string()),
        other => Err(AppError::Config(format!(
            "Unsupported write disposition: '{other}'."
        ))),
    }
}

pub fn format_content_range_header(start: u64, chunk_len: u64, total_len: u64) -> String {
    if chunk_len == 0 || total_len == 0 {
        return format!("bytes */{total_len}");
    }
    let end = start.saturating_add(chunk_len).saturating_sub(1);
    format!("bytes {start}-{end}/{total_len}")
}

fn decode_delimiter_byte(raw: &str, default_ext_is_tsv: bool) -> u8 {
    if raw == "\\t" || raw == "\t" {
        return b'\t';
    }
    if let Some(first) = raw.as_bytes().first().copied() {
        if !raw.is_empty() {
            return first;
        }
    }
    if default_ext_is_tsv {
        b'\t'
    } else {
        b','
    }
}

fn decode_quote_byte(raw: &str) -> u8 {
    raw.as_bytes().first().copied().unwrap_or(b'"')
}

fn normalize_delimiter_for_bq(raw: &str, default_ext_is_tsv: bool) -> String {
    if raw == "\\t" || raw == "\t" {
        return "\t".to_string();
    }
    if let Some(ch) = raw.chars().next() {
        return ch.to_string();
    }
    if default_ext_is_tsv {
        "\t".to_string()
    } else {
        ",".to_string()
    }
}

pub fn format_excel_cell_for_csv(cell: &Data) -> String {
    match cell {
        Data::Empty | Data::Error(_) => String::new(),
        Data::String(s) => s.clone(),
        Data::Int(v) => v.to_string(),
        Data::Float(v) => {
            if v.is_finite() && v.fract() == 0.0 && *v >= -9_007_199_254_740_991.0 && *v <= 9_007_199_254_740_991.0 {
                format!("{}", *v as i64)
            } else {
                v.to_string()
            }
        }
        Data::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        Data::DateTime(dt) => {
            if dt.is_duration() {
                if let Some(dur) = dt.as_duration() {
                    let secs = dur.num_seconds();
                    let h = secs / 3600;
                    let m = (secs % 3600) / 60;
                    let s = secs % 60;
                    return format!("{h:02}:{m:02}:{s:02}");
                }
            }
            if let Some(ndt) = dt.as_datetime() {
                let time = ndt.time();
                if time.hour() == 0 && time.minute() == 0 && time.second() == 0 && time.nanosecond() == 0 {
                    return ndt.format("%Y-%m-%d").to_string();
                }
                return ndt.format("%Y-%m-%d %H:%M:%S").to_string();
            }
            dt.to_string()
        }
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
    }
}

pub fn inspect_upload_file(req: &InspectUploadFileRequest) -> Result<UploadFilePreview, AppError> {
    let path = PathBuf::from(req.file_path.trim());
    let meta = std::fs::metadata(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => {
            AppError::Config(format!("File does not exist: {}", path.display()))
        }
        std::io::ErrorKind::PermissionDenied => {
            AppError::Config(format!("Permission denied reading {}: {e}", path.display()))
        }
        _ => AppError::Internal(format!("Failed reading metadata for {}: {e}", path.display())),
    })?;

    if meta.is_dir() {
        return Err(AppError::Config(format!(
            "Cannot upload a directory: {}",
            path.display()
        )));
    }

    let size_bytes = meta.len();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data")
        .to_string();
    let detected_format = match req.format_override.as_deref().map(str::trim) {
        Some(f) if matches!(f, "csv" | "excel" | "parquet") => f.to_string(),
        _ => detect_upload_format_from_path(&path).to_string(),
    };
    let suggested_table_name = suggest_table_name_from_path(&path);

    if detected_format == "parquet" {
        return Ok(UploadFilePreview {
            file_path: path.display().to_string(),
            file_name,
            size_bytes,
            detected_format,
            suggested_table_name,
            sheet_names: Vec::new(),
            selected_sheet: None,
            headers: Vec::new(),
            preview_rows: Vec::new(),
            truncated_preview: false,
            note: Some("Parquet schema will be auto-detected by BigQuery.".to_string()),
        });
    }

    if detected_format == "excel" {
        let mut workbook = open_workbook_auto(&path).map_err(|e| {
            AppError::Config(format!("Failed reading Excel workbook '{}': {e}", path.display()))
        })?;
        let sheet_names = workbook.sheet_names();
        if sheet_names.is_empty() {
            return Err(AppError::Config(format!(
                "Workbook '{}' contains no worksheets.",
                path.display()
            )));
        }

        let target_sheet = req
            .sheet_name
            .as_deref()
            .map(str::trim)
            .filter(|name| sheet_names.iter().any(|s| s == name))
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| sheet_names[0].clone());

        let range = workbook.worksheet_range(&target_sheet).map_err(|e| {
            AppError::Config(format!(
                "Failed reading worksheet '{target_sheet}': {e}"
            ))
        })?;

        let has_header = req
            .csv_options
            .as_ref()
            .map(|o| o.skip_leading_rows > 0)
            .unwrap_or(true);

        let mut raw_rows = Vec::new();
        let mut max_cols = 0_usize;
        let max_to_collect = if has_header {
            MAX_PREVIEW_ROWS + 1
        } else {
            MAX_PREVIEW_ROWS
        };
        let mut total_rows_seen = 0_usize;
        for row in range.rows() {
            total_rows_seen += 1;
            if raw_rows.len() < max_to_collect {
                let formatted: Vec<String> = row.iter().map(format_excel_cell_for_csv).collect();
                max_cols = max_cols.max(formatted.len());
                raw_rows.push(formatted);
            } else {
                break;
            }
        }

        let (headers, preview_rows) = split_preview_headers_and_rows(raw_rows, has_header, max_cols);
        return Ok(UploadFilePreview {
            file_path: path.display().to_string(),
            file_name,
            size_bytes,
            detected_format,
            suggested_table_name,
            sheet_names,
            selected_sheet: Some(target_sheet),
            headers,
            preview_rows,
            truncated_preview: total_rows_seen > max_to_collect,
            note: None,
        });
    }

    // CSV / TSV preview (bounded to first 256 KiB)
    let is_tsv = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("tsv"));
    let opts = req.csv_options.clone().unwrap_or_else(|| {
        let mut defaults = CsvUploadOptions::default();
        if is_tsv {
            defaults.field_delimiter = "\t".to_string();
        }
        defaults
    });

    let file = File::open(&path).map_err(|e| {
        AppError::Config(format!("Failed opening '{}': {e}", path.display()))
    })?;
    let mut reader_limited = BufReader::new(file.take(MAX_CSV_INSPECT_BYTES));
    let mut sample_bytes = Vec::new();
    reader_limited.read_to_end(&mut sample_bytes).map_err(|e| {
        AppError::Config(format!("Failed reading '{}': {e}", path.display()))
    })?;

    let delimiter = decode_delimiter_byte(&opts.field_delimiter, is_tsv);
    let quote = decode_quote_byte(&opts.quote);

    let mut csv_reader = csv::ReaderBuilder::new()
        .delimiter(delimiter)
        .quote(quote)
        .has_headers(false)
        .flexible(true)
        .from_reader(sample_bytes.as_slice());

    let skip = opts.skip_leading_rows as usize;
    let mut header_row: Option<Vec<String>> = None;
    let mut preview_rows: Vec<Vec<String>> = Vec::new();
    let mut max_cols = 0_usize;
    let mut truncated_preview = size_bytes > MAX_CSV_INSPECT_BYTES;

    for (idx, record_res) in csv_reader.records().enumerate() {
        let Ok(record) = record_res else {
            continue;
        };
        let row: Vec<String> = record.iter().map(ToOwned::to_owned).collect();
        max_cols = max_cols.max(row.len());
        if skip > 0 && idx + 1 == skip {
            header_row = Some(row);
        } else if idx >= skip {
            if preview_rows.len() < MAX_PREVIEW_ROWS {
                preview_rows.push(row);
            } else {
                truncated_preview = true;
                break;
            }
        }
    }

    let headers = match header_row {
        Some(mut hdr) => {
            while hdr.len() < max_cols {
                hdr.push(format!("column_{}", hdr.len() + 1));
            }
            hdr
        }
        None => (1..=max_cols).map(|i| format!("column_{i}")).collect(),
    };
    for row in &mut preview_rows {
        while row.len() < headers.len() {
            row.push(String::new());
        }
    }

    Ok(UploadFilePreview {
        file_path: path.display().to_string(),
        file_name,
        size_bytes,
        detected_format,
        suggested_table_name,
        sheet_names: Vec::new(),
        selected_sheet: None,
        headers,
        preview_rows,
        truncated_preview,
        note: None,
    })
}

fn split_preview_headers_and_rows(
    mut rows: Vec<Vec<String>>,
    has_header: bool,
    max_cols: usize,
) -> (Vec<String>, Vec<Vec<String>>) {
    if rows.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let headers = if has_header {
        let mut first = rows.remove(0);
        while first.len() < max_cols {
            first.push(format!("column_{}", first.len() + 1));
        }
        first
    } else {
        (1..=max_cols).map(|i| format!("column_{i}")).collect()
    };
    for row in &mut rows {
        while row.len() < headers.len() {
            row.push(String::new());
        }
    }
    (headers, rows)
}

fn convert_excel_sheet_to_temp_csv(
    excel_path: &Path,
    sheet_name: Option<&str>,
) -> Result<TempFileGuard, AppError> {
    let mut workbook = open_workbook_auto(excel_path).map_err(|e| {
        AppError::Config(format!(
            "Failed reading Excel workbook '{}': {e}",
            excel_path.display()
        ))
    })?;
    let sheets = workbook.sheet_names();
    if sheets.is_empty() {
        return Err(AppError::Config(format!(
            "Workbook '{}' contains no worksheets.",
            excel_path.display()
        )));
    }
    let chosen = sheet_name
        .map(str::trim)
        .filter(|name| sheets.iter().any(|s| s == name))
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| sheets[0].clone());

    let range = workbook
        .worksheet_range(&chosen)
        .map_err(|e| AppError::Config(format!("Failed reading worksheet '{chosen}': {e}")))?;

    let temp_path = std::env::temp_dir().join(format!(
        "betterquery_excel_upload_{}.csv",
        Uuid::new_v4().simple()
    ));
    let guard = TempFileGuard::new(temp_path.clone());

    let mut writer = csv::Writer::from_path(&temp_path).map_err(|e| {
        AppError::Internal(format!("Failed creating temporary CSV file: {e}"))
    })?;

    let mut row_count = 0_usize;
    for row in range.rows() {
        let record: Vec<String> = row.iter().map(format_excel_cell_for_csv).collect();
        writer
            .write_record(&record)
            .map_err(|e| AppError::Internal(format!("Failed writing temporary CSV row: {e}")))?;
        row_count += 1;
    }
    writer
        .flush()
        .map_err(|e| AppError::Internal(format!("Failed flushing temporary CSV file: {e}")))?;

    if row_count == 0 {
        return Err(AppError::Config(format!(
            "Worksheet '{chosen}' is empty and cannot be uploaded."
        )));
    }

    Ok(guard)
}

pub async fn resolve_dataset_location(
    client: &BigQueryClient,
    db: &Database,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
) -> Result<Option<String>, AppError> {
    if let Ok(cached) = metadata_repo::list_datasets(db, project_id, Some(dataset_id), 0, 250) {
        if let Some(found) = cached
            .items
            .into_iter()
            .find(|d| d.dataset_id.eq_ignore_ascii_case(dataset_id))
        {
            if let Some(loc) = found.location.filter(|l| !l.trim().is_empty()) {
                return Ok(Some(loc));
            }
        }
    }

    let path = format!(
        "/projects/{}/datasets/{}",
        encode(project_id),
        encode(dataset_id)
    );
    let (status, body) = client.get_json(profile, &path, &[]).await?;
    if !status.is_success() {
        let (msg, diags) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: serde_json::to_value(diags).ok(),
        });
    }
    let val: serde_json::Value = serde_json::from_str(&body)?;
    Ok(val
        .get("location")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned))
}

async fn bootstrap_session_for_upload(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    billing: &str,
    location: &str,
    cancel_token: &CancellationToken,
) -> Result<(String, String), AppError> {
    let job_id = format!("bq_sess_{}", Uuid::new_v4().simple());
    let req = build_query_job_request(QueryJobRequestOptions {
        billing_project_id: billing,
        job_id: Some(&job_id),
        location: Some(location),
        sql: "SELECT 1",
        dry_run: false,
        use_query_cache: false,
        max_bytes_billed: None,
        create_session: true,
        session_id: None,
        query_parameters: Vec::new(),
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
    let job_path = format!("/projects/{}/jobs/{}", encode(billing), encode(&job_id));
    let mut step = 0_usize;
    let poll_ms = [120_u64, 250, 400, 800];

    loop {
        if cancel_token.is_cancelled() {
            let cancel_path = format!("{job_path}/cancel");
            let _ = client
                .post_json::<()>(profile, &cancel_path, &[("location", location)], None, false)
                .await;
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
        let wait = poll_ms[step.min(poll_ms.len() - 1)];
        step += 1;
        tokio::select! {
            _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
            _ = sleep(Duration::from_millis(wait)) => {}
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
                .unwrap_or_else(|| "Failed creating BigQuery session.".to_string());
            return Err(AppError::BigQuery {
                status: 400,
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }
    }

    let sid = job_resp
        .statistics
        .as_ref()
        .and_then(|s| s.session_info.as_ref())
        .and_then(|si| si.session_id.clone())
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            AppError::BigQuery {
                status: 500,
                message: "BigQuery did not return a session ID when initializing Session Mode."
                    .to_string(),
                details: None,
            }
        })?;

    let resolved_loc = job_resp
        .job_reference
        .as_ref()
        .and_then(|r| r.location.clone())
        .unwrap_or_else(|| location.to_string());

    Ok((sid, resolved_loc))
}

async fn initiate_resumable_upload(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    billing: &str,
    total_bytes: u64,
    load_req_json: &[u8],
) -> Result<String, AppError> {
    let url = format!("{BQ_UPLOAD_API_BASE}/projects/{}/jobs", encode(billing));
    let mut refreshed_on_401 = false;

    loop {
        let token = client.auth().access_token(profile).await?;
        let resp = client
            .http_client()
            .post(&url)
            .bearer_auth(&token)
            .query(&[("uploadType", "resumable")])
            .header(reqwest::header::CONTENT_TYPE, "application/json; charset=UTF-8")
            .header("X-Upload-Content-Type", "application/octet-stream")
            .header("X-Upload-Content-Length", total_bytes.to_string())
            .body(load_req_json.to_vec())
            .send()
            .await
            .map_err(|e| AppError::Network(e.to_string()))?;

        let status = resp.status();
        if status == StatusCode::UNAUTHORIZED && !refreshed_on_401 {
            refreshed_on_401 = true;
            client.auth().invalidate_token().await;
            continue;
        }

        if !status.is_success() {
            let err_body = resp.text().await.unwrap_or_default();
            let (msg, diags) = parse_rest_error_diagnostics(&err_body);
            return Err(AppError::BigQuery {
                status: status.as_u16(),
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }

        let location_uri = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .ok_or_else(|| {
                AppError::BigQuery {
                    status: 500,
                    message: "BigQuery resumable upload response omitted Location URI."
                        .to_string(),
                    details: None,
                }
            })?;

        return Ok(location_uri);
    }
}

async fn upload_chunk_with_retry(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    upload_uri: &str,
    chunk: &[u8],
    start: u64,
    total_bytes: u64,
) -> Result<(StatusCode, String), AppError> {
    let content_range = format_content_range_header(start, chunk.len() as u64, total_bytes);
    let mut refreshed_on_401 = false;
    let max_attempts = 4_usize;
    let mut attempt = 0_usize;

    loop {
        let token = client.auth().access_token(profile).await?;
        let resp_res = client
            .http_client()
            .put(upload_uri)
            .bearer_auth(&token)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .header(reqwest::header::CONTENT_LENGTH, chunk.len().to_string())
            .header("Content-Range", &content_range)
            .body(chunk.to_vec())
            .timeout(Duration::from_secs(300))
            .send()
            .await;

        let resp = match resp_res {
            Ok(r) => r,
            Err(err) if attempt + 1 < max_attempts => {
                sleep(Duration::from_millis(250 * (1_u64 << attempt))).await;
                attempt += 1;
                let _ = err;
                continue;
            }
            Err(err) => return Err(AppError::Network(err.to_string())),
        };

        let status = resp.status();
        if status == StatusCode::UNAUTHORIZED && !refreshed_on_401 {
            refreshed_on_401 = true;
            client.auth().invalidate_token().await;
            continue;
        }
        if matches!(
            status,
            StatusCode::TOO_MANY_REQUESTS
                | StatusCode::INTERNAL_SERVER_ERROR
                | StatusCode::BAD_GATEWAY
                | StatusCode::SERVICE_UNAVAILABLE
                | StatusCode::GATEWAY_TIMEOUT
        ) && attempt + 1 < max_attempts
        {
            sleep(Duration::from_millis(250 * (1_u64 << attempt))).await;
            attempt += 1;
            continue;
        }

        let body = resp.text().await.unwrap_or_default();
        return Ok((status, body));
    }
}

pub async fn execute_load_job<F>(
    client: &BigQueryClient,
    jobs: &JobRegistry,
    profile: &ConnectionProfile,
    req: UploadTableRequest,
    on_progress: F,
) -> Result<UploadTableResult, AppError>
where
    F: Fn(UploadProgressEvent) + Send + Sync,
{
    let billing = profile.billing_project_id.trim().to_string();
    if billing.is_empty() {
        return Err(AppError::Config(
            "Billing Project ID must be configured in Connection Settings before uploading."
                .to_string(),
        ));
    }

    let upload_id = if req.upload_id.trim().is_empty() {
        Uuid::new_v4().simple().to_string()
    } else {
        req.upload_id.trim().to_string()
    };
    let registry_key = upload_registry_key(&upload_id);
    let table_id = validate_table_id(&req.table_id)?;
    let write_disposition = validate_write_disposition(&req.write_disposition)?;
    let dest_kind = match req.destination_kind.trim() {
        "session_temp" | "permanent" => req.destination_kind.trim().to_string(),
        other => {
            return Err(AppError::Config(format!(
                "Invalid destination kind: '{other}'."
            )))
        }
    };

    let (destination_project_id, destination_dataset_id) = if dest_kind == "session_temp" {
        (billing.clone(), "_SESSION".to_string())
    } else {
        let proj = req
            .project_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&billing)
            .to_string();
        let ds = req
            .dataset_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::Config("Destination dataset is required for permanent tables.".to_string())
            })?
            .to_string();
        (proj, ds)
    };

    let mut effective_location = req
        .location
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(profile.default_location.as_str())
        .to_string();
    if effective_location.is_empty() {
        effective_location = "US".to_string();
    }

    let job_id = format!("bq_upload_{}", Uuid::new_v4().simple());
    let cancel_token = CancellationToken::new();
    jobs.register(
        registry_key.clone(),
        ActiveJob {
            job_id: job_id.clone(),
            billing_project_id: billing.clone(),
            location: Some(effective_location.clone()),
            cancel_token: cancel_token.clone(),
        },
    )
    .await;

    let timer = Instant::now();
    let result = run_upload_lifecycle(
        client,
        profile,
        &billing,
        &upload_id,
        &job_id,
        &dest_kind,
        &destination_project_id,
        &destination_dataset_id,
        &table_id,
        &write_disposition,
        &mut effective_location,
        &req,
        &cancel_token,
        &on_progress,
        timer,
    )
    .await;

    jobs.clear(&registry_key, &job_id).await;
    result
}

#[allow(clippy::too_many_arguments)]
async fn run_upload_lifecycle<F>(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    billing: &str,
    upload_id: &str,
    job_id: &str,
    dest_kind: &str,
    destination_project_id: &str,
    destination_dataset_id: &str,
    table_id: &str,
    write_disposition: &str,
    effective_location: &mut String,
    req: &UploadTableRequest,
    cancel_token: &CancellationToken,
    on_progress: &F,
    timer: Instant,
) -> Result<UploadTableResult, AppError>
where
    F: Fn(UploadProgressEvent) + Send + Sync,
{
    let mut resolved_session_id = req
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let mut session_created = false;

    if dest_kind == "session_temp" && resolved_session_id.is_none() {
        on_progress(UploadProgressEvent {
            upload_id: upload_id.to_string(),
            phase: "bootstrapping_session".to_string(),
            bytes_uploaded: 0,
            total_bytes: 0,
            message: format!("Starting BigQuery session in {effective_location}..."),
        });
        let (sid, loc) = bootstrap_session_for_upload(
            client,
            profile,
            billing,
            effective_location,
            cancel_token,
        )
        .await?;
        resolved_session_id = Some(sid);
        *effective_location = loc;
        session_created = true;
    }

    if cancel_token.is_cancelled() {
        return Err(AppError::Cancelled);
    }

    let src_path = PathBuf::from(req.file_path.trim());
    let src_format = req.source_format.trim().to_ascii_lowercase();
    let _temp_guard: Option<TempFileGuard>;
    let upload_path: PathBuf;
    let bq_source_format: &'static str;
    let effective_csv_opts: CsvUploadOptions;

    if src_format == "excel" {
        on_progress(UploadProgressEvent {
            upload_id: upload_id.to_string(),
            phase: "converting_excel".to_string(),
            bytes_uploaded: 0,
            total_bytes: 0,
            message: "Converting Excel worksheet to CSV...".to_string(),
        });
        let excel_path_clone = src_path.clone();
        let sheet_clone = req.sheet_name.clone();
        let guard = tokio::task::spawn_blocking(move || {
            convert_excel_sheet_to_temp_csv(&excel_path_clone, sheet_clone.as_deref())
        })
        .await
        .map_err(|e| AppError::Internal(format!("Excel conversion task failed: {e}")))??;
        upload_path = guard.path.clone();
        _temp_guard = Some(guard);
        bq_source_format = "CSV";
        effective_csv_opts = CsvUploadOptions {
            field_delimiter: ",".to_string(),
            skip_leading_rows: if req.excel_has_header.unwrap_or(true) {
                1
            } else {
                0
            },
            quote: "\"".to_string(),
            allow_quoted_newlines: true,
            allow_jagged_rows: false,
            max_bad_records: 0,
            encoding: "UTF-8".to_string(),
        };
    } else if src_format == "parquet" {
        _temp_guard = None;
        upload_path = src_path.clone();
        bq_source_format = "PARQUET";
        effective_csv_opts = CsvUploadOptions::default();
    } else {
        _temp_guard = None;
        upload_path = src_path.clone();
        bq_source_format = "CSV";
        let is_tsv = src_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("tsv"));
        let mut opts = req.csv_options.clone().unwrap_or_default();
        opts.field_delimiter = normalize_delimiter_for_bq(&opts.field_delimiter, is_tsv);
        if opts.quote.is_empty() {
            opts.quote = "\"".to_string();
        }
        effective_csv_opts = opts;
    }

    let meta = tokio::fs::metadata(&upload_path).await.map_err(|e| {
        AppError::Config(format!("Cannot access file '{}': {e}", upload_path.display()))
    })?;
    let total_bytes = meta.len();
    if total_bytes == 0 {
        return Err(AppError::Config(
            "Cannot upload an empty 0-byte file to BigQuery.".to_string(),
        ));
    }

    let load_req = build_load_job_request(LoadJobRequestOptions {
        billing_project_id: billing,
        job_id: Some(job_id),
        location: Some(effective_location.as_str()),
        destination_project_id,
        destination_dataset_id,
        destination_table_id: table_id,
        source_format: bq_source_format,
        write_disposition,
        session_id: resolved_session_id.as_deref(),
        csv: if bq_source_format == "CSV" {
            Some(LoadJobCsvConfig {
                field_delimiter: &effective_csv_opts.field_delimiter,
                skip_leading_rows: effective_csv_opts.skip_leading_rows,
                quote: &effective_csv_opts.quote,
                allow_quoted_newlines: effective_csv_opts.allow_quoted_newlines,
                allow_jagged_rows: effective_csv_opts.allow_jagged_rows,
                max_bad_records: effective_csv_opts.max_bad_records,
                encoding: &effective_csv_opts.encoding,
            })
        } else {
            None
        },
    });
    let load_req_json = serde_json::to_vec(&load_req)?;

    on_progress(UploadProgressEvent {
        upload_id: upload_id.to_string(),
        phase: "uploading".to_string(),
        bytes_uploaded: 0,
        total_bytes,
        message: "Starting BigQuery upload...".to_string(),
    });

    let upload_uri = tokio::select! {
        _ = cancel_token.cancelled() => return Err(AppError::Cancelled),
        res = initiate_resumable_upload(client, profile, billing, total_bytes, &load_req_json) => res?,
    };

    let mut file = tokio::fs::File::open(&upload_path).await.map_err(|e| {
        AppError::Config(format!("Failed opening '{}' for upload: {e}", upload_path.display()))
    })?;

    let mut offset = 0_u64;
    let mut final_job_resp: Option<BqJobResponse> = None;
    let mut buf = vec![0_u8; RESUMABLE_CHUNK_SIZE];

    while offset < total_bytes {
        if cancel_token.is_cancelled() {
            let _ = client.http_client().delete(&upload_uri).send().await;
            return Err(AppError::Cancelled);
        }

        let mut filled = 0_usize;
        while filled < RESUMABLE_CHUNK_SIZE {
            let n = file.read(&mut buf[filled..]).await.map_err(|e| {
                AppError::Internal(format!("Failed reading upload file chunk: {e}"))
            })?;
            if n == 0 {
                break;
            }
            filled += n;
        }
        if filled == 0 {
            break;
        }

        let chunk = &buf[..filled];
        let (status, resp_body) = tokio::select! {
            _ = cancel_token.cancelled() => {
                let _ = client.http_client().delete(&upload_uri).send().await;
                return Err(AppError::Cancelled);
            }
            res = upload_chunk_with_retry(client, profile, &upload_uri, chunk, offset, total_bytes) => res?,
        };

        offset += filled as u64;
        on_progress(UploadProgressEvent {
            upload_id: upload_id.to_string(),
            phase: "uploading".to_string(),
            bytes_uploaded: offset,
            total_bytes,
            message: format!("Uploading data ({} / {})...", format_mib(offset), format_mib(total_bytes)),
        });

        if status.is_success() {
            if !resp_body.trim().is_empty() {
                final_job_resp = serde_json::from_str(&resp_body).ok();
            }
            break;
        } else if status.as_u16() == 308 {
            continue;
        } else {
            let (msg, diags) = parse_rest_error_diagnostics(&resp_body);
            return Err(AppError::BigQuery {
                status: status.as_u16(),
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }
    }

    on_progress(UploadProgressEvent {
        upload_id: upload_id.to_string(),
        phase: "loading".to_string(),
        bytes_uploaded: total_bytes,
        total_bytes,
        message: "Ingesting rows in BigQuery...".to_string(),
    });

    let job_path = format!("/projects/{}/jobs/{}", encode(billing), encode(job_id));
    let mut job_resp = match final_job_resp {
        Some(resp) => resp,
        None => {
            let (poll_status, poll_body) = client
                .get_json(profile, &job_path, &[("location", effective_location.as_str())])
                .await?;
            if !poll_status.is_success() {
                let (msg, diags) = parse_rest_error_diagnostics(&poll_body);
                return Err(AppError::BigQuery {
                    status: poll_status.as_u16(),
                    message: msg,
                    details: serde_json::to_value(diags).ok(),
                });
            }
            serde_json::from_str(&poll_body)?
        }
    };

    let poll_intervals_ms = [200_u64, 400, 750, 1200];
    let mut poll_step = 0_usize;

    loop {
        if cancel_token.is_cancelled() {
            let cancel_path = format!("{job_path}/cancel");
            let _ = client
                .post_json::<()>(
                    profile,
                    &cancel_path,
                    &[("location", effective_location.as_str())],
                    None,
                    false,
                )
                .await;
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
            _ = cancel_token.cancelled() => {
                let cancel_path = format!("{job_path}/cancel");
                let _ = client
                    .post_json::<()>(
                        profile,
                        &cancel_path,
                        &[("location", effective_location.as_str())],
                        None,
                        false,
                    )
                    .await;
                return Err(AppError::Cancelled);
            }
            _ = sleep(Duration::from_millis(wait_ms)) => {}
        }

        let (poll_status, poll_body) = client
            .get_json(profile, &job_path, &[("location", effective_location.as_str())])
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
                .unwrap_or_else(|| "BigQuery load job failed.".to_string());
            let _ = is_session_expired_error(&msg);
            return Err(AppError::BigQuery {
                status: 400,
                message: msg,
                details: serde_json::to_value(diags).ok(),
            });
        }
    }

    let load_stats = job_resp.statistics.as_ref().and_then(|s| s.load.as_ref());
    let output_rows = load_stats
        .and_then(|l| l.output_rows.as_deref())
        .and_then(|s| s.parse::<u64>().ok());
    let output_bytes = load_stats
        .and_then(|l| l.output_bytes.as_deref())
        .and_then(|s| s.parse::<u64>().ok());
    let bad_records = load_stats
        .and_then(|l| l.bad_records.as_deref())
        .and_then(|s| s.parse::<u64>().ok());

    let actual_location = job_resp
        .job_reference
        .as_ref()
        .and_then(|r| r.location.clone())
        .or_else(|| Some(effective_location.clone()));

    let returned_session_id = job_resp
        .statistics
        .as_ref()
        .and_then(|s| s.session_info.as_ref())
        .and_then(|si| si.session_id.clone())
        .or(resolved_session_id);

    let fqn = if dest_kind == "session_temp" {
        format!("_SESSION.{table_id}")
    } else {
        format!("`{destination_project_id}.{destination_dataset_id}.{table_id}`")
    };

    Ok(UploadTableResult {
        upload_id: upload_id.to_string(),
        job_id: job_id.to_string(),
        billing_project_id: billing.to_string(),
        destination_kind: dest_kind.to_string(),
        project_id: destination_project_id.to_string(),
        dataset_id: destination_dataset_id.to_string(),
        table_id: table_id.to_string(),
        fqn,
        location: actual_location.clone(),
        session_id: returned_session_id,
        session_created,
        output_rows,
        output_bytes,
        bad_records,
        elapsed_ms: timer.elapsed().as_millis() as i64,
        console_url: build_console_url(billing, actual_location.as_deref(), job_id),
    })
}

fn format_mib(bytes: u64) -> String {
    if bytes < 1024 * 1024 {
        format!("{:.0} KiB", (bytes as f64 / 1024.0).max(1.0))
    } else {
        format!("{:.1} MiB", bytes as f64 / (1024.0 * 1024.0))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use calamine::{CellErrorType, ExcelDateTime, ExcelDateTimeType};
    use std::io::Write;

    #[test]
    fn sanitizes_table_names_and_validates_ids() {
        assert_eq!(
            suggest_table_name_from_path(Path::new(r"C:\data\2026 Q4 Sales-Report!.csv")),
            "tbl_2026_q4_sales_report"
        );
        assert_eq!(
            suggest_table_name_from_path(Path::new("clean_orders.parquet")),
            "clean_orders"
        );
        assert_eq!(
            suggest_table_name_from_path(Path::new("...csv")),
            "uploaded_table"
        );

        assert_eq!(validate_table_id(" `my_tbl_1` ").unwrap(), "my_tbl_1");
        assert!(validate_table_id("bad-name").is_err());
        assert!(validate_table_id("   ").is_err());
    }

    #[test]
    fn formats_content_range_headers_accurately() {
        assert_eq!(
            format_content_range_header(0, 4_194_304, 10_000_000),
            "bytes 0-4194303/10000000"
        );
        assert_eq!(
            format_content_range_header(8_388_608, 1_611_392, 10_000_000),
            "bytes 8388608-9999999/10000000"
        );
        assert_eq!(format_content_range_header(0, 0, 0), "bytes */0");
    }

    #[test]
    fn formats_excel_cells_into_bigquery_friendly_csv_values() {
        assert_eq!(format_excel_cell_for_csv(&Data::Empty), "");
        assert_eq!(format_excel_cell_for_csv(&Data::Int(42)), "42");
        assert_eq!(format_excel_cell_for_csv(&Data::Float(42.0)), "42");
        assert_eq!(format_excel_cell_for_csv(&Data::Float(12.34)), "12.34");
        assert_eq!(format_excel_cell_for_csv(&Data::Bool(true)), "true");
        assert_eq!(
            format_excel_cell_for_csv(&Data::Error(CellErrorType::NA)),
            ""
        );

        // Excel serial date 25569 == 1970-01-01
        let date_only = ExcelDateTime::new(25569.0, ExcelDateTimeType::DateTime, false);
        assert_eq!(
            format_excel_cell_for_csv(&Data::DateTime(date_only)),
            "1970-01-01"
        );

        let with_time = ExcelDateTime::new(44484.7916666667, ExcelDateTimeType::DateTime, false);
        assert_eq!(
            format_excel_cell_for_csv(&Data::DateTime(with_time)),
            "2021-10-15 19:00:00"
        );
    }

    #[test]
    fn inspects_csv_with_semicolon_and_tsv_delimiters() {
        let tmp_csv = std::env::temp_dir().join(format!(
            "betterquery_test_semi_{}.csv",
            Uuid::new_v4().simple()
        ));
        {
            let mut f = File::create(&tmp_csv).expect("create csv");
            writeln!(f, "id;name;amount").unwrap();
            writeln!(f, "1;Alice;10.50").unwrap();
            writeln!(f, "2;Bob;20.00").unwrap();
        }
        let preview = inspect_upload_file(&InspectUploadFileRequest {
            file_path: tmp_csv.display().to_string(),
            format_override: Some("csv".to_string()),
            sheet_name: None,
            csv_options: Some(CsvUploadOptions {
                field_delimiter: ";".to_string(),
                ..CsvUploadOptions::default()
            }),
        })
        .expect("inspect semicolon csv");
        let _ = std::fs::remove_file(&tmp_csv);

        assert_eq!(preview.headers, vec!["id", "name", "amount"]);
        assert_eq!(
            preview.preview_rows,
            vec![
                vec!["1", "Alice", "10.50"],
                vec!["2", "Bob", "20.00"],
            ]
        );

        let tmp_tsv = std::env::temp_dir().join(format!(
            "betterquery_test_tab_{}.tsv",
            Uuid::new_v4().simple()
        ));
        {
            let mut f = File::create(&tmp_tsv).expect("create tsv");
            writeln!(f, "k\tv").unwrap();
            writeln!(f, "a\t100").unwrap();
        }
        let tsv_preview = inspect_upload_file(&InspectUploadFileRequest {
            file_path: tmp_tsv.display().to_string(),
            format_override: None,
            sheet_name: None,
            csv_options: None,
        })
        .expect("inspect tsv");
        let _ = std::fs::remove_file(&tmp_tsv);

        assert_eq!(tsv_preview.detected_format, "csv");
        assert_eq!(tsv_preview.headers, vec!["k", "v"]);
        assert_eq!(tsv_preview.preview_rows, vec![vec!["a", "100"]]);
    }
}

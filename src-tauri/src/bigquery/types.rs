use crate::error::AppError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone)]
pub struct EphemeralQueryResult {
    pub job_id: String,
    pub schema: Vec<ColumnSchema>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub total_rows: u64,
    pub total_bytes_processed: Option<i64>,
    pub total_bytes_billed: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub cache_hit: bool,
    pub elapsed_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlDiagnostic {
    pub line: Option<u32>,
    pub column: Option<u32>,
    pub message: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSchema {
    pub name: String,
    pub field_type: String,
    pub mode: String,
    #[serde(default)]
    pub fields: Vec<ColumnSchema>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DryRunResponse {
    pub valid: bool,
    pub total_bytes_processed: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub statement_type: Option<String>,
    pub referenced_tables: Vec<String>,
    pub diagnostics: Vec<SqlDiagnostic>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryExecutionResult {
    pub result_id: String,
    pub job_id: String,
    pub billing_project_id: String,
    pub location: Option<String>,
    pub session_id: Option<String>,
    pub elapsed_ms: i64,
    pub total_bytes_processed: Option<i64>,
    pub total_bytes_billed: Option<i64>,
    pub cache_hit: bool,
    pub estimated_cost_usd: Option<f64>,
    pub statement_type: Option<String>,
    pub console_url: String,
    pub schema: Vec<ColumnSchema>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub total_rows: u64,
    pub loaded_rows: usize,
    pub truncated: bool,
    pub applied_row_limit: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query_sql: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub child_results: Vec<QueryExecutionResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionAbortResult {
    pub aborted: bool,
    pub already_expired: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub billing_project_id: String,
    pub message: String,
    pub visible_project_count: usize,
}

// --- BigQuery REST API v2 Wire Types ---

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BqJobInsertRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub job_reference: Option<BqJobReference>,
    pub configuration: BqJobConfiguration,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqJobReference {
    pub project_id: Option<String>,
    pub job_id: Option<String>,
    pub location: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BqJobConfiguration {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<bool>,
    pub query: BqQueryConfiguration,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BqQueryConfiguration {
    pub query: String,
    pub use_legacy_sql: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_query_cache: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub maximum_bytes_billed: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub create_session: Option<bool>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub connection_properties: Vec<BqConnectionProperty>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parameter_mode: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub query_parameters: Vec<BqQueryParameter>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QueryParameterInput {
    pub name: String,
    pub param_type: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BqQueryParameter {
    pub name: String,
    pub parameter_type: BqQueryParameterType,
    pub parameter_value: BqQueryParameterValue,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BqQueryParameterType {
    #[serde(rename = "type")]
    pub type_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub array_type: Option<Box<BqQueryParameterType>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BqQueryParameterValue {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub array_values: Option<Vec<BqQueryParameterValue>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BqConnectionProperty {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BqDestinationTableRef {
    pub project_id: String,
    pub dataset_id: String,
    pub table_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BqLoadJobInsertRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub job_reference: Option<BqJobReference>,
    pub configuration: BqLoadJobConfiguration,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BqLoadJobConfiguration {
    pub load: BqLoadConfiguration,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BqLoadConfiguration {
    pub destination_table: BqDestinationTableRef,
    pub source_format: String,
    pub autodetect: bool,
    pub write_disposition: String,
    pub create_disposition: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub connection_properties: Vec<BqConnectionProperty>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field_delimiter: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_leading_rows: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quote: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_quoted_newlines: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_jagged_rows: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_bad_records: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
}

pub struct LoadJobCsvConfig<'a> {
    pub field_delimiter: &'a str,
    pub skip_leading_rows: u32,
    pub quote: &'a str,
    pub allow_quoted_newlines: bool,
    pub allow_jagged_rows: bool,
    pub max_bad_records: u32,
    pub encoding: &'a str,
}

pub struct LoadJobRequestOptions<'a> {
    pub billing_project_id: &'a str,
    pub job_id: Option<&'a str>,
    pub location: Option<&'a str>,
    pub destination_project_id: &'a str,
    pub destination_dataset_id: &'a str,
    pub destination_table_id: &'a str,
    pub source_format: &'a str,
    pub write_disposition: &'a str,
    pub session_id: Option<&'a str>,
    pub csv: Option<LoadJobCsvConfig<'a>>,
}

pub fn build_load_job_request(opts: LoadJobRequestOptions<'_>) -> BqLoadJobInsertRequest {
    let mut connection_properties = Vec::new();
    if let Some(sid) = opts.session_id.map(str::trim).filter(|s| !s.is_empty()) {
        connection_properties.push(BqConnectionProperty {
            key: "session_id".to_string(),
            value: sid.to_string(),
        });
    }

    let clean_loc = opts
        .location
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToOwned::to_owned);

    let job_reference = if opts.job_id.is_some() || clean_loc.is_some() {
        Some(BqJobReference {
            project_id: Some(opts.billing_project_id.to_string()),
            job_id: opts.job_id.map(ToOwned::to_owned),
            location: clean_loc,
        })
    } else {
        None
    };

    let is_csv = opts.source_format.eq_ignore_ascii_case("CSV");
    let csv_cfg = if is_csv { opts.csv } else { None };

    BqLoadJobInsertRequest {
        job_reference,
        configuration: BqLoadJobConfiguration {
            load: BqLoadConfiguration {
                destination_table: BqDestinationTableRef {
                    project_id: opts.destination_project_id.to_string(),
                    dataset_id: opts.destination_dataset_id.to_string(),
                    table_id: opts.destination_table_id.to_string(),
                },
                source_format: opts.source_format.to_ascii_uppercase(),
                autodetect: true,
                write_disposition: opts.write_disposition.to_string(),
                create_disposition: "CREATE_IF_NEEDED".to_string(),
                connection_properties,
                field_delimiter: csv_cfg.as_ref().map(|c| c.field_delimiter.to_string()),
                skip_leading_rows: csv_cfg.as_ref().map(|c| c.skip_leading_rows),
                quote: csv_cfg.as_ref().map(|c| c.quote.to_string()),
                allow_quoted_newlines: csv_cfg.as_ref().map(|c| c.allow_quoted_newlines),
                allow_jagged_rows: csv_cfg.as_ref().map(|c| c.allow_jagged_rows),
                max_bad_records: csv_cfg.as_ref().map(|c| c.max_bad_records),
                encoding: csv_cfg
                    .as_ref()
                    .map(|c| c.encoding.trim())
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned),
            },
        },
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqJobResponse {
    pub job_reference: Option<BqJobReference>,
    pub status: Option<BqJobStatus>,
    pub statistics: Option<BqJobStatistics>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqJobStatus {
    pub state: Option<String>,
    pub error_result: Option<BqErrorProto>,
    #[serde(default)]
    pub errors: Vec<BqErrorProto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqErrorProto {
    pub reason: Option<String>,
    pub location: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqJobStatistics {
    pub creation_time: Option<String>,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    pub total_bytes_processed: Option<String>,
    pub session_info: Option<BqSessionInfo>,
    pub query: Option<BqQueryStatistics>,
    #[serde(default)]
    pub load: Option<BqLoadStatistics>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqLoadStatistics {
    pub output_rows: Option<String>,
    pub output_bytes: Option<String>,
    pub bad_records: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqSessionInfo {
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqQueryStatistics {
    pub total_bytes_processed: Option<String>,
    pub total_bytes_billed: Option<String>,
    pub cache_hit: Option<bool>,
    pub statement_type: Option<String>,
    #[serde(default)]
    pub schema: Option<BqTableSchema>,
    #[serde(default)]
    pub referenced_tables: Vec<BqTableReference>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqTableReference {
    pub project_id: Option<String>,
    pub dataset_id: Option<String>,
    pub table_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqJobListResponse {
    #[serde(default)]
    pub jobs: Vec<BqListedJob>,
    pub next_page_token: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqListedJob {
    pub job_reference: Option<BqJobReference>,
    pub status: Option<BqJobStatus>,
    pub configuration: Option<BqListedJobConfiguration>,
    pub statistics: Option<BqJobStatistics>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqListedJobConfiguration {
    pub query: Option<BqListedQueryConfiguration>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqListedQueryConfiguration {
    pub query: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqQueryResultsResponse {
    pub job_complete: Option<bool>,
    pub schema: Option<BqTableSchema>,
    pub rows: Option<Vec<BqTableRow>>,
    pub total_rows: Option<String>,
    pub page_token: Option<String>,
    pub total_bytes_processed: Option<String>,
    pub cache_hit: Option<bool>,
    #[serde(default)]
    pub errors: Vec<BqErrorProto>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqTableSchema {
    #[serde(default)]
    pub fields: Vec<BqTableFieldSchema>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqPolicyTags {
    #[serde(default)]
    pub names: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqTableFieldSchema {
    pub name: String,
    #[serde(rename = "type")]
    pub field_type: String,
    pub mode: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub policy_tags: Option<BqPolicyTags>,
    #[serde(default)]
    pub max_length: Option<String>,
    #[serde(default)]
    pub precision: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub collation: Option<String>,
    #[serde(default)]
    pub default_value_expression: Option<String>,
    #[serde(default)]
    pub fields: Vec<BqTableFieldSchema>,
}

impl From<&BqTableFieldSchema> for ColumnSchema {
    fn from(f: &BqTableFieldSchema) -> Self {
        Self {
            name: f.name.clone(),
            field_type: f.field_type.clone(),
            mode: f.mode.clone().unwrap_or_else(|| "NULLABLE".to_string()),
            fields: f.fields.iter().map(ColumnSchema::from).collect(),
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct BqTableRow {
    #[serde(default)]
    pub f: Vec<BqTableCell>,
}

#[derive(Debug, Deserialize)]
pub struct BqTableCell {
    pub v: Option<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub struct BqRestErrorEnvelope {
    pub error: Option<BqRestErrorBody>,
}

#[derive(Debug, Deserialize)]
pub struct BqRestErrorBody {
    pub code: Option<u16>,
    pub message: Option<String>,
    #[serde(default)]
    pub errors: Vec<BqErrorProto>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BqProjectsListResponse {
    #[serde(default)]
    pub projects: Vec<serde_json::Value>,
}

pub struct QueryJobRequestOptions<'a> {
    pub billing_project_id: &'a str,
    pub job_id: Option<&'a str>,
    pub location: Option<&'a str>,
    pub sql: &'a str,
    pub dry_run: bool,
    pub use_query_cache: bool,
    pub max_bytes_billed: Option<i64>,
    pub create_session: bool,
    pub session_id: Option<&'a str>,
    pub query_parameters: Vec<BqQueryParameter>,
}

fn is_valid_scalar_param_type(upper: &str) -> bool {
    matches!(
        upper,
        "STRING"
            | "INT64"
            | "FLOAT64"
            | "BOOL"
            | "DATE"
            | "DATETIME"
            | "TIMESTAMP"
            | "TIME"
            | "NUMERIC"
            | "BIGNUMERIC"
            | "JSON"
            | "BYTES"
    )
}

fn validate_param_name(raw: &str) -> Result<Option<String>, AppError> {
    let trimmed = raw.trim().trim_start_matches('@').trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let mut chars = trimmed.chars();
    let first_ok = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_');
    let rest_ok = chars.all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !first_ok || !rest_ok {
        return Err(AppError::Config(format!(
            "Invalid BigQuery parameter name '@{trimmed}'. Use letters, digits, and underscores starting with a letter or underscore."
        )));
    }
    Ok(Some(trimmed.to_string()))
}

fn parse_array_parameter_values(raw: &str) -> Result<Vec<BqQueryParameterValue>, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if trimmed.starts_with('[') {
        let arr: Vec<serde_json::Value> = serde_json::from_str(trimmed).map_err(|e| {
            AppError::Config(format!("Invalid JSON array parameter value: {e}"))
        })?;
        let mut out = Vec::with_capacity(arr.len());
        for v in arr {
            let s = match v {
                serde_json::Value::Null => None,
                serde_json::Value::String(s) => Some(s),
                serde_json::Value::Bool(b) => Some(b.to_string()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                other => Some(other.to_string()),
            };
            out.push(BqQueryParameterValue {
                value: s,
                array_values: None,
            });
        }
        return Ok(out);
    }
    Ok(trimmed
        .split([',', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| BqQueryParameterValue {
            value: Some(s.to_string()),
            array_values: None,
        })
        .collect())
}

pub fn build_bq_query_parameters(
    inputs: &[QueryParameterInput],
) -> Result<Vec<BqQueryParameter>, AppError> {
    let mut out = Vec::new();
    for input in inputs {
        let Some(name) = validate_param_name(&input.name)? else {
            continue;
        };
        let normalized_type = input.param_type.trim().to_ascii_uppercase();
        let type_str = if normalized_type.is_empty() {
            "STRING"
        } else {
            normalized_type.as_str()
        };

        if let Some(inner) = type_str
            .strip_prefix("ARRAY<")
            .and_then(|s| s.strip_suffix('>'))
        {
            let inner_trimmed = inner.trim();
            if !is_valid_scalar_param_type(inner_trimmed) {
                return Err(AppError::Config(format!(
                    "Unsupported BigQuery ARRAY element type for @{name}: {inner_trimmed}"
                )));
            }
            let array_values = parse_array_parameter_values(&input.value)?;
            out.push(BqQueryParameter {
                name,
                parameter_type: BqQueryParameterType {
                    type_name: "ARRAY".to_string(),
                    array_type: Some(Box::new(BqQueryParameterType {
                        type_name: inner_trimmed.to_string(),
                        array_type: None,
                    })),
                },
                parameter_value: BqQueryParameterValue {
                    value: None,
                    array_values: Some(array_values),
                },
            });
        } else {
            if !is_valid_scalar_param_type(type_str) {
                return Err(AppError::Config(format!(
                    "Unsupported BigQuery parameter type for @{name}: {type_str}"
                )));
            }
            out.push(BqQueryParameter {
                name,
                parameter_type: BqQueryParameterType {
                    type_name: type_str.to_string(),
                    array_type: None,
                },
                parameter_value: BqQueryParameterValue {
                    value: Some(input.value.clone()),
                    array_values: None,
                },
            });
        }
    }
    Ok(out)
}

pub fn build_query_job_request(opts: QueryJobRequestOptions<'_>) -> BqJobInsertRequest {
    let mut connection_properties = Vec::new();
    let active_sid = opts.session_id.map(str::trim).filter(|s| !s.is_empty());
    if let Some(sid) = active_sid {
        connection_properties.push(BqConnectionProperty {
            key: "session_id".to_string(),
            value: sid.to_string(),
        });
    }

    let clean_loc = opts
        .location
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(ToOwned::to_owned);

    let job_reference = if opts.job_id.is_some() || clean_loc.is_some() {
        Some(BqJobReference {
            project_id: Some(opts.billing_project_id.to_string()),
            job_id: opts.job_id.map(ToOwned::to_owned),
            location: clean_loc,
        })
    } else {
        None
    };

    let has_params = !opts.query_parameters.is_empty();

    BqJobInsertRequest {
        job_reference,
        configuration: BqJobConfiguration {
            dry_run: if opts.dry_run { Some(true) } else { None },
            query: BqQueryConfiguration {
                query: opts.sql.to_string(),
                use_legacy_sql: false,
                use_query_cache: Some(if opts.dry_run {
                    false
                } else {
                    opts.use_query_cache
                }),
                maximum_bytes_billed: if opts.dry_run {
                    None
                } else {
                    opts.max_bytes_billed.map(|v| v.to_string())
                },
                create_session: if !opts.dry_run && opts.create_session && active_sid.is_none() {
                    Some(true)
                } else {
                    None
                },
                connection_properties,
                parameter_mode: if has_params {
                    Some("NAMED".to_string())
                } else {
                    None
                },
                query_parameters: opts.query_parameters,
            },
        },
    }
}

pub fn estimate_cost_usd(bytes_processed: i64, cost_per_tib_usd: f64) -> f64 {
    if bytes_processed <= 0 || cost_per_tib_usd <= 0.0 {
        return 0.0;
    }
    const BYTES_PER_TIB: f64 = 1024.0 * 1024.0 * 1024.0 * 1024.0;
    (bytes_processed as f64 / BYTES_PER_TIB) * cost_per_tib_usd
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calculates_on_demand_cost_at_6_25_per_tib() {
        let one_tib = 1_099_511_627_776_i64;
        let cost = estimate_cost_usd(one_tib, 6.25);
        assert!((cost - 6.25).abs() < 1e-9);
        assert!((estimate_cost_usd(0, 6.25) - 0.0).abs() < 1e-9);
    }

    #[test]
    fn builds_session_start_continue_abort_and_dry_run_requests() {
        let start_req = build_query_job_request(QueryJobRequestOptions {
            billing_project_id: "proj",
            job_id: Some("bq_1"),
            location: Some("EU"),
            sql: "CREATE TEMP TABLE t AS SELECT 1",
            dry_run: false,
            use_query_cache: true,
            max_bytes_billed: None,
            create_session: true,
            session_id: None,
            query_parameters: Vec::new(),
        });
        assert_eq!(start_req.configuration.query.create_session, Some(true));
        assert_eq!(start_req.configuration.query.use_query_cache, Some(true));
        assert_eq!(start_req.configuration.query.parameter_mode, None);
        assert!(start_req.configuration.query.connection_properties.is_empty());
        assert_eq!(
            start_req.job_reference.as_ref().and_then(|r| r.location.as_deref()),
            Some("EU")
        );

        let continue_req = build_query_job_request(QueryJobRequestOptions {
            billing_project_id: "proj",
            job_id: Some("bq_2"),
            location: Some("EU"),
            sql: "SELECT * FROM t",
            dry_run: false,
            use_query_cache: false,
            max_bytes_billed: Some(10_000),
            create_session: true, // ignored when session_id already exists
            session_id: Some("sess_abc"),
            query_parameters: Vec::new(),
        });
        assert_eq!(continue_req.configuration.query.create_session, None);
        assert_eq!(continue_req.configuration.query.use_query_cache, Some(false));
        assert_eq!(
            continue_req.configuration.query.connection_properties,
            vec![BqConnectionProperty {
                key: "session_id".into(),
                value: "sess_abc".into(),
            }]
        );
        assert_eq!(
            continue_req.configuration.query.maximum_bytes_billed.as_deref(),
            Some("10000")
        );

        let dry_req = build_query_job_request(QueryJobRequestOptions {
            billing_project_id: "proj",
            job_id: None,
            location: Some("EU"),
            sql: "SELECT * FROM t",
            dry_run: true,
            use_query_cache: true, // dry run always forces false
            max_bytes_billed: None,
            create_session: false,
            session_id: Some("sess_abc"),
            query_parameters: Vec::new(),
        });
        assert_eq!(dry_req.configuration.dry_run, Some(true));
        assert_eq!(dry_req.configuration.query.use_query_cache, Some(false));
        assert_eq!(dry_req.configuration.query.create_session, None);
        assert_eq!(
            dry_req.configuration.query.connection_properties[0].value,
            "sess_abc"
        );
    }

    #[test]
    fn builds_named_scalar_and_array_query_parameters() {
        let params = build_bq_query_parameters(&[
            QueryParameterInput {
                name: "@start_date".into(),
                param_type: "date".into(),
                value: "2026-01-01".into(),
            },
            QueryParameterInput {
                name: "ids".into(),
                param_type: "ARRAY<INT64>".into(),
                value: "10, 20, 30".into(),
            },
            QueryParameterInput {
                name: "tags".into(),
                param_type: "ARRAY<STRING>".into(),
                value: r#"["alpha", "beta,gamma"]"#.into(),
            },
            QueryParameterInput {
                name: "   ".into(),
                param_type: "STRING".into(),
                value: "ignored".into(),
            },
        ])
        .expect("valid params");

        assert_eq!(params.len(), 3);
        assert_eq!(params[0].name, "start_date");
        assert_eq!(params[0].parameter_type.type_name, "DATE");
        assert_eq!(params[0].parameter_value.value.as_deref(), Some("2026-01-01"));

        assert_eq!(params[1].name, "ids");
        assert_eq!(params[1].parameter_type.type_name, "ARRAY");
        assert_eq!(
            params[1]
                .parameter_type
                .array_type
                .as_ref()
                .map(|t| t.type_name.as_str()),
            Some("INT64")
        );
        let ids_vals: Vec<Option<&str>> = params[1]
            .parameter_value
            .array_values
            .as_ref()
            .unwrap()
            .iter()
            .map(|v| v.value.as_deref())
            .collect();
        assert_eq!(ids_vals, vec![Some("10"), Some("20"), Some("30")]);

        let tag_vals: Vec<Option<&str>> = params[2]
            .parameter_value
            .array_values
            .as_ref()
            .unwrap()
            .iter()
            .map(|v| v.value.as_deref())
            .collect();
        assert_eq!(tag_vals, vec![Some("alpha"), Some("beta,gamma")]);

        let req = build_query_job_request(QueryJobRequestOptions {
            billing_project_id: "proj",
            job_id: Some("bq_p"),
            location: Some("US"),
            sql: "SELECT @start_date",
            dry_run: false,
            use_query_cache: true,
            max_bytes_billed: None,
            create_session: false,
            session_id: None,
            query_parameters: params,
        });
        assert_eq!(
            req.configuration.query.parameter_mode.as_deref(),
            Some("NAMED")
        );
        assert_eq!(req.configuration.query.query_parameters.len(), 3);

        let err = build_bq_query_parameters(&[QueryParameterInput {
            name: "123bad".into(),
            param_type: "STRING".into(),
            value: "x".into(),
        }])
        .expect_err("invalid param name");
        assert!(err.to_string().contains("Invalid BigQuery parameter name"));
    }

    #[test]
    fn builds_load_job_requests_for_session_permanent_and_parquet() {
        let session_req = build_load_job_request(LoadJobRequestOptions {
            billing_project_id: "bill-proj",
            job_id: Some("bq_upload_1"),
            location: Some("US"),
            destination_project_id: "bill-proj",
            destination_dataset_id: "_SESSION",
            destination_table_id: "uploaded_sales",
            source_format: "CSV",
            write_disposition: "WRITE_TRUNCATE",
            session_id: Some("sess_999"),
            csv: Some(LoadJobCsvConfig {
                field_delimiter: ",",
                skip_leading_rows: 1,
                quote: "\"",
                allow_quoted_newlines: true,
                allow_jagged_rows: false,
                max_bad_records: 5,
                encoding: "UTF-8",
            }),
        });
        let session_json = serde_json::to_value(&session_req).expect("serialize session load");
        assert_eq!(
            session_json["configuration"]["load"]["destinationTable"]["datasetId"],
            "_SESSION"
        );
        assert_eq!(
            session_json["configuration"]["load"]["connectionProperties"][0],
            serde_json::json!({ "key": "session_id", "value": "sess_999" })
        );
        assert_eq!(session_json["configuration"]["load"]["autodetect"], true);
        assert_eq!(session_json["configuration"]["load"]["fieldDelimiter"], ",");
        assert_eq!(session_json["configuration"]["load"]["skipLeadingRows"], 1);

        let parquet_req = build_load_job_request(LoadJobRequestOptions {
            billing_project_id: "bill-proj",
            job_id: Some("bq_upload_2"),
            location: Some("EU"),
            destination_project_id: "wh-proj",
            destination_dataset_id: "core_ds",
            destination_table_id: "events",
            source_format: "PARQUET",
            write_disposition: "WRITE_APPEND",
            session_id: None,
            csv: Some(LoadJobCsvConfig {
                field_delimiter: ",",
                skip_leading_rows: 1,
                quote: "\"",
                allow_quoted_newlines: false,
                allow_jagged_rows: false,
                max_bad_records: 0,
                encoding: "UTF-8",
            }),
        });
        let parquet_json = serde_json::to_value(&parquet_req).expect("serialize parquet load");
        assert_eq!(
            parquet_json["configuration"]["load"]["destinationTable"]["projectId"],
            "wh-proj"
        );
        assert!(parquet_json["configuration"]["load"]
            .get("connectionProperties")
            .is_none());
        assert!(parquet_json["configuration"]["load"]
            .get("fieldDelimiter")
            .is_none());
        assert_eq!(
            parquet_json["configuration"]["load"]["sourceFormat"],
            "PARQUET"
        );
    }
}

use serde::{Deserialize, Serialize};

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
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BqConnectionProperty {
    pub key: String,
    pub value: String,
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

#[derive(Debug, Deserialize)]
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
    pub max_bytes_billed: Option<i64>,
    pub create_session: bool,
    pub session_id: Option<&'a str>,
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

    BqJobInsertRequest {
        job_reference,
        configuration: BqJobConfiguration {
            dry_run: if opts.dry_run { Some(true) } else { None },
            query: BqQueryConfiguration {
                query: opts.sql.to_string(),
                use_legacy_sql: false,
                use_query_cache: if opts.dry_run { Some(false) } else { None },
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
            max_bytes_billed: None,
            create_session: true,
            session_id: None,
        });
        assert_eq!(start_req.configuration.query.create_session, Some(true));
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
            max_bytes_billed: Some(10_000),
            create_session: true, // ignored when session_id already exists
            session_id: Some("sess_abc"),
        });
        assert_eq!(continue_req.configuration.query.create_session, None);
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
            max_bytes_billed: None,
            create_session: false,
            session_id: Some("sess_abc"),
        });
        assert_eq!(dry_req.configuration.dry_run, Some(true));
        assert_eq!(dry_req.configuration.query.use_query_cache, Some(false));
        assert_eq!(dry_req.configuration.query.create_session, None);
        assert_eq!(
            dry_req.configuration.query.connection_properties[0].value,
            "sess_abc"
        );
    }
}

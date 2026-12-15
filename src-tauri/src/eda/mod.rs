pub mod local_engine;
pub mod remote_sql;

use crate::bigquery::jobs::{
    cancel_job_direct, dry_run_with_schema, execute_ephemeral_query, EphemeralQueryParams,
};
use crate::bigquery::metadata::{inspect_object_detail, ObjectInspectorDetail};
use crate::bigquery::types::{
    build_bq_query_parameters, ColumnSchema, QueryParameterInput,
};
use crate::bigquery::BigQueryClient;
use crate::db::workspace_repo::{get_or_create_active_profile, get_settings, ConnectionProfile};
use crate::db::Database;
use crate::error::AppError;
use crate::results::{BufferedResult, ResultStore};
use crate::state::{ActiveJob, JobRegistry};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

const MAX_FLATTEN_DEPTH: usize = 3;
const MAX_REMOTE_BATCH_COLS: usize = 15;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EdaSource {
    #[serde(rename_all = "camelCase")]
    Table {
        project_id: String,
        dataset_id: String,
        table_name: String,
        #[serde(default)]
        resource_type_hint: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    QueryResult {
        result_id: String,
        #[serde(default)]
        sql: Option<String>,
        #[serde(default)]
        location: Option<String>,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        query_parameters: Vec<QueryParameterInput>,
        #[serde(default)]
        label: Option<String>,
        #[serde(default)]
        applied_row_limit: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    QuerySql {
        sql: String,
        #[serde(default)]
        location: Option<String>,
        #[serde(default)]
        session_id: Option<String>,
        #[serde(default)]
        query_parameters: Vec<QueryParameterInput>,
        #[serde(default)]
        label: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EdaExecutionMode {
    Local,
    Remote,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EdaSamplingConfig {
    Full,
    #[serde(rename_all = "camelCase")]
    TableSample { percent: f64 },
    #[serde(rename_all = "camelCase")]
    RowLimit { limit: i64 },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdaPartitionFilter {
    pub column: String,
    pub field_type: String,
    #[serde(default)]
    pub start: Option<String>,
    #[serde(default)]
    pub end: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdaScope {
    pub mode: EdaExecutionMode,
    pub sampling: EdaSamplingConfig,
    #[serde(default)]
    pub partition_filter: Option<EdaPartitionFilter>,
    #[serde(default = "default_true")]
    pub approximate: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EdaFilterOp {
    Eq,
    Neq,
    In,
    NotIn,
    IsNull,
    IsNotNull,
    Range,
    Contains,
    IsEmptyString,
    HasWhitespace,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdaFilter {
    pub id: String,
    pub column: String,
    pub field_type: String,
    pub op: EdaFilterOp,
    #[serde(default)]
    pub values: Vec<String>,
    #[serde(default)]
    pub min: Option<String>,
    #[serde(default)]
    pub max: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdaColumnDescriptor {
    pub column_path: String,
    pub display_name: String,
    pub data_type: String,
    pub mode: String,
    pub description: Option<String>,
    pub is_partition_column: bool,
    pub partition_kind: Option<String>,
    pub cluster_order: Option<usize>,
    pub is_restricted: bool,
    pub is_nested_leaf: bool,
    pub array_element_type: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum QualityAlertKind {
    AllNull,
    HighNull,
    EmptyStrings,
    WhitespacePadding,
    ConstantValue,
    HighCardinality,
    PotentialDuplicateKey,
    SentinelValues,
    NumericOutliers,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QualityAlert {
    pub kind: QualityAlertKind,
    pub severity: String,
    pub label: String,
    pub detail: String,
    pub count: Option<u64>,
    pub pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistogramBin {
    pub low: f64,
    pub high: f64,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryFrequency {
    pub value: String,
    pub count: u64,
    pub pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeSeriesBucket {
    pub bucket: String,
    pub count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnProfileSummary {
    pub column_path: String,
    pub data_type: String,
    pub mode: String,
    pub total_rows: u64,
    pub non_null_count: u64,
    pub null_count: u64,
    pub null_pct: f64,
    pub distinct_count: Option<u64>,
    pub distinct_is_approx: bool,
    pub duplicate_count: Option<u64>,
    pub min_str: Option<String>,
    pub max_str: Option<String>,
    pub mean: Option<f64>,
    pub std_dev: Option<f64>,
    pub p5: Option<f64>,
    pub p25: Option<f64>,
    pub median: Option<f64>,
    pub p75: Option<f64>,
    pub p95: Option<f64>,
    pub zero_count: Option<u64>,
    pub negative_count: Option<u64>,
    pub empty_string_count: Option<u64>,
    pub whitespace_count: Option<u64>,
    pub min_len: Option<u64>,
    pub avg_len: Option<f64>,
    pub max_len: Option<u64>,
    pub true_count: Option<u64>,
    pub false_count: Option<u64>,
    pub array_empty_count: Option<u64>,
    pub array_len_min: Option<u64>,
    pub array_len_avg: Option<f64>,
    pub array_len_median: Option<f64>,
    pub array_len_max: Option<u64>,
    pub top_values: Vec<CategoryFrequency>,
    pub mini_bins: Vec<HistogramBin>,
    pub alerts: Vec<QualityAlert>,
    pub error: Option<String>,
    pub is_restricted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnDrilldownResult {
    pub column_path: String,
    pub data_type: String,
    pub mode: String,
    pub summary: ColumnProfileSummary,
    pub histogram: Vec<HistogramBin>,
    pub top_values: Vec<CategoryFrequency>,
    pub other_count: u64,
    pub time_series: Vec<TimeSeriesBucket>,
    pub time_granularity: Option<String>,
    pub unnested: bool,
    pub bytes_processed: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub elapsed_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdaCostEstimate {
    pub valid: bool,
    pub total_bytes_processed: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub error: Option<String>,
    pub required_partition_column: Option<String>,
    pub restricted_columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdaPreflightResponse {
    pub source_label: String,
    pub resource_type: String,
    pub can_run_local: bool,
    pub can_run_remote: bool,
    pub is_local_complete: bool,
    pub loaded_rows: Option<usize>,
    pub estimated_rows: Option<i64>,
    pub estimated_bytes: Option<i64>,
    pub location: Option<String>,
    pub partition_field: Option<String>,
    pub partition_field_type: Option<String>,
    pub partitioning_info: Option<String>,
    pub require_partition_filter: bool,
    pub clustering_fields: Vec<String>,
    pub metadata_advisory: Option<String>,
    pub columns: Vec<EdaColumnDescriptor>,
    pub recommended_scope: EdaScope,
    pub initial_cost_estimate: Option<EdaCostEstimate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdaProfileBatchEvent {
    pub session_id: String,
    pub generation_id: u64,
    pub batch_index: usize,
    pub total_batches: usize,
    pub profiles: Vec<ColumnProfileSummary>,
    pub bytes_processed: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub row_count: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EdaAggFunc {
    CountRows,
    CountNonNull,
    CountDistinct,
    Sum,
    Avg,
    Min,
    Max,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdaGroupByDimension {
    pub column_path: String,
    pub data_type: String,
    #[serde(default)]
    pub time_grain: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdaGroupByMetric {
    pub id: String,
    pub func: EdaAggFunc,
    #[serde(default)]
    pub column_path: Option<String>,
    #[serde(default)]
    pub data_type: Option<String>,
    pub alias: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EdaGroupByRequest {
    pub dimensions: Vec<EdaGroupByDimension>,
    pub metrics: Vec<EdaGroupByMetric>,
    #[serde(default)]
    pub order_by_alias: Option<String>,
    #[serde(default = "default_true")]
    pub order_desc: bool,
    #[serde(default = "default_group_by_limit")]
    pub limit: usize,
}

fn default_group_by_limit() -> usize {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdaGroupByResult {
    pub columns: Vec<ColumnSchema>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub total_groups: usize,
    pub truncated: bool,
    pub sql: String,
    pub bytes_processed: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub elapsed_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdaPreviewResult {
    pub columns: Vec<ColumnSchema>,
    pub rows: Vec<Vec<serde_json::Value>>,
    pub total_matching: Option<u64>,
    pub truncated: bool,
    pub bytes_processed: Option<i64>,
    pub estimated_cost_usd: Option<f64>,
    pub elapsed_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EdaEjectSqlKind {
    FilteredData,
    #[serde(rename_all = "camelCase")]
    ColumnProfile { column_path: String },
    #[serde(rename_all = "camelCase")]
    AnomalyRows {
        column_path: String,
        anomaly_kind: QualityAlertKind,
    },
    #[serde(rename_all = "camelCase")]
    GroupBy { request: EdaGroupByRequest },
}

#[derive(Default)]
struct EdaSessionState {
    cancel_token: CancellationToken,
    registry_keys: HashSet<String>,
}

#[derive(Default)]
pub struct EdaJobTracker {
    sessions: Mutex<HashMap<String, EdaSessionState>>,
}

impl EdaJobTracker {
    pub async fn begin_session_token(&self, session_id: &str) -> CancellationToken {
        let mut guard = self.sessions.lock().await;
        if let Some(prev) = guard.get(session_id) {
            prev.cancel_token.cancel();
        }
        let token = CancellationToken::new();
        guard.insert(
            session_id.to_string(),
            EdaSessionState {
                cancel_token: token.clone(),
                registry_keys: HashSet::new(),
            },
        );
        token
    }

    pub async fn register_key(&self, session_id: &str, key: String) {
        let mut guard = self.sessions.lock().await;
        let entry = guard.entry(session_id.to_string()).or_default();
        entry.registry_keys.insert(key);
    }

    pub async fn unregister_key(&self, session_id: &str, key: &str) {
        let mut guard = self.sessions.lock().await;
        if let Some(entry) = guard.get_mut(session_id) {
            entry.registry_keys.remove(key);
        }
    }

    pub async fn cancel_session(
        &self,
        session_id: &str,
        jobs: &JobRegistry,
        client: &BigQueryClient,
        profile: Option<&ConnectionProfile>,
    ) -> usize {
        let keys: Vec<String> = {
            let mut guard = self.sessions.lock().await;
            if let Some(state) = guard.remove(session_id) {
                state.cancel_token.cancel();
                state.registry_keys.into_iter().collect()
            } else {
                Vec::new()
            }
        };

        let mut cancelled_jobs: Vec<ActiveJob> = Vec::new();
        for key in keys {
            if let Some(active) = jobs.cancel(&key).await {
                cancelled_jobs.push(active);
            }
        }

        let count = cancelled_jobs.len();
        if let Some(prof) = profile {
            for active in cancelled_jobs {
                cancel_job_direct(client, prof, &active).await;
            }
        }
        count
    }
}

pub fn is_numeric_bq_type(dt: &str) -> bool {
    matches!(
        dt.to_ascii_uppercase().as_str(),
        "INT64" | "INTEGER" | "FLOAT64" | "FLOAT" | "NUMERIC" | "BIGNUMERIC" | "DECIMAL" | "BIGDECIMAL"
    )
}

pub fn is_temporal_bq_type(dt: &str) -> bool {
    matches!(
        dt.to_ascii_uppercase().as_str(),
        "DATE" | "DATETIME" | "TIMESTAMP"
    )
}

pub fn is_string_bq_type(dt: &str) -> bool {
    matches!(dt.to_ascii_uppercase().as_str(), "STRING")
}

pub fn is_bool_bq_type(dt: &str) -> bool {
    matches!(dt.to_ascii_uppercase().as_str(), "BOOL" | "BOOLEAN")
}

pub fn is_struct_bq_type(dt: &str) -> bool {
    let upper = dt.trim().to_ascii_uppercase();
    upper == "STRUCT"
        || upper == "RECORD"
        || upper.starts_with("STRUCT<")
        || upper.starts_with("RECORD<")
}

pub fn is_array_mode(mode: &str) -> bool {
    mode.eq_ignore_ascii_case("REPEATED")
}

pub fn flatten_column_schemas(schema: &[ColumnSchema]) -> Vec<EdaColumnDescriptor> {
    let mut out = Vec::new();
    for field in schema {
        flatten_schema_recursive(field, "", 0, &mut out);
    }
    out
}

fn flatten_schema_recursive(
    field: &ColumnSchema,
    prefix: &str,
    depth: usize,
    out: &mut Vec<EdaColumnDescriptor>,
) {
    let path = if prefix.is_empty() {
        field.name.clone()
    } else {
        format!("{prefix}.{}", field.name)
    };
    let upper_type = field.field_type.to_ascii_uppercase();
    let is_repeated = is_array_mode(&field.mode);

    if is_repeated {
        out.push(EdaColumnDescriptor {
            column_path: path.clone(),
            display_name: path,
            data_type: format!("ARRAY<{upper_type}>"),
            mode: "REPEATED".to_string(),
            description: None,
            is_partition_column: false,
            partition_kind: None,
            cluster_order: None,
            is_restricted: false,
            is_nested_leaf: !prefix.is_empty(),
            array_element_type: Some(upper_type),
        });
        return;
    }

    if is_struct_bq_type(&upper_type) && !field.fields.is_empty() && depth < MAX_FLATTEN_DEPTH {
        for sub in &field.fields {
            flatten_schema_recursive(sub, &path, depth + 1, out);
        }
        return;
    }

    out.push(EdaColumnDescriptor {
        column_path: path.clone(),
        display_name: path,
        data_type: upper_type,
        mode: field.mode.clone(),
        description: None,
        is_partition_column: false,
        partition_kind: None,
        cluster_order: None,
        is_restricted: false,
        is_nested_leaf: !prefix.is_empty(),
        array_element_type: None,
    });
}

fn descriptors_from_inspection(detail: &ObjectInspectorDetail) -> Vec<EdaColumnDescriptor> {
    let mut skip_parents: HashSet<String> = HashSet::new();
    for col in &detail.columns {
        if let Some((parent, _)) = col.column_path.rsplit_once('.') {
            skip_parents.insert(parent.to_string());
        }
    }

    let mut out = Vec::new();
    for col in &detail.columns {
        let is_repeated = is_array_mode(&col.mode);
        let upper_type = col.data_type.to_ascii_uppercase();

        // Skip intermediate non-repeated STRUCT container rows if flattened children exist
        if !is_repeated && is_struct_bq_type(&upper_type) && skip_parents.contains(&col.column_path) {
            continue;
        }
        // Skip leaf columns nested inside a REPEATED RECORD (must be unnested as ARRAY)
        if col.depth > 0 {
            let mut ancestor_is_repeated = false;
            let parts: Vec<&str> = col.column_path.split('.').collect();
            for end in 1..parts.len() {
                let anc = parts[..end].join(".");
                if detail
                    .columns
                    .iter()
                    .any(|c| c.column_path == anc && is_array_mode(&c.mode))
                {
                    ancestor_is_repeated = true;
                    break;
                }
            }
            if ancestor_is_repeated {
                continue;
            }
        }
        if col.depth >= MAX_FLATTEN_DEPTH {
            continue;
        }

        out.push(EdaColumnDescriptor {
            column_path: col.column_path.clone(),
            display_name: col.column_path.clone(),
            data_type: if is_repeated {
                format!("ARRAY<{upper_type}>")
            } else {
                upper_type.clone()
            },
            mode: col.mode.clone(),
            description: col.description.clone(),
            is_partition_column: col.is_partition_column,
            partition_kind: col.partition_kind.clone(),
            cluster_order: col.cluster_order,
            is_restricted: col.is_restricted,
            is_nested_leaf: col.depth > 0,
            array_element_type: if is_repeated { Some(upper_type) } else { None },
        });
    }
    out
}

pub fn parse_required_partition_column(err_msg: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r#"(?i)without a filter over column(?:\(s\))?\s+['"`]([A-Za-z0-9_.]+)['"`]"#)
            .expect("valid partition error regex")
    });
    re.captures(err_msg)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_string())
}

pub fn parse_restricted_columns_from_error(err_msg: &str) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:policy tag|fine-grained access|access to)[^\n]*?\bcolumn\s+['"`]?([A-Za-z0-9_.]+)['"`]?"#,
        )
        .expect("valid restricted column regex")
    });
    let mut seen = HashSet::new();
    let mut cols = Vec::new();
    for cap in re.captures_iter(err_msg) {
        if let Some(m) = cap.get(1) {
            let name = m.as_str().to_string();
            if seen.insert(name.to_ascii_lowercase()) {
                cols.push(name);
            }
        }
    }
    cols
}

pub fn detect_quality_alerts(summary: &ColumnProfileSummary) -> Vec<QualityAlert> {
    let mut alerts = Vec::new();
    let total = summary.total_rows;
    if total == 0 || summary.is_restricted || summary.error.is_some() {
        return alerts;
    }

    if summary.non_null_count == 0 {
        alerts.push(QualityAlert {
            kind: QualityAlertKind::AllNull,
            severity: "warning".to_string(),
            label: "100% NULL".to_string(),
            detail: "Every row in this scope is NULL.".to_string(),
            count: Some(summary.null_count),
            pct: Some(100.0),
        });
        return alerts;
    }

    if summary.null_pct >= 50.0 {
        alerts.push(QualityAlert {
            kind: QualityAlertKind::HighNull,
            severity: "warning".to_string(),
            label: format!("{:.1}% NULL", summary.null_pct),
            detail: format!(
                "{} of {} rows are NULL.",
                summary.null_count, summary.total_rows
            ),
            count: Some(summary.null_count),
            pct: Some(summary.null_pct),
        });
    }

    if let Some(emp) = summary.empty_string_count {
        if emp > 0 {
            let pct = (emp as f64 / total as f64) * 100.0;
            alerts.push(QualityAlert {
                kind: QualityAlertKind::EmptyStrings,
                severity: "warning".to_string(),
                label: format!("{emp} empty \"\""),
                detail: format!(
                    "{emp} empty string(s) ({pct:.1}%) distinct from true NULLs."
                ),
                count: Some(emp),
                pct: Some(pct),
            });
        }
    }

    if let Some(ws) = summary.whitespace_count {
        if ws > 0 {
            let pct = (ws as f64 / total as f64) * 100.0;
            alerts.push(QualityAlert {
                kind: QualityAlertKind::WhitespacePadding,
                severity: "warning".to_string(),
                label: format!("{ws} whitespace"),
                detail: format!("{ws} value(s) ({pct:.1}%) have leading/trailing whitespace."),
                count: Some(ws),
                pct: Some(pct),
            });
        }
    }

    if let Some(dist) = summary.distinct_count {
        if dist == 1 && summary.non_null_count > 1 {
            alerts.push(QualityAlert {
                kind: QualityAlertKind::ConstantValue,
                severity: "info".to_string(),
                label: "Constant value".to_string(),
                detail: "Only 1 unique non-NULL value across all rows.".to_string(),
                count: Some(1),
                pct: None,
            });
        } else if summary.non_null_count >= 100 {
            let ratio = dist as f64 / summary.non_null_count as f64;
            let looks_like_id = {
                let lower = summary.column_path.to_ascii_lowercase();
                lower == "id" || lower.ends_with("_id") || lower.ends_with("key")
            };
            if looks_like_id && (0.90..0.999).contains(&ratio) {
                let dups = summary.non_null_count.saturating_sub(dist);
                alerts.push(QualityAlert {
                    kind: QualityAlertKind::PotentialDuplicateKey,
                    severity: "warning".to_string(),
                    label: "Near-unique key".to_string(),
                    detail: format!(
                        "{:.1}% unique ({} duplicate value(s)) on an ID-like column.",
                        ratio * 100.0,
                        dups
                    ),
                    count: Some(dups),
                    pct: Some(ratio * 100.0),
                });
            } else if ratio >= 0.98 && is_string_bq_type(&summary.data_type) {
                alerts.push(QualityAlert {
                    kind: QualityAlertKind::HighCardinality,
                    severity: "info".to_string(),
                    label: "High cardinality".to_string(),
                    detail: format!(
                        "{dist} distinct values ({:.1}% unique).",
                        ratio * 100.0
                    ),
                    count: Some(dist),
                    pct: Some(ratio * 100.0),
                });
            }
        }
    }

    // Sentinel value checks in top values or min/max
    let mut sentinel_hits: Vec<String> = Vec::new();
    let mut sentinel_count: u64 = 0;
    for tv in &summary.top_values {
        let trimmed = tv.value.trim();
        let is_str_sentinel = matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "n/a" | "na" | "null" | "none" | "unknown" | "tbd" | "undef" | "undefined" | "-" | "--"
        );
        let is_num_sentinel = is_numeric_bq_type(&summary.data_type)
            && matches!(trimmed, "-1" | "-99" | "-999" | "-9999" | "999999" | "9999999");
        let is_date_sentinel = is_temporal_bq_type(&summary.data_type)
            && (trimmed.starts_with("1970-01-01")
                || trimmed.starts_with("1900-01-01")
                || trimmed.starts_with("9999-12-31"));
        if is_str_sentinel || is_num_sentinel || is_date_sentinel {
            sentinel_hits.push(trimmed.to_string());
            sentinel_count += tv.count;
        }
    }
    if !sentinel_hits.is_empty() {
        alerts.push(QualityAlert {
            kind: QualityAlertKind::SentinelValues,
            severity: "warning".to_string(),
            label: "Sentinel values".to_string(),
            detail: format!("Detected placeholder value(s): {}", sentinel_hits.join(", ")),
            count: Some(sentinel_count),
            pct: Some((sentinel_count as f64 / total as f64) * 100.0),
        });
    }

    if let (Some(p25), Some(p75), Some(min_v), Some(max_v)) = (
        summary.p25,
        summary.p75,
        summary.min_str.as_deref().and_then(|s| s.parse::<f64>().ok()),
        summary.max_str.as_deref().and_then(|s| s.parse::<f64>().ok()),
    ) {
        let iqr = (p75 - p25).abs();
        if iqr > 0.0 && (max_v > p75 + 3.0 * iqr || min_v < p25 - 3.0 * iqr) {
            alerts.push(QualityAlert {
                kind: QualityAlertKind::NumericOutliers,
                severity: "info".to_string(),
                label: "Extreme outliers".to_string(),
                detail: "Values lie beyond 3× IQR from quartiles.".to_string(),
                count: None,
                pct: None,
            });
        }
    }

    alerts
}

fn default_partition_filter_for(
    col: &str,
    field_type: &str,
    require_filter: bool,
    estimated_bytes: Option<i64>,
) -> Option<EdaPartitionFilter> {
    let should_prepopulate = require_filter || estimated_bytes.unwrap_or(0) > 10_737_418_240;
    if !should_prepopulate {
        return None;
    }
    let upper = field_type.to_ascii_uppercase();
    if upper == "DATE" || upper == "DATETIME" || upper == "TIMESTAMP" {
        let end = chrono::Utc::now().format("%Y-%m-%d").to_string();
        let start = (chrono::Utc::now() - chrono::Duration::days(7))
            .format("%Y-%m-%d")
            .to_string();
        Some(EdaPartitionFilter {
            column: col.to_string(),
            field_type: upper,
            start: Some(start),
            end: Some(end),
        })
    } else {
        Some(EdaPartitionFilter {
            column: col.to_string(),
            field_type: upper,
            start: None,
            end: None,
        })
    }
}

pub async fn run_preflight(
    db: &Database,
    bq: &Arc<BigQueryClient>,
    results: &ResultStore,
    source: &EdaSource,
) -> Result<EdaPreflightResponse, AppError> {
    let settings = get_settings(db)?;
    let profile = get_or_create_active_profile(db)?;

    match source {
        EdaSource::Table {
            project_id,
            dataset_id,
            table_name,
            resource_type_hint,
        } => {
            let (detail, _) = inspect_object_detail(
                bq,
                &profile,
                project_id,
                dataset_id,
                table_name,
                resource_type_hint.as_deref(),
            )
            .await?;

            let mut columns = descriptors_from_inspection(&detail);
            let is_view = detail.resource_type.eq_ignore_ascii_case("VIEW")
                || detail
                    .resource_type
                    .eq_ignore_ascii_case("MATERIALIZED_VIEW");
            let is_base_table = detail.resource_type.eq_ignore_ascii_case("TABLE");

            let mut partition_field = detail.partition_field.clone();
            let mut partition_field_type = partition_field.as_deref().and_then(|pf| {
                columns
                    .iter()
                    .find(|c| c.column_path.eq_ignore_ascii_case(pf))
                    .map(|c| c.data_type.clone())
            });
            let mut partitioning_info = detail.partitioning_info.clone();
            let mut require_partition_filter = detail.require_partition_filter;
            let mut clustering_fields = detail.clustering_fields.clone();
            let mut metadata_advisory: Option<String> = None;

            if is_view {
                let mut underlying_partition_hints: Vec<String> = Vec::new();
                let mut underlying_inaccessible = false;
                for u in detail.underlying_tables.iter().take(3) {
                    match inspect_object_detail(
                        bq,
                        &profile,
                        &u.project_id,
                        &u.dataset_id,
                        &u.resource_name,
                        Some("TABLE"),
                    )
                    .await
                    {
                        Ok((u_detail, _)) => {
                            if let Some(ref pf) = u_detail.partition_field {
                                let req_note = if u_detail.require_partition_filter {
                                    " (partition filter required)"
                                } else {
                                    ""
                                };
                                underlying_partition_hints.push(format!(
                                    "{}.{}: {}{}",
                                    u.resource_name, pf, u_detail.partitioning_info.as_deref().unwrap_or("partitioned"), req_note
                                ));
                                // Only pre-fill if the view exposes a matching column name
                                if partition_field.is_none() {
                                    if let Some(matched_col) = columns
                                        .iter()
                                        .find(|c| c.column_path.eq_ignore_ascii_case(pf))
                                    {
                                        partition_field = Some(matched_col.column_path.clone());
                                        partition_field_type = Some(matched_col.data_type.clone());
                                        partitioning_info = u_detail.partitioning_info.clone();
                                        if u_detail.require_partition_filter {
                                            require_partition_filter = true;
                                        }
                                    }
                                }
                            }
                            if clustering_fields.is_empty() && !u_detail.clustering_fields.is_empty()
                            {
                                clustering_fields = u_detail
                                    .clustering_fields
                                    .iter()
                                    .filter(|cf| {
                                        columns
                                            .iter()
                                            .any(|c| c.column_path.eq_ignore_ascii_case(cf))
                                    })
                                    .cloned()
                                    .collect();
                            }
                            // Mark restricted columns if matching column names are restricted on underlying table
                            for u_col in &u_detail.columns {
                                if u_col.is_restricted {
                                    if let Some(v_col) = columns
                                        .iter_mut()
                                        .find(|c| c.column_path.eq_ignore_ascii_case(&u_col.column_path))
                                    {
                                        v_col.is_restricted = true;
                                    }
                                }
                            }
                        }
                        Err(_) => {
                            underlying_inaccessible = true;
                        }
                    }
                }

                let mut adv_parts = vec![
                    "View metadata does not directly expose underlying table partitioning, clustering, or policy-tag restrictions.".to_string(),
                ];
                if !underlying_partition_hints.is_empty() {
                    adv_parts.push(format!(
                        "Detected underlying partition(s): {}.",
                        underlying_partition_hints.join("; ")
                    ));
                } else if underlying_inaccessible {
                    adv_parts.push(
                        "One or more underlying tables could not be inspected with current permissions.".to_string(),
                    );
                }
                metadata_advisory = Some(adv_parts.join(" "));
            }

            let sampling = if is_base_table && detail.num_bytes.unwrap_or(0) > 5_368_709_120 {
                let bytes = detail.num_bytes.unwrap_or(0) as f64;
                let pct = ((1_073_741_824.0 / bytes) * 100.0).clamp(0.1, 10.0);
                let rounded_pct = (pct * 10.0).round() / 10.0;
                EdaSamplingConfig::TableSample {
                    percent: rounded_pct.max(0.1),
                }
            } else if is_view {
                EdaSamplingConfig::RowLimit { limit: 100_000 }
            } else {
                EdaSamplingConfig::Full
            };

            let partition_filter = partition_field.as_deref().and_then(|pf| {
                default_partition_filter_for(
                    pf,
                    partition_field_type.as_deref().unwrap_or("DATE"),
                    require_partition_filter,
                    detail.num_bytes,
                )
            });

            let recommended_scope = EdaScope {
                mode: EdaExecutionMode::Remote,
                sampling,
                partition_filter,
                approximate: true,
            };

            let initial_col_subset: Vec<String> = columns
                .iter()
                .filter(|c| !c.is_restricted)
                .take(MAX_REMOTE_BATCH_COLS)
                .map(|c| c.column_path.clone())
                .collect();

            let initial_cost_estimate = if !initial_col_subset.is_empty() {
                estimate_remote_cost_internal(
                    bq,
                    &profile,
                    source,
                    &detail.resource_type,
                    detail.location.as_deref(),
                    &recommended_scope,
                    &[],
                    &columns,
                    &initial_col_subset,
                    settings.cost_per_tib_usd,
                )
                .await
                .ok()
            } else {
                None
            };

            Ok(EdaPreflightResponse {
                source_label: format!("{project_id}.{dataset_id}.{table_name}"),
                resource_type: detail.resource_type,
                can_run_local: false,
                can_run_remote: true,
                is_local_complete: false,
                loaded_rows: None,
                estimated_rows: detail.num_rows,
                estimated_bytes: detail.num_bytes,
                location: detail.location,
                partition_field,
                partition_field_type,
                partitioning_info,
                require_partition_filter,
                clustering_fields,
                metadata_advisory,
                columns,
                recommended_scope,
                initial_cost_estimate,
            })
        }
        EdaSource::QueryResult {
            result_id,
            sql,
            location,
            applied_row_limit,
            label,
            ..
        } => {
            let buffered = results.get(result_id).await?;
            let columns = flatten_column_schemas(&buffered.schema);
            let is_complete = !buffered.truncated && applied_row_limit.is_none();
            let can_run_remote = sql.as_deref().is_some_and(|s| !s.trim().is_empty());
            let advisory = if !is_complete && can_run_remote {
                Some(format!(
                    "Profiling the {} locally loaded rows ($0 cost). Switch to Remote BigQuery in the Scope menu to profile the full query output.",
                    buffered.rows.len()
                ))
            } else if !is_complete {
                Some(format!(
                    "Showing locally buffered subset ({} of {} rows).",
                    buffered.rows.len(),
                    buffered.total_rows
                ))
            } else {
                None
            };

            Ok(EdaPreflightResponse {
                source_label: label
                    .clone()
                    .unwrap_or_else(|| "Query Result".to_string()),
                resource_type: "QUERY_RESULT".to_string(),
                can_run_local: true,
                can_run_remote,
                is_local_complete: is_complete,
                loaded_rows: Some(buffered.rows.len()),
                estimated_rows: Some(buffered.total_rows as i64),
                estimated_bytes: None,
                location: location.clone(),
                partition_field: None,
                partition_field_type: None,
                partitioning_info: None,
                require_partition_filter: false,
                clustering_fields: Vec::new(),
                metadata_advisory: advisory,
                columns,
                recommended_scope: EdaScope {
                    mode: EdaExecutionMode::Local,
                    sampling: EdaSamplingConfig::Full,
                    partition_filter: None,
                    approximate: false,
                },
                initial_cost_estimate: None,
            })
        }
        EdaSource::QuerySql {
            sql,
            location,
            session_id,
            query_parameters,
            label,
        } => {
            let bq_params = build_bq_query_parameters(query_parameters)?;
            let (dry, schema) = dry_run_with_schema(
                bq,
                &profile,
                sql,
                location.as_deref(),
                session_id.as_deref(),
                &bq_params,
                settings.cost_per_tib_usd,
            )
            .await?;

            if !dry.valid {
                let first_err = dry
                    .diagnostics
                    .first()
                    .map(|d| d.message.clone())
                    .unwrap_or_else(|| "Query validation failed.".to_string());
                return Err(AppError::BigQuery {
                    status: 400,
                    message: first_err,
                    details: serde_json::to_value(dry.diagnostics).ok(),
                });
            }

            let columns = flatten_column_schemas(&schema);
            let recommended_scope = EdaScope {
                mode: EdaExecutionMode::Remote,
                sampling: EdaSamplingConfig::RowLimit { limit: 100_000 },
                partition_filter: None,
                approximate: true,
            };

            let initial_cost_estimate = Some(EdaCostEstimate {
                valid: true,
                total_bytes_processed: dry.total_bytes_processed,
                estimated_cost_usd: dry.estimated_cost_usd,
                error: None,
                required_partition_column: None,
                restricted_columns: Vec::new(),
            });

            Ok(EdaPreflightResponse {
                source_label: label
                    .clone()
                    .unwrap_or_else(|| "SQL Query".to_string()),
                resource_type: "QUERY_SQL".to_string(),
                can_run_local: false,
                can_run_remote: true,
                is_local_complete: false,
                loaded_rows: None,
                estimated_rows: None,
                estimated_bytes: dry.total_bytes_processed,
                location: location.clone(),
                partition_field: None,
                partition_field_type: None,
                partitioning_info: None,
                require_partition_filter: false,
                clustering_fields: Vec::new(),
                metadata_advisory: Some(
                    "Query SQL is wrapped as a CTE for remote profiling. Partition pruning and policy-tag metadata depend on referenced tables.".to_string(),
                ),
                columns,
                recommended_scope,
                initial_cost_estimate,
            })
        }
    }
}

pub fn source_meta_from_preflight(
    source: &EdaSource,
    resource_type: Option<&str>,
    location: Option<&str>,
) -> (String, Option<String>) {
    match source {
        EdaSource::Table {
            resource_type_hint, ..
        } => (
            resource_type
                .map(str::to_string)
                .or_else(|| resource_type_hint.clone())
                .unwrap_or_else(|| "TABLE".to_string()),
            location.map(str::to_string),
        ),
        EdaSource::QueryResult { location: loc, .. } => (
            "QUERY_RESULT".to_string(),
            location.map(str::to_string).or_else(|| loc.clone()),
        ),
        EdaSource::QuerySql { location: loc, .. } => (
            "QUERY_SQL".to_string(),
            location.map(str::to_string).or_else(|| loc.clone()),
        ),
    }
}

pub type SourceQueryContext = (
    Option<String>,
    Option<String>,
    Vec<crate::bigquery::types::BqQueryParameter>,
);

pub fn source_query_context(source: &EdaSource) -> Result<SourceQueryContext, AppError>
{
    match source {
        EdaSource::Table { .. } => Ok((None, None, Vec::new())),
        EdaSource::QueryResult {
            location,
            session_id,
            query_parameters,
            ..
        }
        | EdaSource::QuerySql {
            location,
            session_id,
            query_parameters,
            ..
        } => {
            let params = build_bq_query_parameters(query_parameters)?;
            Ok((location.clone(), session_id.clone(), params))
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn estimate_remote_cost_internal(
    bq: &BigQueryClient,
    profile: &ConnectionProfile,
    source: &EdaSource,
    resource_type: &str,
    location_hint: Option<&str>,
    scope: &EdaScope,
    filters: &[EdaFilter],
    all_columns: &[EdaColumnDescriptor],
    selected_paths: &[String],
    cost_per_tib_usd: f64,
) -> Result<EdaCostEstimate, AppError> {
    let target_cols: Vec<EdaColumnDescriptor> = if selected_paths.is_empty() {
        all_columns
            .iter()
            .filter(|c| !c.is_restricted)
            .take(MAX_REMOTE_BATCH_COLS)
            .cloned()
            .collect()
    } else {
        let want: HashSet<String> = selected_paths
            .iter()
            .map(|s| s.to_ascii_lowercase())
            .collect();
        all_columns
            .iter()
            .filter(|c| !c.is_restricted && want.contains(&c.column_path.to_ascii_lowercase()))
            .take(MAX_REMOTE_BATCH_COLS)
            .cloned()
            .collect()
    };

    if target_cols.is_empty() {
        return Ok(EdaCostEstimate {
            valid: true,
            total_bytes_processed: Some(0),
            estimated_cost_usd: Some(0.0),
            error: None,
            required_partition_column: None,
            restricted_columns: Vec::new(),
        });
    }

    let sql = remote_sql::build_profile_batch_sql(
        source,
        resource_type,
        scope,
        filters,
        &target_cols,
    )?;
    estimate_sql_cost_internal(bq, profile, source, location_hint, &sql, cost_per_tib_usd).await
}

pub async fn estimate_sql_cost_internal(
    bq: &BigQueryClient,
    profile: &ConnectionProfile,
    source: &EdaSource,
    location_hint: Option<&str>,
    sql: &str,
    cost_per_tib_usd: f64,
) -> Result<EdaCostEstimate, AppError> {
    let (src_loc, session_id, bq_params) = source_query_context(source)?;
    let eff_loc = location_hint
        .map(str::to_string)
        .or(src_loc)
        .or_else(|| Some(profile.default_location.clone()));

    let (dry, _) = dry_run_with_schema(
        bq,
        profile,
        sql,
        eff_loc.as_deref(),
        session_id.as_deref(),
        &bq_params,
        cost_per_tib_usd,
    )
    .await?;

    if !dry.valid {
        let joined = dry
            .diagnostics
            .iter()
            .map(|d| d.message.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        return Ok(EdaCostEstimate {
            valid: false,
            total_bytes_processed: None,
            estimated_cost_usd: None,
            error: Some(if joined.is_empty() {
                "Dry run failed.".to_string()
            } else {
                joined.clone()
            }),
            required_partition_column: parse_required_partition_column(&joined),
            restricted_columns: parse_restricted_columns_from_error(&joined),
        });
    }

    Ok(EdaCostEstimate {
        valid: true,
        total_bytes_processed: dry.total_bytes_processed,
        estimated_cost_usd: dry.estimated_cost_usd,
        error: None,
        required_partition_column: None,
        restricted_columns: Vec::new(),
    })
}

#[allow(clippy::too_many_arguments)]
pub async fn run_remote_ephemeral(
    bq: &BigQueryClient,
    jobs: &JobRegistry,
    tracker: &EdaJobTracker,
    profile: &ConnectionProfile,
    session_id: &str,
    task_key: &str,
    sql: &str,
    location: Option<&str>,
    bq_session_id: Option<&str>,
    query_parameters: &[crate::bigquery::types::BqQueryParameter],
    max_bytes_billed: Option<i64>,
    cost_per_tib_usd: f64,
    max_rows: usize,
    cancel_token: &CancellationToken,
) -> Result<crate::bigquery::types::EphemeralQueryResult, AppError> {
    let registry_key = format!("eda:{session_id}:{task_key}");
    tracker.register_key(session_id, registry_key.clone()).await;

    let res = execute_ephemeral_query(
        bq,
        jobs,
        profile,
        EphemeralQueryParams {
            registry_key: &registry_key,
            sql,
            location,
            session_id: bq_session_id,
            query_parameters,
            max_bytes_billed,
            cost_per_tib_usd,
            max_rows,
            external_cancel: Some(cancel_token),
        },
    )
    .await;

    tracker.unregister_key(session_id, &registry_key).await;
    res
}

pub fn make_restricted_summary(col: &EdaColumnDescriptor) -> ColumnProfileSummary {
    ColumnProfileSummary {
        column_path: col.column_path.clone(),
        data_type: col.data_type.clone(),
        mode: col.mode.clone(),
        total_rows: 0,
        non_null_count: 0,
        null_count: 0,
        null_pct: 0.0,
        distinct_count: None,
        distinct_is_approx: false,
        duplicate_count: None,
        min_str: None,
        max_str: None,
        mean: None,
        std_dev: None,
        p5: None,
        p25: None,
        median: None,
        p75: None,
        p95: None,
        zero_count: None,
        negative_count: None,
        empty_string_count: None,
        whitespace_count: None,
        min_len: None,
        avg_len: None,
        max_len: None,
        true_count: None,
        false_count: None,
        array_empty_count: None,
        array_len_min: None,
        array_len_avg: None,
        array_len_median: None,
        array_len_max: None,
        top_values: Vec::new(),
        mini_bins: Vec::new(),
        alerts: Vec::new(),
        error: None,
        is_restricted: true,
    }
}

pub fn make_error_summary(col: &EdaColumnDescriptor, err: String) -> ColumnProfileSummary {
    let mut s = make_restricted_summary(col);
    s.is_restricted = false;
    s.error = Some(err);
    s
}

pub fn get_local_buffered(buffered: &Arc<BufferedResult>) -> &BufferedResult {
    buffered.as_ref()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_partition_and_restricted_column_errors() {
        let p_err = "Cannot query over table 'proj.ds.events' without a filter over column(s) 'event_date' that can be used for partition elimination";
        assert_eq!(
            parse_required_partition_column(p_err).as_deref(),
            Some("event_date")
        );

        let r_err = "Access Denied: User does not have permission to query table proj.ds.users, or perhaps it does not exist. Fine-grained access policy tag restriction on column `ssn_hash`.";
        assert_eq!(
            parse_restricted_columns_from_error(r_err),
            vec!["ssn_hash".to_string()]
        );
    }

    #[test]
    fn flattens_nested_structs_and_keeps_arrays() {
        let schema = vec![
            ColumnSchema {
                name: "id".into(),
                field_type: "INT64".into(),
                mode: "REQUIRED".into(),
                fields: vec![],
            },
            ColumnSchema {
                name: "address".into(),
                field_type: "RECORD".into(),
                mode: "NULLABLE".into(),
                fields: vec![
                    ColumnSchema {
                        name: "city".into(),
                        field_type: "STRING".into(),
                        mode: "NULLABLE".into(),
                        fields: vec![],
                    },
                    ColumnSchema {
                        name: "zip".into(),
                        field_type: "STRING".into(),
                        mode: "NULLABLE".into(),
                        fields: vec![],
                    },
                ],
            },
            ColumnSchema {
                name: "tags".into(),
                field_type: "STRING".into(),
                mode: "REPEATED".into(),
                fields: vec![],
            },
        ];

        let cols = flatten_column_schemas(&schema);
        assert_eq!(cols.len(), 4);
        assert_eq!(cols[0].column_path, "id");
        assert_eq!(cols[1].column_path, "address.city");
        assert!(cols[1].is_nested_leaf);
        assert_eq!(cols[2].column_path, "address.zip");
        assert_eq!(cols[3].column_path, "tags");
        assert_eq!(cols[3].data_type, "ARRAY<STRING>");
        assert_eq!(cols[3].array_element_type.as_deref(), Some("STRING"));
    }

    #[tokio::test]
    async fn eda_job_tracker_cancels_all_session_jobs_and_cleans_up() {
        let tracker = EdaJobTracker::default();
        let jobs = JobRegistry::default();
        let http = reqwest::Client::new();
        let auth = Arc::new(crate::auth::AuthManager::new(http.clone()));
        let bq = BigQueryClient::new(http, auth);

        let session_token = tracker.begin_session_token("sess-1").await;
        let job_token = CancellationToken::new();
        tracker
            .register_key("sess-1", "eda:sess-1:batch0".to_string())
            .await;
        jobs.register(
            "eda:sess-1:batch0".to_string(),
            ActiveJob {
                job_id: "job-123".to_string(),
                billing_project_id: "proj".to_string(),
                location: Some("US".to_string()),
                cancel_token: job_token.clone(),
            },
        )
        .await;

        let cancelled = tracker.cancel_session("sess-1", &jobs, &bq, None).await;
        assert_eq!(cancelled, 1);
        assert!(session_token.is_cancelled());
        assert!(job_token.is_cancelled());

        // Second cancel is a no-op
        assert_eq!(tracker.cancel_session("sess-1", &jobs, &bq, None).await, 0);
    }
}

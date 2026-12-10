use crate::bigquery::error_parser::parse_rest_error_diagnostics;
use crate::bigquery::types::{
    BqTableFieldSchema, BqTableRow, BqTableSchema, ColumnSchema, QueryExecutionResult,
};
use crate::bigquery::value_decoder::decode_rows;
use crate::bigquery::{jobs, BigQueryClient};
use crate::db::metadata_repo::{CachedColumnInfo, DatasetUpsert, ResourceUpsert, SearchHit};
use crate::db::workspace_repo::ConnectionProfile;
use crate::error::AppError;
use crate::results::ResultStore;
use regex::Regex;
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use urlencoding::encode;

const MAX_PROJECT_LIST_PAGES: usize = 50;
const DATAPLEX_API_BASE: &str = "https://dataplex.googleapis.com/v1";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqProjectsPageResponse {
    #[serde(default)]
    projects: Vec<BqProjectListItem>,
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqProjectListItem {
    id: Option<String>,
    numeric_id: Option<String>,
    friendly_name: Option<String>,
    project_reference: Option<BqProjectRef>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqProjectRef {
    project_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DiscoveredProjectUpsert {
    pub project_id: String,
    pub friendly_name: Option<String>,
    pub numeric_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqDatasetsListResponse {
    #[serde(default)]
    datasets: Vec<BqDatasetItem>,
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqDatasetItem {
    dataset_reference: Option<BqDatasetRef>,
    location: Option<String>,
    friendly_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqDatasetRef {
    dataset_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTablesListResponse {
    #[serde(default)]
    tables: Vec<BqTableListItem>,
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTableListItem {
    table_reference: Option<BqTableRef>,
    #[serde(rename = "type")]
    table_type: Option<String>,
    friendly_name: Option<String>,
    time_partitioning: Option<BqTimePartitioning>,
    range_partitioning: Option<BqRangePartitioning>,
    clustering: Option<BqClustering>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTableRef {
    table_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTimePartitioning {
    #[serde(rename = "type")]
    part_type: Option<String>,
    field: Option<String>,
    expiration_ms: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRangeSpec {
    start: Option<String>,
    end: Option<String>,
    interval: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRangePartitioning {
    field: Option<String>,
    range: Option<BqRangeSpec>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqClustering {
    #[serde(default)]
    fields: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRoutinesListResponse {
    #[serde(default)]
    routines: Vec<BqRoutineListItem>,
    next_page_token: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRoutineListItem {
    routine_reference: Option<BqRoutineRef>,
    routine_type: Option<String>,
    language: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRoutineRef {
    routine_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqFullTableRef {
    project_id: Option<String>,
    dataset_id: Option<String>,
    table_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqViewDefinition {
    #[serde(default)]
    query: String,
    use_legacy_sql: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqMaterializedViewDefinition {
    #[serde(default)]
    query: String,
    enable_refresh: Option<bool>,
    refresh_interval_ms: Option<String>,
    last_refresh_time: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqExternalDataConfig {
    source_format: Option<String>,
    #[serde(default)]
    source_uris: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqSnapshotDefinition {
    base_table_reference: Option<BqFullTableRef>,
    snapshot_time: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqPrimaryKey {
    #[serde(default)]
    columns: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqForeignKeyColumnRef {
    referencing_column: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqForeignKey {
    #[serde(default)]
    column_references: Vec<BqForeignKeyColumnRef>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTableConstraints {
    primary_key: Option<BqPrimaryKey>,
    #[serde(default)]
    foreign_keys: Vec<BqForeignKey>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTableGetResponse {
    #[serde(rename = "type")]
    table_type: Option<String>,
    friendly_name: Option<String>,
    description: Option<String>,
    location: Option<String>,
    num_rows: Option<String>,
    num_bytes: Option<String>,
    num_active_logical_bytes: Option<String>,
    num_long_term_logical_bytes: Option<String>,
    num_active_physical_bytes: Option<String>,
    num_long_term_physical_bytes: Option<String>,
    creation_time: Option<String>,
    last_modified_time: Option<String>,
    expiration_time: Option<String>,
    #[serde(default)]
    labels: HashMap<String, String>,
    schema: Option<BqTableSchema>,
    time_partitioning: Option<BqTimePartitioning>,
    range_partitioning: Option<BqRangePartitioning>,
    require_partition_filter: Option<bool>,
    clustering: Option<BqClustering>,
    view: Option<BqViewDefinition>,
    materialized_view: Option<BqMaterializedViewDefinition>,
    external_data_configuration: Option<BqExternalDataConfig>,
    snapshot_definition: Option<BqSnapshotDefinition>,
    table_constraints: Option<BqTableConstraints>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRoutineGetResponse {
    routine_type: Option<String>,
    language: Option<String>,
    description: Option<String>,
    creation_time: Option<String>,
    last_modified_time: Option<String>,
    determinism_level: Option<String>,
    #[serde(default)]
    arguments: Vec<BqRoutineArgument>,
    return_type: Option<BqStandardSqlDataType>,
    definition_body: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRoutineArgument {
    name: Option<String>,
    argument_kind: Option<String>,
    mode: Option<String>,
    data_type: Option<BqStandardSqlDataType>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqStandardSqlDataType {
    type_kind: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageBreakdown {
    pub active_logical_bytes: Option<i64>,
    pub long_term_logical_bytes: Option<i64>,
    pub active_physical_bytes: Option<i64>,
    pub long_term_physical_bytes: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnderlyingTableRef {
    pub project_id: String,
    pub dataset_id: String,
    pub resource_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectedColumn {
    pub column_path: String,
    pub name: String,
    pub depth: usize,
    pub data_type: String,
    pub formatted_type: String,
    pub mode: String,
    pub description: Option<String>,
    pub default_value_expression: Option<String>,
    pub collation: Option<String>,
    pub is_partition_column: bool,
    pub partition_kind: Option<String>,
    pub cluster_order: Option<usize>,
    pub is_restricted: bool,
    pub policy_tags: Vec<String>,
    pub is_primary_key: bool,
    pub is_foreign_key: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectInspectorDetail {
    pub project_id: String,
    pub dataset_id: String,
    pub resource_name: String,
    pub resource_type: String,
    pub routine_type: Option<String>,
    pub friendly_name: Option<String>,
    pub description: Option<String>,
    pub location: Option<String>,
    pub creation_time_ms: Option<i64>,
    pub last_modified_time_ms: Option<i64>,
    pub expiration_time_ms: Option<i64>,
    pub num_rows: Option<i64>,
    pub num_bytes: Option<i64>,
    pub storage: StorageBreakdown,
    pub partitioning_info: Option<String>,
    pub partition_field: Option<String>,
    pub require_partition_filter: bool,
    pub clustering_fields: Vec<String>,
    pub labels: Vec<(String, String)>,
    pub columns: Vec<InspectedColumn>,
    pub ddl: String,
    pub view_query: Option<String>,
    pub view_use_legacy_sql: Option<bool>,
    pub materialized_view_enable_refresh: Option<bool>,
    pub materialized_view_refresh_interval_ms: Option<i64>,
    pub materialized_view_last_refresh_time_ms: Option<i64>,
    pub external_source_format: Option<String>,
    pub external_source_uris: Vec<String>,
    pub snapshot_base_table: Option<UnderlyingTableRef>,
    pub snapshot_time: Option<String>,
    pub routine_language: Option<String>,
    pub routine_return_type: Option<String>,
    pub routine_determinism: Option<String>,
    pub underlying_tables: Vec<UnderlyingTableRef>,
    pub underlying_tables_source: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTableDataListResponse {
    #[serde(default)]
    rows: Vec<BqTableRow>,
    total_rows: Option<String>,
}

pub struct FetchedSchemaMetadata {
    pub resource_type: String,
    pub routine_type: Option<String>,
    pub description: Option<String>,
    pub num_rows: Option<i64>,
    pub num_bytes: Option<i64>,
    pub partitioning_info: Option<String>,
    pub clustering_fields: Vec<String>,
    pub columns: Vec<CachedColumnInfo>,
}

pub async fn list_accessible_projects(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
) -> Result<Vec<DiscoveredProjectUpsert>, AppError> {
    let mut page_token: Option<String> = None;
    let mut seen = HashSet::new();
    let mut out = Vec::new();

    for _ in 0..MAX_PROJECT_LIST_PAGES {
        let mut params = vec![("maxResults", "1000")];
        if let Some(ref tok) = page_token {
            params.push(("pageToken", tok.as_str()));
        }

        let (status, body) = client.get_json(profile, "/projects", &params).await?;
        if !status.is_success() {
            let (msg, _) = parse_rest_error_diagnostics(&body);
            return Err(AppError::BigQuery {
                status: status.as_u16(),
                message: msg,
                details: None,
            });
        }

        let parsed: BqProjectsPageResponse = serde_json::from_str(&body)?;
        for item in parsed.projects {
            let pid = item
                .project_reference
                .and_then(|r| r.project_id)
                .or(item.id)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let Some(project_id) = pid else {
                continue;
            };
            if seen.insert(project_id.clone()) {
                let friendly_name = item
                    .friendly_name
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let numeric_id = item
                    .numeric_id
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                out.push(DiscoveredProjectUpsert {
                    project_id,
                    friendly_name,
                    numeric_id,
                });
            }
        }

        match parsed.next_page_token {
            Some(tok) if !tok.is_empty() => page_token = Some(tok),
            _ => break,
        }
    }

    out.sort_by(|a, b| a.project_id.cmp(&b.project_id));
    Ok(out)
}

pub async fn list_datasets(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    cancel: &CancellationToken,
) -> Result<Vec<DatasetUpsert>, AppError> {
    let base_path = format!("/projects/{}/datasets", encode(project_id));
    let mut page_token: Option<String> = None;
    let mut out = Vec::new();

    loop {
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }

        let mut params = vec![("maxResults", "1000")];
        if let Some(ref tok) = page_token {
            params.push(("pageToken", tok.as_str()));
        }

        let (status, body) = tokio::select! {
            _ = cancel.cancelled() => return Err(AppError::Cancelled),
            res = client.get_json(profile, &base_path, &params) => res?,
        };

        if !status.is_success() {
            let (msg, _) = parse_rest_error_diagnostics(&body);
            return Err(AppError::BigQuery {
                status: status.as_u16(),
                message: msg,
                details: None,
            });
        }

        let parsed: BqDatasetsListResponse = serde_json::from_str(&body)?;
        for ds in parsed.datasets {
            if let Some(id) = ds.dataset_reference.and_then(|r| r.dataset_id) {
                out.push(DatasetUpsert {
                    dataset_id: id,
                    location: ds.location,
                    description: ds.friendly_name,
                });
            }
        }

        match parsed.next_page_token {
            Some(tok) if !tok.is_empty() => page_token = Some(tok),
            _ => break,
        }
    }

    Ok(out)
}

pub async fn list_dataset_resources(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    cancel: &CancellationToken,
) -> Result<Vec<ResourceUpsert>, AppError> {
    let mut resources = list_tables(client, profile, project_id, dataset_id, cancel).await?;
    // Routines are optional; if routines endpoint returns 403/404, skip gracefully
    if let Ok(routines) = list_routines(client, profile, project_id, dataset_id, cancel).await {
        resources.extend(routines);
    }
    Ok(resources)
}

async fn list_tables(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    cancel: &CancellationToken,
) -> Result<Vec<ResourceUpsert>, AppError> {
    let base_path = format!(
        "/projects/{}/datasets/{}/tables",
        encode(project_id),
        encode(dataset_id)
    );
    let mut page_token: Option<String> = None;
    let mut out = Vec::new();

    loop {
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }

        let mut params = vec![("maxResults", "1000")];
        if let Some(ref tok) = page_token {
            params.push(("pageToken", tok.as_str()));
        }

        let (status, body) = tokio::select! {
            _ = cancel.cancelled() => return Err(AppError::Cancelled),
            res = client.get_json(profile, &base_path, &params) => res?,
        };

        if !status.is_success() {
            let (msg, _) = parse_rest_error_diagnostics(&body);
            return Err(AppError::BigQuery {
                status: status.as_u16(),
                message: msg,
                details: None,
            });
        }

        let parsed: BqTablesListResponse = serde_json::from_str(&body)?;
        for tbl in parsed.tables {
            if let Some(name) = tbl.table_reference.and_then(|r| r.table_id) {
                let resource_type = normalize_resource_type(tbl.table_type.as_deref());
                let partitioning_info = format_partitioning_info(
                    tbl.time_partitioning.as_ref(),
                    tbl.range_partitioning.as_ref(),
                );
                let clustering_fields = tbl
                    .clustering
                    .map(|c| c.fields)
                    .unwrap_or_default();

                out.push(ResourceUpsert {
                    resource_name: name,
                    resource_type,
                    routine_type: None,
                    description: tbl.friendly_name,
                    num_rows: None,
                    num_bytes: None,
                    partitioning_info,
                    clustering_fields,
                });
            }
        }

        match parsed.next_page_token {
            Some(tok) if !tok.is_empty() => page_token = Some(tok),
            _ => break,
        }
    }

    Ok(out)
}

async fn list_routines(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    cancel: &CancellationToken,
) -> Result<Vec<ResourceUpsert>, AppError> {
    let base_path = format!(
        "/projects/{}/datasets/{}/routines",
        encode(project_id),
        encode(dataset_id)
    );
    let mut page_token: Option<String> = None;
    let mut out = Vec::new();

    loop {
        if cancel.is_cancelled() {
            return Err(AppError::Cancelled);
        }

        let mut params = vec![("maxResults", "1000")];
        if let Some(ref tok) = page_token {
            params.push(("pageToken", tok.as_str()));
        }

        let (status, body) = tokio::select! {
            _ = cancel.cancelled() => return Err(AppError::Cancelled),
            res = client.get_json(profile, &base_path, &params) => res?,
        };

        if status == StatusCode::NOT_FOUND || status == StatusCode::FORBIDDEN {
            return Ok(vec![]);
        }
        if !status.is_success() {
            let (msg, _) = parse_rest_error_diagnostics(&body);
            return Err(AppError::BigQuery {
                status: status.as_u16(),
                message: msg,
                details: None,
            });
        }

        let parsed: BqRoutinesListResponse = serde_json::from_str(&body)?;
        for r in parsed.routines {
            if let Some(name) = r.routine_reference.and_then(|rf| rf.routine_id) {
                out.push(ResourceUpsert {
                    resource_name: name,
                    resource_type: "ROUTINE".to_string(),
                    routine_type: r.routine_type,
                    description: r.language.map(|lang| format!("Language: {lang}")),
                    num_rows: None,
                    num_bytes: None,
                    partitioning_info: None,
                    clustering_fields: vec![],
                });
            }
        }

        match parsed.next_page_token {
            Some(tok) if !tok.is_empty() => page_token = Some(tok),
            _ => break,
        }
    }

    Ok(out)
}

pub async fn inspect_object_detail(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    resource_name: &str,
    resource_type_hint: Option<&str>,
) -> Result<(ObjectInspectorDetail, FetchedSchemaMetadata), AppError> {
    let try_routine_first = resource_type_hint
        .is_some_and(|t| t.eq_ignore_ascii_case("ROUTINE"));

    if try_routine_first {
        match fetch_routine_get(client, profile, project_id, dataset_id, resource_name).await {
            Ok(routine) => return Ok(build_routine_inspector_detail(project_id, dataset_id, resource_name, routine)),
            Err(AppError::BigQuery { status: 404, .. }) => {}
            Err(e) => return Err(e),
        }
        let tbl = fetch_table_get(client, profile, project_id, dataset_id, resource_name).await?;
        return build_table_inspector_detail(client, profile, project_id, dataset_id, resource_name, tbl).await;
    }

    match fetch_table_get(client, profile, project_id, dataset_id, resource_name).await {
        Ok(tbl) => {
            build_table_inspector_detail(client, profile, project_id, dataset_id, resource_name, tbl).await
        }
        Err(AppError::BigQuery { status: 404, .. }) => {
            let routine =
                fetch_routine_get(client, profile, project_id, dataset_id, resource_name).await?;
            Ok(build_routine_inspector_detail(
                project_id,
                dataset_id,
                resource_name,
                routine,
            ))
        }
        Err(e) => Err(e),
    }
}

async fn fetch_table_get(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    table_id: &str,
) -> Result<BqTableGetResponse, AppError> {
    let path = format!(
        "/projects/{}/datasets/{}/tables/{}",
        encode(project_id),
        encode(dataset_id),
        encode(table_id)
    );
    let (status, body) = client.get_json(profile, &path, &[]).await?;
    if !status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: None,
        });
    }
    Ok(serde_json::from_str(&body)?)
}

async fn fetch_routine_get(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    routine_id: &str,
) -> Result<BqRoutineGetResponse, AppError> {
    let path = format!(
        "/projects/{}/datasets/{}/routines/{}",
        encode(project_id),
        encode(dataset_id),
        encode(routine_id)
    );
    let (status, body) = client.get_json(profile, &path, &[]).await?;
    if !status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: None,
        });
    }
    Ok(serde_json::from_str(&body)?)
}

fn parse_i64_opt(s: &Option<String>) -> Option<i64> {
    s.as_deref().and_then(|v| v.parse::<i64>().ok())
}

fn format_field_type(field: &BqTableFieldSchema) -> String {
    let upper = field.field_type.to_ascii_uppercase();
    let base = match upper.as_str() {
        "STRING" | "BYTES" => match field.max_length.as_deref() {
            Some(len) if !len.is_empty() => format!("{upper}({len})"),
            _ => upper,
        },
        "NUMERIC" | "BIGNUMERIC" => match (field.precision.as_deref(), field.scale.as_deref()) {
            (Some(p), Some(s)) if !p.is_empty() && !s.is_empty() => format!("{upper}({p}, {s})"),
            (Some(p), _) if !p.is_empty() => format!("{upper}({p})"),
            _ => upper,
        },
        "RECORD" | "STRUCT" => "STRUCT".to_string(),
        _ => upper,
    };
    if field.mode.as_deref().is_some_and(|m| m.eq_ignore_ascii_case("REPEATED")) {
        format!("ARRAY<{base}>")
    } else {
        base
    }
}

fn build_inspected_columns_from_table(
    tbl: &BqTableGetResponse,
) -> (Vec<InspectedColumn>, Option<String>) {
    let partition_field = tbl
        .time_partitioning
        .as_ref()
        .and_then(|tp| tp.field.clone())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            tbl.range_partitioning
                .as_ref()
                .and_then(|rp| rp.field.clone())
                .filter(|s| !s.is_empty())
        });

    let partition_kind = if let Some(ref tp) = tbl.time_partitioning {
        Some(tp.part_type.clone().unwrap_or_else(|| "DAY".to_string()))
    } else if tbl.range_partitioning.is_some() {
        Some("RANGE".to_string())
    } else {
        None
    };

    let mut cluster_map: HashMap<String, usize> = HashMap::new();
    if let Some(ref clustering) = tbl.clustering {
        for (idx, field) in clustering.fields.iter().enumerate() {
            cluster_map.insert(field.to_ascii_lowercase(), idx + 1);
        }
    }

    let mut pk_set: HashSet<String> = HashSet::new();
    let mut fk_set: HashSet<String> = HashSet::new();
    if let Some(ref constraints) = tbl.table_constraints {
        if let Some(ref pk) = constraints.primary_key {
            for col in &pk.columns {
                pk_set.insert(col.to_ascii_lowercase());
            }
        }
        for fk in &constraints.foreign_keys {
            for col_ref in &fk.column_references {
                if let Some(ref name) = col_ref.referencing_column {
                    fk_set.insert(name.to_ascii_lowercase());
                }
            }
        }
    }

    let fields = tbl.schema.as_ref().map(|s| s.fields.as_slice()).unwrap_or(&[]);
    let mut out = Vec::new();
    collect_inspected_recursive(
        fields,
        "",
        0,
        partition_field.as_deref(),
        partition_kind.as_deref(),
        &cluster_map,
        &pk_set,
        &fk_set,
        &mut out,
    );

    (out, partition_field)
}

#[allow(clippy::too_many_arguments)]
fn collect_inspected_recursive(
    fields: &[BqTableFieldSchema],
    prefix: &str,
    depth: usize,
    partition_field: Option<&str>,
    partition_kind: Option<&str>,
    cluster_map: &HashMap<String, usize>,
    pk_set: &HashSet<String>,
    fk_set: &HashSet<String>,
    out: &mut Vec<InspectedColumn>,
) {
    for field in fields {
        let path = if prefix.is_empty() {
            field.name.clone()
        } else {
            format!("{prefix}.{}", field.name)
        };
        let lower_path = path.to_ascii_lowercase();
        let is_partition = partition_field
            .is_some_and(|pf| pf.eq_ignore_ascii_case(&path));
        let cluster_order = cluster_map.get(&lower_path).copied();
        let policy_tags = field
            .policy_tags
            .as_ref()
            .map(|pt| pt.names.clone())
            .unwrap_or_default();
        let is_restricted = !policy_tags.is_empty();
        let mode = field
            .mode
            .clone()
            .unwrap_or_else(|| "NULLABLE".to_string());

        out.push(InspectedColumn {
            column_path: path.clone(),
            name: field.name.clone(),
            depth,
            data_type: field.field_type.clone(),
            formatted_type: format_field_type(field),
            mode,
            description: field.description.clone(),
            default_value_expression: field.default_value_expression.clone(),
            collation: field.collation.clone(),
            is_partition_column: is_partition,
            partition_kind: if is_partition {
                partition_kind.map(str::to_string)
            } else {
                None
            },
            cluster_order,
            is_restricted,
            policy_tags,
            is_primary_key: pk_set.contains(&lower_path),
            is_foreign_key: fk_set.contains(&lower_path),
        });

        if !field.fields.is_empty() {
            collect_inspected_recursive(
                &field.fields,
                &path,
                depth + 1,
                partition_field,
                partition_kind,
                cluster_map,
                pk_set,
                fk_set,
                out,
            );
        }
    }
}

fn escape_sql_string(raw: &str) -> String {
    let escaped = raw.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

fn format_column_type_for_ddl(field: &BqTableFieldSchema) -> String {
    let upper = field.field_type.to_ascii_uppercase();
    let inner = if upper == "RECORD" || upper == "STRUCT" {
        if field.fields.is_empty() {
            "STRUCT<>".to_string()
        } else {
            let children: Vec<String> = field
                .fields
                .iter()
                .map(|c| format!("`{}` {}", c.name, format_column_type_for_ddl(c)))
                .collect();
            format!("STRUCT<{}>", children.join(", "))
        }
    } else {
        match upper.as_str() {
            "STRING" | "BYTES" => match field.max_length.as_deref() {
                Some(len) if !len.is_empty() => format!("{upper}({len})"),
                _ => upper,
            },
            "NUMERIC" | "BIGNUMERIC" => {
                match (field.precision.as_deref(), field.scale.as_deref()) {
                    (Some(p), Some(s)) if !p.is_empty() && !s.is_empty() => {
                        format!("{upper}({p}, {s})")
                    }
                    (Some(p), _) if !p.is_empty() => format!("{upper}({p})"),
                    _ => upper,
                }
            }
            _ => upper,
        }
    };

    if field
        .mode
        .as_deref()
        .is_some_and(|m| m.eq_ignore_ascii_case("REPEATED"))
    {
        format!("ARRAY<{inner}>")
    } else {
        inner
    }
}

fn build_partition_by_clause(tbl: &BqTableGetResponse) -> Option<String> {
    if let Some(ref tp) = tbl.time_partitioning {
        let grain = tp.part_type.as_deref().unwrap_or("DAY").to_ascii_uppercase();
        if let Some(ref field) = tp.field {
            if !field.is_empty() {
                if grain == "DAY" {
                    return Some(format!("PARTITION BY DATE(`{field}`)"));
                }
                return Some(format!("PARTITION BY TIMESTAMP_TRUNC(`{field}`, {grain})"));
            }
        }
        return Some(format!(
            "PARTITION BY _PARTITION{grain}"
        ));
    }
    if let Some(ref rp) = tbl.range_partitioning {
        if let Some(ref field) = rp.field {
            if let Some(ref r) = rp.range {
                let start = r.start.as_deref().unwrap_or("0");
                let end = r.end.as_deref().unwrap_or("0");
                let interval = r.interval.as_deref().unwrap_or("1");
                return Some(format!(
                    "PARTITION BY RANGE_BUCKET(`{field}`, GENERATE_ARRAY({start}, {end}, {interval}))"
                ));
            }
            return Some(format!("PARTITION BY `{field}`"));
        }
    }
    None
}

fn build_table_options_list(tbl: &BqTableGetResponse) -> Vec<String> {
    let mut opts = Vec::new();
    if let Some(ref name) = tbl.friendly_name {
        if !name.is_empty() {
            opts.push(format!("friendly_name={}", escape_sql_string(name)));
        }
    }
    if let Some(ref desc) = tbl.description {
        if !desc.is_empty() {
            opts.push(format!("description={}", escape_sql_string(desc)));
        }
    }
    if tbl.require_partition_filter == Some(true) {
        opts.push("require_partition_filter=true".to_string());
    }
    if let Some(exp_ms) = tbl
        .time_partitioning
        .as_ref()
        .and_then(|tp| tp.expiration_ms.as_deref())
        .and_then(|s| s.parse::<f64>().ok())
    {
        let days = exp_ms / 86_400_000.0;
        opts.push(format!("partition_expiration_days={days:.2}"));
    }
    if !tbl.labels.is_empty() {
        let mut pairs: Vec<(&String, &String)> = tbl.labels.iter().collect();
        pairs.sort_by(|a, b| a.0.cmp(b.0));
        let formatted: Vec<String> = pairs
            .into_iter()
            .map(|(k, v)| format!("({}, {})", escape_sql_string(k), escape_sql_string(v)))
            .collect();
        opts.push(format!("labels=[{}]", formatted.join(", ")));
    }
    if let Some(ref ext) = tbl.external_data_configuration {
        if let Some(ref fmt) = ext.source_format {
            opts.push(format!("format={}", escape_sql_string(fmt)));
        }
        if !ext.source_uris.is_empty() {
            let uris: Vec<String> = ext.source_uris.iter().map(|u| escape_sql_string(u)).collect();
            opts.push(format!("uris=[{}]", uris.join(", ")));
        }
    }
    if let Some(ref mv) = tbl.materialized_view {
        if let Some(enable) = mv.enable_refresh {
            opts.push(format!("enable_refresh={enable}"));
        }
        if let Some(ms) = mv
            .refresh_interval_ms
            .as_deref()
            .and_then(|s| s.parse::<f64>().ok())
        {
            let mins = ms / 60_000.0;
            opts.push(format!("refresh_interval_minutes={mins:.1}"));
        }
    }
    opts
}

fn build_table_ddl(
    project_id: &str,
    dataset_id: &str,
    table_id: &str,
    tbl: &BqTableGetResponse,
) -> String {
    let fqn = format!("`{project_id}.{dataset_id}.{table_id}`");
    let rtype = normalize_resource_type(tbl.table_type.as_deref());
    let opts = build_table_options_list(tbl);

    if rtype == "VIEW" {
        let mut lines = vec![format!("CREATE OR REPLACE VIEW {fqn}")];
        if !opts.is_empty() {
            lines.push(format!("OPTIONS(\n  {}\n)", opts.join(",\n  ")));
        }
        let sql = tbl
            .view
            .as_ref()
            .map(|v| v.query.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("SELECT 1");
        lines.push(format!("AS\n{sql};"));
        return lines.join("\n");
    }

    if rtype == "MATERIALIZED_VIEW" {
        let mut lines = vec![format!("CREATE OR REPLACE MATERIALIZED VIEW {fqn}")];
        if let Some(part) = build_partition_by_clause(tbl) {
            lines.push(part);
        }
        if let Some(ref cl) = tbl.clustering {
            if !cl.fields.is_empty() {
                let cols: Vec<String> = cl.fields.iter().map(|f| format!("`{f}`")).collect();
                lines.push(format!("CLUSTER BY {}", cols.join(", ")));
            }
        }
        if !opts.is_empty() {
            lines.push(format!("OPTIONS(\n  {}\n)", opts.join(",\n  ")));
        }
        let sql = tbl
            .materialized_view
            .as_ref()
            .map(|v| v.query.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("SELECT 1");
        lines.push(format!("AS\n{sql};"));
        return lines.join("\n");
    }

    if rtype == "SNAPSHOT" {
        let mut lines = vec![format!("CREATE OR REPLACE SNAPSHOT TABLE {fqn}")];
        if let Some(base) = tbl
            .snapshot_definition
            .as_ref()
            .and_then(|s| s.base_table_reference.as_ref())
        {
            let bp = base.project_id.as_deref().unwrap_or(project_id);
            let bd = base.dataset_id.as_deref().unwrap_or(dataset_id);
            let bt = base.table_id.as_deref().unwrap_or("");
            lines.push(format!("CLONE `{bp}.{bd}.{bt}`"));
        }
        if !opts.is_empty() {
            lines.push(format!("OPTIONS(\n  {}\n)", opts.join(",\n  ")));
        }
        return format!("{};", lines.join("\n"));
    }

    let create_kw = if rtype == "EXTERNAL" {
        "CREATE OR REPLACE EXTERNAL TABLE"
    } else {
        "CREATE OR REPLACE TABLE"
    };
    let fields = tbl.schema.as_ref().map(|s| s.fields.as_slice()).unwrap_or(&[]);
    let mut lines = Vec::new();
    if fields.is_empty() {
        lines.push(format!("{create_kw} {fqn}"));
    } else {
        let mut col_lines = Vec::new();
        for f in fields {
            let mut seg = format!("  `{}` {}", f.name, format_column_type_for_ddl(f));
            if f.mode
                .as_deref()
                .is_some_and(|m| m.eq_ignore_ascii_case("REQUIRED"))
            {
                seg.push_str(" NOT NULL");
            }
            if let Some(ref def) = f.default_value_expression {
                if !def.is_empty() {
                    seg.push_str(&format!(" DEFAULT {def}"));
                }
            }
            let mut col_opts = Vec::new();
            if let Some(ref desc) = f.description {
                if !desc.is_empty() {
                    col_opts.push(format!("description={}", escape_sql_string(desc)));
                }
            }
            if !col_opts.is_empty() {
                seg.push_str(&format!(" OPTIONS({})", col_opts.join(", ")));
            }
            col_lines.push(seg);
        }
        lines.push(format!("{create_kw} {fqn}\n(\n{}\n)", col_lines.join(",\n")));
    }

    if let Some(part) = build_partition_by_clause(tbl) {
        lines.push(part);
    }
    if let Some(ref cl) = tbl.clustering {
        if !cl.fields.is_empty() {
            let cols: Vec<String> = cl.fields.iter().map(|f| format!("`{f}`")).collect();
            lines.push(format!("CLUSTER BY {}", cols.join(", ")));
        }
    }
    if !opts.is_empty() {
        lines.push(format!("OPTIONS(\n  {}\n)", opts.join(",\n  ")));
    }
    format!("{};", lines.join("\n"))
}

fn build_routine_ddl(
    project_id: &str,
    dataset_id: &str,
    routine_id: &str,
    routine: &BqRoutineGetResponse,
) -> String {
    let fqn = format!("`{project_id}.{dataset_id}.{routine_id}`");
    let kind = if routine
        .routine_type
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("PROCEDURE"))
    {
        "PROCEDURE"
    } else if routine
        .routine_type
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("TABLE_VALUED_FUNCTION"))
    {
        "TABLE FUNCTION"
    } else {
        "FUNCTION"
    };

    let args: Vec<String> = routine
        .arguments
        .iter()
        .map(|a| {
            let mode = a
                .mode
                .as_deref()
                .filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case("IN"))
                .map(|m| format!("{m} "))
                .unwrap_or_default();
            let name = a.name.as_deref().unwrap_or("arg");
            let dtype = a
                .data_type
                .as_ref()
                .and_then(|d| d.type_kind.as_deref())
                .unwrap_or("ANY TYPE");
            format!("{mode}`{name}` {dtype}")
        })
        .collect();

    let mut header = format!("CREATE OR REPLACE {kind} {fqn}({})", args.join(", "));
    if let Some(ret) = routine
        .return_type
        .as_ref()
        .and_then(|r| r.type_kind.as_deref())
    {
        header.push_str(&format!("\nRETURNS {ret}"));
    }
    if let Some(lang) = routine.language.as_deref() {
        if !lang.eq_ignore_ascii_case("SQL") {
            header.push_str(&format!("\nLANGUAGE {}", lang.to_ascii_lowercase()));
        }
    }
    if let Some(ref desc) = routine.description {
        if !desc.is_empty() {
            header.push_str(&format!("\nOPTIONS(description={})", escape_sql_string(desc)));
        }
    }
    if let Some(ref body) = routine.definition_body {
        let trimmed = body.trim();
        if kind == "FUNCTION" && !trimmed.starts_with('(') {
            format!("{header}\nAS (\n  {trimmed}\n);")
        } else {
            format!("{header}\nAS\n{trimmed};")
        }
    } else {
        format!("{header};")
    }
}

fn strip_enclosing_backticks(segment: &str) -> &str {
    let trimmed = segment.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('`') && trimmed.ends_with('`') {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    }
}

fn split_dot_outside_backticks(raw: &str) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut in_backticks = false;
    let mut start = 0_usize;

    for (idx, ch) in raw.char_indices() {
        match ch {
            '`' => in_backticks = !in_backticks,
            '.' if !in_backticks => {
                chunks.push(strip_enclosing_backticks(&raw[start..idx]).to_string());
                start = idx + 1;
            }
            _ => {}
        }
    }
    chunks.push(strip_enclosing_backticks(&raw[start..]).to_string());
    chunks
}

fn expand_colon_or_dotted_chunk(chunk: &str) -> Vec<String> {
    if let Some(colon_idx) = chunk.find(':') {
        let prefix = chunk[..colon_idx].trim();
        let after_colon = chunk[colon_idx + 1..].trim();
        let after_parts: Vec<&str> = after_colon.split('.').map(str::trim).collect();
        if after_parts.len() == 3 && !prefix.is_empty() {
            // e.g. google.com:my-proj.dataset.table -> ["google.com:my-proj", "dataset", "table"]
            return vec![
                format!("{prefix}:{}", after_parts[0]),
                after_parts[1].to_string(),
                after_parts[2].to_string(),
            ];
        }
        if after_parts.len() == 2 && !prefix.is_empty() {
            // e.g. my-proj:dataset.table -> ["my-proj", "dataset", "table"]
            return vec![
                prefix.to_string(),
                after_parts[0].to_string(),
                after_parts[1].to_string(),
            ];
        }
    }
    chunk.split('.').map(|p| p.trim().to_string()).collect()
}

fn is_valid_ref_part(part: &str) -> bool {
    !part.is_empty()
        && !part
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '(' | ')' | '`' | ',' | ';'))
}

fn parse_table_ref_parts(raw: &str) -> Option<(Option<String>, String, String)> {
    let top_chunks = split_dot_outside_backticks(raw);
    if top_chunks.len() == 3 {
        let p = top_chunks[0].trim();
        let d = top_chunks[1].trim();
        let t = top_chunks[2].trim();
        if is_valid_ref_part(p) && is_valid_ref_part(d) && is_valid_ref_part(t) {
            return Some((Some(p.to_string()), d.to_string(), t.to_string()));
        }
        return None;
    }

    let mut parts = Vec::new();
    for chunk in top_chunks {
        parts.extend(expand_colon_or_dotted_chunk(&chunk));
    }

    if parts.iter().any(|p| !is_valid_ref_part(p)) {
        return None;
    }

    match parts.len() {
        3 => Some((Some(parts[0].clone()), parts[1].clone(), parts[2].clone())),
        2 => Some((None, parts[0].clone(), parts[1].clone())),
        _ => None,
    }
}

pub fn extract_sql_table_references(
    sql: &str,
    default_project_id: &str,
) -> Vec<UnderlyingTableRef> {
    let comment_re =
        Regex::new(r"(?m)(?:--.*|#.*)$|/\*[\s\S]*?\*/").expect("valid comment regex");
    let cleaned = comment_re.replace_all(sql, " ");
    let table_re = Regex::new(
        r"(?i)\b(?:FROM|JOIN|CLONE|INTO|UPDATE|TABLE)\s+((?:`[^`\r\n]+`|[a-zA-Z0-9_*$-]+)(?:\s*\.\s*(?:`[^`\r\n]+`|[a-zA-Z0-9_*$-]+))*)",
    )
    .expect("valid table ref regex");

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for cap in table_re.captures_iter(&cleaned) {
        let Some(raw_ref) = cap.get(1).map(|m| m.as_str()) else {
            continue;
        };
        let Some((project_opt, dataset_id, resource_name)) = parse_table_ref_parts(raw_ref) else {
            continue;
        };
        let reference = match project_opt {
            Some(project_id) => UnderlyingTableRef {
                project_id,
                dataset_id,
                resource_name,
            },
            None if !default_project_id.trim().is_empty() => UnderlyingTableRef {
                project_id: default_project_id.trim().to_string(),
                dataset_id,
                resource_name,
            },
            None => continue,
        };

        if seen.insert(reference.clone()) {
            out.push(reference);
        }
    }
    out
}

async fn build_table_inspector_detail(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    table_id: &str,
    tbl: BqTableGetResponse,
) -> Result<(ObjectInspectorDetail, FetchedSchemaMetadata), AppError> {
    let resource_type = normalize_resource_type(tbl.table_type.as_deref());
    let partitioning_info = format_partitioning_info(
        tbl.time_partitioning.as_ref(),
        tbl.range_partitioning.as_ref(),
    );
    let clustering_fields = tbl
        .clustering
        .as_ref()
        .map(|c| c.fields.clone())
        .unwrap_or_default();
    let num_rows = parse_i64_opt(&tbl.num_rows);
    let num_bytes = parse_i64_opt(&tbl.num_bytes);
    let (columns, partition_field) = build_inspected_columns_from_table(&tbl);
    let ddl = build_table_ddl(project_id, dataset_id, table_id, &tbl);

    let view_query = tbl
        .view
        .as_ref()
        .map(|v| v.query.clone())
        .or_else(|| tbl.materialized_view.as_ref().map(|mv| mv.query.clone()));
    let view_use_legacy_sql = tbl.view.as_ref().and_then(|v| v.use_legacy_sql);

    let snapshot_base_table = tbl
        .snapshot_definition
        .as_ref()
        .and_then(|s| s.base_table_reference.as_ref())
        .and_then(|r| {
            let p = r.project_id.clone()?;
            let d = r.dataset_id.clone()?;
            let t = r.table_id.clone()?;
            Some(UnderlyingTableRef {
                project_id: p,
                dataset_id: d,
                resource_name: t,
            })
        });

    let mut underlying_tables = Vec::new();
    let mut underlying_tables_source = None;

    if let Some(ref base) = snapshot_base_table {
        underlying_tables.push(base.clone());
        underlying_tables_source = Some("snapshot".to_string());
    } else if let Some(ref q) = view_query {
        let mut from_dry_run = Vec::new();
        if !profile.billing_project_id.trim().is_empty() && !view_use_legacy_sql.unwrap_or(false)
        {
            if let Ok(dry) =
                jobs::dry_run(client, profile, q, tbl.location.as_deref(), None, &[], 6.25).await
            {
                for fqn in dry.referenced_tables {
                    let parts: Vec<&str> = fqn.split('.').collect();
                    if parts.len() == 3 {
                        let cand = UnderlyingTableRef {
                            project_id: parts[0].to_string(),
                            dataset_id: parts[1].to_string(),
                            resource_name: parts[2].to_string(),
                        };
                        if !(cand.project_id == project_id
                            && cand.dataset_id == dataset_id
                            && cand.resource_name == table_id)
                            && !from_dry_run.contains(&cand)
                        {
                            from_dry_run.push(cand);
                        }
                    }
                }
            }
        }
        if !from_dry_run.is_empty() {
            underlying_tables = from_dry_run;
            underlying_tables_source = Some("dry_run".to_string());
        } else {
            let parsed = extract_sql_table_references(q, project_id);
            if !parsed.is_empty() {
                underlying_tables = parsed
                    .into_iter()
                    .filter(|cand| {
                        !(cand.project_id == project_id
                            && cand.dataset_id == dataset_id
                            && cand.resource_name == table_id)
                    })
                    .collect();
                if !underlying_tables.is_empty() {
                    underlying_tables_source = Some("sql_parser".to_string());
                }
            }
        }
    }

    let mut labels: Vec<(String, String)> = tbl
        .labels
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    labels.sort_by(|a, b| a.0.cmp(&b.0));

    let cached_columns: Vec<CachedColumnInfo> = tbl
        .schema
        .as_ref()
        .map(|s| flatten_schema_fields(&s.fields))
        .unwrap_or_default();

    let fetched_cache = FetchedSchemaMetadata {
        resource_type: resource_type.clone(),
        routine_type: None,
        description: tbl.description.clone(),
        num_rows,
        num_bytes,
        partitioning_info: partitioning_info.clone(),
        clustering_fields: clustering_fields.clone(),
        columns: cached_columns,
    };

    let detail = ObjectInspectorDetail {
        project_id: project_id.to_string(),
        dataset_id: dataset_id.to_string(),
        resource_name: table_id.to_string(),
        resource_type,
        routine_type: None,
        friendly_name: tbl.friendly_name,
        description: tbl.description,
        location: tbl.location,
        creation_time_ms: parse_i64_opt(&tbl.creation_time),
        last_modified_time_ms: parse_i64_opt(&tbl.last_modified_time),
        expiration_time_ms: parse_i64_opt(&tbl.expiration_time),
        num_rows,
        num_bytes,
        storage: StorageBreakdown {
            active_logical_bytes: parse_i64_opt(&tbl.num_active_logical_bytes),
            long_term_logical_bytes: parse_i64_opt(&tbl.num_long_term_logical_bytes),
            active_physical_bytes: parse_i64_opt(&tbl.num_active_physical_bytes),
            long_term_physical_bytes: parse_i64_opt(&tbl.num_long_term_physical_bytes),
        },
        partitioning_info,
        partition_field,
        require_partition_filter: tbl.require_partition_filter.unwrap_or(false),
        clustering_fields,
        labels,
        columns,
        ddl,
        view_query,
        view_use_legacy_sql,
        materialized_view_enable_refresh: tbl
            .materialized_view
            .as_ref()
            .and_then(|mv| mv.enable_refresh),
        materialized_view_refresh_interval_ms: tbl
            .materialized_view
            .as_ref()
            .and_then(|mv| parse_i64_opt(&mv.refresh_interval_ms)),
        materialized_view_last_refresh_time_ms: tbl
            .materialized_view
            .as_ref()
            .and_then(|mv| parse_i64_opt(&mv.last_refresh_time)),
        external_source_format: tbl
            .external_data_configuration
            .as_ref()
            .and_then(|ext| ext.source_format.clone()),
        external_source_uris: tbl
            .external_data_configuration
            .map(|ext| ext.source_uris)
            .unwrap_or_default(),
        snapshot_base_table,
        snapshot_time: tbl
            .snapshot_definition
            .and_then(|s| s.snapshot_time),
        routine_language: None,
        routine_return_type: None,
        routine_determinism: None,
        underlying_tables,
        underlying_tables_source,
    };

    Ok((detail, fetched_cache))
}

fn build_routine_inspector_detail(
    project_id: &str,
    dataset_id: &str,
    routine_id: &str,
    routine: BqRoutineGetResponse,
) -> (ObjectInspectorDetail, FetchedSchemaMetadata) {
    let ddl = build_routine_ddl(project_id, dataset_id, routine_id, &routine);
    let mut cached_columns = Vec::new();
    let mut columns = Vec::new();

    for (idx, arg) in routine.arguments.iter().enumerate() {
        let name = arg
            .name
            .clone()
            .unwrap_or_else(|| format!("arg_{}", idx + 1));
        let kind = arg
            .argument_kind
            .clone()
            .unwrap_or_else(|| "FIXED_TYPE".to_string());
        let mode = arg.mode.clone().unwrap_or(kind);
        let dtype = arg
            .data_type
            .as_ref()
            .and_then(|d| d.type_kind.clone())
            .unwrap_or_else(|| "ANY".to_string());

        cached_columns.push(CachedColumnInfo {
            column_path: name.clone(),
            ordinal_pos: idx as i64,
            data_type: dtype.clone(),
            mode: mode.clone(),
            description: None,
        });
        columns.push(InspectedColumn {
            column_path: name.clone(),
            name,
            depth: 0,
            data_type: dtype.clone(),
            formatted_type: dtype,
            mode,
            description: None,
            default_value_expression: None,
            collation: None,
            is_partition_column: false,
            partition_kind: None,
            cluster_order: None,
            is_restricted: false,
            policy_tags: vec![],
            is_primary_key: false,
            is_foreign_key: false,
        });
    }

    let ret_type = routine
        .return_type
        .as_ref()
        .and_then(|r| r.type_kind.clone());
    if let Some(ref ret) = ret_type {
        cached_columns.push(CachedColumnInfo {
            column_path: "RETURNS".to_string(),
            ordinal_pos: cached_columns.len() as i64,
            data_type: ret.clone(),
            mode: "RETURN".to_string(),
            description: None,
        });
        columns.push(InspectedColumn {
            column_path: "RETURNS".to_string(),
            name: "RETURNS".to_string(),
            depth: 0,
            data_type: ret.clone(),
            formatted_type: ret.clone(),
            mode: "RETURN".to_string(),
            description: None,
            default_value_expression: None,
            collation: None,
            is_partition_column: false,
            partition_kind: None,
            cluster_order: None,
            is_restricted: false,
            policy_tags: vec![],
            is_primary_key: false,
            is_foreign_key: false,
        });
    }

    let underlying_tables = routine
        .definition_body
        .as_deref()
        .map(|sql| extract_sql_table_references(sql, project_id))
        .unwrap_or_default();
    let underlying_tables_source = if underlying_tables.is_empty() {
        None
    } else {
        Some("sql_parser".to_string())
    };

    let fetched_cache = FetchedSchemaMetadata {
        resource_type: "ROUTINE".to_string(),
        routine_type: routine.routine_type.clone(),
        description: routine
            .description
            .clone()
            .or_else(|| routine.language.as_ref().map(|l| format!("Routine ({l})"))),
        num_rows: None,
        num_bytes: None,
        partitioning_info: None,
        clustering_fields: vec![],
        columns: cached_columns,
    };

    let detail = ObjectInspectorDetail {
        project_id: project_id.to_string(),
        dataset_id: dataset_id.to_string(),
        resource_name: routine_id.to_string(),
        resource_type: "ROUTINE".to_string(),
        routine_type: routine.routine_type,
        friendly_name: None,
        description: routine.description,
        location: None,
        creation_time_ms: parse_i64_opt(&routine.creation_time),
        last_modified_time_ms: parse_i64_opt(&routine.last_modified_time),
        expiration_time_ms: None,
        num_rows: None,
        num_bytes: None,
        storage: StorageBreakdown {
            active_logical_bytes: None,
            long_term_logical_bytes: None,
            active_physical_bytes: None,
            long_term_physical_bytes: None,
        },
        partitioning_info: None,
        partition_field: None,
        require_partition_filter: false,
        clustering_fields: vec![],
        labels: vec![],
        columns,
        ddl,
        view_query: routine.definition_body,
        view_use_legacy_sql: None,
        materialized_view_enable_refresh: None,
        materialized_view_refresh_interval_ms: None,
        materialized_view_last_refresh_time_ms: None,
        external_source_format: None,
        external_source_uris: vec![],
        snapshot_base_table: None,
        snapshot_time: None,
        routine_language: routine.language,
        routine_return_type: ret_type,
        routine_determinism: routine.determinism_level,
        underlying_tables,
        underlying_tables_source,
    };

    (detail, fetched_cache)
}

pub async fn get_table_schema(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    table_id: &str,
) -> Result<FetchedSchemaMetadata, AppError> {
    let path = format!(
        "/projects/{}/datasets/{}/tables/{}",
        encode(project_id),
        encode(dataset_id),
        encode(table_id)
    );
    let (status, body) = client.get_json(profile, &path, &[]).await?;
    if !status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: None,
        });
    }

    let tbl: BqTableGetResponse = serde_json::from_str(&body)?;
    let fields = tbl.schema.as_ref().map(|s| s.fields.as_slice()).unwrap_or(&[]);
    let columns = flatten_schema_fields(fields);
    let partitioning_info = format_partitioning_info(
        tbl.time_partitioning.as_ref(),
        tbl.range_partitioning.as_ref(),
    );

    Ok(FetchedSchemaMetadata {
        resource_type: normalize_resource_type(tbl.table_type.as_deref()),
        routine_type: None,
        description: tbl.description,
        num_rows: tbl.num_rows.and_then(|s| s.parse::<i64>().ok()),
        num_bytes: tbl.num_bytes.and_then(|s| s.parse::<i64>().ok()),
        partitioning_info,
        clustering_fields: tbl.clustering.map(|c| c.fields).unwrap_or_default(),
        columns,
    })
}

pub async fn get_routine_schema(
    client: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
    routine_id: &str,
) -> Result<FetchedSchemaMetadata, AppError> {
    let path = format!(
        "/projects/{}/datasets/{}/routines/{}",
        encode(project_id),
        encode(dataset_id),
        encode(routine_id)
    );
    let (status, body) = client.get_json(profile, &path, &[]).await?;
    if !status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&body);
        return Err(AppError::BigQuery {
            status: status.as_u16(),
            message: msg,
            details: None,
        });
    }

    let routine: BqRoutineGetResponse = serde_json::from_str(&body)?;
    let mut columns = Vec::new();
    for (idx, arg) in routine.arguments.iter().enumerate() {
        let name = arg
            .name
            .clone()
            .unwrap_or_else(|| format!("arg_{}", idx + 1));
        let kind = arg
            .argument_kind
            .clone()
            .unwrap_or_else(|| "FIXED_TYPE".to_string());
        let dtype = arg
            .data_type
            .as_ref()
            .and_then(|d| d.type_kind.clone())
            .unwrap_or_else(|| "ANY".to_string());
        columns.push(CachedColumnInfo {
            column_path: name,
            ordinal_pos: idx as i64,
            data_type: dtype,
            mode: kind,
            description: None,
        });
    }

    if let Some(ret) = routine.return_type.and_then(|r| r.type_kind) {
        columns.push(CachedColumnInfo {
            column_path: "RETURNS".to_string(),
            ordinal_pos: columns.len() as i64,
            data_type: ret,
            mode: "RETURN".to_string(),
            description: None,
        });
    }

    let desc = routine.description.or_else(|| {
        routine
            .language
            .map(|l| format!("Routine ({l})"))
            .or(routine.definition_body)
    });

    Ok(FetchedSchemaMetadata {
        resource_type: "ROUTINE".to_string(),
        routine_type: routine.routine_type,
        description: desc,
        num_rows: None,
        num_bytes: None,
        partitioning_info: None,
        clustering_fields: vec![],
        columns,
    })
}

pub async fn preview_table_data(
    client: &BigQueryClient,
    results: &ResultStore,
    profile: &ConnectionProfile,
    tab_id: &str,
    project_id: &str,
    dataset_id: &str,
    table_id: &str,
) -> Result<QueryExecutionResult, AppError> {
    let timer = Instant::now();
    let table_path = format!(
        "/projects/{}/datasets/{}/tables/{}",
        encode(project_id),
        encode(dataset_id),
        encode(table_id)
    );
    let (meta_status, meta_body) = client.get_json(profile, &table_path, &[]).await?;
    if !meta_status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&meta_body);
        return Err(AppError::BigQuery {
            status: meta_status.as_u16(),
            message: msg,
            details: None,
        });
    }
    let tbl: BqTableGetResponse = serde_json::from_str(&meta_body)?;
    let raw_fields = tbl.schema.as_ref().map(|s| s.fields.as_slice()).unwrap_or(&[]);
    let schema: Vec<ColumnSchema> = raw_fields.iter().map(ColumnSchema::from).collect();

    let data_path = format!("{table_path}/data");
    let (data_status, data_body) = client
        .get_json(profile, &data_path, &[("maxResults", "100")])
        .await?;
    if !data_status.is_success() {
        let (msg, _) = parse_rest_error_diagnostics(&data_body);
        return Err(AppError::BigQuery {
            status: data_status.as_u16(),
            message: msg,
            details: None,
        });
    }

    let data: BqTableDataListResponse = serde_json::from_str(&data_body)?;
    let rows = decode_rows(raw_fields, &data.rows);
    let loaded_rows = rows.len();
    let total_rows = data
        .total_rows
        .as_deref()
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(loaded_rows as u64);
    let truncated = total_rows > loaded_rows as u64;

    let buffered = results
        .store_for_tab(
            tab_id,
            schema.clone(),
            rows.clone(),
            total_rows,
            truncated,
            None,
        )
        .await;

    Ok(QueryExecutionResult {
        result_id: buffered.result_id.clone(),
        job_id: format!("preview_{project_id}.{dataset_id}.{table_id}"),
        billing_project_id: project_id.to_string(),
        location: None,
        session_id: None,
        elapsed_ms: timer.elapsed().as_millis() as i64,
        total_bytes_processed: Some(0),
        total_bytes_billed: Some(0),
        cache_hit: false,
        estimated_cost_usd: Some(0.0),
        statement_type: Some("TABLEDATA_PREVIEW".to_string()),
        console_url: format!(
            "https://console.cloud.google.com/bigquery?project={}&p={}&d={}&t={}&page=table",
            encode(project_id),
            encode(project_id),
            encode(dataset_id),
            encode(table_id)
        ),
        schema,
        rows,
        total_rows,
        loaded_rows,
        truncated,
        applied_row_limit: None,
        query_sql: None,
        child_results: Vec::new(),
    })
}

pub fn flatten_schema_fields(fields: &[BqTableFieldSchema]) -> Vec<CachedColumnInfo> {
    let mut out = Vec::new();
    flatten_recursive(fields, "", &mut out);
    out
}

fn flatten_recursive(
    fields: &[BqTableFieldSchema],
    prefix: &str,
    out: &mut Vec<CachedColumnInfo>,
) {
    for field in fields {
        let path = if prefix.is_empty() {
            field.name.clone()
        } else {
            format!("{prefix}.{}", field.name)
        };
        let pos = out.len() as i64;
        out.push(CachedColumnInfo {
            column_path: path.clone(),
            ordinal_pos: pos,
            data_type: field.field_type.clone(),
            mode: field.mode.clone().unwrap_or_else(|| "NULLABLE".to_string()),
            description: field.description.clone(),
        });
        if !field.fields.is_empty() {
            flatten_recursive(&field.fields, &path, out);
        }
    }
}

fn normalize_resource_type(raw: Option<&str>) -> String {
    match raw.unwrap_or("TABLE").to_ascii_uppercase().as_str() {
        "VIEW" => "VIEW".to_string(),
        "MATERIALIZED_VIEW" => "MATERIALIZED_VIEW".to_string(),
        "EXTERNAL" => "EXTERNAL".to_string(),
        "SNAPSHOT" => "SNAPSHOT".to_string(),
        _ => "TABLE".to_string(),
    }
}

fn format_partitioning_info(
    time_part: Option<&BqTimePartitioning>,
    range_part: Option<&BqRangePartitioning>,
) -> Option<String> {
    if let Some(tp) = time_part {
        let kind = tp.part_type.as_deref().unwrap_or("DAY");
        return match tp.field.as_deref() {
            Some(f) if !f.is_empty() => Some(format!("{kind}({f})")),
            _ => Some(format!("{kind}(_PARTITIONTIME)")),
        };
    }
    if let Some(rp) = range_part {
        if let Some(ref f) = rp.field {
            return Some(format!("RANGE({f})"));
        }
    }
    None
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DataplexSearchResponse {
    #[serde(default)]
    results: Vec<DataplexSearchResult>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DataplexSearchResult {
    dataplex_entry: Option<DataplexEntry>,
    linked_resource: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DataplexEntry {
    #[allow(dead_code)]
    name: Option<String>,
    entry_type: Option<String>,
    fully_qualified_name: Option<String>,
    entry_source: Option<DataplexEntrySource>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DataplexEntrySource {
    resource: Option<String>,
    #[allow(dead_code)]
    system: Option<String>,
    #[allow(dead_code)]
    display_name: Option<String>,
    description: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
struct GoogleApiErrorEnvelope {
    error: Option<GoogleApiErrorDetail>,
}

#[derive(Debug, Default, Deserialize)]
struct GoogleApiErrorDetail {
    message: Option<String>,
    status: Option<String>,
}

pub fn build_dataplex_bq_search_query(raw: &str) -> String {
    let mut formatted = Vec::new();
    for token in raw.split_whitespace() {
        let clean: String = token.chars().filter(|&c| c != '"').collect();
        if clean.is_empty() {
            continue;
        }
        if clean.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            formatted.push(clean);
        } else {
            formatted.push(format!("\"{clean}\""));
        }
    }
    if formatted.is_empty() {
        String::new()
    } else {
        format!("system=bigquery {}", formatted.join(" "))
    }
}

fn parse_bigquery_resource_path(raw: &str) -> Option<(String, String, String, String)> {
    let trimmed = raw
        .trim()
        .trim_start_matches("//bigquery.googleapis.com/")
        .trim_start_matches('/');
    let parts: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
    match parts.as_slice() {
        ["projects", p, "datasets", d] => {
            Some(((*p).to_string(), (*d).to_string(), String::new(), "DATASET".to_string()))
        }
        ["projects", p, "datasets", d, "tables", t] => {
            Some(((*p).to_string(), (*d).to_string(), (*t).to_string(), "TABLE".to_string()))
        }
        ["projects", p, "datasets", d, "routines", r] => {
            Some(((*p).to_string(), (*d).to_string(), (*r).to_string(), "ROUTINE".to_string()))
        }
        ["projects", p, "datasets", d, "models", m] => {
            Some(((*p).to_string(), (*d).to_string(), (*m).to_string(), "MODEL".to_string()))
        }
        _ => None,
    }
}

fn split_bq_fqn_segments(input: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut in_backticks = false;
    for ch in input.chars() {
        match ch {
            '`' => {
                in_backticks = !in_backticks;
            }
            '.' if !in_backticks => {
                let trimmed = current.trim();
                if !trimmed.is_empty() {
                    segments.push(trimmed.to_string());
                }
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() {
        segments.push(trimmed.to_string());
    }
    segments
}

fn parse_dataplex_fqn(raw: &str) -> Option<(String, String, String, String)> {
    let rest = raw.trim().strip_prefix("bigquery:")?;
    if rest.starts_with("connection:") {
        return None;
    }
    let (default_type, body) = if let Some(after) = rest.strip_prefix("routine:") {
        ("ROUTINE", after)
    } else if let Some(after) = rest.strip_prefix("sharded:") {
        ("TABLE", after)
    } else {
        ("TABLE", rest)
    };
    let segments = split_bq_fqn_segments(body);
    match segments.as_slice() {
        [p, d] => Some((p.clone(), d.clone(), String::new(), "DATASET".to_string())),
        [p, d, r] => Some((p.clone(), d.clone(), r.clone(), default_type.to_string())),
        _ => None,
    }
}

fn refine_dataplex_resource_type(entry_type: Option<&str>, fallback: String) -> String {
    let Some(raw) = entry_type else {
        return fallback;
    };
    let lower = raw.to_ascii_lowercase();
    if lower.contains("materialized-view") || lower.contains("materialized_view") {
        "MATERIALIZED_VIEW".to_string()
    } else if lower.contains("bigquery-view") || lower.ends_with("-view") {
        "VIEW".to_string()
    } else if lower.contains("bigquery-dataset") || lower.ends_with("-dataset") {
        "DATASET".to_string()
    } else if lower.contains("bigquery-routine") || lower.ends_with("-routine") {
        "ROUTINE".to_string()
    } else if lower.contains("bigquery-model") || lower.ends_with("-model") {
        "MODEL".to_string()
    } else if lower.contains("bigquery-table") || lower.ends_with("-table") {
        "TABLE".to_string()
    } else {
        fallback
    }
}

pub fn parse_dataplex_search_response(body: &str) -> Result<Vec<SearchHit>, AppError> {
    let parsed: DataplexSearchResponse = serde_json::from_str(body)?;
    let mut hits = Vec::with_capacity(parsed.results.len());

    for (idx, item) in parsed.results.into_iter().enumerate() {
        let Some(entry) = item.dataplex_entry else {
            continue;
        };
        let source = entry.entry_source.as_ref();
        let coords = source
            .and_then(|s| s.resource.as_deref())
            .and_then(parse_bigquery_resource_path)
            .or_else(|| {
                item.linked_resource
                    .as_deref()
                    .and_then(parse_bigquery_resource_path)
            })
            .or_else(|| {
                entry
                    .fully_qualified_name
                    .as_deref()
                    .and_then(parse_dataplex_fqn)
            });

        let Some((project_id, dataset_id, resource_name, inferred_type)) = coords else {
            continue;
        };

        let resource_type =
            refine_dataplex_resource_type(entry.entry_type.as_deref(), inferred_type);
        let fqn = if resource_type == "DATASET" || resource_name.is_empty() {
            format!("{project_id}.{dataset_id}")
        } else {
            format!("{project_id}.{dataset_id}.{resource_name}")
        };
        let description = source
            .and_then(|s| s.description.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        hits.push(SearchHit {
            fqn,
            project_id,
            dataset_id,
            resource_name,
            resource_type,
            description,
            is_favourite: false,
            score: (500_i64 - idx as i64).max(1),
        });
    }

    Ok(hits)
}

pub fn classify_dataplex_error(
    status: StatusCode,
    body: &str,
    billing_project_id: &str,
) -> String {
    let envelope = serde_json::from_str::<GoogleApiErrorEnvelope>(body).ok();
    let api_message = envelope
        .as_ref()
        .and_then(|e| e.error.as_ref())
        .and_then(|d| d.message.as_deref())
        .unwrap_or("")
        .trim();
    let api_status = envelope
        .as_ref()
        .and_then(|e| e.error.as_ref())
        .and_then(|d| d.status.as_deref())
        .unwrap_or("")
        .trim();

    let lower_msg = api_message.to_ascii_lowercase();
    let lower_body = body.to_ascii_lowercase();

    if status == StatusCode::UNAUTHORIZED {
        return "Session expired while querying Dataplex Catalog; please re-authenticate. Showing cached results.".to_string();
    }

    if status == StatusCode::FORBIDDEN {
        if api_status.eq_ignore_ascii_case("SERVICE_DISABLED")
            || lower_msg.contains("has not been used in project")
            || lower_msg.contains("is disabled")
            || lower_body.contains("service_disabled")
        {
            return format!(
                "Dataplex API (dataplex.googleapis.com) is not enabled on {billing_project_id}. Enable it in Google Cloud Console to search uncached projects. Showing cached results."
            );
        }
        if lower_msg.contains("insufficient authentication scopes")
            || lower_body.contains("access_token_scope_insufficient")
        {
            return "Current credentials lack the cloud-platform scope required by Dataplex Catalog search. Sign in with Google ADC to search uncached projects. Showing cached results.".to_string();
        }
        return format!(
            "Dataplex Catalog search permission (dataplex.projects.search) was denied on {billing_project_id}. Showing cached results."
        );
    }

    if !api_message.is_empty() {
        let short: String = api_message.chars().take(180).collect();
        return format!("Dataplex Catalog search unavailable ({status}: {short}). Showing cached results.");
    }

    format!("Dataplex Catalog search unavailable ({status}). Showing cached results.")
}

async fn run_dataplex_search_request(
    bq: &BigQueryClient,
    profile: &ConnectionProfile,
    url: &str,
    billing_project: &str,
    dp_query: &str,
    page_size: &str,
    scope: Option<&str>,
) -> Result<(StatusCode, String), AppError> {
    let mut params: Vec<(&str, &str)> = vec![
        ("query", dp_query),
        ("pageSize", page_size),
        ("orderBy", "relevance"),
    ];
    if let Some(s) = scope {
        params.push(("scope", s));
    }
    let headers = [("x-goog-user-project", billing_project)];
    bq.request_absolute_url(profile, Method::POST, url, &params, &headers, None::<&()>, true)
        .await
}

pub async fn search_all_projects_dataplex(
    bq: Arc<BigQueryClient>,
    profile: &ConnectionProfile,
    query: &str,
    limit: usize,
    fallback_project_ids: &[String],
) -> Result<Vec<SearchHit>, String> {
    let dp_query = build_dataplex_bq_search_query(query);
    if dp_query.is_empty() {
        return Ok(Vec::new());
    }

    let billing_project = profile.billing_project_id.trim();
    if billing_project.is_empty() {
        return Err(
            "Set a Billing Project ID in Connection Settings to search across all projects. Showing cached results."
                .to_string(),
        );
    }

    let url = format!(
        "{DATAPLEX_API_BASE}/projects/{}/locations/global:searchEntries",
        encode(billing_project)
    );
    let page_size = limit.clamp(1, 200).to_string();

    let (status, body) = run_dataplex_search_request(
        &bq,
        profile,
        &url,
        billing_project,
        &dp_query,
        &page_size,
        None,
    )
    .await
    .map_err(|e| format!("Dataplex Catalog search failed ({e}). Showing cached results."))?;

    if status.is_success() {
        return parse_dataplex_search_response(&body)
            .map_err(|e| format!("Failed parsing Dataplex search response ({e}). Showing cached results."));
    }

    if status == StatusCode::BAD_REQUEST {
        let mut scoped_projects = Vec::new();
        let mut seen_projects = HashSet::new();
        if seen_projects.insert(billing_project.to_string()) {
            scoped_projects.push(billing_project.to_string());
        }
        for raw in fallback_project_ids {
            let pid = raw.trim();
            if !pid.is_empty() && seen_projects.insert(pid.to_string()) {
                scoped_projects.push(pid.to_string());
                if scoped_projects.len() >= 8 {
                    break;
                }
            }
        }

        let sem = Arc::new(Semaphore::new(4));
        let mut handles = Vec::with_capacity(scoped_projects.len());
        for pid in scoped_projects {
            let sem_c = Arc::clone(&sem);
            let bq_c = Arc::clone(&bq);
            let prof_c = profile.clone();
            let url_c = url.clone();
            let bp_c = billing_project.to_string();
            let q_c = dp_query.clone();
            let ps_c = page_size.clone();
            handles.push(tokio::spawn(async move {
                let Ok(_permit) = sem_c.acquire_owned().await else {
                    return None;
                };
                let scope = format!("projects/{pid}");
                let (st, text) = run_dataplex_search_request(
                    &bq_c,
                    &prof_c,
                    &url_c,
                    &bp_c,
                    &q_c,
                    &ps_c,
                    Some(&scope),
                )
                .await
                .ok()?;
                if st.is_success() {
                    parse_dataplex_search_response(&text).ok()
                } else {
                    None
                }
            }));
        }

        let mut any_succeeded = false;
        let mut deduped = Vec::new();
        let mut seen_hits: HashSet<(String, String)> = HashSet::new();
        for h in handles {
            if let Ok(Some(hits)) = h.await {
                any_succeeded = true;
                for hit in hits {
                    let key = (
                        hit.resource_type.to_ascii_uppercase(),
                        hit.fqn.to_ascii_lowercase(),
                    );
                    if seen_hits.insert(key) {
                        deduped.push(hit);
                    }
                }
            }
        }
        if any_succeeded {
            deduped.truncate(limit.clamp(1, 200));
            return Ok(deduped);
        }
    }

    Err(classify_dataplex_error(status, &body, billing_project))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flattens_nested_struct_and_repeated_schema_columns() {
        let fields = vec![
            BqTableFieldSchema {
                name: "event_id".into(),
                field_type: "STRING".into(),
                mode: Some("REQUIRED".into()),
                fields: vec![],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "user".into(),
                field_type: "RECORD".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![
                    BqTableFieldSchema {
                        name: "email".into(),
                        field_type: "STRING".into(),
                        mode: Some("NULLABLE".into()),
                        fields: vec![],
                        ..Default::default()
                    },
                    BqTableFieldSchema {
                        name: "tags".into(),
                        field_type: "STRING".into(),
                        mode: Some("REPEATED".into()),
                        fields: vec![],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
        ];

        let cols = flatten_schema_fields(&fields);
        assert_eq!(cols.len(), 4);
        assert_eq!(cols[0].column_path, "event_id");
        assert_eq!(cols[1].column_path, "user");
        assert_eq!(cols[2].column_path, "user.email");
        assert_eq!(cols[3].column_path, "user.tags");
        assert_eq!(cols[3].mode, "REPEATED");
    }

    #[test]
    fn formats_partitioning_descriptions() {
        let tp = BqTimePartitioning {
            part_type: Some("DAY".into()),
            field: Some("created_at".into()),
            expiration_ms: None,
        };
        assert_eq!(
            format_partitioning_info(Some(&tp), None).as_deref(),
            Some("DAY(created_at)")
        );
    }

    #[test]
    fn parses_projects_page_response_with_fallback_id_and_pagination() {
        let json = r#"{
          "projects": [
            {
              "id": "proj-a",
              "numericId": "111",
              "friendlyName": "Analytics Prod",
              "projectReference": { "projectId": "proj-a" }
            },
            {
              "id": "proj-b",
              "friendlyName": ""
            }
          ],
          "nextPageToken": "tok_next"
        }"#;
        let parsed: BqProjectsPageResponse = serde_json::from_str(json).expect("parse projects");
        assert_eq!(parsed.next_page_token.as_deref(), Some("tok_next"));
        assert_eq!(parsed.projects.len(), 2);
        assert_eq!(
            parsed.projects[0]
                .project_reference
                .as_ref()
                .and_then(|r| r.project_id.as_deref()),
            Some("proj-a")
        );
        assert_eq!(parsed.projects[1].id.as_deref(), Some("proj-b"));
    }

    #[test]
    fn inspects_partition_cluster_restricted_pk_and_ddl_for_table_and_view() {
        let table_json = r#"{
          "type": "TABLE",
          "friendlyName": "Orders Fact",
          "description": "Core orders fact table",
          "location": "US",
          "numRows": "5000",
          "numBytes": "1048576",
          "requirePartitionFilter": true,
          "timePartitioning": { "type": "DAY", "field": "order_date" },
          "clustering": { "fields": ["customer_id", "status"] },
          "tableConstraints": {
            "primaryKey": { "columns": ["order_id"] }
          },
          "schema": {
            "fields": [
              {
                "name": "order_id",
                "type": "STRING",
                "mode": "REQUIRED",
                "description": "Unique order identifier"
              },
              {
                "name": "order_date",
                "type": "DATE",
                "mode": "REQUIRED"
              },
              {
                "name": "customer_id",
                "type": "STRING",
                "mode": "NULLABLE",
                "policyTags": {
                  "names": ["projects/p/locations/us/taxonomies/1/policyTags/pii_id"]
                }
              },
              {
                "name": "status",
                "type": "STRING",
                "mode": "NULLABLE"
              }
            ]
          }
        }"#;
        let tbl: BqTableGetResponse = serde_json::from_str(table_json).expect("parse table");
        let (cols, part_field) = build_inspected_columns_from_table(&tbl);
        assert_eq!(part_field.as_deref(), Some("order_date"));
        assert_eq!(cols.len(), 4);
        assert!(cols[0].is_primary_key);
        assert_eq!(cols[0].description.as_deref(), Some("Unique order identifier"));
        assert!(cols[1].is_partition_column);
        assert_eq!(cols[1].partition_kind.as_deref(), Some("DAY"));
        assert_eq!(cols[2].cluster_order, Some(1));
        assert!(cols[2].is_restricted);
        assert_eq!(cols[2].policy_tags.len(), 1);
        assert_eq!(cols[3].cluster_order, Some(2));

        let ddl = build_table_ddl("my-proj", "core", "orders", &tbl);
        assert!(ddl.contains("CREATE OR REPLACE TABLE `my-proj.core.orders`"));
        assert!(ddl.contains("PARTITION BY DATE(`order_date`)"));
        assert!(ddl.contains("CLUSTER BY `customer_id`, `status`"));
        assert!(ddl.contains("require_partition_filter=true"));

        let view_json = r#"{
          "type": "VIEW",
          "description": "Active orders view",
          "view": {
            "query": "SELECT * FROM `my-proj.core.orders` o JOIN core.customers c ON o.customer_id = c.id",
            "useLegacySql": false
          }
        }"#;
        let view_tbl: BqTableGetResponse = serde_json::from_str(view_json).expect("parse view");
        let view_ddl = build_table_ddl("my-proj", "mart", "active_orders", &view_tbl);
        assert!(view_ddl.contains("CREATE OR REPLACE VIEW `my-proj.mart.active_orders`"));
        let refs = extract_sql_table_references(
            &view_tbl.view.as_ref().unwrap().query,
            "my-proj",
        );
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].resource_name, "orders");
        assert_eq!(refs[1].project_id, "my-proj");
        assert_eq!(refs[1].dataset_id, "core");
        assert_eq!(refs[1].resource_name, "customers");
    }

    #[test]
    fn extracts_per_segment_and_mixed_backtick_view_table_references() {
        let sql = r#"
            -- ignore `commented.ds.ignored`
            # ignore `hash.ds.ignored`
            WITH cte_only AS (
                SELECT * FROM `proj-a`.`ds_one`.`orders`
            )
            SELECT *
            FROM cte_only
            JOIN `proj-a.ds_one.orders` dup ON 1 = 1
            JOIN `proj-b.ds_two`.`line_items` li ON 1 = 1
            LEFT JOIN `proj-c` . `ds_three` . `customers` c ON 1 = 1
            JOIN `ds_local`.`dim_dates` d ON 1 = 1
            JOIN `google.com:legacy-proj`.`ds_four`.`events` e ON 1 = 1
            JOIN `legacy-b:ds_five.sessions` s ON 1 = 1
        "#;
        let refs = extract_sql_table_references(sql, "default-proj");
        let summary: Vec<(String, String, String)> = refs
            .into_iter()
            .map(|r| (r.project_id, r.dataset_id, r.resource_name))
            .collect();

        assert_eq!(
            summary,
            vec![
                ("proj-a".to_string(), "ds_one".to_string(), "orders".to_string()),
                ("proj-b".to_string(), "ds_two".to_string(), "line_items".to_string()),
                ("proj-c".to_string(), "ds_three".to_string(), "customers".to_string()),
                ("default-proj".to_string(), "ds_local".to_string(), "dim_dates".to_string()),
                ("google.com:legacy-proj".to_string(), "ds_four".to_string(), "events".to_string()),
                ("legacy-b".to_string(), "ds_five".to_string(), "sessions".to_string()),
            ]
        );
    }

    #[test]
    fn builds_dataplex_bq_search_query_safely() {
        assert_eq!(build_dataplex_bq_search_query("   "), "");
        assert_eq!(
            build_dataplex_bq_search_query("orders_2025"),
            "system=bigquery orders_2025"
        );
        assert_eq!(
            build_dataplex_bq_search_query("my-prod-project.sales -test"),
            r#"system=bigquery "my-prod-project.sales" "-test""#
        );
    }

    #[test]
    fn parses_dataplex_search_entries_for_tables_views_datasets_routines_and_fqn_fallback() {
        let json = r#"{
          "results": [
            {
              "dataplexEntry": {
                "name": "projects/p1/locations/us/entryGroups/@bigquery/entries/ds1.orders",
                "entryType": "projects/dataplex-types/locations/global/entryTypes/bigquery-table",
                "entrySource": {
                  "resource": "//bigquery.googleapis.com/projects/analytics-prod/datasets/core/tables/orders",
                  "description": "Core order facts"
                }
              }
            },
            {
              "dataplexEntry": {
                "entryType": "projects/dataplex-types/locations/global/entryTypes/bigquery-view",
                "entrySource": {
                  "resource": "projects/analytics-prod/datasets/mart/tables/active_orders",
                  "description": "   "
                }
              }
            },
            {
              "dataplexEntry": {
                "entryType": "projects/dataplex-types/locations/global/entryTypes/bigquery-dataset",
                "entrySource": {
                  "resource": "//bigquery.googleapis.com/projects/shared-dwh/datasets/finance"
                }
              }
            },
            {
              "dataplexEntry": {
                "entryType": "projects/dataplex-types/locations/global/entryTypes/bigquery-routine",
                "fullyQualifiedName": "bigquery:routine:`my-proj`.util.normalize_email"
              }
            },
            {
              "dataplexEntry": {
                "entryType": "projects/dataplex-types/locations/global/entryTypes/bigquery-materialized-view",
                "fullyQualifiedName": "bigquery:`my-proj`.mart.daily_rollup"
              }
            }
          ]
        }"#;

        let hits = parse_dataplex_search_response(json).expect("parse dataplex response");
        assert_eq!(hits.len(), 5);

        assert_eq!(hits[0].fqn, "analytics-prod.core.orders");
        assert_eq!(hits[0].resource_type, "TABLE");
        assert_eq!(hits[0].description.as_deref(), Some("Core order facts"));

        assert_eq!(hits[1].fqn, "analytics-prod.mart.active_orders");
        assert_eq!(hits[1].resource_type, "VIEW");
        assert_eq!(hits[1].description, None);

        assert_eq!(hits[2].fqn, "shared-dwh.finance");
        assert_eq!(hits[2].resource_type, "DATASET");
        assert_eq!(hits[2].resource_name, "");

        assert_eq!(hits[3].fqn, "my-proj.util.normalize_email");
        assert_eq!(hits[3].resource_type, "ROUTINE");

        assert_eq!(hits[4].fqn, "my-proj.mart.daily_rollup");
        assert_eq!(hits[4].resource_type, "MATERIALIZED_VIEW");
    }

    #[test]
    fn classifies_dataplex_api_errors_into_actionable_notices() {
        let disabled = classify_dataplex_error(
            StatusCode::FORBIDDEN,
            r#"{"error":{"status":"PERMISSION_DENIED","message":"Dataplex API has not been used in project my-billing before or it is disabled."}}"#,
            "my-billing",
        );
        assert!(disabled.contains("dataplex.googleapis.com"));
        assert!(disabled.contains("my-billing"));
        assert!(disabled.ends_with("Showing cached results."));

        let scope_err = classify_dataplex_error(
            StatusCode::FORBIDDEN,
            r#"{"error":{"status":"PERMISSION_DENIED","message":"Request had insufficient authentication scopes."}}"#,
            "my-billing",
        );
        assert!(scope_err.contains("cloud-platform"));
        assert!(scope_err.ends_with("Showing cached results."));

        let perm_err = classify_dataplex_error(
            StatusCode::FORBIDDEN,
            r#"{"error":{"status":"PERMISSION_DENIED","message":"Permission dataplex.projects.search denied"}}"#,
            "my-billing",
        );
        assert!(perm_err.contains("dataplex.projects.search"));
        assert!(perm_err.ends_with("Showing cached results."));

        let unauth = classify_dataplex_error(StatusCode::UNAUTHORIZED, "", "my-billing");
        assert!(unauth.contains("re-authenticate"));
        assert!(unauth.ends_with("Showing cached results."));
    }
}

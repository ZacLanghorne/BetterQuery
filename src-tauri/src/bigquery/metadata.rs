use crate::bigquery::error_parser::parse_rest_error_diagnostics;
use crate::bigquery::types::{
    BqTableFieldSchema, BqTableRow, BqTableSchema, ColumnSchema, QueryExecutionResult,
};
use crate::bigquery::value_decoder::decode_rows;
use crate::bigquery::BigQueryClient;
use crate::db::metadata_repo::{CachedColumnInfo, DatasetUpsert, ResourceUpsert};
use crate::db::workspace_repo::ConnectionProfile;
use crate::error::AppError;
use crate::results::ResultStore;
use reqwest::StatusCode;
use serde::Deserialize;
use std::time::Instant;
use tokio_util::sync::CancellationToken;
use urlencoding::encode;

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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTimePartitioning {
    #[serde(rename = "type")]
    part_type: Option<String>,
    field: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRangePartitioning {
    field: Option<String>,
}

#[derive(Debug, Deserialize)]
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqTableGetResponse {
    #[serde(rename = "type")]
    table_type: Option<String>,
    description: Option<String>,
    num_rows: Option<String>,
    num_bytes: Option<String>,
    schema: Option<BqTableSchema>,
    time_partitioning: Option<BqTimePartitioning>,
    range_partitioning: Option<BqRangePartitioning>,
    clustering: Option<BqClustering>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRoutineGetResponse {
    routine_type: Option<String>,
    language: Option<String>,
    description: Option<String>,
    #[serde(default)]
    arguments: Vec<BqRoutineArgument>,
    return_type: Option<BqStandardSqlDataType>,
    definition_body: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqRoutineArgument {
    name: Option<String>,
    argument_kind: Option<String>,
    data_type: Option<BqStandardSqlDataType>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BqStandardSqlDataType {
    type_kind: Option<String>,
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
            description: None,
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
                    },
                    BqTableFieldSchema {
                        name: "tags".into(),
                        field_type: "STRING".into(),
                        mode: Some("REPEATED".into()),
                        fields: vec![],
                    },
                ],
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
        };
        assert_eq!(
            format_partitioning_info(Some(&tp), None).as_deref(),
            Some("DAY(created_at)")
        );
    }
}

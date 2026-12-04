use crate::db::metadata_repo::ResourceSchemaDetail;
use std::collections::HashMap;
use std::fmt::Write;

pub const MAX_SCHEMA_CONTEXT_CHARS: usize = 12_000;
const MAX_VIEW_SQL_CHARS: usize = 1_500;
const MAX_COLUMNS_PER_TABLE: usize = 120;

fn sanitize_comment(raw: &str, max_len: usize) -> String {
    let cleaned = raw.replace(['\r', '\n'], " ");
    let trimmed = cleaned.trim();
    if trimmed.chars().count() <= max_len {
        return trimmed.to_string();
    }
    let truncated: String = trimmed.chars().take(max_len).collect();
    format!("{truncated}...")
}

pub fn schema_key(project_id: &str, dataset_id: &str, resource_name: &str) -> String {
    format!("{project_id}.{dataset_id}.{resource_name}")
}

/// Formats BigQuery table/view metadata from SQLite (`metadata_repo`) into compact DDL stubs.
/// Never touches `ResultStore` or any query result rows.
pub fn format_schema_context_ddl(
    details: &[ResourceSchemaDetail],
    view_queries: &HashMap<String, String>,
    include_view_definitions: bool,
    max_chars: usize,
) -> String {
    if details.is_empty() {
        return String::new();
    }

    let mut out = String::from("-- BetterQuery Schema Metadata (No table row data included)\n");

    for detail in details {
        let r = &detail.resource;
        let fqn = schema_key(&r.project_id, &r.dataset_id, &r.resource_name);
        let mut block = String::new();

        let _ = writeln!(block, "\n-- Object: `{fqn}` ({})", r.resource_type);

        let mut traits = Vec::new();
        if let Some(part) = r.partitioning_info.as_deref().filter(|s| !s.trim().is_empty()) {
            traits.push(format!("Partitioned by: {}", sanitize_comment(part, 80)));
        }
        if !r.clustering_fields.is_empty() {
            traits.push(format!("Clustered by: {}", r.clustering_fields.join(", ")));
        }
        if let Some(desc) = r.description.as_deref().filter(|s| !s.trim().is_empty()) {
            traits.push(format!("Description: {}", sanitize_comment(desc, 140)));
        }
        if !traits.is_empty() {
            let _ = writeln!(block, "-- {}", traits.join(" | "));
        }

        let is_view = r.resource_type.eq_ignore_ascii_case("VIEW")
            || r.resource_type.eq_ignore_ascii_case("MATERIALIZED_VIEW");
        let ddl_kind = if is_view { "VIEW" } else { "TABLE" };

        let _ = writeln!(block, "CREATE {ddl_kind} `{fqn}` (");

        let total_cols = detail.columns.len();
        let shown_cols = total_cols.min(MAX_COLUMNS_PER_TABLE);

        for (idx, col) in detail.columns.iter().take(shown_cols).enumerate() {
            let type_str = if col.mode.eq_ignore_ascii_case("REPEATED") {
                format!("ARRAY<{}>", col.data_type)
            } else if col.mode.eq_ignore_ascii_case("REQUIRED") {
                format!("{} NOT NULL", col.data_type)
            } else {
                col.data_type.clone()
            };

            let comma = if idx + 1 < shown_cols { "," } else { "" };
            let comment = col
                .description
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|d| format!(" -- {}", sanitize_comment(d, 90)))
                .unwrap_or_default();

            let _ = writeln!(block, "  `{}` {}{}{}", col.column_path, type_str, comma, comment);
        }

        if total_cols > shown_cols {
            let _ = writeln!(
                block,
                "  -- ... {} more columns omitted for brevity",
                total_cols - shown_cols
            );
        }
        let _ = writeln!(block, ");");

        if include_view_definitions && is_view {
            if let Some(view_sql) = view_queries.get(&fqn).filter(|s| !s.trim().is_empty()) {
                let clean_sql = view_sql.trim();
                let snippet = if clean_sql.chars().count() > MAX_VIEW_SQL_CHARS {
                    let s: String = clean_sql.chars().take(MAX_VIEW_SQL_CHARS).collect();
                    format!("{s}\n-- [view SQL truncated]")
                } else {
                    clean_sql.to_string()
                };
                let _ = writeln!(block, "-- View SQL Definition:\n/*\n{snippet}\n*/");
            }
        }

        if out.len() + block.len() > max_chars {
            let _ = writeln!(
                out,
                "\n-- Remaining table schemas omitted to stay within context budget."
            );
            break;
        }
        out.push_str(&block);
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::metadata_repo::{CachedColumnInfo, CachedResourceSummary};

    fn sample_detail(
        name: &str,
        resource_type: &str,
        col_count: usize,
    ) -> ResourceSchemaDetail {
        let mut columns = Vec::new();
        for i in 0..col_count {
            columns.push(CachedColumnInfo {
                column_path: if i == 0 {
                    "order_id".to_string()
                } else {
                    format!("col_{i}")
                },
                ordinal_pos: i as i64,
                data_type: if i == 0 {
                    "STRING".to_string()
                } else {
                    "INT64".to_string()
                },
                mode: if i == 0 {
                    "REQUIRED".to_string()
                } else {
                    "NULLABLE".to_string()
                },
                description: if i == 0 {
                    Some("Primary key".to_string())
                } else {
                    None
                },
            });
        }

        ResourceSchemaDetail {
            resource: CachedResourceSummary {
                project_id: "my-proj".to_string(),
                dataset_id: "analytics".to_string(),
                resource_name: name.to_string(),
                resource_type: resource_type.to_string(),
                routine_type: None,
                description: Some("Core order table".to_string()),
                num_rows: Some(12345),
                num_bytes: Some(98765),
                partitioning_info: Some("DAY(created_at)".to_string()),
                clustering_fields: vec!["customer_id".to_string()],
                schema_loaded_at: Some(1),
                last_synced_at: 1,
            },
            columns,
        }
    }

    #[test]
    fn formats_table_metadata_without_row_values() {
        let details = vec![sample_detail("orders", "TABLE", 2)];
        let ddl = format_schema_context_ddl(&details, &HashMap::new(), true, 12_000);

        assert!(ddl.contains("No table row data included"));
        assert!(ddl.contains("`my-proj.analytics.orders`"));
        assert!(ddl.contains("Partitioned by: DAY(created_at)"));
        assert!(ddl.contains("Clustered by: customer_id"));
        assert!(ddl.contains("`order_id` STRING NOT NULL, -- Primary key"));
        assert!(ddl.contains("`col_1` INT64"));
    }

    #[test]
    fn includes_or_hides_view_definition_per_flag() {
        let details = vec![sample_detail("active_orders", "VIEW", 1)];
        let mut views = HashMap::new();
        views.insert(
            "my-proj.analytics.active_orders".to_string(),
            "SELECT * FROM my-proj.analytics.orders WHERE status = 'active'".to_string(),
        );

        let with_view = format_schema_context_ddl(&details, &views, true, 12_000);
        assert!(with_view.contains("View SQL Definition:"));
        assert!(with_view.contains("WHERE status = 'active'"));

        let without_view = format_schema_context_ddl(&details, &views, false, 12_000);
        assert!(!without_view.contains("View SQL Definition:"));
    }

    #[test]
    fn respects_max_chars_budget() {
        let details = vec![
            sample_detail("t1", "TABLE", 30),
            sample_detail("t2", "TABLE", 30),
            sample_detail("t3", "TABLE", 30),
        ];
        let ddl = format_schema_context_ddl(&details, &HashMap::new(), true, 1400);
        assert!(ddl.contains("`my-proj.analytics.t1`"));
        assert!(ddl.contains("omitted to stay within context budget"));
        assert!(!ddl.contains("`my-proj.analytics.t3`"));
    }
}

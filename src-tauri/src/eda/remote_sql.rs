use crate::bigquery::types::ColumnSchema;
use crate::eda::{
    detect_quality_alerts, is_array_mode, is_bool_bq_type, is_numeric_bq_type, is_string_bq_type,
    is_struct_bq_type, is_temporal_bq_type, CategoryFrequency, ColumnProfileSummary, EdaAggFunc,
    EdaColumnDescriptor, EdaEjectSqlKind, EdaFilter, EdaFilterOp, EdaGroupByRequest,
    EdaPartitionFilter, EdaSamplingConfig, EdaScope, EdaSource, HistogramBin, QualityAlertKind,
    TimeSeriesBucket,
};
use crate::error::AppError;
use serde_json::Value;
use std::collections::HashMap;

fn extract_array_element_type(col: &EdaColumnDescriptor) -> String {
    if let Some(ref inner) = col.array_element_type {
        let trimmed = inner.trim();
        if !trimmed.is_empty() {
            return trimmed.to_ascii_uppercase();
        }
    }
    let upper = col.data_type.trim().to_ascii_uppercase();
    if let Some(rest) = upper.strip_prefix("ARRAY<") {
        if let Some(inner) = rest.strip_suffix('>') {
            return inner.trim().to_string();
        }
    }
    "STRING".to_string()
}

/// Converts any BigQuery expression of `data_type` into a STRING expression safe for
/// display grouping, `APPROX_COUNT_DISTINCT`, and `APPROX_TOP_COUNT`.
fn to_display_string_expr(expr: &str, data_type: &str) -> String {
    let upper = data_type.trim().to_ascii_uppercase();
    if is_struct_bq_type(&upper)
        || upper.starts_with("ARRAY")
        || upper.starts_with("RANGE")
        || upper == "JSON"
    {
        format!("TO_JSON_STRING({expr})")
    } else if upper == "BYTES" {
        format!("TO_BASE64({expr})")
    } else if upper == "GEOGRAPHY" {
        format!("ST_ASTEXT({expr})")
    } else {
        format!("CAST({expr} AS STRING)")
    }
}

pub fn quote_ident(name: &str) -> String {
    let escaped = name.replace('`', "\\`");
    format!("`{escaped}`")
}

pub fn quote_column_path(path: &str) -> String {
    path.split('.')
        .map(quote_ident)
        .collect::<Vec<_>>()
        .join(".")
}

pub fn quote_sql_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '\'' => out.push_str("\\'"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            _ => out.push(ch),
        }
    }
    out.push('\'');
    out
}

fn format_typed_literal(raw: &str, field_type: &str) -> String {
    let upper = field_type.to_ascii_uppercase();
    match upper.as_str() {
        "INT64" | "INTEGER" | "FLOAT64" | "FLOAT" => {
            if let Ok(n) = raw.trim().parse::<f64>() {
                if n.is_finite() {
                    return raw.trim().to_string();
                }
            }
            quote_sql_string(raw)
        }
        "NUMERIC" | "BIGNUMERIC" | "DECIMAL" | "BIGDECIMAL" => {
            if raw.trim().parse::<f64>().is_ok() {
                format!("{upper} {}", quote_sql_string(raw.trim()))
            } else {
                quote_sql_string(raw)
            }
        }
        "BOOL" | "BOOLEAN" => {
            if raw.trim().eq_ignore_ascii_case("true") {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        "DATE" => format!("DATE {}", quote_sql_string(raw.trim())),
        "DATETIME" => format!("DATETIME {}", quote_sql_string(raw.trim())),
        "TIMESTAMP" => format!("TIMESTAMP {}", quote_sql_string(raw.trim())),
        _ => quote_sql_string(raw),
    }
}

fn build_partition_predicate(pf: &EdaPartitionFilter) -> Option<String> {
    let col = quote_column_path(&pf.column);
    let upper = pf.field_type.to_ascii_uppercase();
    let mut parts = Vec::new();
    if let Some(start) = pf.start.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if upper == "TIMESTAMP" && start.len() == 10 {
            parts.push(format!(
                "{col} >= TIMESTAMP {}",
                quote_sql_string(&format!("{start} 00:00:00 UTC"))
            ));
        } else {
            parts.push(format!("{col} >= {}", format_typed_literal(start, &upper)));
        }
    }
    if let Some(end) = pf.end.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if upper == "TIMESTAMP" && end.len() == 10 {
            parts.push(format!(
                "{col} <= TIMESTAMP {}",
                quote_sql_string(&format!("{end} 23:59:59.999999 UTC"))
            ));
        } else {
            parts.push(format!("{col} <= {}", format_typed_literal(end, &upper)));
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join(" AND "))
    }
}

fn build_filter_predicate(f: &EdaFilter) -> Option<String> {
    let col = quote_column_path(&f.column);
    let expr_col = if f.field_type.eq_ignore_ascii_case("JSON") {
        format!("TO_JSON_STRING({col})")
    } else {
        col.clone()
    };

    match f.op {
        EdaFilterOp::IsNull => Some(format!("{col} IS NULL")),
        EdaFilterOp::IsNotNull => Some(format!("{col} IS NOT NULL")),
        EdaFilterOp::IsEmptyString => Some(format!("{col} = ''")),
        EdaFilterOp::HasWhitespace => Some(format!("{col} != '' AND {col} != TRIM({col})")),
        EdaFilterOp::Eq => {
            let v = f.values.first()?;
            Some(format!(
                "{expr_col} = {}",
                format_typed_literal(v, &f.field_type)
            ))
        }
        EdaFilterOp::Neq => {
            let v = f.values.first()?;
            Some(format!(
                "{expr_col} != {}",
                format_typed_literal(v, &f.field_type)
            ))
        }
        EdaFilterOp::In => {
            if f.values.is_empty() {
                return None;
            }
            let list = f
                .values
                .iter()
                .map(|v| format_typed_literal(v, &f.field_type))
                .collect::<Vec<_>>()
                .join(", ");
            Some(format!("{expr_col} IN ({list})"))
        }
        EdaFilterOp::NotIn => {
            if f.values.is_empty() {
                return None;
            }
            let list = f
                .values
                .iter()
                .map(|v| format_typed_literal(v, &f.field_type))
                .collect::<Vec<_>>()
                .join(", ");
            Some(format!("{expr_col} NOT IN ({list})"))
        }
        EdaFilterOp::Contains => {
            let needle = f.values.first()?;
            let str_expr = to_display_string_expr(&col, &f.field_type);
            Some(format!(
                "STRPOS(LOWER({str_expr}), LOWER({})) > 0",
                quote_sql_string(needle)
            ))
        }
        EdaFilterOp::Range => {
            let mut parts = Vec::new();
            if let Some(min) = f.min.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                parts.push(format!(
                    "{expr_col} >= {}",
                    format_typed_literal(min, &f.field_type)
                ));
            }
            if let Some(max) = f.max.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                parts.push(format!(
                    "{expr_col} <= {}",
                    format_typed_literal(max, &f.field_type)
                ));
            }
            if parts.is_empty() {
                None
            } else {
                Some(parts.join(" AND "))
            }
        }
    }
}

fn collect_where_clauses(scope: &EdaScope, filters: &[EdaFilter]) -> Vec<String> {
    let mut clauses = Vec::new();
    if let Some(ref pf) = scope.partition_filter {
        if let Some(pred) = build_partition_predicate(pf) {
            clauses.push(pred);
        }
    }
    for f in filters {
        if let Some(pred) = build_filter_predicate(f) {
            clauses.push(pred);
        }
    }
    clauses
}

fn strip_trailing_semicolons(sql: &str) -> &str {
    sql.trim().trim_end_matches(';').trim()
}

fn build_base_cte(
    source: &EdaSource,
    resource_type: &str,
    scope: &EdaScope,
    filters: &[EdaFilter],
) -> Result<String, AppError> {
    let where_clauses = collect_where_clauses(scope, filters);
    let where_sql = if where_clauses.is_empty() {
        String::new()
    } else {
        format!("\n  WHERE {}", where_clauses.join("\n    AND "))
    };
    let limit_sql = match scope.sampling {
        EdaSamplingConfig::RowLimit { limit } if limit > 0 => format!("\n  LIMIT {limit}"),
        _ => String::new(),
    };

    match source {
        EdaSource::Table {
            project_id,
            dataset_id,
            table_name,
            ..
        } => {
            let fqn = format!(
                "`{}.{}.{}`",
                project_id.replace('`', ""),
                dataset_id.replace('`', ""),
                table_name.replace('`', "")
            );
            // TABLESAMPLE SYSTEM is only valid on base BigQuery tables, never on VIEWs
            let sample_sql = match scope.sampling {
                EdaSamplingConfig::TableSample { percent }
                    if resource_type.eq_ignore_ascii_case("TABLE") && percent > 0.0 =>
                {
                    let clamped = percent.clamp(0.01, 100.0);
                    format!(" TABLESAMPLE SYSTEM ({clamped} PERCENT)")
                }
                _ => String::new(),
            };
            Ok(format!(
                "WITH __eda_base AS (\n  SELECT *\n  FROM {fqn}{sample_sql}{where_sql}{limit_sql}\n)"
            ))
        }
        EdaSource::QuerySql { sql, .. } => {
            let clean = strip_trailing_semicolons(sql);
            if clean.is_empty() {
                return Err(AppError::Config("Query SQL cannot be empty.".to_string()));
            }
            Ok(format!(
                "WITH __eda_src AS (\n{clean}\n),\n__eda_base AS (\n  SELECT *\n  FROM __eda_src{where_sql}{limit_sql}\n)"
            ))
        }
        EdaSource::QueryResult { sql, .. } => {
            let raw_sql = sql.as_deref().map(strip_trailing_semicolons).unwrap_or("");
            if raw_sql.is_empty() {
                return Err(AppError::Config(
                    "This result does not have underlying SQL for remote BigQuery execution.".to_string(),
                ));
            }
            Ok(format!(
                "WITH __eda_src AS (\n{raw_sql}\n),\n__eda_base AS (\n  SELECT *\n  FROM __eda_src{where_sql}{limit_sql}\n)"
            ))
        }
    }
}

pub fn build_profile_batch_sql(
    source: &EdaSource,
    resource_type: &str,
    scope: &EdaScope,
    filters: &[EdaFilter],
    columns: &[EdaColumnDescriptor],
) -> Result<String, AppError> {
    let base_cte = build_base_cte(source, resource_type, scope, filters)?;
    let mut select_exprs = vec!["COUNT(*) AS __total_rows".to_string()];

    for (idx, col) in columns.iter().enumerate() {
        let qcol = quote_column_path(&col.column_path);
        let is_arr = is_array_mode(&col.mode) || col.data_type.starts_with("ARRAY<");
        let is_num = !is_arr && is_numeric_bq_type(&col.data_type);
        let is_str = !is_arr && is_string_bq_type(&col.data_type);
        let is_bool = !is_arr && is_bool_bq_type(&col.data_type);
        let is_temp = !is_arr && is_temporal_bq_type(&col.data_type);
        let is_json = !is_arr && col.data_type.eq_ignore_ascii_case("JSON");
        let is_bytes = !is_arr && col.data_type.eq_ignore_ascii_case("BYTES");
        let is_geo = !is_arr && col.data_type.eq_ignore_ascii_case("GEOGRAPHY");

        select_exprs.push(format!("COUNTIF({qcol} IS NOT NULL) AS c{idx}_nn"));

        let distinct_fn = if scope.approximate {
            "APPROX_COUNT_DISTINCT"
        } else {
            "COUNT(DISTINCT "
        };
        let distinct_call = |expr: &str| -> String {
            if scope.approximate {
                format!("{distinct_fn}({expr})")
            } else {
                format!("COUNT(DISTINCT {expr})")
            }
        };

        if is_arr {
            select_exprs.push(format!(
                "COUNTIF(ARRAY_LENGTH({qcol}) = 0) AS c{idx}_arr_emp"
            ));
            select_exprs.push(format!("MIN(ARRAY_LENGTH({qcol})) AS c{idx}_arr_min"));
            select_exprs.push(format!("AVG(ARRAY_LENGTH({qcol})) AS c{idx}_arr_avg"));
            select_exprs.push(format!("MAX(ARRAY_LENGTH({qcol})) AS c{idx}_arr_max"));
            select_exprs.push(format!(
                "APPROX_QUANTILES(ARRAY_LENGTH({qcol}), 100) AS c{idx}_arr_q"
            ));
        } else if is_num {
            select_exprs.push(format!("{} AS c{idx}_dist", distinct_call(&qcol)));
            select_exprs.push(format!("CAST(MIN({qcol}) AS STRING) AS c{idx}_min"));
            select_exprs.push(format!("CAST(MAX({qcol}) AS STRING) AS c{idx}_max"));
            select_exprs.push(format!(
                "AVG(SAFE_CAST({qcol} AS FLOAT64)) AS c{idx}_mean"
            ));
            select_exprs.push(format!(
                "STDDEV_SAMP(SAFE_CAST({qcol} AS FLOAT64)) AS c{idx}_sd"
            ));
            select_exprs.push(format!(
                "APPROX_QUANTILES(SAFE_CAST({qcol} AS FLOAT64), 100) AS c{idx}_q"
            ));
            select_exprs.push(format!("COUNTIF({qcol} = 0) AS c{idx}_zero"));
            select_exprs.push(format!("COUNTIF({qcol} < 0) AS c{idx}_neg"));
            select_exprs.push(format!(
                "APPROX_TOP_COUNT(CAST({qcol} AS STRING), 5) AS c{idx}_top"
            ));
        } else if is_str {
            select_exprs.push(format!("{} AS c{idx}_dist", distinct_call(&qcol)));
            select_exprs.push(format!("COUNTIF({qcol} = '') AS c{idx}_emp"));
            select_exprs.push(format!(
                "COUNTIF({qcol} != '' AND {qcol} != TRIM({qcol})) AS c{idx}_ws"
            ));
            select_exprs.push(format!("MIN(CHAR_LENGTH({qcol})) AS c{idx}_minl"));
            select_exprs.push(format!("AVG(CHAR_LENGTH({qcol})) AS c{idx}_avgl"));
            select_exprs.push(format!("MAX(CHAR_LENGTH({qcol})) AS c{idx}_maxl"));
            select_exprs.push(format!("APPROX_TOP_COUNT({qcol}, 5) AS c{idx}_top"));
        } else if is_bool {
            select_exprs.push(format!("COUNTIF({qcol} = TRUE) AS c{idx}_true"));
            select_exprs.push(format!("COUNTIF({qcol} = FALSE) AS c{idx}_false"));
        } else if is_temp {
            select_exprs.push(format!("{} AS c{idx}_dist", distinct_call(&qcol)));
            select_exprs.push(format!("CAST(MIN({qcol}) AS STRING) AS c{idx}_min"));
            select_exprs.push(format!("CAST(MAX({qcol}) AS STRING) AS c{idx}_max"));
            select_exprs.push(format!(
                "APPROX_TOP_COUNT(CAST({qcol} AS STRING), 5) AS c{idx}_top"
            ));
        } else if is_json {
            select_exprs.push(format!(
                "APPROX_TOP_COUNT(JSON_TYPE({qcol}), 10) AS c{idx}_top"
            ));
        } else if is_bytes {
            select_exprs.push(format!("MIN(BYTE_LENGTH({qcol})) AS c{idx}_minl"));
            select_exprs.push(format!("AVG(BYTE_LENGTH({qcol})) AS c{idx}_avgl"));
            select_exprs.push(format!("MAX(BYTE_LENGTH({qcol})) AS c{idx}_maxl"));
        } else if is_geo {
            select_exprs.push(format!(
                "APPROX_TOP_COUNT(ST_GEOMETRYTYPE({qcol}), 10) AS c{idx}_top"
            ));
        } else {
            // INTERVAL, RANGE, TIME, unflattened STRUCT/RECORD, etc. are not directly
            // accepted by HLL_COUNT.INIT / APPROX_COUNT_DISTINCT, so stringify first.
            let str_expr = to_display_string_expr(&qcol, &col.data_type);
            select_exprs.push(format!("{} AS c{idx}_dist", distinct_call(&str_expr)));
            select_exprs.push(format!("APPROX_TOP_COUNT({str_expr}, 5) AS c{idx}_top"));
        }
    }

    Ok(format!(
        "{base_cte}\nSELECT\n  {}\nFROM __eda_base",
        select_exprs.join(",\n  ")
    ))
}

fn val_to_u64(v: Option<&Value>) -> Option<u64> {
    let val = v?;
    if val.is_null() {
        return None;
    }
    match val {
        Value::Number(n) => n.as_u64().or_else(|| n.as_f64().map(|f| f.max(0.0) as u64)),
        Value::String(s) => s.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn val_to_f64(v: Option<&Value>) -> Option<f64> {
    let val = v?;
    if val.is_null() {
        return None;
    }
    match val {
        Value::Number(n) => n.as_f64().filter(|f| f.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|f| f.is_finite()),
        _ => None,
    }
}

fn val_to_string(v: Option<&Value>) -> Option<String> {
    let val = v?;
    if val.is_null() {
        return None;
    }
    match val {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(if *b { "true" } else { "false" }.to_string()),
        _ => Some(val.to_string()),
    }
}

fn parse_quantiles_array(v: Option<&Value>) -> Vec<f64> {
    let Some(Value::Array(items)) = v else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| val_to_f64(Some(item)))
        .collect()
}

fn build_mini_bins_from_quantiles(q: &[f64], non_null_count: u64) -> Vec<HistogramBin> {
    if q.len() < 3 || non_null_count == 0 {
        return Vec::new();
    }
    let min_v = q[0];
    let max_v = q[q.len() - 1];
    if (max_v - min_v).abs() < f64::EPSILON {
        return vec![HistogramBin {
            low: min_v,
            high: max_v,
            count: non_null_count,
        }];
    }
    let num_bins = 12_usize;
    let width = (max_v - min_v) / num_bins as f64;
    let mut counts = vec![0_u64; num_bins];
    for &val in q {
        let idx = (((val - min_v) / width).floor() as isize).clamp(0, (num_bins - 1) as isize)
            as usize;
        counts[idx] += 1;
    }
    (0..num_bins)
        .map(|i| HistogramBin {
            low: min_v + (i as f64) * width,
            high: if i + 1 == num_bins {
                max_v
            } else {
                min_v + ((i + 1) as f64) * width
            },
            count: counts[i],
        })
        .collect()
}

fn parse_top_count_array(v: Option<&Value>, non_null_count: u64) -> Vec<CategoryFrequency> {
    let Some(Value::Array(items)) = v else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in items {
        if let Value::Object(map) = item {
            let val_str = map
                .get("value")
                .and_then(|vv| val_to_string(Some(vv)))
                .unwrap_or_else(|| "NULL".to_string());
            let cnt = val_to_u64(map.get("count")).unwrap_or(0);
            let pct = if non_null_count > 0 {
                (cnt as f64 / non_null_count as f64) * 100.0
            } else {
                0.0
            };
            out.push(CategoryFrequency {
                value: val_str,
                count: cnt,
                pct,
            });
        }
    }
    out
}

pub fn parse_profile_batch_row(
    row: &[Value],
    schema: &[ColumnSchema],
    columns: &[EdaColumnDescriptor],
    approximate: bool,
) -> (u64, Vec<ColumnProfileSummary>) {
    let col_idx_map: HashMap<String, usize> = schema
        .iter()
        .enumerate()
        .map(|(idx, c)| (c.name.to_ascii_lowercase(), idx))
        .collect();

    let get_cell = |alias: &str| -> Option<&Value> {
        let idx = *col_idx_map.get(&alias.to_ascii_lowercase())?;
        row.get(idx)
    };

    let total_rows = val_to_u64(get_cell("__total_rows")).unwrap_or(0);
    let mut profiles = Vec::with_capacity(columns.len());

    for (idx, col) in columns.iter().enumerate() {
        let is_arr = is_array_mode(&col.mode) || col.data_type.starts_with("ARRAY<");
        let is_num = !is_arr && is_numeric_bq_type(&col.data_type);
        let is_str = !is_arr && is_string_bq_type(&col.data_type);
        let is_bool = !is_arr && is_bool_bq_type(&col.data_type);
        let is_temp = !is_arr && is_temporal_bq_type(&col.data_type);
        let is_json = !is_arr && col.data_type.eq_ignore_ascii_case("JSON");

        let non_null_count = val_to_u64(get_cell(&format!("c{idx}_nn"))).unwrap_or(0);
        let null_count = total_rows.saturating_sub(non_null_count);
        let null_pct = if total_rows > 0 {
            (null_count as f64 / total_rows as f64) * 100.0
        } else {
            0.0
        };

        let mut distinct_count = val_to_u64(get_cell(&format!("c{idx}_dist")));
        let mut top_values = parse_top_count_array(get_cell(&format!("c{idx}_top")), non_null_count);

        let true_count = is_bool.then(|| val_to_u64(get_cell(&format!("c{idx}_true"))).unwrap_or(0));
        let false_count =
            is_bool.then(|| val_to_u64(get_cell(&format!("c{idx}_false"))).unwrap_or(0));

        if is_bool {
            let tc = true_count.unwrap_or(0);
            let fc = false_count.unwrap_or(0);
            distinct_count = Some(u64::from(tc > 0) + u64::from(fc > 0));
            top_values = vec![
                CategoryFrequency {
                    value: "true".to_string(),
                    count: tc,
                    pct: if non_null_count > 0 {
                        (tc as f64 / non_null_count as f64) * 100.0
                    } else {
                        0.0
                    },
                },
                CategoryFrequency {
                    value: "false".to_string(),
                    count: fc,
                    pct: if non_null_count > 0 {
                        (fc as f64 / non_null_count as f64) * 100.0
                    } else {
                        0.0
                    },
                },
            ]
            .into_iter()
            .filter(|c| c.count > 0)
            .collect();
            top_values.sort_by_key(|a| std::cmp::Reverse(a.count));
        } else if is_json {
            distinct_count = Some(top_values.len() as u64);
        }

        let duplicate_count = distinct_count.map(|d| non_null_count.saturating_sub(d));

        let q = if is_num {
            parse_quantiles_array(get_cell(&format!("c{idx}_q")))
        } else if is_arr {
            parse_quantiles_array(get_cell(&format!("c{idx}_arr_q")))
        } else {
            Vec::new()
        };

        let pick_q = |idx_100: usize| -> Option<f64> {
            if q.is_empty() {
                return None;
            }
            let pos = ((idx_100 as f64 / 100.0) * (q.len() - 1) as f64).round() as usize;
            q.get(pos.min(q.len() - 1)).copied()
        };

        let mini_bins = build_mini_bins_from_quantiles(&q, non_null_count);

        let mut summary = ColumnProfileSummary {
            column_path: col.column_path.clone(),
            data_type: col.data_type.clone(),
            mode: col.mode.clone(),
            total_rows,
            non_null_count,
            null_count,
            null_pct,
            distinct_count,
            distinct_is_approx: approximate && !is_bool && !is_arr,
            duplicate_count,
            min_str: val_to_string(get_cell(&format!("c{idx}_min"))),
            max_str: val_to_string(get_cell(&format!("c{idx}_max"))),
            mean: if is_num {
                val_to_f64(get_cell(&format!("c{idx}_mean")))
            } else {
                None
            },
            std_dev: if is_num {
                val_to_f64(get_cell(&format!("c{idx}_sd")))
            } else {
                None
            },
            p5: if is_num { pick_q(5) } else { None },
            p25: if is_num { pick_q(25) } else { None },
            median: if is_num { pick_q(50) } else { None },
            p75: if is_num { pick_q(75) } else { None },
            p95: if is_num { pick_q(95) } else { None },
            zero_count: is_num.then(|| val_to_u64(get_cell(&format!("c{idx}_zero"))).unwrap_or(0)),
            negative_count: is_num
                .then(|| val_to_u64(get_cell(&format!("c{idx}_neg"))).unwrap_or(0)),
            empty_string_count: is_str
                .then(|| val_to_u64(get_cell(&format!("c{idx}_emp"))).unwrap_or(0)),
            whitespace_count: is_str
                .then(|| val_to_u64(get_cell(&format!("c{idx}_ws"))).unwrap_or(0)),
            min_len: val_to_u64(get_cell(&format!("c{idx}_minl"))),
            avg_len: val_to_f64(get_cell(&format!("c{idx}_avgl"))),
            max_len: val_to_u64(get_cell(&format!("c{idx}_maxl"))),
            true_count,
            false_count,
            array_empty_count: is_arr
                .then(|| val_to_u64(get_cell(&format!("c{idx}_arr_emp"))).unwrap_or(0)),
            array_len_min: if is_arr {
                val_to_u64(get_cell(&format!("c{idx}_arr_min")))
            } else {
                None
            },
            array_len_avg: if is_arr {
                val_to_f64(get_cell(&format!("c{idx}_arr_avg")))
            } else {
                None
            },
            array_len_median: if is_arr { pick_q(50) } else { None },
            array_len_max: if is_arr {
                val_to_u64(get_cell(&format!("c{idx}_arr_max")))
            } else {
                None
            },
            top_values,
            mini_bins,
            alerts: Vec::new(),
            error: None,
            is_restricted: false,
        };

        if !is_temp && !is_num && !is_str && !is_bool && !is_arr && !is_json {
            summary.min_str = None;
            summary.max_str = None;
        }
        summary.alerts = detect_quality_alerts(&summary);
        profiles.push(summary);
    }

    (total_rows, profiles)
}

pub enum DrilldownQueryKind {
    NumericHistogram,
    ArrayLengthHistogram,
    TopCategories,
    TemporalSeries,
    UnnestedArrayTopCategories,
    UnnestedArrayHistogram,
}

pub fn classify_drilldown_query(
    col: &EdaColumnDescriptor,
    unnest_array: bool,
) -> DrilldownQueryKind {
    let is_arr = is_array_mode(&col.mode) || col.data_type.starts_with("ARRAY<");
    if is_arr {
        if unnest_array {
            let elem_dt = col.array_element_type.as_deref().unwrap_or("STRING");
            if is_numeric_bq_type(elem_dt) {
                return DrilldownQueryKind::UnnestedArrayHistogram;
            }
            return DrilldownQueryKind::UnnestedArrayTopCategories;
        }
        return DrilldownQueryKind::ArrayLengthHistogram;
    }
    if is_numeric_bq_type(&col.data_type) {
        return DrilldownQueryKind::NumericHistogram;
    }
    if is_temporal_bq_type(&col.data_type) {
        return DrilldownQueryKind::TemporalSeries;
    }
    DrilldownQueryKind::TopCategories
}

pub fn build_drilldown_sql(
    source: &EdaSource,
    resource_type: &str,
    scope: &EdaScope,
    filters: &[EdaFilter],
    col: &EdaColumnDescriptor,
    unnest_array: bool,
) -> Result<(DrilldownQueryKind, String), AppError> {
    let base_cte = build_base_cte(source, resource_type, scope, filters)?;
    let qcol = quote_column_path(&col.column_path);
    let kind = classify_drilldown_query(col, unnest_array);

    let sql = match kind {
        DrilldownQueryKind::NumericHistogram => format!(
            "{base_cte},
__bounds AS (
  SELECT MIN(SAFE_CAST({qcol} AS FLOAT64)) AS mn, MAX(SAFE_CAST({qcol} AS FLOAT64)) AS mx
  FROM __eda_base
  WHERE {qcol} IS NOT NULL AND SAFE_CAST({qcol} AS FLOAT64) IS NOT NULL
),
__binned AS (
  SELECT
    CASE
      WHEN mx = mn THEN 0
      ELSE LEAST(19, GREATEST(0, CAST(FLOOR((SAFE_CAST({qcol} AS FLOAT64) - mn) / NULLIF((mx - mn) / 20.0, 0)) AS INT64)))
    END AS bin_idx,
    mn,
    mx
  FROM __eda_base, __bounds
  WHERE {qcol} IS NOT NULL AND SAFE_CAST({qcol} AS FLOAT64) IS NOT NULL
)
SELECT bin_idx, ANY_VALUE(mn) AS mn, ANY_VALUE(mx) AS mx, COUNT(*) AS cnt
FROM __binned
GROUP BY bin_idx
ORDER BY bin_idx ASC"
        ),
        DrilldownQueryKind::ArrayLengthHistogram => format!(
            "{base_cte},
__bounds AS (
  SELECT MIN(CAST(ARRAY_LENGTH({qcol}) AS FLOAT64)) AS mn, MAX(CAST(ARRAY_LENGTH({qcol}) AS FLOAT64)) AS mx
  FROM __eda_base
  WHERE {qcol} IS NOT NULL
),
__binned AS (
  SELECT
    CASE
      WHEN mx = mn THEN 0
      ELSE LEAST(19, GREATEST(0, CAST(FLOOR((CAST(ARRAY_LENGTH({qcol}) AS FLOAT64) - mn) / NULLIF((mx - mn) / 20.0, 0)) AS INT64)))
    END AS bin_idx,
    mn,
    mx
  FROM __eda_base, __bounds
  WHERE {qcol} IS NOT NULL
)
SELECT bin_idx, ANY_VALUE(mn) AS mn, ANY_VALUE(mx) AS mx, COUNT(*) AS cnt
FROM __binned
GROUP BY bin_idx
ORDER BY bin_idx ASC"
        ),
        DrilldownQueryKind::UnnestedArrayHistogram => format!(
            "{base_cte},
__unnested AS (
  SELECT SAFE_CAST(__elem AS FLOAT64) AS val
  FROM __eda_base
  CROSS JOIN UNNEST({qcol}) AS __elem
  WHERE __elem IS NOT NULL AND SAFE_CAST(__elem AS FLOAT64) IS NOT NULL
),
__bounds AS (
  SELECT MIN(val) AS mn, MAX(val) AS mx FROM __unnested
),
__binned AS (
  SELECT
    CASE
      WHEN mx = mn THEN 0
      ELSE LEAST(19, GREATEST(0, CAST(FLOOR((val - mn) / NULLIF((mx - mn) / 20.0, 0)) AS INT64)))
    END AS bin_idx,
    mn,
    mx
  FROM __unnested, __bounds
)
SELECT bin_idx, ANY_VALUE(mn) AS mn, ANY_VALUE(mx) AS mx, COUNT(*) AS cnt
FROM __binned
GROUP BY bin_idx
ORDER BY bin_idx ASC"
        ),
        DrilldownQueryKind::UnnestedArrayTopCategories => {
            let elem_dt = extract_array_element_type(col);
            let elem_expr = to_display_string_expr("__elem", &elem_dt);
            format!(
                "{base_cte}
SELECT {elem_expr} AS val, COUNT(*) AS cnt
FROM __eda_base
CROSS JOIN UNNEST({qcol}) AS __elem
WHERE __elem IS NOT NULL
GROUP BY val
ORDER BY cnt DESC
LIMIT 20"
            )
        }
        DrilldownQueryKind::TemporalSeries => {
            let dt = col.data_type.to_ascii_uppercase();
            let trunc_expr = match dt.as_str() {
                "DATE" => format!(
                    "CASE
      WHEN DATE_DIFF(mx, mn, DAY) <= 90 THEN CAST(DATE_TRUNC({qcol}, DAY) AS STRING)
      WHEN DATE_DIFF(mx, mn, DAY) <= 365 THEN CAST(DATE_TRUNC({qcol}, WEEK) AS STRING)
      WHEN DATE_DIFF(mx, mn, DAY) <= 1825 THEN CAST(DATE_TRUNC({qcol}, MONTH) AS STRING)
      ELSE CAST(DATE_TRUNC({qcol}, YEAR) AS STRING)
    END"
                ),
                "DATETIME" => format!(
                    "CASE
      WHEN DATETIME_DIFF(mx, mn, DAY) <= 2 THEN FORMAT_DATETIME('%Y-%m-%d %H:00', DATETIME_TRUNC({qcol}, HOUR))
      WHEN DATETIME_DIFF(mx, mn, DAY) <= 90 THEN CAST(DATETIME_TRUNC({qcol}, DAY) AS STRING)
      WHEN DATETIME_DIFF(mx, mn, DAY) <= 365 THEN CAST(DATETIME_TRUNC({qcol}, WEEK) AS STRING)
      WHEN DATETIME_DIFF(mx, mn, DAY) <= 1825 THEN FORMAT_DATETIME('%Y-%m', DATETIME_TRUNC({qcol}, MONTH))
      ELSE FORMAT_DATETIME('%Y', DATETIME_TRUNC({qcol}, YEAR))
    END"
                ),
                _ => format!(
                    "CASE
      WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 2 THEN FORMAT_TIMESTAMP('%Y-%m-%d %H:00', TIMESTAMP_TRUNC({qcol}, HOUR))
      WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 90 THEN FORMAT_TIMESTAMP('%Y-%m-%d', TIMESTAMP_TRUNC({qcol}, DAY))
      WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 365 THEN FORMAT_TIMESTAMP('%Y-%m-%d', TIMESTAMP_TRUNC({qcol}, WEEK))
      WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 1825 THEN FORMAT_TIMESTAMP('%Y-%m', TIMESTAMP_TRUNC({qcol}, MONTH))
      ELSE FORMAT_TIMESTAMP('%Y', TIMESTAMP_TRUNC({qcol}, YEAR))
    END"
                ),
            };
            let gran_expr = match dt.as_str() {
                "DATE" => "CASE WHEN DATE_DIFF(mx, mn, DAY) <= 90 THEN 'DAY' WHEN DATE_DIFF(mx, mn, DAY) <= 365 THEN 'WEEK' WHEN DATE_DIFF(mx, mn, DAY) <= 1825 THEN 'MONTH' ELSE 'YEAR' END",
                "DATETIME" => "CASE WHEN DATETIME_DIFF(mx, mn, DAY) <= 2 THEN 'HOUR' WHEN DATETIME_DIFF(mx, mn, DAY) <= 90 THEN 'DAY' WHEN DATETIME_DIFF(mx, mn, DAY) <= 365 THEN 'WEEK' WHEN DATETIME_DIFF(mx, mn, DAY) <= 1825 THEN 'MONTH' ELSE 'YEAR' END",
                _ => "CASE WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 2 THEN 'HOUR' WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 90 THEN 'DAY' WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 365 THEN 'WEEK' WHEN TIMESTAMP_DIFF(mx, mn, DAY) <= 1825 THEN 'MONTH' ELSE 'YEAR' END",
            };
            format!(
                "{base_cte},
__bounds AS (
  SELECT MIN({qcol}) AS mn, MAX({qcol}) AS mx
  FROM __eda_base
  WHERE {qcol} IS NOT NULL
)
SELECT
  {trunc_expr} AS bucket,
  ANY_VALUE({gran_expr}) AS granularity,
  COUNT(*) AS cnt
FROM __eda_base, __bounds
WHERE {qcol} IS NOT NULL
GROUP BY bucket
ORDER BY bucket ASC
LIMIT 200"
            )
        }
        DrilldownQueryKind::TopCategories => {
            let val_expr = if col.data_type.eq_ignore_ascii_case("JSON") {
                format!("JSON_TYPE({qcol})")
            } else if col.data_type.eq_ignore_ascii_case("GEOGRAPHY") {
                format!("ST_GEOMETRYTYPE({qcol})")
            } else {
                to_display_string_expr(&qcol, &col.data_type)
            };
            if scope.approximate {
                format!(
                    "{base_cte}
SELECT item.value AS val, item.count AS cnt
FROM (
  SELECT APPROX_TOP_COUNT({val_expr}, 20) AS items
  FROM __eda_base
  WHERE {qcol} IS NOT NULL
), UNNEST(items) AS item"
                )
            } else {
                format!(
                    "{base_cte}
SELECT {val_expr} AS val, COUNT(*) AS cnt
FROM __eda_base
WHERE {qcol} IS NOT NULL
GROUP BY val
ORDER BY cnt DESC
LIMIT 20"
                )
            }
        }
    };

    Ok((kind, sql))
}

fn get_cell<'a>(
    idx_map: &HashMap<String, usize>,
    row: &'a [Value],
    key: &str,
) -> Option<&'a Value> {
    idx_map.get(key).copied().and_then(|i| row.get(i))
}

pub fn parse_histogram_rows(rows: &[Vec<Value>], schema: &[ColumnSchema]) -> Vec<HistogramBin> {
    let idx_map: HashMap<String, usize> = schema
        .iter()
        .enumerate()
        .map(|(i, c)| (c.name.to_ascii_lowercase(), i))
        .collect();

    let mut mn: Option<f64> = None;
    let mut mx: Option<f64> = None;
    let mut counts_by_bin: HashMap<usize, u64> = HashMap::new();

    for r in rows {
        let bin_idx = val_to_u64(get_cell(&idx_map, r, "bin_idx")).unwrap_or(0) as usize;
        let cnt = val_to_u64(get_cell(&idx_map, r, "cnt")).unwrap_or(0);
        if mn.is_none() {
            mn = val_to_f64(get_cell(&idx_map, r, "mn"));
        }
        if mx.is_none() {
            mx = val_to_f64(get_cell(&idx_map, r, "mx"));
        }
        counts_by_bin.insert(bin_idx, cnt);
    }

    let (Some(min_v), Some(max_v)) = (mn, mx) else {
        return Vec::new();
    };
    if (max_v - min_v).abs() < f64::EPSILON {
        return vec![HistogramBin {
            low: min_v,
            high: max_v,
            count: counts_by_bin.values().sum(),
        }];
    }

    let num_bins = 20_usize;
    let width = (max_v - min_v) / num_bins as f64;
    (0..num_bins)
        .map(|i| HistogramBin {
            low: min_v + (i as f64) * width,
            high: if i + 1 == num_bins {
                max_v
            } else {
                min_v + ((i + 1) as f64) * width
            },
            count: counts_by_bin.get(&i).copied().unwrap_or(0),
        })
        .collect()
}

pub fn parse_top_category_rows(
    rows: &[Vec<Value>],
    schema: &[ColumnSchema],
    non_null_count: u64,
) -> (Vec<CategoryFrequency>, u64) {
    let idx_map: HashMap<String, usize> = schema
        .iter()
        .enumerate()
        .map(|(i, c)| (c.name.to_ascii_lowercase(), i))
        .collect();

    let mut items = Vec::with_capacity(rows.len());
    let mut sum_top: u64 = 0;
    for r in rows {
        let val = val_to_string(get_cell(&idx_map, r, "val")).unwrap_or_else(|| "NULL".to_string());
        let cnt = val_to_u64(get_cell(&idx_map, r, "cnt")).unwrap_or(0);
        sum_top += cnt;
        let pct = if non_null_count > 0 {
            (cnt as f64 / non_null_count as f64) * 100.0
        } else {
            0.0
        };
        items.push(CategoryFrequency {
            value: val,
            count: cnt,
            pct,
        });
    }
    let other = non_null_count.saturating_sub(sum_top);
    (items, other)
}

pub fn parse_time_series_rows(
    rows: &[Vec<Value>],
    schema: &[ColumnSchema],
) -> (Vec<TimeSeriesBucket>, Option<String>) {
    let idx_map: HashMap<String, usize> = schema
        .iter()
        .enumerate()
        .map(|(i, c)| (c.name.to_ascii_lowercase(), i))
        .collect();

    let mut granularity = None;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        if granularity.is_none() {
            granularity = val_to_string(get_cell(&idx_map, r, "granularity"));
        }
        if let Some(bucket) = val_to_string(get_cell(&idx_map, r, "bucket")) {
            let count = val_to_u64(get_cell(&idx_map, r, "cnt")).unwrap_or(0);
            out.push(TimeSeriesBucket { bucket, count });
        }
    }
    (out, granularity)
}

pub fn build_eject_sql(
    source: &EdaSource,
    resource_type: &str,
    scope: &EdaScope,
    filters: &[EdaFilter],
    kind: &EdaEjectSqlKind,
) -> Result<String, AppError> {
    let mut extra_filters = filters.to_vec();

    match kind {
        EdaEjectSqlKind::FilteredData => {
            if let EdaSource::Table {
                project_id,
                dataset_id,
                table_name,
                ..
            } = source
            {
                let fqn = format!(
                    "`{}.{}.{}`",
                    project_id.replace('`', ""),
                    dataset_id.replace('`', ""),
                    table_name.replace('`', "")
                );
                let sample_sql = match scope.sampling {
                    EdaSamplingConfig::TableSample { percent }
                        if resource_type.eq_ignore_ascii_case("TABLE") && percent > 0.0 =>
                    {
                        format!(" TABLESAMPLE SYSTEM ({} PERCENT)", percent.clamp(0.01, 100.0))
                    }
                    _ => String::new(),
                };
                let where_clauses = collect_where_clauses(scope, &extra_filters);
                let where_sql = if where_clauses.is_empty() {
                    String::new()
                } else {
                    format!("\nWHERE {}", where_clauses.join("\n  AND "))
                };
                let limit = match scope.sampling {
                    EdaSamplingConfig::RowLimit { limit } if limit > 0 => limit,
                    _ => 200,
                };
                return Ok(format!(
                    "SELECT *\nFROM {fqn}{sample_sql}{where_sql}\nLIMIT {limit};"
                ));
            }
            let base = build_base_cte(source, resource_type, scope, &extra_filters)?;
            Ok(format!("{base}\nSELECT *\nFROM __eda_base\nLIMIT 200;"))
        }
        EdaEjectSqlKind::ColumnProfile { column_path } => {
            let base = build_base_cte(source, resource_type, scope, &extra_filters)?;
            let qcol = quote_column_path(column_path);
            Ok(format!(
                "{base}\nSELECT\n  {qcol} AS value,\n  COUNT(*) AS row_count\nFROM __eda_base\nGROUP BY 1\nORDER BY row_count DESC\nLIMIT 100;"
            ))
        }
        EdaEjectSqlKind::AnomalyRows {
            column_path,
            anomaly_kind,
        } => {
            let qcol = quote_column_path(column_path);
            let anomaly_pred = match anomaly_kind {
                QualityAlertKind::AllNull | QualityAlertKind::HighNull => {
                    format!("{qcol} IS NULL")
                }
                QualityAlertKind::EmptyStrings => format!("{qcol} = ''"),
                QualityAlertKind::WhitespacePadding => {
                    format!("{qcol} != '' AND {qcol} != TRIM({qcol})")
                }
                QualityAlertKind::SentinelValues => format!(
                    "LOWER(TRIM(CAST({qcol} AS STRING))) IN ('n/a', 'na', 'null', 'none', 'unknown', 'tbd', '-', '--', '-1', '-99', '-999', '-9999', '999999', '1970-01-01', '9999-12-31')"
                ),
                QualityAlertKind::ConstantValue
                | QualityAlertKind::HighCardinality
                | QualityAlertKind::PotentialDuplicateKey
                | QualityAlertKind::NumericOutliers => format!("{qcol} IS NOT NULL"),
            };

            if let EdaSource::Table {
                project_id,
                dataset_id,
                table_name,
                ..
            } = source
            {
                let fqn = format!(
                    "`{}.{}.{}`",
                    project_id.replace('`', ""),
                    dataset_id.replace('`', ""),
                    table_name.replace('`', "")
                );
                let mut clauses = collect_where_clauses(scope, &extra_filters);
                clauses.push(anomaly_pred);
                return Ok(format!(
                    "SELECT *\nFROM {fqn}\nWHERE {}\nLIMIT 200;",
                    clauses.join("\n  AND ")
                ));
            }
            extra_filters.clear();
            let base = build_base_cte(source, resource_type, scope, filters)?;
            Ok(format!(
                "{base}\nSELECT *\nFROM __eda_base\nWHERE {anomaly_pred}\nLIMIT 200;"
            ))
        }
        EdaEjectSqlKind::GroupBy { request } => {
            let sql = build_group_by_sql(source, resource_type, scope, &extra_filters, request)?;
            Ok(format!("{sql};"))
        }
    }
}

fn sanitize_sql_alias_raw(raw: &str, fallback: &str) -> String {
    let mut cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    while cleaned.contains("__") {
        cleaned = cleaned.replace("__", "_");
    }
    let cleaned = cleaned.trim_matches('_').to_string();
    let base = if cleaned.is_empty() {
        fallback.to_string()
    } else if cleaned.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        format!("_{cleaned}")
    } else {
        cleaned
    };
    base.chars().take(64).collect()
}

fn is_non_orderable_bq_type(dt: &str) -> bool {
    let upper = dt.trim().to_ascii_uppercase();
    is_struct_bq_type(&upper)
        || upper.starts_with("ARRAY")
        || upper.starts_with("RANGE")
        || upper == "JSON"
        || upper == "GEOGRAPHY"
}

fn time_grain_expr(qcol: &str, data_type: &str, grain: &str) -> String {
    let dt = data_type.trim().to_ascii_uppercase();
    let g = grain.trim().to_ascii_uppercase();
    match dt.as_str() {
        "DATE" => {
            let unit = match g.as_str() {
                "WEEK" => "WEEK",
                "MONTH" => "MONTH",
                "YEAR" => "YEAR",
                _ => "DAY",
            };
            format!("CAST(DATE_TRUNC({qcol}, {unit}) AS STRING)")
        }
        "DATETIME" => match g.as_str() {
            "HOUR" => format!("FORMAT_DATETIME('%Y-%m-%d %H:00', DATETIME_TRUNC({qcol}, HOUR))"),
            "WEEK" => format!("CAST(DATETIME_TRUNC({qcol}, WEEK) AS STRING)"),
            "MONTH" => format!("FORMAT_DATETIME('%Y-%m', DATETIME_TRUNC({qcol}, MONTH))"),
            "YEAR" => format!("FORMAT_DATETIME('%Y', DATETIME_TRUNC({qcol}, YEAR))"),
            _ => format!("CAST(DATETIME_TRUNC({qcol}, DAY) AS STRING)"),
        },
        _ => match g.as_str() {
            "HOUR" => format!("FORMAT_TIMESTAMP('%Y-%m-%d %H:00', TIMESTAMP_TRUNC({qcol}, HOUR))"),
            "WEEK" => format!("FORMAT_TIMESTAMP('%Y-W%W', TIMESTAMP_TRUNC({qcol}, WEEK))"),
            "MONTH" => format!("FORMAT_TIMESTAMP('%Y-%m', TIMESTAMP_TRUNC({qcol}, MONTH))"),
            "YEAR" => format!("FORMAT_TIMESTAMP('%Y', TIMESTAMP_TRUNC({qcol}, YEAR))"),
            _ => format!("FORMAT_TIMESTAMP('%Y-%m-%d', TIMESTAMP_TRUNC({qcol}, DAY))"),
        },
    }
}

pub fn build_group_by_sql(
    source: &EdaSource,
    resource_type: &str,
    scope: &EdaScope,
    filters: &[EdaFilter],
    req: &EdaGroupByRequest,
) -> Result<String, AppError> {
    if req.metrics.is_empty() {
        return Err(AppError::Config(
            "Select at least one aggregation metric.".to_string(),
        ));
    }

    let base_cte = build_base_cte(source, resource_type, scope, filters)?;
    let mut select_exprs: Vec<String> = Vec::new();
    let mut used_aliases: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut output_aliases: Vec<String> = Vec::new();

    let mut alloc_alias = |preferred: &str, fallback: &str| -> String {
        let base = sanitize_sql_alias_raw(preferred, fallback);
        let mut candidate = base.clone();
        let mut n = 2;
        while used_aliases.contains(&candidate.to_ascii_lowercase()) {
            candidate = format!("{base}_{n}");
            n += 1;
        }
        used_aliases.insert(candidate.to_ascii_lowercase());
        candidate
    };

    for (idx, dim) in req.dimensions.iter().enumerate() {
        let qcol = quote_column_path(&dim.column_path);
        let expr = if let Some(ref grain) = dim.time_grain {
            if is_temporal_bq_type(&dim.data_type) {
                time_grain_expr(&qcol, &dim.data_type, grain)
            } else {
                to_display_string_expr(&qcol, &dim.data_type)
            }
        } else if is_non_orderable_bq_type(&dim.data_type) {
            to_display_string_expr(&qcol, &dim.data_type)
        } else {
            qcol
        };

        let leaf = dim
            .column_path
            .split('.')
            .next_back()
            .unwrap_or(&dim.column_path);
        let raw_alias = match dim.time_grain {
            Some(ref grain) => format!("{leaf}_{}", grain.to_ascii_lowercase()),
            None => leaf.to_string(),
        };
        let alias = alloc_alias(&raw_alias, &format!("dim_{}", idx + 1));
        select_exprs.push(format!("{expr} AS {}", quote_ident(&alias)));
        output_aliases.push(alias);
    }

    let first_metric_idx = req.dimensions.len();
    for (idx, metric) in req.metrics.iter().enumerate() {
        let alias = alloc_alias(&metric.alias, &format!("metric_{}", idx + 1));
        let col_path = metric.column_path.as_deref().unwrap_or("");
        let data_type = metric.data_type.as_deref().unwrap_or("STRING");

        let expr = match metric.func {
            EdaAggFunc::CountRows => "COUNT(*)".to_string(),
            EdaAggFunc::CountNonNull => {
                if col_path.is_empty() {
                    return Err(AppError::Config(
                        "COUNT requires a column.".to_string(),
                    ));
                }
                format!("COUNT({})", quote_column_path(col_path))
            }
            EdaAggFunc::CountDistinct => {
                if col_path.is_empty() {
                    return Err(AppError::Config(
                        "COUNT DISTINCT requires a column.".to_string(),
                    ));
                }
                let qcol = quote_column_path(col_path);
                let direct_ok = is_numeric_bq_type(data_type)
                    || is_string_bq_type(data_type)
                    || is_temporal_bq_type(data_type)
                    || is_bool_bq_type(data_type);
                let target = if direct_ok {
                    qcol
                } else {
                    to_display_string_expr(&qcol, data_type)
                };
                if scope.approximate {
                    format!("APPROX_COUNT_DISTINCT({target})")
                } else {
                    format!("COUNT(DISTINCT {target})")
                }
            }
            EdaAggFunc::Sum => {
                if col_path.is_empty() {
                    return Err(AppError::Config("SUM requires a column.".to_string()));
                }
                format!("SUM(SAFE_CAST({} AS FLOAT64))", quote_column_path(col_path))
            }
            EdaAggFunc::Avg => {
                if col_path.is_empty() {
                    return Err(AppError::Config("AVG requires a column.".to_string()));
                }
                format!("AVG(SAFE_CAST({} AS FLOAT64))", quote_column_path(col_path))
            }
            EdaAggFunc::Min => {
                if col_path.is_empty() {
                    return Err(AppError::Config("MIN requires a column.".to_string()));
                }
                let qcol = quote_column_path(col_path);
                if is_non_orderable_bq_type(data_type) {
                    format!("MIN({})", to_display_string_expr(&qcol, data_type))
                } else {
                    format!("MIN({qcol})")
                }
            }
            EdaAggFunc::Max => {
                if col_path.is_empty() {
                    return Err(AppError::Config("MAX requires a column.".to_string()));
                }
                let qcol = quote_column_path(col_path);
                if is_non_orderable_bq_type(data_type) {
                    format!("MAX({})", to_display_string_expr(&qcol, data_type))
                } else {
                    format!("MAX({qcol})")
                }
            }
        };

        select_exprs.push(format!("{expr} AS {}", quote_ident(&alias)));
        output_aliases.push(alias);
    }

    let group_clause = if req.dimensions.is_empty() {
        String::new()
    } else {
        let ordinals: Vec<String> = (1..=req.dimensions.len()).map(|i| i.to_string()).collect();
        format!("\nGROUP BY {}", ordinals.join(", "))
    };

    let order_target = req
        .order_by_alias
        .as_deref()
        .and_then(|wanted| {
            output_aliases
                .iter()
                .find(|a| a.eq_ignore_ascii_case(wanted))
                .or_else(|| {
                    let sanitized = sanitize_sql_alias_raw(wanted, "");
                    output_aliases
                        .iter()
                        .find(|a| a.eq_ignore_ascii_case(&sanitized))
                })
        })
        .or_else(|| output_aliases.get(first_metric_idx))
        .or_else(|| output_aliases.first())
        .cloned();

    let order_clause = if let Some(alias) = order_target {
        let dir = if req.order_desc { "DESC" } else { "ASC" };
        format!("\nORDER BY {} {dir}", quote_ident(&alias))
    } else {
        String::new()
    };

    let limit = req.limit.clamp(1, 500);
    Ok(format!(
        "{base_cte}\nSELECT\n  {}\nFROM __eda_base{group_clause}{order_clause}\nLIMIT {limit}",
        select_exprs.join(",\n  ")
    ))
}

pub fn build_preview_sql(
    source: &EdaSource,
    resource_type: &str,
    scope: &EdaScope,
    filters: &[EdaFilter],
    columns: &[EdaColumnDescriptor],
    limit: usize,
) -> Result<String, AppError> {
    let base_cte = build_base_cte(source, resource_type, scope, filters)?;
    let has_restricted = columns.iter().any(|c| c.is_restricted);
    let select_clause = if !has_restricted || columns.is_empty() {
        "*".to_string()
    } else {
        let mut used = std::collections::HashSet::new();
        let mut exprs = Vec::new();
        for (idx, col) in columns.iter().filter(|c| !c.is_restricted).enumerate() {
            let qcol = quote_column_path(&col.column_path);
            if col.is_nested_leaf {
                let raw = col.column_path.replace('.', "_");
                let mut alias = sanitize_sql_alias_raw(&raw, &format!("col_{idx}"));
                let mut n = 2;
                while used.contains(&alias.to_ascii_lowercase()) {
                    alias = format!("{alias}_{n}");
                    n += 1;
                }
                used.insert(alias.to_ascii_lowercase());
                exprs.push(format!("{qcol} AS {}", quote_ident(&alias)));
            } else {
                used.insert(col.column_path.to_ascii_lowercase());
                exprs.push(qcol);
            }
        }
        if exprs.is_empty() {
            return Err(AppError::Config(
                "All columns in this object are restricted by policy tags.".to_string(),
            ));
        }
        exprs.join(",\n  ")
    };

    let clamped = limit.clamp(1, 200);
    Ok(format!(
        "{base_cte}\nSELECT\n  {select_clause}\nFROM __eda_base\nLIMIT {clamped}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_table_source() -> EdaSource {
        EdaSource::Table {
            project_id: "acme-prod".into(),
            dataset_id: "sales".into(),
            table_name: "orders".into(),
            resource_type_hint: None,
        }
    }

    #[test]
    fn emits_tablesample_for_tables_and_never_for_views() {
        let scope = EdaScope {
            mode: crate::eda::EdaExecutionMode::Remote,
            sampling: EdaSamplingConfig::TableSample { percent: 5.0 },
            partition_filter: Some(EdaPartitionFilter {
                column: "order_date".into(),
                field_type: "DATE".into(),
                start: Some("2026-12-01".into()),
                end: Some("2026-12-15".into()),
            }),
            approximate: true,
        };
        let cols = vec![
            EdaColumnDescriptor {
                column_path: "amount".into(),
                display_name: "amount".into(),
                data_type: "NUMERIC".into(),
                mode: "NULLABLE".into(),
                description: None,
                is_partition_column: false,
                partition_kind: None,
                cluster_order: None,
                is_restricted: false,
                is_nested_leaf: false,
                array_element_type: None,
            },
            EdaColumnDescriptor {
                column_path: "tags".into(),
                display_name: "tags".into(),
                data_type: "ARRAY<STRING>".into(),
                mode: "REPEATED".into(),
                description: None,
                is_partition_column: false,
                partition_kind: None,
                cluster_order: None,
                is_restricted: false,
                is_nested_leaf: false,
                array_element_type: Some("STRING".into()),
            },
        ];

        let table_sql =
            build_profile_batch_sql(&sample_table_source(), "TABLE", &scope, &[], &cols).unwrap();
        assert!(table_sql.contains("TABLESAMPLE SYSTEM (5 PERCENT)"));
        assert!(table_sql.contains("`order_date` >= DATE '2026-12-01'"));
        assert!(table_sql.contains("APPROX_QUANTILES(SAFE_CAST(`amount` AS FLOAT64), 100)"));
        assert!(table_sql.contains("ARRAY_LENGTH(`tags`)"));

        // View must NOT emit TABLESAMPLE SYSTEM
        let view_sql =
            build_profile_batch_sql(&sample_table_source(), "VIEW", &scope, &[], &cols).unwrap();
        assert!(!view_sql.contains("TABLESAMPLE"));
    }

    #[test]
    fn switches_between_approx_and_exact_distinct() {
        let mut scope = EdaScope {
            mode: crate::eda::EdaExecutionMode::Remote,
            sampling: EdaSamplingConfig::Full,
            partition_filter: None,
            approximate: false,
        };
        let cols = vec![EdaColumnDescriptor {
            column_path: "status".into(),
            display_name: "status".into(),
            data_type: "STRING".into(),
            mode: "NULLABLE".into(),
            description: None,
            is_partition_column: false,
            partition_kind: None,
            cluster_order: None,
            is_restricted: false,
            is_nested_leaf: false,
            array_element_type: None,
        }];
        let exact_sql =
            build_profile_batch_sql(&sample_table_source(), "TABLE", &scope, &[], &cols).unwrap();
        assert!(exact_sql.contains("COUNT(DISTINCT `status`) AS c0_dist"));

        scope.approximate = true;
        let approx_sql =
            build_profile_batch_sql(&sample_table_source(), "TABLE", &scope, &[], &cols).unwrap();
        assert!(approx_sql.contains("APPROX_COUNT_DISTINCT(`status`) AS c0_dist"));
    }

    #[test]
    fn builds_clean_eject_sql_for_anomalies_and_query_sources() {
        let scope = EdaScope {
            mode: crate::eda::EdaExecutionMode::Remote,
            sampling: EdaSamplingConfig::RowLimit { limit: 10_000 },
            partition_filter: None,
            approximate: true,
        };
        let eject = build_eject_sql(
            &sample_table_source(),
            "TABLE",
            &scope,
            &[],
            &EdaEjectSqlKind::AnomalyRows {
                column_path: "email".into(),
                anomaly_kind: QualityAlertKind::WhitespacePadding,
            },
        )
        .unwrap();
        assert!(eject.contains("`email` != '' AND `email` != TRIM(`email`)"));
        assert!(eject.contains("LIMIT 200;"));
    }

    #[test]
    fn unnest_array_of_structs_uses_to_json_string_instead_of_cast() {
        let scope = EdaScope {
            mode: crate::eda::EdaExecutionMode::Remote,
            sampling: EdaSamplingConfig::Full,
            partition_filter: None,
            approximate: true,
        };
        let col = EdaColumnDescriptor {
            column_path: "content.parts".into(),
            display_name: "content.parts".into(),
            data_type: "ARRAY<RECORD>".into(),
            mode: "REPEATED".into(),
            description: None,
            is_partition_column: false,
            partition_kind: None,
            cluster_order: None,
            is_restricted: false,
            is_nested_leaf: true,
            array_element_type: Some("RECORD".into()),
        };
        let (kind, sql) =
            build_drilldown_sql(&sample_table_source(), "VIEW", &scope, &[], &col, true).unwrap();
        assert!(matches!(kind, DrilldownQueryKind::UnnestedArrayTopCategories));
        assert!(sql.contains("SELECT TO_JSON_STRING(__elem) AS val"));
        assert!(!sql.contains("CAST(__elem AS STRING)"));
    }

    #[test]
    fn interval_and_range_columns_cast_before_approx_count_distinct() {
        let scope = EdaScope {
            mode: crate::eda::EdaExecutionMode::Remote,
            sampling: EdaSamplingConfig::Full,
            partition_filter: None,
            approximate: true,
        };
        let cols = vec![
            EdaColumnDescriptor {
                column_path: "dur".into(),
                display_name: "dur".into(),
                data_type: "INTERVAL".into(),
                mode: "NULLABLE".into(),
                description: None,
                is_partition_column: false,
                partition_kind: None,
                cluster_order: None,
                is_restricted: false,
                is_nested_leaf: false,
                array_element_type: None,
            },
            EdaColumnDescriptor {
                column_path: "valid_window".into(),
                display_name: "valid_window".into(),
                data_type: "RANGE<DATE>".into(),
                mode: "NULLABLE".into(),
                description: None,
                is_partition_column: false,
                partition_kind: None,
                cluster_order: None,
                is_restricted: false,
                is_nested_leaf: false,
                array_element_type: None,
            },
        ];
        let sql =
            build_profile_batch_sql(&sample_table_source(), "TABLE", &scope, &[], &cols).unwrap();
        assert!(sql.contains("APPROX_COUNT_DISTINCT(CAST(`dur` AS STRING)) AS c0_dist"));
        assert!(sql.contains("APPROX_TOP_COUNT(CAST(`dur` AS STRING), 5) AS c0_top"));
        assert!(!sql.contains("APPROX_COUNT_DISTINCT(`dur`)"));
        assert!(sql.contains(
            "APPROX_COUNT_DISTINCT(TO_JSON_STRING(`valid_window`)) AS c1_dist"
        ));
    }

    #[test]
    fn builds_group_by_sql_with_time_grain_approx_and_non_groupable_dims() {
        let scope = EdaScope {
            mode: crate::eda::EdaExecutionMode::Remote,
            sampling: EdaSamplingConfig::TableSample { percent: 10.0 },
            partition_filter: None,
            approximate: true,
        };
        let req = EdaGroupByRequest {
            dimensions: vec![
                crate::eda::EdaGroupByDimension {
                    column_path: "created_at".into(),
                    data_type: "TIMESTAMP".into(),
                    time_grain: Some("DAY".into()),
                },
                crate::eda::EdaGroupByDimension {
                    column_path: "payload".into(),
                    data_type: "JSON".into(),
                    time_grain: None,
                },
            ],
            metrics: vec![
                crate::eda::EdaGroupByMetric {
                    id: "m1".into(),
                    func: EdaAggFunc::CountRows,
                    column_path: None,
                    data_type: None,
                    alias: "row_count".into(),
                },
                crate::eda::EdaGroupByMetric {
                    id: "m2".into(),
                    func: EdaAggFunc::CountDistinct,
                    column_path: Some("user_id".into()),
                    data_type: Some("STRING".into()),
                    alias: "uniq_users".into(),
                },
            ],
            order_by_alias: Some("row_count".into()),
            order_desc: true,
            limit: 50,
        };

        let sql = build_group_by_sql(&sample_table_source(), "TABLE", &scope, &[], &req).unwrap();
        assert!(sql.contains("TIMESTAMP_TRUNC(`created_at`, DAY)"));
        assert!(sql.contains("TO_JSON_STRING(`payload`)"));
        assert!(sql.contains("APPROX_COUNT_DISTINCT(`user_id`) AS `uniq_users`"));
        assert!(sql.contains("GROUP BY 1, 2"));
        assert!(sql.contains("ORDER BY `row_count` DESC"));
        assert!(sql.contains("LIMIT 50"));

        let ejected = build_eject_sql(
            &sample_table_source(),
            "TABLE",
            &scope,
            &[],
            &EdaEjectSqlKind::GroupBy { request: req },
        )
        .unwrap();
        assert!(ejected.ends_with(';'));
    }

    #[test]
    fn builds_preview_sql_excluding_restricted_columns() {
        let scope = EdaScope {
            mode: crate::eda::EdaExecutionMode::Remote,
            sampling: EdaSamplingConfig::Full,
            partition_filter: None,
            approximate: true,
        };
        let cols = vec![
            EdaColumnDescriptor {
                column_path: "id".into(),
                display_name: "id".into(),
                data_type: "INT64".into(),
                mode: "REQUIRED".into(),
                description: None,
                is_partition_column: false,
                partition_kind: None,
                cluster_order: None,
                is_restricted: false,
                is_nested_leaf: false,
                array_element_type: None,
            },
            EdaColumnDescriptor {
                column_path: "user.ssn".into(),
                display_name: "user.ssn".into(),
                data_type: "STRING".into(),
                mode: "NULLABLE".into(),
                description: None,
                is_partition_column: false,
                partition_kind: None,
                cluster_order: None,
                is_restricted: true,
                is_nested_leaf: true,
                array_element_type: None,
            },
        ];
        let sql = build_preview_sql(&sample_table_source(), "TABLE", &scope, &[], &cols, 50).unwrap();
        assert!(sql.contains("`id`"));
        assert!(!sql.contains("ssn"));
        assert!(sql.contains("LIMIT 50"));
    }
}

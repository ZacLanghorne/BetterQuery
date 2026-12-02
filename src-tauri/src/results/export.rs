use crate::error::AppError;
use crate::results::BufferedResult;
use serde_json::Value;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

pub fn export_to_csv(result: &BufferedResult, path: &Path) -> Result<usize, AppError> {
    let file = File::create(path).map_err(|e| {
        AppError::Internal(format!("Failed to create CSV file {}: {e}", path.display()))
    })?;
    let mut writer = csv::Writer::from_writer(BufWriter::new(file));

    let headers: Vec<&str> = result.schema.iter().map(|c| c.name.as_str()).collect();
    writer
        .write_record(&headers)
        .map_err(|e| AppError::Internal(format!("Failed writing CSV header: {e}")))?;

    for row in &result.rows {
        let cells: Vec<String> = (0..result.schema.len())
            .map(|idx| cell_to_csv_string(row.get(idx)))
            .collect();
        writer
            .write_record(&cells)
            .map_err(|e| AppError::Internal(format!("Failed writing CSV row: {e}")))?;
    }

    writer
        .flush()
        .map_err(|e| AppError::Internal(format!("Failed flushing CSV file: {e}")))?;
    Ok(result.rows.len())
}

pub fn export_to_json(
    result: &BufferedResult,
    path: &Path,
    ndjson: bool,
) -> Result<usize, AppError> {
    let file = File::create(path).map_err(|e| {
        AppError::Internal(format!("Failed to create JSON file {}: {e}", path.display()))
    })?;
    let mut writer = BufWriter::new(file);

    if !ndjson {
        writer
            .write_all(b"[\n")
            .map_err(|e| AppError::Internal(format!("Failed writing JSON start: {e}")))?;
    }

    let row_count = result.rows.len();
    for (row_idx, row) in result.rows.iter().enumerate() {
        let mut obj = serde_json::Map::with_capacity(result.schema.len());
        for (col_idx, col) in result.schema.iter().enumerate() {
            let val = row.get(col_idx).cloned().unwrap_or(Value::Null);
            obj.insert(col.name.clone(), val);
        }
        let line = serde_json::to_string(&Value::Object(obj))?;
        if ndjson {
            writer
                .write_all(line.as_bytes())
                .and_then(|_| writer.write_all(b"\n"))
                .map_err(|e| AppError::Internal(format!("Failed writing NDJSON row: {e}")))?;
        } else {
            writer
                .write_all(b"  ")
                .and_then(|_| writer.write_all(line.as_bytes()))
                .and_then(|_| {
                    if row_idx + 1 < row_count {
                        writer.write_all(b",\n")
                    } else {
                        writer.write_all(b"\n")
                    }
                })
                .map_err(|e| AppError::Internal(format!("Failed writing JSON array row: {e}")))?;
        }
    }

    if !ndjson {
        writer
            .write_all(b"]\n")
            .map_err(|e| AppError::Internal(format!("Failed writing JSON end: {e}")))?;
    }

    writer
        .flush()
        .map_err(|e| AppError::Internal(format!("Failed flushing JSON file: {e}")))?;
    Ok(row_count)
}

fn cell_to_csv_string(val: Option<&Value>) -> String {
    match val {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(other) => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bigquery::types::ColumnSchema;
    use serde_json::json;

    fn sample_50k_export_result() -> BufferedResult {
        let schema = vec![
            ColumnSchema {
                name: "id".into(),
                field_type: "INT64".into(),
                mode: "REQUIRED".into(),
                fields: vec![],
            },
            ColumnSchema {
                name: "payload".into(),
                field_type: "RECORD".into(),
                mode: "NULLABLE".into(),
                fields: vec![],
            },
        ];
        let rows = (0..50_000)
            .map(|i| {
                let payload = if i % 5 == 0 {
                    Value::Null
                } else {
                    json!({ "idx": i, "items": [i, i + 1] })
                };
                vec![json!(i), payload]
            })
            .collect();

        BufferedResult {
            result_id: "res_export".into(),
            tab_id: "tab_1".into(),
            schema,
            rows,
            total_rows: 50_000,
            truncated: false,
        }
    }

    #[test]
    fn streams_50k_rows_to_csv_json_and_ndjson() {
        let res = sample_50k_export_result();
        let dir = std::env::temp_dir().join("betterquery_m2_export_tests");
        std::fs::create_dir_all(&dir).expect("temp dir");

        let csv_path = dir.join("out.csv");
        let csv_count = export_to_csv(&res, &csv_path).expect("csv export");
        assert_eq!(csv_count, 50_000);
        let csv_text = std::fs::read_to_string(&csv_path).expect("read csv");
        assert!(csv_text.starts_with("id,payload"));
        assert_eq!(csv_text.lines().count(), 50_001);

        let json_path = dir.join("out.json");
        let json_count = export_to_json(&res, &json_path, false).expect("json export");
        assert_eq!(json_count, 50_000);
        let json_text = std::fs::read_to_string(&json_path).expect("read json");
        let parsed: Vec<Value> = serde_json::from_str(&json_text).expect("valid json array");
        assert_eq!(parsed.len(), 50_000);

        let ndjson_path = dir.join("out.ndjson");
        let ndjson_count = export_to_json(&res, &ndjson_path, true).expect("ndjson export");
        assert_eq!(ndjson_count, 50_000);
        let ndjson_text = std::fs::read_to_string(&ndjson_path).expect("read ndjson");
        assert_eq!(ndjson_text.lines().count(), 50_000);

        let _ = std::fs::remove_dir_all(&dir);
    }
}

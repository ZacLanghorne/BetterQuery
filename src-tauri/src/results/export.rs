use crate::bigquery::types::ColumnSchema;
use crate::error::AppError;
use crate::results::BufferedResult;
use serde_json::Value;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExportFormat {
    Csv,
    JsonArray,
    Ndjson,
}

enum StreamSink {
    Csv(Box<csv::Writer<BufWriter<File>>>),
    Json {
        writer: BufWriter<File>,
        ndjson: bool,
    },
}

/// Streams multiple row batches directly to CSV, JSON array, or NDJSON with constant memory.
pub struct ResultStreamWriter {
    sink: StreamSink,
    schema: Vec<ColumnSchema>,
    written_rows: usize,
}

impl ResultStreamWriter {
    pub fn create(
        path: &Path,
        schema: Vec<ColumnSchema>,
        format: ExportFormat,
    ) -> Result<Self, AppError> {
        let file = File::create(path).map_err(|e| {
            AppError::Internal(format!("Failed to create export file {}: {e}", path.display()))
        })?;
        let buf = BufWriter::new(file);

        let sink = match format {
            ExportFormat::Csv => {
                let mut writer = csv::Writer::from_writer(buf);
                let headers: Vec<&str> = schema.iter().map(|c| c.name.as_str()).collect();
                writer
                    .write_record(&headers)
                    .map_err(|e| AppError::Internal(format!("Failed writing CSV header: {e}")))?;
                StreamSink::Csv(Box::new(writer))
            }
            ExportFormat::JsonArray => {
                let mut writer = buf;
                writer
                    .write_all(b"[\n")
                    .map_err(|e| AppError::Internal(format!("Failed writing JSON start: {e}")))?;
                StreamSink::Json {
                    writer,
                    ndjson: false,
                }
            }
            ExportFormat::Ndjson => StreamSink::Json {
                writer: buf,
                ndjson: true,
            },
        };

        Ok(Self {
            sink,
            schema,
            written_rows: 0,
        })
    }

    pub fn write_rows(&mut self, rows: &[Vec<Value>]) -> Result<(), AppError> {
        match &mut self.sink {
            StreamSink::Csv(writer) => {
                for row in rows {
                    let cells: Vec<String> = (0..self.schema.len())
                        .map(|idx| cell_to_csv_string(row.get(idx)))
                        .collect();
                    writer
                        .write_record(&cells)
                        .map_err(|e| AppError::Internal(format!("Failed writing CSV row: {e}")))?;
                    self.written_rows += 1;
                }
            }
            StreamSink::Json { writer, ndjson } => {
                for row in rows {
                    let mut obj = serde_json::Map::with_capacity(self.schema.len());
                    for (col_idx, col) in self.schema.iter().enumerate() {
                        let val = row.get(col_idx).cloned().unwrap_or(Value::Null);
                        obj.insert(col.name.clone(), val);
                    }
                    let line = serde_json::to_string(&Value::Object(obj))?;
                    if *ndjson {
                        writer
                            .write_all(line.as_bytes())
                            .and_then(|_| writer.write_all(b"\n"))
                            .map_err(|e| {
                                AppError::Internal(format!("Failed writing NDJSON row: {e}"))
                            })?;
                    } else {
                        if self.written_rows > 0 {
                            writer.write_all(b",\n").map_err(|e| {
                                AppError::Internal(format!("Failed writing JSON separator: {e}"))
                            })?;
                        }
                        writer
                            .write_all(b"  ")
                            .and_then(|_| writer.write_all(line.as_bytes()))
                            .map_err(|e| {
                                AppError::Internal(format!("Failed writing JSON array row: {e}"))
                            })?;
                    }
                    self.written_rows += 1;
                }
            }
        }
        Ok(())
    }

    pub fn finish(mut self) -> Result<usize, AppError> {
        match &mut self.sink {
            StreamSink::Csv(writer) => {
                writer
                    .flush()
                    .map_err(|e| AppError::Internal(format!("Failed flushing CSV file: {e}")))?;
            }
            StreamSink::Json { writer, ndjson } => {
                if !*ndjson {
                    if self.written_rows > 0 {
                        writer.write_all(b"\n").map_err(|e| {
                            AppError::Internal(format!("Failed writing JSON newline: {e}"))
                        })?;
                    }
                    writer
                        .write_all(b"]\n")
                        .map_err(|e| AppError::Internal(format!("Failed writing JSON end: {e}")))?;
                }
                writer
                    .flush()
                    .map_err(|e| AppError::Internal(format!("Failed flushing JSON file: {e}")))?;
            }
        }
        Ok(self.written_rows)
    }
}

pub fn export_to_csv(result: &BufferedResult, path: &Path) -> Result<usize, AppError> {
    let mut writer = ResultStreamWriter::create(path, result.schema.clone(), ExportFormat::Csv)?;
    writer.write_rows(&result.rows)?;
    writer.finish()
}

pub fn export_to_json(
    result: &BufferedResult,
    path: &Path,
    ndjson: bool,
) -> Result<usize, AppError> {
    let format = if ndjson {
        ExportFormat::Ndjson
    } else {
        ExportFormat::JsonArray
    };
    let mut writer = ResultStreamWriter::create(path, result.schema.clone(), format)?;
    writer.write_rows(&result.rows)?;
    writer.finish()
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

    fn sample_schema() -> Vec<ColumnSchema> {
        vec![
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
        ]
    }

    fn make_rows(start: usize, count: usize) -> Vec<Vec<Value>> {
        (start..start + count)
            .map(|i| {
                let payload = if i % 5 == 0 {
                    Value::Null
                } else {
                    json!({ "idx": i, "items": [i, i + 1] })
                };
                vec![json!(i), payload]
            })
            .collect()
    }

    fn sample_50k_export_result() -> BufferedResult {
        BufferedResult {
            result_id: "res_export".into(),
            tab_id: "tab_1".into(),
            schema: sample_schema(),
            rows: make_rows(0, 50_000),
            total_rows: 50_000,
            truncated: false,
            remote_continuation: None,
        }
    }

    #[test]
    fn streams_50k_rows_to_csv_json_and_ndjson() {
        let res = sample_50k_export_result();
        let dir = std::env::temp_dir().join("betterquery_m2_export_tests");
        let _ = std::fs::remove_dir_all(&dir);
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

    #[test]
    fn streams_multi_batch_over_100k_rows_to_csv_json_and_ndjson() {
        let dir = std::env::temp_dir().join("betterquery_multi_batch_export_tests");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");

        let schema = sample_schema();
        let b1 = make_rows(0, 100_000);
        let b2 = make_rows(100_000, 15_000);
        let b3 = make_rows(115_000, 5_000);

        // CSV 120k across 3 batches
        let csv_path = dir.join("120k.csv");
        let mut csv_w =
            ResultStreamWriter::create(&csv_path, schema.clone(), ExportFormat::Csv).unwrap();
        csv_w.write_rows(&b1).unwrap();
        csv_w.write_rows(&b2).unwrap();
        csv_w.write_rows(&b3).unwrap();
        assert_eq!(csv_w.finish().unwrap(), 120_000);
        let csv_text = std::fs::read_to_string(&csv_path).unwrap();
        assert_eq!(csv_text.lines().count(), 120_001);

        // JSON array 120k across 3 batches
        let json_path = dir.join("120k.json");
        let mut json_w =
            ResultStreamWriter::create(&json_path, schema.clone(), ExportFormat::JsonArray).unwrap();
        json_w.write_rows(&b1).unwrap();
        json_w.write_rows(&b2).unwrap();
        json_w.write_rows(&b3).unwrap();
        assert_eq!(json_w.finish().unwrap(), 120_000);
        let json_text = std::fs::read_to_string(&json_path).unwrap();
        let parsed: Vec<Value> = serde_json::from_str(&json_text).unwrap();
        assert_eq!(parsed.len(), 120_000);
        assert_eq!(parsed[0]["id"], json!(0));
        assert_eq!(parsed[119_999]["id"], json!(119_999));

        // NDJSON 120k across 3 batches
        let ndjson_path = dir.join("120k.ndjson");
        let mut nd_w =
            ResultStreamWriter::create(&ndjson_path, schema.clone(), ExportFormat::Ndjson).unwrap();
        nd_w.write_rows(&b1).unwrap();
        nd_w.write_rows(&b2).unwrap();
        nd_w.write_rows(&b3).unwrap();
        assert_eq!(nd_w.finish().unwrap(), 120_000);
        let ndjson_text = std::fs::read_to_string(&ndjson_path).unwrap();
        assert_eq!(ndjson_text.lines().count(), 120_000);

        // Edge cases: empty (0 rows) and single row JSON array
        let empty_json = dir.join("empty.json");
        let empty_w =
            ResultStreamWriter::create(&empty_json, schema.clone(), ExportFormat::JsonArray).unwrap();
        assert_eq!(empty_w.finish().unwrap(), 0);
        let empty_parsed: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&empty_json).unwrap()).unwrap();
        assert!(empty_parsed.is_empty());

        let single_json = dir.join("single.json");
        let mut single_w =
            ResultStreamWriter::create(&single_json, schema, ExportFormat::JsonArray).unwrap();
        single_w.write_rows(&make_rows(7, 1)).unwrap();
        assert_eq!(single_w.finish().unwrap(), 1);
        let single_parsed: Vec<Value> =
            serde_json::from_str(&std::fs::read_to_string(&single_json).unwrap()).unwrap();
        assert_eq!(single_parsed.len(), 1);
        assert_eq!(single_parsed[0]["id"], json!(7));

        let _ = std::fs::remove_dir_all(&dir);
    }
}

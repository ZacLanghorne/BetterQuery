use crate::bigquery::types::{BqTableFieldSchema, BqTableRow};
use serde_json::{Map, Number, Value};

const JS_MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
const JS_MIN_SAFE_INT: i64 = -9_007_199_254_740_991;

pub fn decode_rows(schema_fields: &[BqTableFieldSchema], rows: &[BqTableRow]) -> Vec<Vec<Value>> {
    rows.iter()
        .map(|row| {
            schema_fields
                .iter()
                .enumerate()
                .map(|(idx, field)| {
                    let raw = row.f.get(idx).and_then(|c| c.v.as_ref());
                    decode_field_value(field, raw)
                })
                .collect()
        })
        .collect()
}

pub fn decode_field_value(field: &BqTableFieldSchema, raw: Option<&Value>) -> Value {
    let Some(val) = raw else {
        return Value::Null;
    };
    if val.is_null() {
        return Value::Null;
    }

    let mode = field.mode.as_deref().unwrap_or("NULLABLE");
    if mode.eq_ignore_ascii_case("REPEATED") {
        if let Some(arr) = val.as_array() {
            let items = arr
                .iter()
                .map(|elem| {
                    // BigQuery wraps each array element as {"v": <inner>}
                    let inner = elem
                        .as_object()
                        .and_then(|obj| obj.get("v"))
                        .unwrap_or(elem);
                    decode_non_repeated_value(field, inner)
                })
                .collect();
            return Value::Array(items);
        }
    }

    decode_non_repeated_value(field, val)
}

fn decode_non_repeated_value(field: &BqTableFieldSchema, val: &Value) -> Value {
    if val.is_null() {
        return Value::Null;
    }

    let ty = field.field_type.to_ascii_uppercase();
    match ty.as_str() {
        "RECORD" | "STRUCT" => {
            let mut map = Map::new();
            let cells = val
                .as_object()
                .and_then(|o| o.get("f"))
                .and_then(|f| f.as_array());
            if let Some(cells) = cells {
                for (idx, sub_field) in field.fields.iter().enumerate() {
                    let sub_raw = cells
                        .get(idx)
                        .and_then(|c| c.as_object())
                        .and_then(|o| o.get("v"));
                    map.insert(sub_field.name.clone(), decode_field_value(sub_field, sub_raw));
                }
            }
            Value::Object(map)
        }
        "JSON" => {
            if let Some(s) = val.as_str() {
                serde_json::from_str::<Value>(s).unwrap_or_else(|_| Value::String(s.to_string()))
            } else {
                val.clone()
            }
        }
        "BOOL" | "BOOLEAN" => {
            if let Some(s) = val.as_str() {
                match s.to_ascii_lowercase().as_str() {
                    "true" => Value::Bool(true),
                    "false" => Value::Bool(false),
                    _ => Value::String(s.to_string()),
                }
            } else {
                val.clone()
            }
        }
        "INT64" | "INTEGER" => {
            if let Some(s) = val.as_str() {
                if let Ok(n) = s.parse::<i64>() {
                    if (JS_MIN_SAFE_INT..=JS_MAX_SAFE_INT).contains(&n) {
                        return Value::Number(Number::from(n));
                    }
                }
                Value::String(s.to_string())
            } else {
                val.clone()
            }
        }
        "FLOAT64" | "FLOAT" => {
            if let Some(s) = val.as_str() {
                if let Ok(n) = s.parse::<f64>() {
                    if let Some(num) = Number::from_f64(n) {
                        return Value::Number(num);
                    }
                }
                Value::String(s.to_string())
            } else {
                val.clone()
            }
        }
        _ => val.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bigquery::types::BqTableCell;
    use serde_json::json;

    #[test]
    fn decodes_nested_struct_array_json_and_null() {
        let schema = vec![
            BqTableFieldSchema {
                name: "id".into(),
                field_type: "INT64".into(),
                mode: Some("REQUIRED".into()),
                fields: vec![],
            },
            BqTableFieldSchema {
                name: "meta".into(),
                field_type: "RECORD".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![
                    BqTableFieldSchema {
                        name: "tags".into(),
                        field_type: "STRING".into(),
                        mode: Some("REPEATED".into()),
                        fields: vec![],
                    },
                    BqTableFieldSchema {
                        name: "active".into(),
                        field_type: "BOOL".into(),
                        mode: Some("NULLABLE".into()),
                        fields: vec![],
                    },
                ],
            },
            BqTableFieldSchema {
                name: "payload".into(),
                field_type: "JSON".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
            },
            BqTableFieldSchema {
                name: "note".into(),
                field_type: "STRING".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
            },
        ];

        let rows = vec![BqTableRow {
            f: vec![
                BqTableCell { v: Some(json!("42")) },
                BqTableCell {
                    v: Some(json!({
                        "f": [
                            { "v": [{ "v": "alpha" }, { "v": "beta" }] },
                            { "v": "true" }
                        ]
                    })),
                },
                BqTableCell { v: Some(json!("{\"k\":1}")) },
                BqTableCell { v: None },
            ],
        }];

        let decoded = decode_rows(&schema, &rows);
        assert_eq!(decoded.len(), 1);
        assert_eq!(decoded[0][0], json!(42));
        assert_eq!(decoded[0][1], json!({ "tags": ["alpha", "beta"], "active": true }));
        assert_eq!(decoded[0][2], json!({ "k": 1 }));
        assert_eq!(decoded[0][3], Value::Null);
    }
}

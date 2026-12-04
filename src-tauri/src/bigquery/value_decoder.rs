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
        "TIMESTAMP" => {
            if let Some(s) = val.as_str() {
                if let Some(formatted) = decode_bq_timestamp(s) {
                    return Value::String(formatted);
                }
            }
            val.clone()
        }
        "DATETIME" => {
            if let Some(s) = val.as_str() {
                if let Some(formatted) = decode_bq_datetime(s) {
                    return Value::String(formatted);
                }
            }
            val.clone()
        }
        _ => val.clone(),
    }
}

fn format_dt_with_micros(dt: chrono::DateTime<chrono::Utc>, micros: u32) -> String {
    let base = dt.format("%Y-%m-%d %H:%M:%S").to_string();
    if micros == 0 {
        format!("{base} UTC")
    } else {
        let frac = format!("{micros:06}");
        let trimmed = frac.trim_end_matches('0');
        format!("{base}.{trimmed} UTC")
    }
}

/// Parses BigQuery REST epoch-second strings (standard or scientific notation) or RFC3339 strings
/// without IEEE-754 floating-point microsecond precision loss.
pub fn decode_bq_timestamp(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if trimmed.contains('-') && (trimmed.contains('T') || trimmed.contains(':')) {
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
            let utc = dt.with_timezone(&chrono::Utc);
            let micros = utc.timestamp_subsec_micros();
            return Some(format_dt_with_micros(utc, micros));
        }
    }

    let (negative, rest) = if let Some(s) = trimmed.strip_prefix('-') {
        (true, s)
    } else if let Some(s) = trimmed.strip_prefix('+') {
        (false, s)
    } else {
        (false, trimmed)
    };

    let (mantissa, exp) = match rest.find(['e', 'E']) {
        Some(idx) => {
            let (m, e_part) = rest.split_at(idx);
            let e_val: i32 = e_part[1..].parse().ok()?;
            (m, e_val)
        }
        None => (rest, 0_i32),
    };

    let (int_part, frac_part) = match mantissa.split_once('.') {
        Some((i, f)) => (i, f),
        None => (mantissa, ""),
    };

    if int_part.is_empty() && frac_part.is_empty() {
        return None;
    }
    if !int_part.bytes().all(|b| b.is_ascii_digit())
        || !frac_part.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }

    let mut digits = String::with_capacity(int_part.len() + frac_part.len());
    digits.push_str(int_part);
    digits.push_str(frac_part);

    let decimal_pos = (int_part.len() as i32) + exp;
    let (whole_u64, micros_u32) = if decimal_pos <= 0 {
        let leading_zeros = (-decimal_pos) as usize;
        let mut frac_buf = String::with_capacity(6);
        for _ in 0..leading_zeros.min(6) {
            frac_buf.push('0');
        }
        for ch in digits.chars() {
            if frac_buf.len() >= 6 {
                break;
            }
            frac_buf.push(ch);
        }
        while frac_buf.len() < 6 {
            frac_buf.push('0');
        }
        (0_u64, frac_buf.parse::<u32>().ok()?)
    } else {
        let pos = decimal_pos as usize;
        if pos >= digits.len() {
            let mut whole_str = digits;
            for _ in 0..(pos - whole_str.len()) {
                whole_str.push('0');
            }
            (whole_str.parse::<u64>().ok()?, 0_u32)
        } else {
            let (whole_str, frac_str) = digits.split_at(pos);
            let mut frac_buf: String = frac_str.chars().take(6).collect();
            while frac_buf.len() < 6 {
                frac_buf.push('0');
            }
            (whole_str.parse::<u64>().ok()?, frac_buf.parse::<u32>().ok()?)
        }
    };

    let whole_i64 = i64::try_from(whole_u64).ok()?;
    let (secs, micros) = if negative {
        if micros_u32 > 0 {
            (-whole_i64 - 1, 1_000_000 - micros_u32)
        } else {
            (-whole_i64, 0)
        }
    } else {
        (whole_i64, micros_u32)
    };

    let dt = chrono::DateTime::from_timestamp(secs, micros * 1_000)?;
    Some(format_dt_with_micros(dt, micros))
}

pub fn decode_bq_datetime(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = trimmed.replacen('T', " ", 1);
    if let Some((head, frac)) = normalized.split_once('.') {
        let trimmed_frac = frac.trim_end_matches('0');
        if trimmed_frac.is_empty() {
            Some(head.to_string())
        } else {
            Some(format!("{head}.{trimmed_frac}"))
        }
    } else {
        Some(normalized)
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
                ..Default::default()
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
                        ..Default::default()
                    },
                    BqTableFieldSchema {
                        name: "active".into(),
                        field_type: "BOOL".into(),
                        mode: Some("NULLABLE".into()),
                        fields: vec![],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "payload".into(),
                field_type: "JSON".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "note".into(),
                field_type: "STRING".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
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

    #[test]
    fn decodes_timestamps_and_datetimes_accurately() {
        let schema = vec![
            BqTableFieldSchema {
                name: "ts_sci".into(),
                field_type: "TIMESTAMP".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "ts_micro".into(),
                field_type: "TIMESTAMP".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "ts_neg".into(),
                field_type: "TIMESTAMP".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "ts_iso".into(),
                field_type: "TIMESTAMP".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "dt_val".into(),
                field_type: "DATETIME".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
            },
            BqTableFieldSchema {
                name: "dt_zero_frac".into(),
                field_type: "DATETIME".into(),
                mode: Some("NULLABLE".into()),
                fields: vec![],
                ..Default::default()
            },
        ];

        let rows = vec![BqTableRow {
            f: vec![
                BqTableCell { v: Some(json!("1.7356896E9")) },
                BqTableCell { v: Some(json!("1.735689600123456E9")) },
                BqTableCell { v: Some(json!("-0.25")) },
                BqTableCell { v: Some(json!("2025-03-15T09:30:45.120000Z")) },
                BqTableCell { v: Some(json!("2025-03-15T09:30:45.123456")) },
                BqTableCell { v: Some(json!("2025-03-15T09:30:45.000000")) },
            ],
        }];

        let decoded = decode_rows(&schema, &rows);
        assert_eq!(decoded[0][0], json!("2025-01-01 00:00:00 UTC"));
        assert_eq!(decoded[0][1], json!("2025-01-01 00:00:00.123456 UTC"));
        assert_eq!(decoded[0][2], json!("1969-12-31 23:59:59.75 UTC"));
        assert_eq!(decoded[0][3], json!("2025-03-15 09:30:45.12 UTC"));
        assert_eq!(decoded[0][4], json!("2025-03-15 09:30:45.123456"));
        assert_eq!(decoded[0][5], json!("2025-03-15 09:30:45"));
    }
}

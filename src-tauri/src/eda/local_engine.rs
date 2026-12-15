use crate::bigquery::types::ColumnSchema;
use crate::eda::{
    detect_quality_alerts, is_array_mode, is_bool_bq_type, is_numeric_bq_type, is_string_bq_type,
    is_temporal_bq_type, CategoryFrequency, ColumnDrilldownResult, ColumnProfileSummary,
    EdaAggFunc, EdaColumnDescriptor, EdaFilter, EdaFilterOp, EdaGroupByRequest, EdaGroupByResult,
    EdaPreviewResult, HistogramBin, TimeSeriesBucket,
};
use crate::error::AppError;
use crate::results::BufferedResult;
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::time::Instant;

const MAX_DISTINCT_LOCAL: usize = 200_000;
const MAX_QUANTILE_SAMPLE: usize = 500_000;

fn extract_value_at_path<'a>(
    row: &'a [Value],
    schema: &[ColumnSchema],
    column_path: &str,
) -> Option<&'a Value> {
    let mut parts = column_path.split('.');
    let root_name = parts.next()?;
    let root_idx = schema
        .iter()
        .position(|c| c.name.eq_ignore_ascii_case(root_name))?;
    let mut current = row.get(root_idx)?;
    for seg in parts {
        match current {
            Value::Object(map) => {
                current = map
                    .get(seg)
                    .or_else(|| {
                        map.iter()
                            .find(|(k, _)| k.eq_ignore_ascii_case(seg))
                            .map(|(_, v)| v)
                    })?;
            }
            _ => return None,
        }
    }
    Some(current)
}

fn value_as_f64(val: &Value) -> Option<f64> {
    match val {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|x| x.is_finite()),
        _ => None,
    }
}

fn value_as_display_str(val: &Value) -> String {
    match val {
        Value::Null => "NULL".to_string(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => if *b { "true" } else { "false" }.to_string(),
        Value::Number(n) => n.to_string(),
        Value::Array(_) | Value::Object(_) => serde_json::to_string(val).unwrap_or_default(),
    }
}

fn parse_temporal_epoch_ms(s: &str) -> Option<i64> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.timestamp_millis());
    }
    if let Some(stripped) = trimmed.strip_suffix(" UTC") {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(stripped, "%Y-%m-%d %H:%M:%S%.f") {
            return Some(ndt.and_utc().timestamp_millis());
        }
        if let Ok(ndt) = NaiveDateTime::parse_from_str(stripped, "%Y-%m-%d %H:%M:%S") {
            return Some(ndt.and_utc().timestamp_millis());
        }
    }
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S",
    ] {
        if let Ok(ndt) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            return Some(ndt.and_utc().timestamp_millis());
        }
    }
    if let Ok(d) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(ndt) = d.and_hms_opt(0, 0, 0) {
            return Some(ndt.and_utc().timestamp_millis());
        }
    }
    None
}

fn json_type_label(val: &Value) -> &'static str {
    match val {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

pub fn evaluate_filters(row: &[Value], schema: &[ColumnSchema], filters: &[EdaFilter]) -> bool {
    for f in filters {
        let val = extract_value_at_path(row, schema, &f.column).unwrap_or(&Value::Null);
        let matches = match f.op {
            EdaFilterOp::IsNull => val.is_null(),
            EdaFilterOp::IsNotNull => !val.is_null(),
            EdaFilterOp::IsEmptyString => matches!(val, Value::String(s) if s.is_empty()),
            EdaFilterOp::HasWhitespace => {
                matches!(val, Value::String(s) if !s.is_empty() && s.trim() != s.as_str())
            }
            EdaFilterOp::Eq => {
                if val.is_null() {
                    false
                } else {
                    let s = value_as_display_str(val);
                    f.values.iter().any(|v| v == &s)
                }
            }
            EdaFilterOp::Neq => {
                if val.is_null() {
                    false
                } else {
                    let s = value_as_display_str(val);
                    f.values.iter().all(|v| v != &s)
                }
            }
            EdaFilterOp::In => {
                if val.is_null() {
                    false
                } else {
                    let s = value_as_display_str(val);
                    f.values.iter().any(|v| v == &s)
                }
            }
            EdaFilterOp::NotIn => {
                if val.is_null() {
                    false
                } else {
                    let s = value_as_display_str(val);
                    f.values.iter().all(|v| v != &s)
                }
            }
            EdaFilterOp::Contains => {
                if val.is_null() {
                    false
                } else {
                    let haystack = value_as_display_str(val).to_ascii_lowercase();
                    f.values
                        .first()
                        .is_some_and(|needle| haystack.contains(&needle.to_ascii_lowercase()))
                }
            }
            EdaFilterOp::Range => {
                if val.is_null() {
                    false
                } else if is_numeric_bq_type(&f.field_type) {
                    let Some(v) = value_as_f64(val) else {
                        return false;
                    };
                    let min_ok = f
                        .min
                        .as_deref()
                        .and_then(|s| s.parse::<f64>().ok())
                        .is_none_or(|lo| v >= lo);
                    let max_ok = f
                        .max
                        .as_deref()
                        .and_then(|s| s.parse::<f64>().ok())
                        .is_none_or(|hi| v <= hi);
                    min_ok && max_ok
                } else {
                    let s = value_as_display_str(val);
                    let min_ok = f.min.as_deref().is_none_or(|lo| s.as_str() >= lo);
                    let max_ok = f.max.as_deref().is_none_or(|hi| s.as_str() <= hi);
                    min_ok && max_ok
                }
            }
        };
        if !matches {
            return false;
        }
    }
    true
}

fn percentile_from_sorted(sorted: &[f64], p: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    if sorted.len() == 1 {
        return Some(sorted[0]);
    }
    let idx = p * (sorted.len() - 1) as f64;
    let lo = idx.floor() as usize;
    let hi = idx.ceil() as usize;
    let frac = idx - lo as f64;
    Some(sorted[lo] * (1.0 - frac) + sorted[hi] * frac)
}

fn build_histogram(values: &[f64], num_bins: usize) -> Vec<HistogramBin> {
    if values.is_empty() || num_bins == 0 {
        return Vec::new();
    }
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    for &v in values {
        if v < min_v {
            min_v = v;
        }
        if v > max_v {
            max_v = v;
        }
    }
    if !min_v.is_finite() || !max_v.is_finite() {
        return Vec::new();
    }
    if (max_v - min_v).abs() < f64::EPSILON {
        return vec![HistogramBin {
            low: min_v,
            high: max_v,
            count: values.len() as u64,
        }];
    }

    let width = (max_v - min_v) / num_bins as f64;
    let mut counts = vec![0_u64; num_bins];
    for &v in values {
        let raw_idx = ((v - min_v) / width).floor() as isize;
        let idx = raw_idx.clamp(0, (num_bins - 1) as isize) as usize;
        counts[idx] += 1;
    }

    (0..num_bins)
        .map(|i| {
            let low = min_v + (i as f64) * width;
            let high = if i + 1 == num_bins {
                max_v
            } else {
                min_v + ((i + 1) as f64) * width
            };
            HistogramBin {
                low,
                high,
                count: counts[i],
            }
        })
        .collect()
}

type ColumnProfileComputed = (ColumnProfileSummary, Vec<f64>, Vec<(String, u64)>, Vec<i64>);

fn profile_single_column_values<'a, I>(
    col: &EdaColumnDescriptor,
    values: I,
    mini_bin_count: usize,
) -> ColumnProfileComputed
where
    I: Iterator<Item = &'a Value>,
{
    let is_arr = is_array_mode(&col.mode) || col.data_type.starts_with("ARRAY<");
    let is_num = !is_arr && is_numeric_bq_type(&col.data_type);
    let is_str = !is_arr && is_string_bq_type(&col.data_type);
    let is_bool = !is_arr && is_bool_bq_type(&col.data_type);
    let is_temp = !is_arr && is_temporal_bq_type(&col.data_type);
    let is_json = !is_arr && col.data_type.eq_ignore_ascii_case("JSON");

    let mut total_rows: u64 = 0;
    let mut null_count: u64 = 0;
    let mut non_null_count: u64 = 0;

    let mut distinct_set: HashSet<String> = HashSet::new();
    let mut distinct_capped = false;
    let mut freq_map: HashMap<String, u64> = HashMap::new();

    let mut nums: Vec<f64> = Vec::new();
    let mut num_sum: f64 = 0.0;
    let mut num_sum_sq: f64 = 0.0;
    let mut zero_count: u64 = 0;
    let mut negative_count: u64 = 0;
    let mut min_str: Option<String> = None;
    let mut max_str: Option<String> = None;
    let mut min_num: Option<f64> = None;
    let mut max_num: Option<f64> = None;

    let mut empty_string_count: u64 = 0;
    let mut whitespace_count: u64 = 0;
    let mut min_len: Option<u64> = None;
    let mut max_len: Option<u64> = None;
    let mut len_sum: u64 = 0;

    let mut true_count: u64 = 0;
    let mut false_count: u64 = 0;

    let mut arr_empty_count: u64 = 0;
    let mut arr_lens: Vec<f64> = Vec::new();
    let mut arr_len_sum: u64 = 0;
    let mut arr_len_min: Option<u64> = None;
    let mut arr_len_max: Option<u64> = None;

    let mut epochs: Vec<i64> = Vec::new();

    for val in values {
        total_rows += 1;
        if val.is_null() {
            null_count += 1;
            continue;
        }
        non_null_count += 1;

        if is_arr {
            if let Value::Array(items) = val {
                let len = items.len() as u64;
                if len == 0 {
                    arr_empty_count += 1;
                }
                arr_len_sum += len;
                arr_len_min = Some(arr_len_min.map_or(len, |m| m.min(len)));
                arr_len_max = Some(arr_len_max.map_or(len, |m| m.max(len)));
                if arr_lens.len() < MAX_QUANTILE_SAMPLE {
                    arr_lens.push(len as f64);
                }
            }
            continue;
        }

        if is_json {
            let label = json_type_label(val).to_string();
            *freq_map.entry(label).or_insert(0) += 1;
            continue;
        }

        if is_bool {
            let b = match val {
                Value::Bool(v) => Some(*v),
                Value::String(s) if s.eq_ignore_ascii_case("true") => Some(true),
                Value::String(s) if s.eq_ignore_ascii_case("false") => Some(false),
                _ => None,
            };
            match b {
                Some(true) => {
                    true_count += 1;
                    *freq_map.entry("true".to_string()).or_insert(0) += 1;
                }
                Some(false) => {
                    false_count += 1;
                    *freq_map.entry("false".to_string()).or_insert(0) += 1;
                }
                None => {}
            }
            continue;
        }

        if is_num {
            let disp = value_as_display_str(val);
            if !distinct_capped {
                if distinct_set.len() < MAX_DISTINCT_LOCAL {
                    distinct_set.insert(disp.clone());
                } else {
                    distinct_capped = true;
                }
            }
            if freq_map.len() < 10_000 || freq_map.contains_key(&disp) {
                *freq_map.entry(disp.clone()).or_insert(0) += 1;
            }
            if let Some(n) = value_as_f64(val) {
                if n == 0.0 {
                    zero_count += 1;
                }
                if n < 0.0 {
                    negative_count += 1;
                }
                num_sum += n;
                num_sum_sq += n * n;
                if nums.len() < MAX_QUANTILE_SAMPLE {
                    nums.push(n);
                }
                if min_num.is_none_or(|m| n < m) {
                    min_num = Some(n);
                    min_str = Some(disp.clone());
                }
                if max_num.is_none_or(|m| n > m) {
                    max_num = Some(n);
                    max_str = Some(disp);
                }
            }
            continue;
        }

        // String, temporal, or other scalar
        let disp = value_as_display_str(val);
        if !distinct_capped {
            if distinct_set.len() < MAX_DISTINCT_LOCAL {
                distinct_set.insert(disp.clone());
            } else {
                distinct_capped = true;
            }
        }
        if freq_map.len() < 50_000 || freq_map.contains_key(&disp) {
            *freq_map.entry(disp.clone()).or_insert(0) += 1;
        }

        if is_str {
            let char_len = disp.chars().count() as u64;
            if disp.is_empty() {
                empty_string_count += 1;
            } else if disp.trim() != disp.as_str() {
                whitespace_count += 1;
            }
            len_sum += char_len;
            min_len = Some(min_len.map_or(char_len, |m| m.min(char_len)));
            max_len = Some(max_len.map_or(char_len, |m| m.max(char_len)));
        } else if is_temp {
            if min_str.as_ref().is_none_or(|m| &disp < m) {
                min_str = Some(disp.clone());
            }
            if max_str.as_ref().is_none_or(|m| &disp > m) {
                max_str = Some(disp.clone());
            }
            if let Some(ms) = parse_temporal_epoch_ms(&disp) {
                epochs.push(ms);
            }
        } else {
            if min_str.as_ref().is_none_or(|m| &disp < m) {
                min_str = Some(disp.clone());
            }
            if max_str.as_ref().is_none_or(|m| &disp > m) {
                max_str = Some(disp);
            }
        }
    }

    let null_pct = if total_rows > 0 {
        (null_count as f64 / total_rows as f64) * 100.0
    } else {
        0.0
    };

    let distinct_count = if is_arr {
        None
    } else if is_bool {
        Some((u64::from(true_count > 0)) + (u64::from(false_count > 0)))
    } else if is_json {
        Some(freq_map.len() as u64)
    } else {
        Some(distinct_set.len() as u64)
    };

    let duplicate_count = distinct_count.map(|d| non_null_count.saturating_sub(d));

    let (mean, std_dev, p5, p25, median, p75, p95, mini_bins) = if is_num && !nums.is_empty() {
        let count_f = nums.len() as f64;
        let avg = num_sum / count_f;
        let sd = if nums.len() > 1 {
            let var = ((num_sum_sq - (num_sum * num_sum) / count_f) / (count_f - 1.0)).max(0.0);
            Some(var.sqrt())
        } else {
            Some(0.0)
        };
        let mut sorted = nums.clone();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let bins = build_histogram(&nums, mini_bin_count);
        (
            Some(avg),
            sd,
            percentile_from_sorted(&sorted, 0.05),
            percentile_from_sorted(&sorted, 0.25),
            percentile_from_sorted(&sorted, 0.50),
            percentile_from_sorted(&sorted, 0.75),
            percentile_from_sorted(&sorted, 0.95),
            bins,
        )
    } else if is_arr && !arr_lens.is_empty() {
        let mut sorted = arr_lens.clone();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let bins = build_histogram(&arr_lens, mini_bin_count);
        (
            None,
            None,
            None,
            None,
            percentile_from_sorted(&sorted, 0.50),
            None,
            None,
            bins,
        )
    } else {
        (None, None, None, None, None, None, None, Vec::new())
    };

    let mut freq_vec: Vec<(String, u64)> = freq_map.into_iter().collect();
    freq_vec.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let top_values: Vec<CategoryFrequency> = freq_vec
        .iter()
        .take(5)
        .map(|(value, count)| CategoryFrequency {
            value: value.clone(),
            count: *count,
            pct: if non_null_count > 0 {
                (*count as f64 / non_null_count as f64) * 100.0
            } else {
                0.0
            },
        })
        .collect();

    let mut summary = ColumnProfileSummary {
        column_path: col.column_path.clone(),
        data_type: col.data_type.clone(),
        mode: col.mode.clone(),
        total_rows,
        non_null_count,
        null_count,
        null_pct,
        distinct_count,
        distinct_is_approx: distinct_capped,
        duplicate_count,
        min_str,
        max_str,
        mean,
        std_dev,
        p5,
        p25,
        median,
        p75,
        p95,
        zero_count: is_num.then_some(zero_count),
        negative_count: is_num.then_some(negative_count),
        empty_string_count: is_str.then_some(empty_string_count),
        whitespace_count: is_str.then_some(whitespace_count),
        min_len: is_str.then_some(min_len).flatten(),
        avg_len: (is_str && non_null_count > 0)
            .then_some(len_sum as f64 / non_null_count as f64),
        max_len: is_str.then_some(max_len).flatten(),
        true_count: is_bool.then_some(true_count),
        false_count: is_bool.then_some(false_count),
        array_empty_count: is_arr.then_some(arr_empty_count),
        array_len_min: is_arr.then_some(arr_len_min).flatten(),
        array_len_avg: (is_arr && non_null_count > 0)
            .then_some(arr_len_sum as f64 / non_null_count as f64),
        array_len_median: if is_arr { median } else { None },
        array_len_max: is_arr.then_some(arr_len_max).flatten(),
        top_values,
        mini_bins,
        alerts: Vec::new(),
        error: None,
        is_restricted: false,
    };

    summary.alerts = detect_quality_alerts(&summary);
    (summary, if is_arr { arr_lens } else { nums }, freq_vec, epochs)
}

pub fn profile_columns_local(
    buffered: &BufferedResult,
    columns: &[EdaColumnDescriptor],
    filters: &[EdaFilter],
) -> (u64, Vec<ColumnProfileSummary>) {
    let matching_indices: Vec<usize> = buffered
        .rows
        .iter()
        .enumerate()
        .filter_map(|(idx, row)| evaluate_filters(row, &buffered.schema, filters).then_some(idx))
        .collect();

    let total_matching = matching_indices.len() as u64;
    let mut profiles = Vec::with_capacity(columns.len());

    for col in columns {
        let iter = matching_indices.iter().map(|&idx| {
            extract_value_at_path(&buffered.rows[idx], &buffered.schema, &col.column_path)
                .unwrap_or(&Value::Null)
        });
        let (summary, _, _, _) = profile_single_column_values(col, iter, 12);
        profiles.push(summary);
    }

    (total_matching, profiles)
}

fn bucket_epochs_auto(epochs: &[i64]) -> (Vec<TimeSeriesBucket>, Option<String>) {
    if epochs.is_empty() {
        return (Vec::new(), None);
    }
    let min_ms = *epochs.iter().min().unwrap_or(&0);
    let max_ms = *epochs.iter().max().unwrap_or(&0);
    let span_days = (max_ms - min_ms).max(0) / 86_400_000;

    let (granularity, fmt) = if span_days < 2 {
        ("HOUR", "%Y-%m-%d %H:00")
    } else if span_days <= 90 {
        ("DAY", "%Y-%m-%d")
    } else if span_days <= 365 {
        ("WEEK", "%Y-W%W")
    } else if span_days <= 1825 {
        ("MONTH", "%Y-%m")
    } else {
        ("YEAR", "%Y")
    };

    let mut counts: HashMap<String, u64> = HashMap::new();
    for &ms in epochs {
        if let Some(dt) = DateTime::from_timestamp_millis(ms) {
            let label = dt.format(fmt).to_string();
            *counts.entry(label).or_insert(0) += 1;
        }
    }

    let mut buckets: Vec<TimeSeriesBucket> = counts
        .into_iter()
        .map(|(bucket, count)| TimeSeriesBucket { bucket, count })
        .collect();
    buckets.sort_by(|a, b| a.bucket.cmp(&b.bucket));
    (buckets, Some(granularity.to_string()))
}

pub fn drilldown_column_local(
    buffered: &BufferedResult,
    col: &EdaColumnDescriptor,
    filters: &[EdaFilter],
    unnest_array: bool,
) -> ColumnDrilldownResult {
    let timer = Instant::now();
    let matching_indices: Vec<usize> = buffered
        .rows
        .iter()
        .enumerate()
        .filter_map(|(idx, row)| evaluate_filters(row, &buffered.schema, filters).then_some(idx))
        .collect();

    let is_arr = is_array_mode(&col.mode) || col.data_type.starts_with("ARRAY<");

    if is_arr && unnest_array {
        let elem_type = col
            .array_element_type
            .clone()
            .unwrap_or_else(|| "STRING".to_string());
        let elem_desc = EdaColumnDescriptor {
            column_path: format!("{}[]", col.column_path),
            display_name: format!("{} (elements)", col.display_name),
            data_type: elem_type,
            mode: "NULLABLE".to_string(),
            description: col.description.clone(),
            is_partition_column: false,
            partition_kind: None,
            cluster_order: None,
            is_restricted: false,
            is_nested_leaf: false,
            array_element_type: None,
        };

        let mut flattened_vals: Vec<&Value> = Vec::new();
        for &idx in &matching_indices {
            if let Some(Value::Array(items)) =
                extract_value_at_path(&buffered.rows[idx], &buffered.schema, &col.column_path)
            {
                for item in items {
                    flattened_vals.push(item);
                }
            }
        }

        let (summary, nums, freqs, epochs) =
            profile_single_column_values(&elem_desc, flattened_vals.into_iter(), 12);
        let histogram = build_histogram(&nums, 20);
        let (top_values, other_count) = build_top_20(&freqs, summary.non_null_count);
        let (time_series, time_granularity) = bucket_epochs_auto(&epochs);

        return ColumnDrilldownResult {
            column_path: col.column_path.clone(),
            data_type: elem_desc.data_type,
            mode: "UNNESTED".to_string(),
            summary,
            histogram,
            top_values,
            other_count,
            time_series,
            time_granularity,
            unnested: true,
            bytes_processed: Some(0),
            estimated_cost_usd: Some(0.0),
            elapsed_ms: timer.elapsed().as_millis() as i64,
        };
    }

    let iter = matching_indices.iter().map(|&idx| {
        extract_value_at_path(&buffered.rows[idx], &buffered.schema, &col.column_path)
            .unwrap_or(&Value::Null)
    });
    let (summary, nums, freqs, epochs) = profile_single_column_values(col, iter, 12);

    let histogram = build_histogram(&nums, 20);
    let (top_values, other_count) = build_top_20(&freqs, summary.non_null_count);
    let (time_series, time_granularity) = bucket_epochs_auto(&epochs);

    ColumnDrilldownResult {
        column_path: col.column_path.clone(),
        data_type: col.data_type.clone(),
        mode: col.mode.clone(),
        summary,
        histogram,
        top_values,
        other_count,
        time_series,
        time_granularity,
        unnested: false,
        bytes_processed: Some(0),
        estimated_cost_usd: Some(0.0),
        elapsed_ms: timer.elapsed().as_millis() as i64,
    }
}

fn build_top_20(freqs: &[(String, u64)], non_null_count: u64) -> (Vec<CategoryFrequency>, u64) {
    let top: Vec<CategoryFrequency> = freqs
        .iter()
        .take(20)
        .map(|(v, c)| CategoryFrequency {
            value: v.clone(),
            count: *c,
            pct: if non_null_count > 0 {
                (*c as f64 / non_null_count as f64) * 100.0
            } else {
                0.0
            },
        })
        .collect();
    let top_sum: u64 = top.iter().map(|t| t.count).sum();
    let other = non_null_count.saturating_sub(top_sum);
    (top, other)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eda::{flatten_column_schemas, QualityAlertKind};
    use serde_json::json;

    fn sample_buffered() -> BufferedResult {
        BufferedResult {
            result_id: "res_test".into(),
            tab_id: "tab_1".into(),
            schema: vec![
                ColumnSchema {
                    name: "id".into(),
                    field_type: "INT64".into(),
                    mode: "REQUIRED".into(),
                    fields: vec![],
                },
                ColumnSchema {
                    name: "status".into(),
                    field_type: "STRING".into(),
                    mode: "NULLABLE".into(),
                    fields: vec![],
                },
                ColumnSchema {
                    name: "amount".into(),
                    field_type: "NUMERIC".into(),
                    mode: "NULLABLE".into(),
                    fields: vec![],
                },
                ColumnSchema {
                    name: "created_at".into(),
                    field_type: "TIMESTAMP".into(),
                    mode: "NULLABLE".into(),
                    fields: vec![],
                },
                ColumnSchema {
                    name: "meta".into(),
                    field_type: "RECORD".into(),
                    mode: "NULLABLE".into(),
                    fields: vec![ColumnSchema {
                        name: "region".into(),
                        field_type: "STRING".into(),
                        mode: "NULLABLE".into(),
                        fields: vec![],
                    }],
                },
                ColumnSchema {
                    name: "tags".into(),
                    field_type: "STRING".into(),
                    mode: "REPEATED".into(),
                    fields: vec![],
                },
            ],
            rows: vec![
                vec![
                    json!(1),
                    json!("PAID"),
                    json!("10.50"),
                    json!("2026-01-01 10:00:00 UTC"),
                    json!({"region": "US"}),
                    json!(["a", "b"]),
                ],
                vec![
                    json!(2),
                    json!(""),
                    json!("20.00"),
                    json!("2026-01-02 10:00:00 UTC"),
                    json!({"region": "EU"}),
                    json!([]),
                ],
                vec![
                    json!(3),
                    json!(" PAID "),
                    json!("-999"),
                    json!("2026-01-03 10:00:00 UTC"),
                    json!({"region": "US"}),
                    json!(["a"]),
                ],
                vec![
                    json!(4),
                    Value::Null,
                    json!("30.00"),
                    Value::Null,
                    Value::Null,
                    Value::Null,
                ],
            ],
            total_rows: 4,
            truncated: false,
            remote_continuation: None,
        }
    }

    #[test]
    fn profiles_types_nested_structs_arrays_and_quality_alerts() {
        let buf = sample_buffered();
        let cols = flatten_column_schemas(&buf.schema);
        let (total, profiles) = profile_columns_local(&buf, &cols, &[]);
        assert_eq!(total, 4);
        assert_eq!(profiles.len(), 6);

        // String empty + whitespace alerts
        let status_prof = profiles.iter().find(|p| p.column_path == "status").unwrap();
        assert_eq!(status_prof.null_count, 1);
        assert_eq!(status_prof.empty_string_count, Some(1));
        assert_eq!(status_prof.whitespace_count, Some(1));
        assert!(status_prof
            .alerts
            .iter()
            .any(|a| a.kind == QualityAlertKind::EmptyStrings));
        assert!(status_prof
            .alerts
            .iter()
            .any(|a| a.kind == QualityAlertKind::WhitespacePadding));

        // Numeric sentinel alert (-999)
        let amount_prof = profiles.iter().find(|p| p.column_path == "amount").unwrap();
        assert_eq!(amount_prof.negative_count, Some(1));
        assert!(amount_prof
            .alerts
            .iter()
            .any(|a| a.kind == QualityAlertKind::SentinelValues));

        // Struct leaf
        let region_prof = profiles
            .iter()
            .find(|p| p.column_path == "meta.region")
            .unwrap();
        assert_eq!(region_prof.non_null_count, 3);
        assert_eq!(region_prof.distinct_count, Some(2));

        // Array length stats + unnest drilldown
        let tags_prof = profiles.iter().find(|p| p.column_path == "tags").unwrap();
        assert_eq!(tags_prof.array_empty_count, Some(1));
        assert_eq!(tags_prof.array_len_min, Some(0));
        assert_eq!(tags_prof.array_len_max, Some(2));

        let unnested = drilldown_column_local(&buf, &cols[5], &[], true);
        assert!(unnested.unnested);
        assert_eq!(unnested.summary.total_rows, 3);
        assert_eq!(unnested.top_values[0].value, "a");
        assert_eq!(unnested.top_values[0].count, 2);
    }

    #[test]
    fn drilldown_builds_temporal_series_and_respects_filters() {
        let buf = sample_buffered();
        let cols = flatten_column_schemas(&buf.schema);
        let ts_col = cols.iter().find(|c| c.column_path == "created_at").unwrap();
        let drill = drilldown_column_local(&buf, ts_col, &[], false);
        assert_eq!(drill.time_granularity.as_deref(), Some("DAY"));
        assert_eq!(drill.time_series.len(), 3);

        let filters = vec![EdaFilter {
            id: "f1".into(),
            column: "meta.region".into(),
            field_type: "STRING".into(),
            op: EdaFilterOp::Eq,
            values: vec!["US".into()],
            min: None,
            max: None,
        }];
        let (filtered_rows, _) = profile_columns_local(&buf, &cols, &filters);
        assert_eq!(filtered_rows, 2);
    }

    #[test]
    fn handles_50k_rows_cleanly() {
        let schema = vec![
            ColumnSchema {
                name: "x".into(),
                field_type: "INT64".into(),
                mode: "REQUIRED".into(),
                fields: vec![],
            },
            ColumnSchema {
                name: "cat".into(),
                field_type: "STRING".into(),
                mode: "NULLABLE".into(),
                fields: vec![],
            },
        ];
        let rows: Vec<Vec<Value>> = (0..50_000)
            .map(|i| vec![json!(i), json!(format!("cat_{}", i % 12))])
            .collect();
        let buf = BufferedResult {
            result_id: "res_50k".into(),
            tab_id: "t".into(),
            schema,
            rows,
            total_rows: 50_000,
            truncated: false,
            remote_continuation: None,
        };
        let cols = flatten_column_schemas(&buf.schema);
        let (total, profs) = profile_columns_local(&buf, &cols, &[]);
        assert_eq!(total, 50_000);
        assert_eq!(profs[0].distinct_count, Some(50_000));
        assert_eq!(profs[1].distinct_count, Some(12));
    }

    #[test]
    fn group_by_local_aggregates_dimensions_time_grain_and_metrics() {
        let buf = sample_buffered();
        let req = EdaGroupByRequest {
            dimensions: vec![
                crate::eda::EdaGroupByDimension {
                    column_path: "meta.region".into(),
                    data_type: "STRING".into(),
                    time_grain: None,
                },
                crate::eda::EdaGroupByDimension {
                    column_path: "created_at".into(),
                    data_type: "TIMESTAMP".into(),
                    time_grain: Some("MONTH".into()),
                },
            ],
            metrics: vec![
                crate::eda::EdaGroupByMetric {
                    id: "m1".into(),
                    func: EdaAggFunc::CountRows,
                    column_path: None,
                    data_type: None,
                    alias: "rows_cnt".into(),
                },
                crate::eda::EdaGroupByMetric {
                    id: "m2".into(),
                    func: EdaAggFunc::Sum,
                    column_path: Some("amount".into()),
                    data_type: Some("NUMERIC".into()),
                    alias: "sum_amt".into(),
                },
                crate::eda::EdaGroupByMetric {
                    id: "m3".into(),
                    func: EdaAggFunc::CountDistinct,
                    column_path: Some("id".into()),
                    data_type: Some("INT64".into()),
                    alias: "uniq_id".into(),
                },
            ],
            order_by_alias: Some("rows_cnt".into()),
            order_desc: true,
            limit: 50,
        };
        let res = group_by_local(&buf, &[], &req).unwrap();
        assert_eq!(res.columns.len(), 5);
        assert_eq!(res.total_groups, 3);
        // US group has 2 rows (10.50 + -999 = -988.5)
        assert_eq!(res.rows[0][0], json!("US"));
        assert_eq!(res.rows[0][1], json!("2026-01"));
        assert_eq!(res.rows[0][2], json!(2));
        assert_eq!(res.rows[0][4], json!(2));

        // Filtered group by
        let filters = vec![EdaFilter {
            id: "f1".into(),
            column: "meta.region".into(),
            field_type: "STRING".into(),
            op: EdaFilterOp::Eq,
            values: vec!["US".into()],
            min: None,
            max: None,
        }];
        let filtered = group_by_local(&buf, &filters, &req).unwrap();
        assert_eq!(filtered.total_groups, 1);
    }

    #[test]
    fn preview_local_respects_filters_offset_and_limit() {
        let buf = sample_buffered();
        let filters = vec![EdaFilter {
            id: "f1".into(),
            column: "meta.region".into(),
            field_type: "STRING".into(),
            op: EdaFilterOp::Eq,
            values: vec!["US".into()],
            min: None,
            max: None,
        }];
        let preview = preview_local(&buf, &filters, 1, 1);
        assert_eq!(preview.total_matching, Some(2));
        assert_eq!(preview.rows.len(), 1);
        assert_eq!(preview.rows[0][0], json!(3));
        assert!(!preview.truncated);

        let first_only = preview_local(&buf, &filters, 1, 0);
        assert_eq!(first_only.rows[0][0], json!(1));
        assert!(first_only.truncated);
    }
}

#[derive(Default)]
struct MetricAcc {
    count_rows: u64,
    count_non_null: u64,
    distinct_set: HashSet<String>,
    distinct_capped: bool,
    sum: f64,
    num_count: u64,
    min_num: Option<f64>,
    max_num: Option<f64>,
    min_str: Option<String>,
    max_str: Option<String>,
}

fn format_dim_bucket(val: &Value, dim: &crate::eda::EdaGroupByDimension) -> Option<String> {
    if val.is_null() {
        return None;
    }
    if let Some(ref grain) = dim.time_grain {
        let raw = value_as_display_str(val);
        if let Some(ms) = parse_temporal_epoch_ms(&raw) {
            if let Some(dt) = DateTime::from_timestamp_millis(ms) {
                let fmt = match grain.to_ascii_uppercase().as_str() {
                    "HOUR" => "%Y-%m-%d %H:00",
                    "WEEK" => "%Y-W%W",
                    "MONTH" => "%Y-%m",
                    "YEAR" => "%Y",
                    _ => "%Y-%m-%d",
                };
                return Some(dt.format(fmt).to_string());
            }
        }
        return Some(raw);
    }
    Some(value_as_display_str(val))
}

fn json_number_from_f64(v: f64) -> Value {
    if !v.is_finite() {
        return Value::Null;
    }
    if v.fract() == 0.0 && v >= (i64::MIN as f64) && v <= (i64::MAX as f64) {
        Value::from(v as i64)
    } else {
        serde_json::Number::from_f64(v)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

fn compare_cell_values(a: &Value, b: &Value) -> Ordering {
    match (a, b) {
        (Value::Null, Value::Null) => Ordering::Equal,
        (Value::Null, _) => Ordering::Less,
        (_, Value::Null) => Ordering::Greater,
        _ => {
            if let (Some(fa), Some(fb)) = (value_as_f64(a), value_as_f64(b)) {
                fa.partial_cmp(&fb).unwrap_or(Ordering::Equal)
            } else {
                value_as_display_str(a).cmp(&value_as_display_str(b))
            }
        }
    }
}

pub fn group_by_local(
    buffered: &BufferedResult,
    filters: &[EdaFilter],
    req: &EdaGroupByRequest,
) -> Result<EdaGroupByResult, AppError> {
    if req.metrics.is_empty() {
        return Err(AppError::Config(
            "Select at least one aggregation metric.".to_string(),
        ));
    }

    let timer = Instant::now();
    let limit = req.limit.clamp(1, 500);

    let mut groups: HashMap<Vec<Option<String>>, Vec<MetricAcc>> = HashMap::new();
    let metric_count = req.metrics.len();

    for row in &buffered.rows {
        if !evaluate_filters(row, &buffered.schema, filters) {
            continue;
        }
        let key: Vec<Option<String>> = req
            .dimensions
            .iter()
            .map(|dim| {
                let val = extract_value_at_path(row, &buffered.schema, &dim.column_path)
                    .unwrap_or(&Value::Null);
                format_dim_bucket(val, dim)
            })
            .collect();

        let accs = groups
            .entry(key)
            .or_insert_with(|| (0..metric_count).map(|_| MetricAcc::default()).collect());

        for (idx, metric) in req.metrics.iter().enumerate() {
            let acc = &mut accs[idx];
            acc.count_rows += 1;

            let Some(ref col_path) = metric.column_path else {
                continue;
            };
            let val = extract_value_at_path(row, &buffered.schema, col_path).unwrap_or(&Value::Null);
            if val.is_null() {
                continue;
            }
            acc.count_non_null += 1;

            match metric.func {
                EdaAggFunc::CountDistinct => {
                    if !acc.distinct_capped {
                        if acc.distinct_set.len() < MAX_DISTINCT_LOCAL {
                            acc.distinct_set.insert(value_as_display_str(val));
                        } else {
                            acc.distinct_capped = true;
                        }
                    }
                }
                EdaAggFunc::Sum | EdaAggFunc::Avg => {
                    if let Some(num) = value_as_f64(val) {
                        acc.sum += num;
                        acc.num_count += 1;
                    }
                }
                EdaAggFunc::Min | EdaAggFunc::Max => {
                    if let Some(num) = value_as_f64(val) {
                        acc.min_num = Some(acc.min_num.map_or(num, |m| m.min(num)));
                        acc.max_num = Some(acc.max_num.map_or(num, |m| m.max(num)));
                    } else {
                        let s = value_as_display_str(val);
                        if acc.min_str.as_ref().is_none_or(|m| s < *m) {
                            acc.min_str = Some(s.clone());
                        }
                        if acc.max_str.as_ref().is_none_or(|m| s > *m) {
                            acc.max_str = Some(s);
                        }
                    }
                }
                EdaAggFunc::CountRows | EdaAggFunc::CountNonNull => {}
            }
        }
    }

    let mut columns: Vec<ColumnSchema> = Vec::with_capacity(req.dimensions.len() + metric_count);
    for dim in &req.dimensions {
        let leaf = dim.column_path.split('.').next_back().unwrap_or(&dim.column_path);
        let name = if let Some(ref grain) = dim.time_grain {
            format!("{leaf}_{}", grain.to_ascii_lowercase())
        } else {
            leaf.to_string()
        };
        columns.push(ColumnSchema {
            name,
            field_type: if dim.time_grain.is_some() {
                "STRING".to_string()
            } else {
                dim.data_type.clone()
            },
            mode: "NULLABLE".to_string(),
            fields: Vec::new(),
        });
    }
    for metric in &req.metrics {
        let field_type = match metric.func {
            EdaAggFunc::CountRows | EdaAggFunc::CountNonNull | EdaAggFunc::CountDistinct => {
                "INT64".to_string()
            }
            EdaAggFunc::Sum | EdaAggFunc::Avg => "FLOAT64".to_string(),
            EdaAggFunc::Min | EdaAggFunc::Max => {
                metric.data_type.clone().unwrap_or_else(|| "STRING".to_string())
            }
        };
        columns.push(ColumnSchema {
            name: metric.alias.clone(),
            field_type,
            mode: "NULLABLE".to_string(),
            fields: Vec::new(),
        });
    }

    let total_groups = groups.len();
    let mut rows: Vec<Vec<Value>> = Vec::with_capacity(total_groups);
    for (dim_key, accs) in groups {
        let mut row = Vec::with_capacity(req.dimensions.len() + metric_count);
        for d in dim_key {
            row.push(match d {
                Some(s) => Value::String(s),
                None => Value::Null,
            });
        }
        for (idx, metric) in req.metrics.iter().enumerate() {
            let acc = &accs[idx];
            let cell = match metric.func {
                EdaAggFunc::CountRows => Value::from(acc.count_rows),
                EdaAggFunc::CountNonNull => Value::from(acc.count_non_null),
                EdaAggFunc::CountDistinct => Value::from(acc.distinct_set.len() as u64),
                EdaAggFunc::Sum => {
                    if acc.num_count > 0 {
                        json_number_from_f64(acc.sum)
                    } else {
                        Value::Null
                    }
                }
                EdaAggFunc::Avg => {
                    if acc.num_count > 0 {
                        json_number_from_f64(acc.sum / acc.num_count as f64)
                    } else {
                        Value::Null
                    }
                }
                EdaAggFunc::Min => {
                    if let Some(n) = acc.min_num {
                        json_number_from_f64(n)
                    } else if let Some(ref s) = acc.min_str {
                        Value::String(s.clone())
                    } else {
                        Value::Null
                    }
                }
                EdaAggFunc::Max => {
                    if let Some(n) = acc.max_num {
                        json_number_from_f64(n)
                    } else if let Some(ref s) = acc.max_str {
                        Value::String(s.clone())
                    } else {
                        Value::Null
                    }
                }
            };
            row.push(cell);
        }
        rows.push(row);
    }

    let sort_idx = req
        .order_by_alias
        .as_deref()
        .and_then(|alias| columns.iter().position(|c| c.name.eq_ignore_ascii_case(alias)))
        .unwrap_or_else(|| req.dimensions.len().min(columns.len().saturating_sub(1)));

    rows.sort_by(|a, b| {
        let ord = compare_cell_values(&a[sort_idx], &b[sort_idx]);
        if req.order_desc {
            ord.reverse()
        } else {
            ord
        }
    });

    let truncated = rows.len() > limit;
    rows.truncate(limit);

    Ok(EdaGroupByResult {
        columns,
        rows,
        total_groups,
        truncated,
        sql: "-- Computed locally in BetterQuery memory (switch to Remote or click Open SQL to export BigQuery SQL)".to_string(),
        bytes_processed: Some(0),
        estimated_cost_usd: Some(0.0),
        elapsed_ms: timer.elapsed().as_millis() as i64,
    })
}

pub fn preview_local(
    buffered: &BufferedResult,
    filters: &[EdaFilter],
    limit: usize,
    offset: usize,
) -> EdaPreviewResult {
    let timer = Instant::now();
    let clamped_limit = limit.clamp(1, 500);
    let mut matching = Vec::new();
    let mut total_matching: u64 = 0;

    for row in &buffered.rows {
        if !evaluate_filters(row, &buffered.schema, filters) {
            continue;
        }
        let cur_idx = total_matching as usize;
        total_matching += 1;
        if cur_idx >= offset && matching.len() < clamped_limit {
            matching.push(row.clone());
        }
    }

    let truncated = (offset as u64) + (matching.len() as u64) < total_matching;
    EdaPreviewResult {
        columns: buffered.schema.clone(),
        rows: matching,
        total_matching: Some(total_matching),
        truncated,
        bytes_processed: Some(0),
        estimated_cost_usd: Some(0.0),
        elapsed_ms: timer.elapsed().as_millis() as i64,
    }
}

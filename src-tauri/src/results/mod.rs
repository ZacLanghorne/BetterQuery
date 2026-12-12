pub mod export;

use crate::bigquery::types::ColumnSchema;
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use tokio::sync::RwLock;
use uuid::Uuid;

const MAX_BUFFERED_RESULTS: usize = 50;
const MAX_DISTINCT_TRACKED: usize = 200_000;
const MAX_MEDIAN_VALUES: usize = 500_000;
const NULL_VALUE: Value = Value::Null;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteResultContinuation {
    pub billing_project_id: String,
    pub job_id: String,
    pub location: Option<String>,
    pub next_page_token: String,
}

#[derive(Debug, Clone)]
pub struct BufferedResult {
    pub result_id: String,
    pub tab_id: String,
    pub schema: Vec<ColumnSchema>,
    pub rows: Vec<Vec<Value>>,
    pub total_rows: u64,
    pub truncated: bool,
    pub remote_continuation: Option<RemoteResultContinuation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedRow {
    pub row_index: usize,
    pub values: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ColumnFilter {
    pub col_idx: usize,
    #[serde(default)]
    pub field_path: Vec<String>,
    pub query: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ColumnProjection {
    pub col_idx: usize,
    #[serde(default)]
    pub field_path: Vec<String>,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResultWindowQuery {
    pub result_id: String,
    pub offset: usize,
    pub limit: usize,
    pub sort_col: Option<usize>,
    pub sort_field_path: Vec<String>,
    pub sort_dir: Option<SortDirection>,
    pub filters: Vec<ColumnFilter>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultWindowResponse {
    pub result_id: String,
    pub offset: usize,
    pub limit: usize,
    pub total_loaded_rows: usize,
    pub filtered_rows: usize,
    pub rows: Vec<IndexedRow>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionStatsRequest {
    pub result_id: String,
    pub min_row: usize,
    pub max_row: usize,
    pub min_col: usize,
    pub max_col: usize,
    pub sort_col: Option<usize>,
    #[serde(default)]
    pub sort_field_path: Vec<String>,
    pub sort_dir: Option<SortDirection>,
    pub filters: Option<Vec<ColumnFilter>>,
    #[serde(default)]
    pub selected_columns: Option<Vec<ColumnProjection>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnSelectionStats {
    pub col_idx: usize,
    pub column_name: String,
    pub field_type: String,
    pub total_cells: usize,
    pub non_null_count: usize,
    pub null_count: usize,
    pub numeric_count: usize,
    pub distinct_count: usize,
    pub distinct_truncated: bool,
    pub sum: Option<f64>,
    pub avg: Option<f64>,
    pub median: Option<f64>,
    pub std_dev: Option<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub column_total_sum: Option<f64>,
    pub pct_of_column_total: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectionStatsResponse {
    pub selected_rows: usize,
    pub selected_cols: usize,
    pub total_cells: usize,
    pub non_null_count: usize,
    pub null_count: usize,
    pub numeric_count: usize,
    pub distinct_count: usize,
    pub distinct_truncated: bool,
    pub sum: Option<f64>,
    pub avg: Option<f64>,
    pub median: Option<f64>,
    pub std_dev: Option<f64>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub column_total_sum: Option<f64>,
    pub pct_of_column_total: Option<f64>,
    pub total_visible_rows: usize,
    pub column_total_truncated: bool,
    pub per_column: Vec<ColumnSelectionStats>,
}

#[derive(Default)]
pub struct ResultStore {
    inner: RwLock<ResultStoreInner>,
}

#[derive(Default)]
struct ResultStoreInner {
    by_id: HashMap<String, Arc<BufferedResult>>,
    order: VecDeque<String>,
}

impl ResultStore {
    pub async fn store_for_tab(
        &self,
        tab_id: &str,
        schema: Vec<ColumnSchema>,
        rows: Vec<Vec<Value>>,
        total_rows: u64,
        truncated: bool,
        remote_continuation: Option<RemoteResultContinuation>,
    ) -> Arc<BufferedResult> {
        let result_id = format!("res_{}", Uuid::new_v4().simple());
        let buffered = Arc::new(BufferedResult {
            result_id: result_id.clone(),
            tab_id: tab_id.to_string(),
            schema,
            rows,
            total_rows,
            truncated,
            remote_continuation,
        });

        let mut guard = self.inner.write().await;
        guard.by_id.insert(result_id.clone(), Arc::clone(&buffered));
        guard.order.push_back(result_id);
        while guard.order.len() > MAX_BUFFERED_RESULTS {
            if let Some(oldest_id) = guard.order.pop_front() {
                guard.by_id.remove(&oldest_id);
            }
        }
        buffered
    }

    pub async fn get(&self, result_id: &str) -> Result<Arc<BufferedResult>, AppError> {
        let guard = self.inner.read().await;
        guard.by_id.get(result_id).cloned().ok_or_else(|| {
            AppError::Config(format!(
                "Query result '{result_id}' is no longer in memory. Please re-run the query."
            ))
        })
    }

    pub async fn evict_result(&self, result_id: &str) {
        let mut guard = self.inner.write().await;
        guard.by_id.remove(result_id);
        guard.order.retain(|id| id != result_id);
    }

    pub async fn evict_tab(&self, tab_id: &str) {
        let mut guard = self.inner.write().await;
        let inner = &mut *guard;
        inner.by_id.retain(|_, res| res.tab_id != tab_id);
        inner.order.retain(|id| inner.by_id.contains_key(id));
    }

    pub async fn fetch_window(
        &self,
        query: &ResultWindowQuery,
    ) -> Result<ResultWindowResponse, AppError> {
        let buffered = self.get(&query.result_id).await?;
        Ok(slice_buffered_result(&buffered, query))
    }

    pub async fn compute_selection_stats(
        &self,
        req: &SelectionStatsRequest,
    ) -> Result<SelectionStatsResponse, AppError> {
        let buffered = self.get(&req.result_id).await?;
        Ok(compute_stats_for_buffered(&buffered, req))
    }
}

#[derive(Debug, Clone, PartialEq)]
enum ParsedFilter {
    IsNull,
    IsNotNull,
    Equals(String, Option<f64>),
    NotEquals(String, Option<f64>),
    Gt(String, Option<f64>),
    Gte(String, Option<f64>),
    Lt(String, Option<f64>),
    Lte(String, Option<f64>),
    NotContains(String),
    Contains(String),
}

fn parse_f64_str(s: &str) -> Option<f64> {
    s.trim().parse::<f64>().ok().filter(|x| x.is_finite())
}

fn parse_filter_query(raw: &str) -> Option<ParsedFilter> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower == "null" || lower == "is null" {
        return Some(ParsedFilter::IsNull);
    }
    if lower == "!null" || lower == "is not null" || lower == "not null" {
        return Some(ParsedFilter::IsNotNull);
    }
    if let Some(rhs) = trimmed.strip_prefix(">=") {
        let r = rhs.trim();
        if !r.is_empty() {
            return Some(ParsedFilter::Gte(r.to_ascii_lowercase(), parse_f64_str(r)));
        }
    }
    if let Some(rhs) = trimmed.strip_prefix("<=") {
        let r = rhs.trim();
        if !r.is_empty() {
            return Some(ParsedFilter::Lte(r.to_ascii_lowercase(), parse_f64_str(r)));
        }
    }
    if let Some(rhs) = trimmed.strip_prefix("!=") {
        let r = rhs.trim();
        return Some(ParsedFilter::NotEquals(
            r.to_ascii_lowercase(),
            parse_f64_str(r),
        ));
    }
    if let Some(rhs) = trimmed.strip_prefix('>') {
        let r = rhs.trim();
        if !r.is_empty() {
            return Some(ParsedFilter::Gt(r.to_ascii_lowercase(), parse_f64_str(r)));
        }
    }
    if let Some(rhs) = trimmed.strip_prefix('<') {
        let r = rhs.trim();
        if !r.is_empty() {
            return Some(ParsedFilter::Lt(r.to_ascii_lowercase(), parse_f64_str(r)));
        }
    }
    if let Some(rhs) = trimmed.strip_prefix('=') {
        let r = rhs.trim();
        return Some(ParsedFilter::Equals(
            r.to_ascii_lowercase(),
            parse_f64_str(r),
        ));
    }
    if let Some(rhs) = trimmed.strip_prefix('!') {
        let r = rhs.trim();
        if !r.is_empty() {
            return Some(ParsedFilter::NotContains(r.to_ascii_lowercase()));
        }
    }

    Some(ParsedFilter::Contains(lower))
}

fn value_as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::String(s) => parse_f64_str(s),
        _ => None,
    }
}

fn value_display_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn compare_for_filter(cell: &Value, rhs_lower: &str, rhs_num: Option<f64>) -> Ordering {
    if let (Some(a), Some(b)) = (value_as_f64(cell), rhs_num) {
        return a.total_cmp(&b);
    }
    value_display_string(cell)
        .to_ascii_lowercase()
        .cmp(&rhs_lower.to_string())
}

fn matches_filter(cell: &Value, parsed: &ParsedFilter) -> bool {
    match parsed {
        ParsedFilter::IsNull => cell.is_null(),
        ParsedFilter::IsNotNull => !cell.is_null(),
        ParsedFilter::Equals(rhs_lower, rhs_num) => {
            if cell.is_null() {
                return false;
            }
            if let (Some(a), Some(b)) = (value_as_f64(cell), *rhs_num) {
                if (a - b).abs() < 1e-12 {
                    return true;
                }
            }
            value_display_string(cell).to_ascii_lowercase() == *rhs_lower
        }
        ParsedFilter::NotEquals(rhs_lower, rhs_num) => {
            if cell.is_null() {
                return true;
            }
            if let (Some(a), Some(b)) = (value_as_f64(cell), *rhs_num) {
                if (a - b).abs() < 1e-12 {
                    return false;
                }
            }
            value_display_string(cell).to_ascii_lowercase() != *rhs_lower
        }
        ParsedFilter::Gt(rhs_lower, rhs_num) => {
            !cell.is_null() && compare_for_filter(cell, rhs_lower, *rhs_num) == Ordering::Greater
        }
        ParsedFilter::Gte(rhs_lower, rhs_num) => {
            !cell.is_null() && compare_for_filter(cell, rhs_lower, *rhs_num) != Ordering::Less
        }
        ParsedFilter::Lt(rhs_lower, rhs_num) => {
            !cell.is_null() && compare_for_filter(cell, rhs_lower, *rhs_num) == Ordering::Less
        }
        ParsedFilter::Lte(rhs_lower, rhs_num) => {
            !cell.is_null() && compare_for_filter(cell, rhs_lower, *rhs_num) != Ordering::Greater
        }
        ParsedFilter::NotContains(rhs_lower) => {
            if cell.is_null() {
                return true;
            }
            !value_display_string(cell)
                .to_ascii_lowercase()
                .contains(rhs_lower)
        }
        ParsedFilter::Contains(rhs_lower) => {
            if cell.is_null() {
                return false;
            }
            value_display_string(cell)
                .to_ascii_lowercase()
                .contains(rhs_lower)
        }
    }
}

fn resolve_row_value<'a>(row: &'a [Value], col_idx: usize, field_path: &[String]) -> &'a Value {
    let mut current = row.get(col_idx).unwrap_or(&NULL_VALUE);
    for segment in field_path {
        let Some(obj) = current.as_object() else {
            return &NULL_VALUE;
        };
        current = obj.get(segment).unwrap_or(&NULL_VALUE);
    }
    current
}

fn resolve_schema_field<'a>(
    schema: &'a [ColumnSchema],
    col_idx: usize,
    field_path: &[String],
) -> Option<&'a ColumnSchema> {
    let mut current = schema.get(col_idx)?;
    for segment in field_path {
        current = current.fields.iter().find(|f| f.name == *segment)?;
    }
    Some(current)
}

fn compile_filters(
    schema_len: usize,
    filters: &[ColumnFilter],
) -> Vec<(usize, &[String], ParsedFilter)> {
    filters
        .iter()
        .filter(|f| f.col_idx < schema_len)
        .filter_map(|f| {
            parse_filter_query(&f.query).map(|parsed| (f.col_idx, f.field_path.as_slice(), parsed))
        })
        .collect()
}

fn build_filtered_sorted_indices(
    buffered: &BufferedResult,
    filters: &[ColumnFilter],
    sort_col: Option<usize>,
    sort_field_path: &[String],
    sort_dir: Option<SortDirection>,
) -> Vec<usize> {
    let compiled = compile_filters(buffered.schema.len(), filters);
    let mut indices: Vec<usize> = if compiled.is_empty() {
        (0..buffered.rows.len()).collect()
    } else {
        buffered
            .rows
            .iter()
            .enumerate()
            .filter_map(|(idx, row)| {
                let matched = compiled.iter().all(|(col_idx, field_path, parsed)| {
                    let cell = resolve_row_value(row, *col_idx, field_path);
                    matches_filter(cell, parsed)
                });
                matched.then_some(idx)
            })
            .collect()
    };

    if let (Some(col_idx), Some(dir)) = (sort_col, sort_dir) {
        if col_idx < buffered.schema.len() {
            indices.sort_by(|&a, &b| {
                let va = resolve_row_value(&buffered.rows[a], col_idx, sort_field_path);
                let vb = resolve_row_value(&buffered.rows[b], col_idx, sort_field_path);
                compare_cell_values(va, vb, dir)
            });
        }
    }

    indices
}

pub fn slice_buffered_result(
    buffered: &BufferedResult,
    query: &ResultWindowQuery,
) -> ResultWindowResponse {
    let total = buffered.rows.len();
    let compiled = compile_filters(buffered.schema.len(), &query.filters);
    let has_sort = matches!(
        (query.sort_col, query.sort_dir),
        (Some(c), Some(_)) if c < buffered.schema.len()
    );

    if compiled.is_empty() && !has_sort {
        let clamped_offset = query.offset.min(total);
        let end = clamped_offset.saturating_add(query.limit).min(total);
        let rows = (clamped_offset..end)
            .map(|idx| IndexedRow {
                row_index: idx,
                values: buffered.rows[idx].clone(),
            })
            .collect();
        return ResultWindowResponse {
            result_id: buffered.result_id.clone(),
            offset: clamped_offset,
            limit: query.limit,
            total_loaded_rows: total,
            filtered_rows: total,
            rows,
        };
    }

    let indices = build_filtered_sorted_indices(
        buffered,
        &query.filters,
        query.sort_col,
        &query.sort_field_path,
        query.sort_dir,
    );
    let filtered_total = indices.len();
    let clamped_offset = query.offset.min(filtered_total);
    let end = clamped_offset.saturating_add(query.limit).min(filtered_total);
    let rows = indices[clamped_offset..end]
        .iter()
        .map(|&idx| IndexedRow {
            row_index: idx,
            values: buffered.rows[idx].clone(),
        })
        .collect();

    ResultWindowResponse {
        result_id: buffered.result_id.clone(),
        offset: clamped_offset,
        limit: query.limit,
        total_loaded_rows: total,
        filtered_rows: filtered_total,
        rows,
    }
}

#[derive(Default)]
struct NumericAccum {
    count: usize,
    sum: f64,
    mean: f64,
    m2: f64,
    min: Option<f64>,
    max: Option<f64>,
    values: Vec<f64>,
    values_truncated: bool,
}

impl NumericAccum {
    fn push(&mut self, v: f64) {
        self.count += 1;
        self.sum += v;
        let delta = v - self.mean;
        self.mean += delta / (self.count as f64);
        let delta2 = v - self.mean;
        self.m2 += delta * delta2;
        self.min = Some(match self.min {
            Some(cur) if cur <= v => cur,
            _ => v,
        });
        self.max = Some(match self.max {
            Some(cur) if cur >= v => cur,
            _ => v,
        });
        if !self.values_truncated {
            if self.values.len() < MAX_MEDIAN_VALUES {
                self.values.push(v);
            } else {
                self.values.clear();
                self.values_truncated = true;
            }
        }
    }

    fn avg(&self) -> Option<f64> {
        (self.count > 0).then(|| self.sum / (self.count as f64))
    }

    fn sum_opt(&self) -> Option<f64> {
        (self.count > 0).then_some(self.sum)
    }

    fn std_dev(&self) -> Option<f64> {
        if self.count < 2 {
            return None;
        }
        Some((self.m2.max(0.0) / ((self.count - 1) as f64)).sqrt())
    }

    fn median(&mut self) -> Option<f64> {
        if self.values_truncated || self.values.is_empty() {
            return None;
        }
        let n = self.values.len();
        let mid = n / 2;
        if n % 2 == 1 {
            let (_, med, _) = self.values.select_nth_unstable_by(mid, f64::total_cmp);
            Some(*med)
        } else {
            let (lower, upper_min, _) = self.values.select_nth_unstable_by(mid, f64::total_cmp);
            let lower_max = lower
                .iter()
                .copied()
                .max_by(f64::total_cmp)
                .unwrap_or(*upper_min);
            Some((lower_max + *upper_min) / 2.0)
        }
    }
}

fn empty_selection_stats() -> SelectionStatsResponse {
    SelectionStatsResponse {
        selected_rows: 0,
        selected_cols: 0,
        total_cells: 0,
        non_null_count: 0,
        null_count: 0,
        numeric_count: 0,
        distinct_count: 0,
        distinct_truncated: false,
        sum: None,
        avg: None,
        median: None,
        std_dev: None,
        min: None,
        max: None,
        column_total_sum: None,
        pct_of_column_total: None,
        total_visible_rows: 0,
        column_total_truncated: false,
        per_column: vec![],
    }
}

pub fn compute_stats_for_buffered(
    buffered: &BufferedResult,
    req: &SelectionStatsRequest,
) -> SelectionStatsResponse {
    let col_count = buffered.schema.len();
    if col_count == 0 || buffered.rows.is_empty() {
        return empty_selection_stats();
    }

    let filters = req.filters.as_deref().unwrap_or(&[]);
    let compiled = compile_filters(col_count, filters);
    let has_sort = matches!(
        (req.sort_col, req.sort_dir),
        (Some(c), Some(_)) if c < col_count
    );

    let filtered_indices = if compiled.is_empty() && !has_sort {
        None
    } else {
        Some(build_filtered_sorted_indices(
            buffered,
            filters,
            req.sort_col,
            &req.sort_field_path,
            req.sort_dir,
        ))
    };

    let visible_rows = filtered_indices
        .as_ref()
        .map_or(buffered.rows.len(), Vec::len);
    if visible_rows == 0 || req.min_row > req.max_row || req.min_row >= visible_rows {
        return empty_selection_stats();
    }

    let targets: Vec<(usize, Vec<String>, String, String)> = match req.selected_columns.as_ref() {
        Some(cols) if !cols.is_empty() => cols
            .iter()
            .filter(|c| c.col_idx < col_count)
            .map(|c| {
                let root_col = &buffered.schema[c.col_idx];
                let field_type = resolve_schema_field(&buffered.schema, c.col_idx, &c.field_path)
                    .map(|f| f.field_type.clone())
                    .unwrap_or_else(|| "STRING".to_string());
                let name = c.label.clone().unwrap_or_else(|| {
                    if c.field_path.is_empty() {
                        root_col.name.clone()
                    } else {
                        format!("{}.{}", root_col.name, c.field_path.join("."))
                    }
                });
                (c.col_idx, c.field_path.clone(), name, field_type)
            })
            .collect(),
        _ => {
            if req.min_col > req.max_col || req.min_col >= col_count {
                return empty_selection_stats();
            }
            let col_start = req.min_col;
            let col_end = req.max_col.min(col_count - 1);
            (col_start..=col_end)
                .map(|col_idx| {
                    let schema_col = &buffered.schema[col_idx];
                    (
                        col_idx,
                        vec![],
                        schema_col.name.clone(),
                        schema_col.field_type.clone(),
                    )
                })
                .collect()
        }
    };

    if targets.is_empty() {
        return empty_selection_stats();
    }

    let row_start = req.min_row;
    let row_end = req.max_row.min(visible_rows - 1);
    let selected_rows = row_end - row_start + 1;
    let selected_cols = targets.len();

    let mut global_non_null = 0usize;
    let mut global_null = 0usize;
    let mut global_num = NumericAccum::default();
    let mut global_distinct: HashSet<String> = HashSet::new();
    let mut global_distinct_truncated = false;

    let mut col_non_null = vec![0usize; selected_cols];
    let mut col_null = vec![0usize; selected_cols];
    let mut col_nums: Vec<NumericAccum> = (0..selected_cols)
        .map(|_| NumericAccum::default())
        .collect();
    let mut col_distinct: Vec<HashSet<String>> = (0..selected_cols)
        .map(|_| HashSet::new())
        .collect();
    let mut col_distinct_truncated = vec![false; selected_cols];

    for v_row in row_start..=row_end {
        let orig_idx = filtered_indices.as_ref().map_or(v_row, |v| v[v_row]);
        let row = &buffered.rows[orig_idx];
        for (offset_c, (col_idx, field_path, _, _)) in targets.iter().enumerate() {
            let cell = resolve_row_value(row, *col_idx, field_path);
            if cell.is_null() {
                global_null += 1;
                col_null[offset_c] += 1;
                continue;
            }
            global_non_null += 1;
            col_non_null[offset_c] += 1;

            if let Some(num) = value_as_f64(cell) {
                global_num.push(num);
                col_nums[offset_c].push(num);
            }

            let disp = value_display_string(cell);
            if !global_distinct_truncated {
                if global_distinct.len() < MAX_DISTINCT_TRACKED {
                    global_distinct.insert(disp.clone());
                } else if !global_distinct.contains(&disp) {
                    global_distinct_truncated = true;
                }
            }
            if !col_distinct_truncated[offset_c] {
                if col_distinct[offset_c].len() < MAX_DISTINCT_TRACKED {
                    col_distinct[offset_c].insert(disp);
                } else if !col_distinct[offset_c].contains(&disp) {
                    col_distinct_truncated[offset_c] = true;
                }
            }
        }
    }

    let mut col_total_sums: Vec<Option<f64>> = vec![None; selected_cols];
    for (offset_c, (col_idx, field_path, _, _)) in targets.iter().enumerate() {
        if col_nums[offset_c].count == 0 {
            continue;
        }
        if selected_rows == visible_rows {
            col_total_sums[offset_c] = col_nums[offset_c].sum_opt();
        } else {
            let mut total_sum = 0.0_f64;
            let mut total_count = 0usize;
            for v_row in 0..visible_rows {
                let orig_idx = filtered_indices.as_ref().map_or(v_row, |v| v[v_row]);
                let cell = resolve_row_value(&buffered.rows[orig_idx], *col_idx, field_path);
                if let Some(num) = value_as_f64(cell) {
                    total_sum += num;
                    total_count += 1;
                }
            }
            col_total_sums[offset_c] = (total_count > 0).then_some(total_sum);
        }
    }

    let per_column: Vec<ColumnSelectionStats> = targets
        .into_iter()
        .enumerate()
        .map(|(offset_c, (col_idx, _, column_name, field_type))| {
            let col_num = &mut col_nums[offset_c];
            let sel_sum = col_num.sum_opt();
            let col_total = col_total_sums[offset_c];
            let pct_of_column_total = match (sel_sum, col_total) {
                (Some(s), Some(t)) if t.abs() > 1e-12 => Some((s / t) * 100.0),
                _ => None,
            };
            ColumnSelectionStats {
                col_idx,
                column_name,
                field_type,
                total_cells: selected_rows,
                non_null_count: col_non_null[offset_c],
                null_count: col_null[offset_c],
                numeric_count: col_num.count,
                distinct_count: col_distinct[offset_c].len(),
                distinct_truncated: col_distinct_truncated[offset_c],
                sum: sel_sum,
                avg: col_num.avg(),
                median: col_num.median(),
                std_dev: col_num.std_dev(),
                min: col_num.min,
                max: col_num.max,
                column_total_sum: col_total,
                pct_of_column_total,
            }
        })
        .collect();

    let (column_total_sum, pct_of_column_total) = if per_column.len() == 1 {
        (
            per_column[0].column_total_sum,
            per_column[0].pct_of_column_total,
        )
    } else {
        (None, None)
    };
    let global_median = global_num.median();
    let global_std_dev = global_num.std_dev();

    SelectionStatsResponse {
        selected_rows,
        selected_cols,
        total_cells: selected_rows * selected_cols,
        non_null_count: global_non_null,
        null_count: global_null,
        numeric_count: global_num.count,
        distinct_count: global_distinct.len(),
        distinct_truncated: global_distinct_truncated,
        sum: global_num.sum_opt(),
        avg: global_num.avg(),
        median: global_median,
        std_dev: global_std_dev,
        min: global_num.min,
        max: global_num.max,
        column_total_sum,
        pct_of_column_total,
        total_visible_rows: visible_rows,
        column_total_truncated: buffered.truncated,
        per_column,
    }
}

fn compare_cell_values(a: &Value, b: &Value, dir: SortDirection) -> Ordering {
    // Always place NULL last regardless of sort direction for clean SQL ergonomics
    match (a.is_null(), b.is_null()) {
        (true, true) => return Ordering::Equal,
        (true, false) => return Ordering::Greater,
        (false, true) => return Ordering::Less,
        (false, false) => {}
    }

    let base = match (a, b) {
        (Value::Number(na), Value::Number(nb)) => {
            let fa = na.as_f64().unwrap_or(0.0);
            let fb = nb.as_f64().unwrap_or(0.0);
            fa.partial_cmp(&fb).unwrap_or(Ordering::Equal)
        }
        (Value::Bool(ba), Value::Bool(bb)) => ba.cmp(bb),
        (Value::String(sa), Value::String(sb)) => sa.cmp(sb),
        _ => value_sort_string(a).cmp(&value_sort_string(b)),
    };

    match dir {
        SortDirection::Asc => base,
        SortDirection::Desc => base.reverse(),
    }
}

fn value_sort_string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn make_50k_result() -> BufferedResult {
        let schema = vec![
            ColumnSchema {
                name: "id".into(),
                field_type: "INT64".into(),
                mode: "REQUIRED".into(),
                fields: vec![],
            },
            ColumnSchema {
                name: "meta".into(),
                field_type: "RECORD".into(),
                mode: "NULLABLE".into(),
                fields: vec![],
            },
        ];
        let rows = (0..50_000)
            .map(|i| {
                let meta = if i % 10 == 0 {
                    Value::Null
                } else {
                    json!({ "k": i, "tags": ["a", "b"] })
                };
                vec![json!(i), meta]
            })
            .collect();

        BufferedResult {
            result_id: "res_test".into(),
            tab_id: "tab_1".into(),
            schema,
            rows,
            total_rows: 50_000,
            truncated: false,
            remote_continuation: None,
        }
    }

    #[test]
    fn windows_and_sorts_50k_rows_accurately() {
        let res = make_50k_result();
        let tail = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 49_950,
                limit: 100,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: vec![],
            },
        );
        assert_eq!(tail.total_loaded_rows, 50_000);
        assert_eq!(tail.filtered_rows, 50_000);
        assert_eq!(tail.rows.len(), 50);
        assert_eq!(tail.rows[0].row_index, 49_950);
        assert_eq!(tail.rows[0].values[0], json!(49_950));

        let sorted_desc = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 0,
                limit: 5,
                sort_col: Some(0),
                sort_field_path: vec![],
                sort_dir: Some(SortDirection::Desc),
                filters: vec![],
            },
        );
        assert_eq!(sorted_desc.rows[0].values[0], json!(49_999));
        assert_eq!(sorted_desc.rows[0].row_index, 49_999);
    }

    fn make_mixed_result() -> BufferedResult {
        let schema = vec![
            ColumnSchema {
                name: "region".into(),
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
                name: "created_date".into(),
                field_type: "DATE".into(),
                mode: "NULLABLE".into(),
                fields: vec![],
            },
        ];
        let rows = vec![
            vec![json!("US-East"), json!("12.5"), json!("2025-01-10")],
            vec![json!("EU-West"), json!(100), json!("2025-02-01")],
            vec![json!("US-West"), Value::Null, json!("2025-03-15")],
            vec![Value::Null, json!(-2.5), json!("2024-12-31")],
            vec![json!("us-east"), json!("12.5"), json!("2025-01-20")],
        ];
        BufferedResult {
            result_id: "res_mix".into(),
            tab_id: "tab_mix".into(),
            schema,
            rows,
            total_rows: 5,
            truncated: false,
            remote_continuation: None,
        }
    }

    #[test]
    fn filters_substring_operators_nulls_and_sorts() {
        let res = make_mixed_result();

        // Substring (case-insensitive)
        let q1 = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 0,
                limit: 50,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: vec![ColumnFilter {
                    col_idx: 0,
                    field_path: vec![],
                    query: "east".into(),
                }],
            },
        );
        assert_eq!(q1.filtered_rows, 2);
        assert_eq!(q1.total_loaded_rows, 5);
        assert_eq!(q1.rows.iter().map(|r| r.row_index).collect::<Vec<_>>(), vec![0, 4]);

        // IS NULL and IS NOT NULL
        let q_null = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 0,
                limit: 50,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: vec![ColumnFilter {
                    col_idx: 0,
                    field_path: vec![],
                    query: "null".into(),
                }],
            },
        );
        assert_eq!(q_null.filtered_rows, 1);
        assert_eq!(q_null.rows[0].row_index, 3);

        // Numeric comparison (> 10) + date comparison (>=2025-02-01)
        let q_gt = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 0,
                limit: 50,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: vec![ColumnFilter {
                    col_idx: 1,
                    field_path: vec![],
                    query: "> 10".into(),
                }],
            },
        );
        assert_eq!(q_gt.filtered_rows, 3);

        let q_multi = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 0,
                limit: 50,
                sort_col: Some(2),
                sort_field_path: vec![],
                sort_dir: Some(SortDirection::Desc),
                filters: vec![
                    ColumnFilter {
                        col_idx: 0,
                        field_path: vec![],
                        query: "!=EU-West".into(),
                    },
                    ColumnFilter {
                        col_idx: 2,
                        field_path: vec![],
                        query: ">=2025-01-01".into(),
                    },
                    ColumnFilter {
                        col_idx: 1,
                        field_path: vec![],
                        query: "!null".into(),
                    },
                ],
            },
        );
        assert_eq!(q_multi.filtered_rows, 2);
        assert_eq!(q_multi.rows[0].row_index, 4);
        assert_eq!(q_multi.rows[1].row_index, 0);
    }

    #[test]
    fn computes_selection_stats_across_numeric_strings_nulls_and_filters() {
        let res = make_mixed_result();
        // Unfiltered entire amount column (col 1): "12.5", 100, null, -2.5, "12.5"
        let stats = compute_stats_for_buffered(
            &res,
            &SelectionStatsRequest {
                result_id: res.result_id.clone(),
                min_row: 0,
                max_row: 4,
                min_col: 1,
                max_col: 1,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: None,
                selected_columns: None,
            },
        );
        assert_eq!(stats.selected_rows, 5);
        assert_eq!(stats.selected_cols, 1);
        assert_eq!(stats.total_cells, 5);
        assert_eq!(stats.non_null_count, 4);
        assert_eq!(stats.null_count, 1);
        assert_eq!(stats.numeric_count, 4);
        assert_eq!(stats.distinct_count, 3);
        assert!(!stats.distinct_truncated);
        assert!((stats.sum.unwrap() - 122.5).abs() < 1e-9);
        assert!((stats.avg.unwrap() - 30.625).abs() < 1e-9);
        assert!((stats.median.unwrap() - 12.5).abs() < 1e-9);
        assert!((stats.std_dev.unwrap() - 2189.0625_f64.sqrt()).abs() < 1e-9);
        assert!((stats.min.unwrap() - (-2.5)).abs() < 1e-9);
        assert!((stats.max.unwrap() - 100.0).abs() < 1e-9);
        assert_eq!(stats.total_visible_rows, 5);
        assert!((stats.column_total_sum.unwrap() - 122.5).abs() < 1e-9);
        assert!((stats.pct_of_column_total.unwrap() - 100.0).abs() < 1e-9);
        assert_eq!(stats.per_column.len(), 1);
        assert!((stats.per_column[0].median.unwrap() - 12.5).abs() < 1e-9);
        assert!((stats.per_column[0].std_dev.unwrap() - 2189.0625_f64.sqrt()).abs() < 1e-9);

        // Partial selection across rows 0..=1 ("12.5" + 100 = 112.5 out of 122.5)
        let partial_stats = compute_stats_for_buffered(
            &res,
            &SelectionStatsRequest {
                result_id: res.result_id.clone(),
                min_row: 0,
                max_row: 1,
                min_col: 1,
                max_col: 1,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: None,
                selected_columns: None,
            },
        );
        assert!((partial_stats.sum.unwrap() - 112.5).abs() < 1e-9);
        assert!((partial_stats.column_total_sum.unwrap() - 122.5).abs() < 1e-9);
        let expected_pct = (112.5 / 122.5) * 100.0;
        assert!((partial_stats.pct_of_column_total.unwrap() - expected_pct).abs() < 1e-9);

        // Filtered by col 0 contains "US-" (rows 0, 2, 4) across cols 0..=1
        let filtered_stats = compute_stats_for_buffered(
            &res,
            &SelectionStatsRequest {
                result_id: res.result_id.clone(),
                min_row: 0,
                max_row: 2,
                min_col: 0,
                max_col: 1,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: Some(vec![ColumnFilter {
                    col_idx: 0,
                    field_path: vec![],
                    query: "US-".into(),
                }]),
                selected_columns: None,
            },
        );
        assert_eq!(filtered_stats.selected_rows, 3);
        assert_eq!(filtered_stats.selected_cols, 2);
        assert_eq!(filtered_stats.total_cells, 6);
        assert_eq!(filtered_stats.numeric_count, 2);
        assert!((filtered_stats.sum.unwrap() - 25.0).abs() < 1e-9);
        assert_eq!(filtered_stats.per_column.len(), 2);
        assert_eq!(filtered_stats.per_column[0].numeric_count, 0);
        assert_eq!(filtered_stats.per_column[1].numeric_count, 2);
        assert_eq!(filtered_stats.per_column[0].pct_of_column_total, None);
        assert!((filtered_stats.per_column[1].pct_of_column_total.unwrap() - 100.0).abs() < 1e-9);

        // Zero-sum column yields None for pct_of_column_total (no division by zero)
        let zero_res = BufferedResult {
            result_id: "res_zero".into(),
            tab_id: "t1".into(),
            schema: vec![ColumnSchema {
                name: "delta".into(),
                field_type: "INT64".into(),
                mode: "NULLABLE".into(),
                fields: vec![],
            }],
            rows: vec![vec![serde_json::json!(5)], vec![serde_json::json!(-5)]],
            total_rows: 2,
            truncated: false,
            remote_continuation: None,
        };
        let zero_stats = compute_stats_for_buffered(
            &zero_res,
            &SelectionStatsRequest {
                result_id: "res_zero".into(),
                min_row: 0,
                max_row: 0,
                min_col: 0,
                max_col: 0,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: None,
                selected_columns: None,
            },
        );
        assert_eq!(zero_stats.column_total_sum, Some(0.0));
        assert_eq!(zero_stats.pct_of_column_total, None);
        assert_eq!(zero_stats.median, Some(5.0));
        assert_eq!(zero_stats.std_dev, None);
    }

    #[test]
    fn sorts_filters_and_computes_stats_on_nested_record_fields() {
        let schema = vec![
            ColumnSchema {
                name: "user_id".into(),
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
                        name: "geo".into(),
                        field_type: "RECORD".into(),
                        mode: "NULLABLE".into(),
                        fields: vec![ColumnSchema {
                            name: "lat".into(),
                            field_type: "FLOAT64".into(),
                            mode: "NULLABLE".into(),
                            fields: vec![],
                        }],
                    },
                ],
            },
        ];
        let rows = vec![
            vec![json!(1), json!({ "city": "Boston", "geo": { "lat": 42.36 } })],
            vec![json!(2), Value::Null],
            vec![json!(3), json!({ "city": "Austin", "geo": { "lat": 30.26 } })],
            vec![json!(4), json!({ "city": "Seattle", "geo": { "lat": 47.61 } })],
        ];
        let res = BufferedResult {
            result_id: "res_nested".into(),
            tab_id: "tab_nested".into(),
            schema,
            rows,
            total_rows: 4,
            truncated: false,
            remote_continuation: None,
        };

        // Sort ascending on nested address.geo.lat: NULL parent record sorts last
        let sorted = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 0,
                limit: 10,
                sort_col: Some(1),
                sort_field_path: vec!["geo".into(), "lat".into()],
                sort_dir: Some(SortDirection::Asc),
                filters: vec![],
            },
        );
        assert_eq!(
            sorted.rows.iter().map(|r| r.row_index).collect::<Vec<_>>(),
            vec![2, 0, 3, 1]
        );

        // Filter nested address.geo.lat >= 40
        let filtered = slice_buffered_result(
            &res,
            &ResultWindowQuery {
                result_id: res.result_id.clone(),
                offset: 0,
                limit: 10,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: vec![ColumnFilter {
                    col_idx: 1,
                    field_path: vec!["geo".into(), "lat".into()],
                    query: ">= 40".into(),
                }],
            },
        );
        assert_eq!(
            filtered.rows.iter().map(|r| r.row_index).collect::<Vec<_>>(),
            vec![0, 3]
        );

        // Selection stats using explicit selected_columns projection across sibling sub-columns
        let stats = compute_stats_for_buffered(
            &res,
            &SelectionStatsRequest {
                result_id: res.result_id.clone(),
                min_row: 0,
                max_row: 3,
                min_col: 0,
                max_col: 1,
                sort_col: None,
                sort_field_path: vec![],
                sort_dir: None,
                filters: None,
                selected_columns: Some(vec![
                    ColumnProjection {
                        col_idx: 1,
                        field_path: vec!["city".into()],
                        label: Some("address.city".into()),
                    },
                    ColumnProjection {
                        col_idx: 1,
                        field_path: vec!["geo".into(), "lat".into()],
                        label: Some("address.geo.lat".into()),
                    },
                ]),
            },
        );
        assert_eq!(stats.selected_cols, 2);
        assert_eq!(stats.numeric_count, 3);
        assert!((stats.sum.unwrap() - (42.36 + 30.26 + 47.61)).abs() < 1e-6);
        assert!((stats.median.unwrap() - 42.36).abs() < 1e-9);
        assert!(stats.std_dev.is_some());
        assert_eq!(stats.per_column[0].column_name, "address.city");
        assert_eq!(stats.per_column[0].field_type, "STRING");
        assert_eq!(stats.per_column[1].column_name, "address.geo.lat");
        assert_eq!(stats.per_column[1].field_type, "FLOAT64");
    }

    #[tokio::test]
    async fn retains_multiple_results_supports_eviction_and_caps_lru() {
        let store = ResultStore::default();
        let cont = RemoteResultContinuation {
            billing_project_id: "proj-1".into(),
            job_id: "job-1".into(),
            location: Some("US".into()),
            next_page_token: "tok-1".into(),
        };
        let first = store
            .store_for_tab("tab-a", vec![], vec![vec![json!(1)]], 100_005, true, Some(cont.clone()))
            .await;
        assert_eq!(first.remote_continuation, Some(cont));

        let second = store
            .store_for_tab("tab-a", vec![], vec![vec![json!(2)]], 1, false, None)
            .await;
        let third = store
            .store_for_tab("tab-b", vec![], vec![vec![json!(3)]], 1, false, None)
            .await;

        // Both results from the same tab are retained together
        assert!(store.get(&first.result_id).await.is_ok());
        assert!(store.get(&second.result_id).await.is_ok());
        assert_eq!(second.remote_continuation, None);

        // Explicit single-result eviction leaves sibling intact
        store.evict_result(&first.result_id).await;
        assert!(store.get(&first.result_id).await.is_err());
        assert!(store.get(&second.result_id).await.is_ok());

        // Tab eviction clears remaining results for that tab only
        store.evict_tab("tab-a").await;
        assert!(store.get(&second.result_id).await.is_err());
        assert!(store.get(&third.result_id).await.is_ok());

        // LRU cap evicts oldest results beyond MAX_BUFFERED_RESULTS
        for i in 0..MAX_BUFFERED_RESULTS {
            store
                .store_for_tab("tab-b", vec![], vec![vec![json!(i)]], 1, false, None)
                .await;
        }
        assert!(store.get(&third.result_id).await.is_err());
    }
}

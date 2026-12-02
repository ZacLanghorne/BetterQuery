pub mod export;

use crate::bigquery::types::ColumnSchema;
use crate::error::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::RwLock;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone)]
pub struct BufferedResult {
    pub result_id: String,
    pub tab_id: String,
    pub schema: Vec<ColumnSchema>,
    pub rows: Vec<Vec<Value>>,
    pub total_rows: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedRow {
    pub row_index: usize,
    pub values: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultWindowResponse {
    pub result_id: String,
    pub offset: usize,
    pub limit: usize,
    pub total_loaded_rows: usize,
    pub rows: Vec<IndexedRow>,
}

#[derive(Default)]
pub struct ResultStore {
    inner: RwLock<ResultStoreInner>,
}

#[derive(Default)]
struct ResultStoreInner {
    by_id: HashMap<String, Arc<BufferedResult>>,
    tab_latest: HashMap<String, String>,
}

impl ResultStore {
    pub async fn store_for_tab(
        &self,
        tab_id: &str,
        schema: Vec<ColumnSchema>,
        rows: Vec<Vec<Value>>,
        total_rows: u64,
        truncated: bool,
    ) -> Arc<BufferedResult> {
        let result_id = format!("res_{}", Uuid::new_v4().simple());
        let buffered = Arc::new(BufferedResult {
            result_id: result_id.clone(),
            tab_id: tab_id.to_string(),
            schema,
            rows,
            total_rows,
            truncated,
        });

        let mut guard = self.inner.write().await;
        if let Some(prev_id) = guard.tab_latest.insert(tab_id.to_string(), result_id.clone()) {
            guard.by_id.remove(&prev_id);
        }
        guard.by_id.insert(result_id, Arc::clone(&buffered));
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

    pub async fn evict_tab(&self, tab_id: &str) {
        let mut guard = self.inner.write().await;
        if let Some(prev_id) = guard.tab_latest.remove(tab_id) {
            guard.by_id.remove(&prev_id);
        }
    }

    pub async fn fetch_window(
        &self,
        result_id: &str,
        offset: usize,
        limit: usize,
        sort_col: Option<usize>,
        sort_dir: Option<SortDirection>,
    ) -> Result<ResultWindowResponse, AppError> {
        let buffered = self.get(result_id).await?;
        Ok(slice_buffered_result(&buffered, offset, limit, sort_col, sort_dir))
    }
}

pub fn slice_buffered_result(
    buffered: &BufferedResult,
    offset: usize,
    limit: usize,
    sort_col: Option<usize>,
    sort_dir: Option<SortDirection>,
) -> ResultWindowResponse {
    let total = buffered.rows.len();
    let clamped_offset = offset.min(total);
    let end = clamped_offset.saturating_add(limit).min(total);

    let rows = match (sort_col, sort_dir) {
        (Some(col_idx), Some(dir)) if col_idx < buffered.schema.len() => {
            let mut indices: Vec<usize> = (0..total).collect();
            indices.sort_by(|&a, &b| {
                let va = buffered.rows[a].get(col_idx).unwrap_or(&Value::Null);
                let vb = buffered.rows[b].get(col_idx).unwrap_or(&Value::Null);
                compare_cell_values(va, vb, dir)
            });
            indices[clamped_offset..end]
                .iter()
                .map(|&idx| IndexedRow {
                    row_index: idx,
                    values: buffered.rows[idx].clone(),
                })
                .collect()
        }
        _ => (clamped_offset..end)
            .map(|idx| IndexedRow {
                row_index: idx,
                values: buffered.rows[idx].clone(),
            })
            .collect(),
    };

    ResultWindowResponse {
        result_id: buffered.result_id.clone(),
        offset: clamped_offset,
        limit,
        total_loaded_rows: total,
        rows,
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
        }
    }

    #[test]
    fn windows_and_sorts_50k_rows_accurately() {
        let res = make_50k_result();
        let tail = slice_buffered_result(&res, 49_950, 100, None, None);
        assert_eq!(tail.total_loaded_rows, 50_000);
        assert_eq!(tail.rows.len(), 50);
        assert_eq!(tail.rows[0].row_index, 49_950);
        assert_eq!(tail.rows[0].values[0], json!(49_950));

        let sorted_desc =
            slice_buffered_result(&res, 0, 5, Some(0), Some(SortDirection::Desc));
        assert_eq!(sorted_desc.rows[0].values[0], json!(49_999));
        assert_eq!(sorted_desc.rows[0].row_index, 49_999);
    }

    #[tokio::test]
    async fn evicts_previous_result_on_tab_rerun() {
        let store = ResultStore::default();
        let first = store
            .store_for_tab("tab-a", vec![], vec![vec![json!(1)]], 1, false)
            .await;
        let second = store
            .store_for_tab("tab-a", vec![], vec![vec![json!(2)]], 1, false)
            .await;

        assert!(store.get(&first.result_id).await.is_err());
        assert!(store.get(&second.result_id).await.is_ok());

        store.evict_tab("tab-a").await;
        assert!(store.get(&second.result_id).await.is_err());
    }
}

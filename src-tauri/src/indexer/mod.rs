use crate::bigquery::{metadata, BigQueryClient};
use crate::db::metadata_repo::{
    prune_stale_project_metadata, set_project_sync_state, upsert_dataset_resources_batch,
    upsert_datasets_batch, ResourceUpsert,
};
use crate::db::workspace_repo::ConnectionProfile;
use crate::db::Database;
use crate::error::AppError;
use chrono::Utc;
use serde::Serialize;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, Mutex, Semaphore};
use tokio_util::sync::CancellationToken;

const MAX_CONCURRENT_DATASETS: usize = 12;
const WRITER_BATCH_SIZE: usize = 25;
const WRITER_FLUSH_MS: u64 = 750;
const PROGRESS_EMIT_MIN_MS: u64 = 250;

pub const SYNC_PROGRESS_EVENT: &str = "metadata://sync-progress";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgressEvent {
    pub scope: String,
    pub project_id: Option<String>,
    pub phase: String,
    pub datasets_total: usize,
    pub datasets_done: usize,
    pub resources_indexed: usize,
    pub skipped_datasets: usize,
    pub message: String,
}

#[derive(Default)]
pub struct MetadataIndexer {
    active_cancel: Mutex<Option<CancellationToken>>,
}

impl MetadataIndexer {
    pub async fn cancel_sync(&self) -> bool {
        let mut guard = self.active_cancel.lock().await;
        if let Some(tok) = guard.take() {
            tok.cancel();
            return true;
        }
        false
    }

    pub async fn start_sync(
        &self,
        app: AppHandle,
        db: Database,
        bq: Arc<BigQueryClient>,
        profile: ConnectionProfile,
        project_ids: Vec<String>,
        scope: String,
    ) {
        let token = CancellationToken::new();
        {
            let mut guard = self.active_cancel.lock().await;
            if let Some(prev) = guard.replace(token.clone()) {
                prev.cancel();
            }
        }

        tauri::async_runtime::spawn(async move {
            run_sync_pipeline(app, db, bq, profile, project_ids, scope, token).await;
        });
    }
}

pub async fn sync_single_dataset(
    db: &Database,
    bq: &BigQueryClient,
    profile: &ConnectionProfile,
    project_id: &str,
    dataset_id: &str,
) -> Result<usize, AppError> {
    let cancel = CancellationToken::new();
    let resources =
        metadata::list_dataset_resources(bq, profile, project_id, dataset_id, &cancel).await?;
    let count = resources.len();
    let sync_ts = Utc::now().timestamp();
    let db_clone = db.clone();
    let p = project_id.to_string();
    let d = dataset_id.to_string();

    tokio::task::spawn_blocking(move || {
        upsert_dataset_resources_batch(&db_clone, &[(p, d, resources)], sync_ts)
    })
    .await
    .map_err(|e| AppError::Internal(format!("Dataset sync writer failed: {e}")))??;

    Ok(count)
}

async fn run_sync_pipeline(
    app: AppHandle,
    db: Database,
    bq: Arc<BigQueryClient>,
    profile: ConnectionProfile,
    project_ids: Vec<String>,
    scope: String,
    cancel: CancellationToken,
) {
    let sync_started_at = Utc::now().timestamp();
    let total_datasets_all = Arc::new(AtomicUsize::new(0));
    let done_datasets_all = Arc::new(AtomicUsize::new(0));
    let indexed_resources_all = Arc::new(AtomicUsize::new(0));
    let skipped_datasets_all = Arc::new(AtomicUsize::new(0));

    for project_id in &project_ids {
        if cancel.is_cancelled() {
            emit_progress(
                &app,
                SyncProgressEvent {
                    scope: scope.clone(),
                    project_id: Some(project_id.clone()),
                    phase: "cancelled".into(),
                    datasets_total: total_datasets_all.load(Ordering::Relaxed),
                    datasets_done: done_datasets_all.load(Ordering::Relaxed),
                    resources_indexed: indexed_resources_all.load(Ordering::Relaxed),
                    skipped_datasets: skipped_datasets_all.load(Ordering::Relaxed),
                    message: "Metadata sync cancelled.".into(),
                },
            );
            return;
        }

        let _ = set_project_sync_state(&db, project_id, "syncing", None, None);
        emit_progress(
            &app,
            SyncProgressEvent {
                scope: scope.clone(),
                project_id: Some(project_id.clone()),
                phase: "datasets".into(),
                datasets_total: total_datasets_all.load(Ordering::Relaxed),
                datasets_done: done_datasets_all.load(Ordering::Relaxed),
                resources_indexed: indexed_resources_all.load(Ordering::Relaxed),
                skipped_datasets: skipped_datasets_all.load(Ordering::Relaxed),
                message: format!("Listing datasets in {project_id}..."),
            },
        );

        let datasets = match metadata::list_datasets(&bq, &profile, project_id, &cancel).await {
            Ok(list) => list,
            Err(AppError::Cancelled) => {
                let _ = set_project_sync_state(&db, project_id, "idle", None, None);
                emit_progress(
                    &app,
                    SyncProgressEvent {
                        scope,
                        project_id: Some(project_id.clone()),
                        phase: "cancelled".into(),
                        datasets_total: total_datasets_all.load(Ordering::Relaxed),
                        datasets_done: done_datasets_all.load(Ordering::Relaxed),
                        resources_indexed: indexed_resources_all.load(Ordering::Relaxed),
                        skipped_datasets: skipped_datasets_all.load(Ordering::Relaxed),
                        message: "Metadata sync cancelled.".into(),
                    },
                );
                return;
            }
            Err(err) => {
                let msg = err.to_string();
                let _ = set_project_sync_state(&db, project_id, "error", Some(&msg), None);
                emit_progress(
                    &app,
                    SyncProgressEvent {
                        scope: scope.clone(),
                        project_id: Some(project_id.clone()),
                        phase: "error".into(),
                        datasets_total: total_datasets_all.load(Ordering::Relaxed),
                        datasets_done: done_datasets_all.load(Ordering::Relaxed),
                        resources_indexed: indexed_resources_all.load(Ordering::Relaxed),
                        skipped_datasets: skipped_datasets_all.load(Ordering::Relaxed),
                        message: format!("{project_id}: {msg}"),
                    },
                );
                continue;
            }
        };

        let ds_ids: Vec<String> = datasets.iter().map(|d| d.dataset_id.clone()).collect();
        total_datasets_all.fetch_add(ds_ids.len(), Ordering::Relaxed);

        {
            let db_w = db.clone();
            let pid = project_id.clone();
            let _ = tokio::task::spawn_blocking(move || {
                upsert_datasets_batch(&db_w, &pid, &datasets, sync_started_at)
            })
            .await;
        }

        emit_progress(
            &app,
            SyncProgressEvent {
                scope: scope.clone(),
                project_id: Some(project_id.clone()),
                phase: "resources".into(),
                datasets_total: total_datasets_all.load(Ordering::Relaxed),
                datasets_done: done_datasets_all.load(Ordering::Relaxed),
                resources_indexed: indexed_resources_all.load(Ordering::Relaxed),
                skipped_datasets: skipped_datasets_all.load(Ordering::Relaxed),
                message: format!(
                    "Indexing {} dataset(s) in {project_id}...",
                    ds_ids.len()
                ),
            },
        );

        // Phase 2: bounded-concurrency resource fan-out + batched SQLite writer
        let (tx, mut rx) = mpsc::channel::<(String, String, Vec<ResourceUpsert>)>(64);
        let db_writer = db.clone();
        let app_writer = app.clone();
        let scope_writer = scope.clone();
        let pid_writer = project_id.clone();
        let total_ref = Arc::clone(&total_datasets_all);
        let done_ref = Arc::clone(&done_datasets_all);
        let res_ref = Arc::clone(&indexed_resources_all);
        let skip_ref = Arc::clone(&skipped_datasets_all);

        let writer_handle = tokio::spawn(async move {
            let mut buffer: Vec<(String, String, Vec<ResourceUpsert>)> =
                Vec::with_capacity(WRITER_BATCH_SIZE);
            let mut flush_tick = tokio::time::interval(Duration::from_millis(WRITER_FLUSH_MS));
            flush_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            let mut last_emit = Instant::now() - Duration::from_secs(1);

            loop {
                tokio::select! {
                    maybe_item = rx.recv() => {
                        match maybe_item {
                            Some(item) => {
                                buffer.push(item);
                                if buffer.len() >= WRITER_BATCH_SIZE {
                                    flush_buffer(
                                        &db_writer,
                                        &mut buffer,
                                        sync_started_at,
                                    ).await;
                                    if last_emit.elapsed() >= Duration::from_millis(PROGRESS_EMIT_MIN_MS) {
                                        last_emit = Instant::now();
                                        emit_progress(&app_writer, SyncProgressEvent {
                                            scope: scope_writer.clone(),
                                            project_id: Some(pid_writer.clone()),
                                            phase: "resources".into(),
                                            datasets_total: total_ref.load(Ordering::Relaxed),
                                            datasets_done: done_ref.load(Ordering::Relaxed),
                                            resources_indexed: res_ref.load(Ordering::Relaxed),
                                            skipped_datasets: skip_ref.load(Ordering::Relaxed),
                                            message: format!("Indexed {} objects...", res_ref.load(Ordering::Relaxed)),
                                        });
                                    }
                                }
                            }
                            None => {
                                flush_buffer(&db_writer, &mut buffer, sync_started_at).await;
                                break;
                            }
                        }
                    }
                    _ = flush_tick.tick() => {
                        if !buffer.is_empty() {
                            flush_buffer(&db_writer, &mut buffer, sync_started_at).await;
                            if last_emit.elapsed() >= Duration::from_millis(PROGRESS_EMIT_MIN_MS) {
                                last_emit = Instant::now();
                                emit_progress(&app_writer, SyncProgressEvent {
                                    scope: scope_writer.clone(),
                                    project_id: Some(pid_writer.clone()),
                                    phase: "resources".into(),
                                    datasets_total: total_ref.load(Ordering::Relaxed),
                                    datasets_done: done_ref.load(Ordering::Relaxed),
                                    resources_indexed: res_ref.load(Ordering::Relaxed),
                                    skipped_datasets: skip_ref.load(Ordering::Relaxed),
                                    message: format!("Indexed {} objects...", res_ref.load(Ordering::Relaxed)),
                                });
                            }
                        }
                    }
                }
            }
        });

        let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_DATASETS));
        let mut handles = Vec::with_capacity(ds_ids.len());

        for ds_id in ds_ids {
            if cancel.is_cancelled() {
                break;
            }
            let Ok(permit) = Arc::clone(&sem).acquire_owned().await else {
                break;
            };
            let bq_c = Arc::clone(&bq);
            let prof_c = profile.clone();
            let pid_c = project_id.clone();
            let cancel_c = cancel.clone();
            let tx_c = tx.clone();
            let done_c = Arc::clone(&done_datasets_all);
            let res_c = Arc::clone(&indexed_resources_all);
            let skip_c = Arc::clone(&skipped_datasets_all);

            handles.push(tokio::spawn(async move {
                let _permit = permit;
                if cancel_c.is_cancelled() {
                    return;
                }
                match metadata::list_dataset_resources(&bq_c, &prof_c, &pid_c, &ds_id, &cancel_c)
                    .await
                {
                    Ok(resources) => {
                        res_c.fetch_add(resources.len(), Ordering::Relaxed);
                        done_c.fetch_add(1, Ordering::Relaxed);
                        let _ = tx_c.send((pid_c, ds_id, resources)).await;
                    }
                    Err(AppError::Cancelled) => {}
                    Err(_) => {
                        skip_c.fetch_add(1, Ordering::Relaxed);
                        done_c.fetch_add(1, Ordering::Relaxed);
                    }
                }
            }));
        }

        drop(tx);
        for h in handles {
            let _ = h.await;
        }
        let _ = writer_handle.await;

        if cancel.is_cancelled() {
            let _ = set_project_sync_state(&db, project_id, "idle", None, None);
            emit_progress(
                &app,
                SyncProgressEvent {
                    scope,
                    project_id: Some(project_id.clone()),
                    phase: "cancelled".into(),
                    datasets_total: total_datasets_all.load(Ordering::Relaxed),
                    datasets_done: done_datasets_all.load(Ordering::Relaxed),
                    resources_indexed: indexed_resources_all.load(Ordering::Relaxed),
                    skipped_datasets: skipped_datasets_all.load(Ordering::Relaxed),
                    message: "Metadata sync cancelled.".into(),
                },
            );
            return;
        }

        // Only prune removed datasets after an uninterrupted full project sync
        let db_prune = db.clone();
        let pid_prune = project_id.clone();
        let _ = tokio::task::spawn_blocking(move || {
            prune_stale_project_metadata(&db_prune, &pid_prune, sync_started_at)
        })
        .await;

        let _ = set_project_sync_state(&db, project_id, "idle", None, Some(sync_started_at));
    }

    emit_progress(
        &app,
        SyncProgressEvent {
            scope,
            project_id: None,
            phase: "done".into(),
            datasets_total: total_datasets_all.load(Ordering::Relaxed),
            datasets_done: done_datasets_all.load(Ordering::Relaxed),
            resources_indexed: indexed_resources_all.load(Ordering::Relaxed),
            skipped_datasets: skipped_datasets_all.load(Ordering::Relaxed),
            message: format!(
                "Synced {} datasets and {} objects.",
                done_datasets_all.load(Ordering::Relaxed),
                indexed_resources_all.load(Ordering::Relaxed)
            ),
        },
    );
}

async fn flush_buffer(
    db: &Database,
    buffer: &mut Vec<(String, String, Vec<ResourceUpsert>)>,
    sync_ts: i64,
) {
    if buffer.is_empty() {
        return;
    }
    let batch = std::mem::take(buffer);
    let db_c = db.clone();
    let _ = tokio::task::spawn_blocking(move || {
        upsert_dataset_resources_batch(&db_c, &batch, sync_ts)
    })
    .await;
}

fn emit_progress(app: &AppHandle, event: SyncProgressEvent) {
    let _ = app.emit(SYNC_PROGRESS_EVENT, event);
}

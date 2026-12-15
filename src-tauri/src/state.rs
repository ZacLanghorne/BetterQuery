use crate::auth::AuthManager;
use crate::bigquery::BigQueryClient;
use crate::copilot::CopilotManager;
use crate::db::Database;
use crate::eda::EdaJobTracker;
use crate::indexer::MetadataIndexer;
use crate::results::ResultStore;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct ActiveJob {
    pub job_id: String,
    pub billing_project_id: String,
    pub location: Option<String>,
    pub cancel_token: CancellationToken,
}

#[derive(Default)]
pub struct JobRegistry {
    active: Mutex<HashMap<String, ActiveJob>>,
}

impl JobRegistry {
    pub async fn register(&self, tab_id: String, job: ActiveJob) {
        let mut guard = self.active.lock().await;
        if let Some(prev) = guard.insert(tab_id, job) {
            prev.cancel_token.cancel();
        }
    }

    pub async fn clear(&self, tab_id: &str, job_id: &str) {
        let mut guard = self.active.lock().await;
        if let Some(current) = guard.get(tab_id) {
            if current.job_id == job_id {
                guard.remove(tab_id);
            }
        }
    }

    pub async fn cancel(&self, tab_id: &str) -> Option<ActiveJob> {
        let mut guard = self.active.lock().await;
        if let Some(job) = guard.remove(tab_id) {
            job.cancel_token.cancel();
            return Some(job);
        }
        None
    }
}

pub struct AppState {
    pub db: Database,
    pub auth: Arc<AuthManager>,
    pub bq: Arc<BigQueryClient>,
    pub copilot: Arc<CopilotManager>,
    pub jobs: JobRegistry,
    pub eda_jobs: EdaJobTracker,
    pub results: ResultStore,
    pub indexer: MetadataIndexer,
}

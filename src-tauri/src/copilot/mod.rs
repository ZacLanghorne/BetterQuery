pub mod lsp_transport;
pub mod schema_context;

use crate::bigquery::{metadata, BigQueryClient};
use crate::db::metadata_repo::{get_resource_schema, ResourceSchemaDetail};
use crate::db::workspace_repo::get_or_create_active_profile;
use crate::db::Database;
use crate::error::AppError;
use lsp_transport::{LspClient, NotificationHandler, ServerRequestHandler};
use schema_context::{format_schema_context_ddl, schema_key, MAX_SCHEMA_CONTEXT_CHARS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;
use tokio::sync::Mutex;
use uuid::Uuid;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const VIEW_QUERY_CACHE_TTL: Duration = Duration::from_secs(600);

pub fn normalize_enterprise_uri(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        Some(trimmed.to_string())
    } else {
        Some(format!("https://{trimmed}"))
    }
}

fn encode_file_uri_component_chars(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '%' => out.push_str("%25"),
            ' ' => out.push_str("%20"),
            '#' => out.push_str("%23"),
            '?' => out.push_str("%3F"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn path_to_file_uri(path: &Path) -> String {
    let slash_path = path.to_string_lossy().replace('\\', "/");
    let encoded = encode_file_uri_component_chars(&slash_path);
    if encoded.starts_with("//") {
        format!("file:{encoded}")
    } else if encoded.starts_with('/') {
        format!("file://{encoded}")
    } else {
        format!("file:///{encoded}")
    }
}

pub fn build_copilot_settings_object(enterprise_uri: Option<&str>) -> Value {
    let mut settings = serde_json::Map::new();
    settings.insert(
        "github".to_string(),
        json!({
            "copilot": {
                "enable": {
                    "*": true,
                    "sql": true
                },
                "editor": {
                    "enableAutoCompletions": true,
                    "showEditorCompletions": true
                }
            }
        }),
    );
    settings.insert("telemetry".to_string(), json!({ "telemetryLevel": "off" }));
    if let Some(ent) = normalize_enterprise_uri(enterprise_uri) {
        settings.insert("github-enterprise".to_string(), json!({ "uri": ent }));
    }
    Value::Object(settings)
}

pub fn build_workspace_configuration_reply(
    params: &Value,
    enterprise_uri: Option<&str>,
) -> Value {
    let normalized_ent = normalize_enterprise_uri(enterprise_uri);
    let Some(items) = params.get("items").and_then(|v| v.as_array()) else {
        return json!([]);
    };

    let values: Vec<Value> = items
        .iter()
        .map(|item| {
            let section = item.get("section").and_then(|s| s.as_str()).unwrap_or("");
            match section {
                "github.copilot" => json!({
                    "enable": {
                        "*": true,
                        "sql": true
                    },
                    "editor": {
                        "enableAutoCompletions": true,
                        "showEditorCompletions": true
                    }
                }),
                "github-enterprise" => normalized_ent
                    .as_ref()
                    .map(|ent| json!({ "uri": ent }))
                    .unwrap_or(Value::Null),
                "copilot.file.encoding" => json!("utf-8"),
                "telemetry" => json!({ "telemetryLevel": "off" }),
                "http" => Value::Null,
                _ => Value::Null,
            }
        })
        .collect();

    Value::Array(values)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotStatusPayload {
    pub engine_installed: bool,
    pub engine_source: Option<String>,
    pub engine_path: Option<String>,
    pub node_version: Option<String>,
    pub running: bool,
    pub auth_status: String,
    pub username: Option<String>,
    pub enterprise_uri: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotSignInInitiateResult {
    pub status: String,
    pub user_code: Option<String>,
    pub verification_uri: Option<String>,
    pub expires_in: Option<u64>,
    pub username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotModelInfo {
    pub id: String,
    pub name: String,
    pub scopes: Vec<String>,
    pub preview: bool,
    pub is_chat_default: bool,
    pub is_chat_fallback: bool,
    pub billing_multiplier: Option<f64>,
    pub is_premium: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotSelectedCompletionInfo {
    pub text: String,
    pub start_line: u32,
    pub start_character: u32,
    pub end_line: u32,
    pub end_character: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotInlineItem {
    pub insert_text: String,
    pub start_line: u32,
    pub start_character: u32,
    pub end_line: u32,
    pub end_character: u32,
    pub command_id: Option<String>,
    pub command_arguments: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotChatSendResult {
    pub conversation_id: String,
    pub turn_id: String,
    pub reply: String,
    pub model_name: Option<String>,
    pub credits_used: Option<f64>,
    pub billing_multiplier: Option<f64>,
}

pub fn parse_chat_turn_billing(
    res: &Value,
    fallback_multiplier: Option<f64>,
) -> (Option<String>, Option<f64>, Option<f64>) {
    let model_name = res
        .get("modelName")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let precise = res.get("preciseCredits").and_then(|v| v.as_f64());
    let formatted_or_num = res.get("credits").and_then(|v| {
        v.as_f64()
            .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
    });
    let credits_used = precise
        .or(formatted_or_num)
        .filter(|c| c.is_finite() && *c >= 0.0);

    let billing_multiplier = res
        .get("billingMultiplier")
        .and_then(|v| v.as_f64())
        .filter(|m| m.is_finite() && *m >= 0.0)
        .or_else(|| fallback_multiplier.filter(|m| m.is_finite() && *m >= 0.0));

    (model_name, credits_used, billing_multiplier)
}

pub fn schema_tables_cache_key(
    tables: &[(String, String, String)],
    include_views: bool,
) -> String {
    let mut keys: Vec<String> = tables
        .iter()
        .map(|(p, d, r)| schema_key(p, d, r))
        .collect();
    keys.sort();
    keys.dedup();
    format!("{}:{}", if include_views { 1 } else { 0 }, keys.join(","))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CopilotProgressEvent {
    conversation_id: String,
    turn_id: String,
    kind: String,
    delta: Option<String>,
    full_text: String,
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CopilotInstallStatusEvent {
    phase: String,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CopilotServerStatusEvent {
    status: String,
    message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CopilotQuotaBucket {
    pub percent_remaining: f64,
    pub percent_used: f64,
    pub unlimited: bool,
    pub overage_permitted: bool,
    pub overage_count: Option<f64>,
    pub entitlement: Option<f64>,
    pub used: Option<f64>,
    pub quota_remaining: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CopilotQuotaPayload {
    pub copilot_plan: Option<String>,
    pub reset_date: Option<String>,
    pub token_based_billing: bool,
    pub premium_interactions: Option<CopilotQuotaBucket>,
    pub chat: Option<CopilotQuotaBucket>,
    pub completions: Option<CopilotQuotaBucket>,
}

fn parse_quota_bucket(val: Option<&Value>) -> Option<CopilotQuotaBucket> {
    let obj = val?.as_object()?;
    let unlimited = obj.get("unlimited").and_then(|v| v.as_bool()).unwrap_or(false);
    let raw_remaining = obj
        .get("percentRemaining")
        .or_else(|| obj.get("percent_remaining"))
        .and_then(|v| v.as_f64())
        .unwrap_or(if unlimited { 100.0 } else { 0.0 });
    let percent_remaining = raw_remaining.clamp(0.0, 100.0);
    let percent_used = if unlimited {
        0.0
    } else {
        (100.0 - percent_remaining).clamp(0.0, 100.0)
    };
    let overage_permitted = obj
        .get("overagePermitted")
        .or_else(|| obj.get("overageEnabled"))
        .or_else(|| obj.get("overage_permitted"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let overage_count = obj
        .get("overageCount")
        .or_else(|| obj.get("overageUsed"))
        .or_else(|| obj.get("overage_count"))
        .and_then(|v| v.as_f64());
    let entitlement = obj
        .get("entitlement")
        .or_else(|| obj.get("quota"))
        .and_then(|v| v.as_f64());
    let quota_remaining = obj
        .get("quotaRemaining")
        .or_else(|| obj.get("quota_remaining"))
        .and_then(|v| v.as_f64());
    let explicit_used = obj
        .get("used")
        .or_else(|| obj.get("creditsUsed"))
        .or_else(|| obj.get("credits_used"))
        .and_then(|v| v.as_f64());
    let used = explicit_used.or_else(|| match (entitlement, quota_remaining) {
        (Some(ent), Some(rem)) => Some((ent - rem).max(0.0)),
        _ => None,
    });

    Some(CopilotQuotaBucket {
        percent_remaining,
        percent_used,
        unlimited,
        overage_permitted,
        overage_count,
        entitlement,
        used,
        quota_remaining,
    })
}

pub fn parse_copilot_quota(val: &Value) -> Option<CopilotQuotaPayload> {
    let obj = val.as_object()?;
    let premium_interactions = parse_quota_bucket(
        obj.get("premiumInteractions")
            .or_else(|| obj.get("premium_interactions")),
    );
    let chat = parse_quota_bucket(obj.get("chat"));
    let completions = parse_quota_bucket(obj.get("completions"));

    if premium_interactions.is_none() && chat.is_none() && completions.is_none() {
        return None;
    }

    let copilot_plan = obj
        .get("copilotPlan")
        .or_else(|| obj.get("copilot_plan"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let reset_date = obj
        .get("resetDateUtc")
        .or_else(|| obj.get("resetDate"))
        .or_else(|| {
            premium_interactions
                .as_ref()
                .and(obj.get("premium_interactions"))
                .and_then(|b| b.get("resetDate"))
        })
        .or_else(|| obj.get("chat").and_then(|b| b.get("resetDate")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let token_based_billing = obj
        .get("tokenBasedBillingEnabled")
        .and_then(|v| v.as_bool())
        .unwrap_or_else(|| {
            premium_interactions
                .as_ref()
                .and_then(|p| p.entitlement)
                .is_some()
        });

    Some(CopilotQuotaPayload {
        copilot_plan,
        reset_date,
        token_based_billing,
        premium_interactions,
        chat,
        completions,
    })
}

#[derive(Debug, Clone)]
enum EngineCommand {
    DirectBinary(PathBuf),
    NodeScript { node_bin: String, script: PathBuf },
}

#[derive(Debug, Clone)]
struct EngineResolution {
    source: String,
    display_path: PathBuf,
    command: EngineCommand,
}

struct ActiveTurnTracker {
    conversation_id: String,
    turn_id: String,
    accumulated: String,
    tab_id: String,
}

#[derive(Default)]
struct CopilotRuntime {
    client: Option<Arc<LspClient>>,
    enterprise_uri: Option<String>,
    engine_path: Option<String>,
    doc_versions: HashMap<String, i64>,
    doc_texts: HashMap<String, String>,
    last_focused_uri: Option<String>,
    last_schema_hash: String,
    last_schema_tables_key: String,
    inline_request_seqs: HashMap<String, u64>,
    opened_uris: HashSet<String>,
    auth_status: String,
    username: Option<String>,
    last_error: Option<String>,
    cached_models: Vec<CopilotModelInfo>,
    cached_quota: Option<CopilotQuotaPayload>,
}

type ViewQueryCache = Arc<Mutex<HashMap<String, (Option<String>, Instant)>>>;

pub struct CopilotManager {
    data_dir: PathBuf,
    runtime: Arc<Mutex<CopilotRuntime>>,
    turns: Arc<StdMutex<HashMap<String, ActiveTurnTracker>>>,
    view_query_cache: ViewQueryCache,
}

impl CopilotManager {
    pub fn new(app_data_dir: PathBuf) -> Self {
        Self {
            data_dir: app_data_dir.join("copilot"),
            runtime: Arc::new(Mutex::new(CopilotRuntime {
                auth_status: "Unknown".to_string(),
                ..Default::default()
            })),
            turns: Arc::new(StdMutex::new(HashMap::new())),
            view_query_cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn managed_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn workspace_dir(&self) -> PathBuf {
        self.data_dir.join("workspace")
    }

    pub fn schema_context_uri(&self) -> String {
        path_to_file_uri(&self.workspace_dir().join("schema-context.sql"))
    }

    pub fn normalize_doc_uri(&self, raw_uri: &str) -> String {
        let trimmed = raw_uri.trim();
        if trimmed.starts_with("file://") {
            return trimmed.to_string();
        }
        let raw_name = trimmed
            .strip_prefix("inmemory://betterquery/")
            .unwrap_or(trimmed)
            .rsplit('/')
            .next()
            .unwrap_or("scratch.sql");
        let sanitized: String = raw_name
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let file_name = if sanitized.trim_matches('.').is_empty() {
            "scratch.sql".to_string()
        } else if sanitized.ends_with(".sql") || sanitized.ends_with(".bqsql") {
            sanitized
        } else {
            format!("{sanitized}.sql")
        };
        path_to_file_uri(&self.workspace_dir().join(file_name))
    }

    fn detect_node_version() -> Option<String> {
        let mut cmd = std::process::Command::new("node");
        cmd.arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let out = cmd.output().ok()?;
        if !out.status.success() {
            return None;
        }
        let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if ver.is_empty() {
            None
        } else {
            Some(ver)
        }
    }

    fn find_on_path(bin_name: &str) -> Option<PathBuf> {
        #[cfg(windows)]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let mut c = std::process::Command::new("where.exe");
            c.arg(bin_name);
            c.creation_flags(CREATE_NO_WINDOW);
            c
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = std::process::Command::new("which");
            c.arg(bin_name);
            c
        };

        let out = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        stdout
            .lines()
            .map(str::trim)
            .find(|l| !l.is_empty())
            .map(PathBuf::from)
    }

    fn resolve_engine(&self, custom_path: Option<&str>) -> Option<EngineResolution> {
        // 1. User-configured custom binary or script path
        if let Some(raw) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(raw);
            if p.exists() {
                let is_js = p
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("js") || e.eq_ignore_ascii_case("cjs") || e.eq_ignore_ascii_case("mjs"));
                let command = if is_js {
                    EngineCommand::NodeScript {
                        node_bin: "node".to_string(),
                        script: p.clone(),
                    }
                } else {
                    EngineCommand::DirectBinary(p.clone())
                };
                return Some(EngineResolution {
                    source: "custom".to_string(),
                    display_path: p,
                    command,
                });
            }
        }

        // 2. Managed BetterQuery AppData installation
        let managed_pkg_dir = self
            .data_dir
            .join("node_modules")
            .join("@github")
            .join("copilot-language-server");

        let managed_script = managed_pkg_dir.join("dist").join("language-server.js");
        if managed_script.exists() {
            return Some(EngineResolution {
                source: "managed".to_string(),
                display_path: managed_script.clone(),
                command: EngineCommand::NodeScript {
                    node_bin: "node".to_string(),
                    script: managed_script,
                },
            });
        }

        let managed_native = managed_pkg_dir
            .join("native")
            .join("win32-x64")
            .join("copilot-language-server.exe");
        if managed_native.exists() {
            return Some(EngineResolution {
                source: "managed".to_string(),
                display_path: managed_native.clone(),
                command: EngineCommand::DirectBinary(managed_native),
            });
        }

        // 3. Global binary on PATH
        if let Some(global_bin) = Self::find_on_path("copilot-language-server") {
            return Some(EngineResolution {
                source: "path".to_string(),
                display_path: global_bin.clone(),
                command: EngineCommand::DirectBinary(global_bin),
            });
        }

        None
    }

    pub async fn status(
        &self,
        enterprise_uri: Option<String>,
        custom_path: Option<String>,
    ) -> CopilotStatusPayload {
        let node_version = tokio::task::spawn_blocking(Self::detect_node_version)
            .await
            .ok()
            .flatten();
        let resolved = self.resolve_engine(custom_path.as_deref());

        let (running, auth_status, username, last_error, client_opt) = {
            let guard = self.runtime.lock().await;
            (
                guard.client.is_some(),
                guard.auth_status.clone(),
                guard.username.clone(),
                guard.last_error.clone(),
                guard.client.clone(),
            )
        };

        let mut payload = CopilotStatusPayload {
            engine_installed: resolved.is_some(),
            engine_source: resolved.as_ref().map(|r| r.source.clone()),
            engine_path: resolved
                .as_ref()
                .map(|r| r.display_path.to_string_lossy().to_string()),
            node_version,
            running,
            auth_status,
            username,
            enterprise_uri,
            error: last_error,
        };

        if let Some(client) = client_opt {
            if let Ok(res) = client
                .send_request("checkStatus", json!({ "options": {} }), Duration::from_secs(5))
                .await
            {
                let status_str = res
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Unknown")
                    .to_string();
                let user_opt = res
                    .get("user")
                    .and_then(|v| v.as_str())
                    .map(str::to_string);

                let mut guard = self.runtime.lock().await;
                guard.auth_status = status_str.clone();
                if user_opt.is_some() {
                    guard.username = user_opt.clone();
                }
                payload.auth_status = status_str;
                payload.username = guard.username.clone();
            }
        }

        payload
    }

    pub async fn install_engine(&self, app: &AppHandle) -> Result<CopilotStatusPayload, AppError> {
        let node_ver = tokio::task::spawn_blocking(Self::detect_node_version)
            .await
            .map_err(|e| AppError::Internal(format!("Node check failed: {e}")))?;

        let Some(ver) = node_ver else {
            return Err(AppError::Config(
                "Node.js (>= 20.8) was not found on PATH. Install Node.js LTS or set a custom copilot-language-server path in Settings."
                    .to_string(),
            ));
        };

        let _ = app.emit(
            "copilot://install-status",
            CopilotInstallStatusEvent {
                phase: "installing".to_string(),
                message: format!("Installing @github/copilot-language-server using Node {ver}..."),
            },
        );

        std::fs::create_dir_all(&self.data_dir).map_err(|e| {
            AppError::Internal(format!(
                "Failed creating Copilot directory {}: {e}",
                self.data_dir.display()
            ))
        })?;

        #[cfg(windows)]
        let npm_bin = "npm.cmd";
        #[cfg(not(windows))]
        let npm_bin = "npm";

        let mut cmd = Command::new(npm_bin);
        cmd.arg("install")
            .arg("--prefix")
            .arg(&self.data_dir)
            .arg("--no-audit")
            .arg("--no-fund")
            .arg("@github/copilot-language-server")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let output = cmd.output().await.map_err(|e| {
            let msg = format!("Failed executing {npm_bin}: {e}");
            let _ = app.emit(
                "copilot://install-status",
                CopilotInstallStatusEvent {
                    phase: "error".to_string(),
                    message: msg.clone(),
                },
            );
            AppError::Internal(msg)
        })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            let msg = format!("npm install failed: {detail}");
            let _ = app.emit(
                "copilot://install-status",
                CopilotInstallStatusEvent {
                    phase: "error".to_string(),
                    message: msg.clone(),
                },
            );
            return Err(AppError::Internal(msg));
        }

        let _ = app.emit(
            "copilot://install-status",
            CopilotInstallStatusEvent {
                phase: "done".to_string(),
                message: "GitHub Copilot language server installed successfully.".to_string(),
            },
        );

        Ok(self.status(None, None).await)
    }

    pub async fn ensure_started(
        &self,
        app: &AppHandle,
        enterprise_uri: Option<String>,
        custom_path: Option<String>,
    ) -> Result<Arc<LspClient>, AppError> {
        let clean_ent = normalize_enterprise_uri(enterprise_uri.as_deref());
        let clean_custom = custom_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        {
            let guard = self.runtime.lock().await;
            if let Some(client) = &guard.client {
                if guard.enterprise_uri == clean_ent && guard.engine_path == clean_custom {
                    return Ok(Arc::clone(client));
                }
            }
        }

        // Restart cleanly if enterprise URI or custom engine path changed
        self.stop().await;

        let ws_dir = self.workspace_dir();
        let _ = std::fs::create_dir_all(&ws_dir);
        let ws_uri = path_to_file_uri(&ws_dir);

        let resolved = self
            .resolve_engine(clean_custom.as_deref())
            .ok_or_else(|| {
                AppError::Config(
                    "GitHub Copilot language server is not installed. Click 'Install Copilot Engine' in Settings -> GitHub Copilot or set a custom path."
                        .to_string(),
                )
            })?;

        let mut cmd = match &resolved.command {
            EngineCommand::DirectBinary(bin) => {
                let mut c = Command::new(bin);
                c.arg("--stdio");
                c
            }
            EngineCommand::NodeScript { node_bin, script } => {
                let mut c = Command::new(node_bin);
                c.arg(script).arg("--stdio");
                c
            }
        };

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(ent) = &clean_ent {
            cmd.env("GITHUB_ENTERPRISE_URL", ent);
        }
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd.spawn().map_err(|e| {
            AppError::Internal(format!(
                "Failed spawning Copilot language server ({}): {e}",
                resolved.display_path.display()
            ))
        })?;

        let app_for_notif = app.clone();
        let turns_for_notif = Arc::clone(&self.turns);
        let runtime_for_notif = Arc::clone(&self.runtime);

        let on_notification: NotificationHandler = Arc::new(move |method, params| {
            match method.as_str() {
                "$/progress" => {
                    // Must stay synchronous inside the LSP stdout reader loop so token chunks
                    // accumulate strictly in FIFO wire order and complete before final RPC reply.
                    Self::handle_progress_notification(&app_for_notif, &turns_for_notif, &params);
                }
                "$/copilot/status"
                | "statusNotification"
                | "didChangeStatus"
                | "didChangeStatus/v2" => {
                    let status = params
                        .get("kind")
                        .or_else(|| params.get("status"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("Normal")
                        .to_string();
                    let message = params
                        .get("message")
                        .and_then(|v| v.as_str())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let _ = app_for_notif.emit(
                        "copilot://status",
                        CopilotServerStatusEvent {
                            status: status.clone(),
                            message: message.clone(),
                        },
                    );
                    if status.eq_ignore_ascii_case("Error")
                        || status.eq_ignore_ascii_case("Warning")
                        || status.eq_ignore_ascii_case("Inactive")
                    {
                        let runtime_clone = Arc::clone(&runtime_for_notif);
                        tokio::spawn(async move {
                            let mut guard = runtime_clone.lock().await;
                            guard.last_error = message;
                        });
                    } else if status.eq_ignore_ascii_case("Normal") {
                        let runtime_clone = Arc::clone(&runtime_for_notif);
                        tokio::spawn(async move {
                            let mut guard = runtime_clone.lock().await;
                            guard.last_error = None;
                        });
                    }
                }
                "copilot/quotaChange" => {
                    if let Some(quota) = parse_copilot_quota(&params) {
                        let _ = app_for_notif.emit("copilot://quota", quota.clone());
                        let runtime_clone = Arc::clone(&runtime_for_notif);
                        tokio::spawn(async move {
                            let mut guard = runtime_clone.lock().await;
                            guard.cached_quota = Some(quota);
                        });
                    }
                }
                _ => {}
            }
        });

        let ent_for_req = clean_ent.clone();
        let on_server_request: ServerRequestHandler = Arc::new(move |method, params| {
            match method.as_str() {
                "workspace/configuration" => {
                    build_workspace_configuration_reply(&params, ent_for_req.as_deref())
                }
                "window/showMessageRequest" => Value::Null,
                _ => Value::Null,
            }
        });

        let runtime_for_exit = Arc::clone(&self.runtime);
        let app_for_exit = app.clone();
        let on_exit = Arc::new(move |reason: Option<String>| {
            let rt = Arc::clone(&runtime_for_exit);
            let app_c = app_for_exit.clone();
            tokio::spawn(async move {
                let mut guard = rt.lock().await;
                guard.client = None;
                guard.opened_uris.clear();
                guard.doc_versions.clear();
                guard.doc_texts.clear();
                guard.last_focused_uri = None;
                guard.last_schema_hash.clear();
                guard.last_schema_tables_key.clear();
                guard.inline_request_seqs.clear();
                guard.cached_models.clear();
                guard.cached_quota = None;
                guard.last_error = reason.clone();
                let _ = app_c.emit(
                    "copilot://status",
                    CopilotServerStatusEvent {
                        status: "Stopped".to_string(),
                        message: reason,
                    },
                );
            });
        });

        let client = Arc::new(
            LspClient::from_child(child, on_notification, on_server_request, on_exit)
                .map_err(AppError::Internal)?,
        );

        let mut init_options = serde_json::Map::new();
        init_options.insert(
            "editorInfo".to_string(),
            json!({ "name": "BetterQuery", "version": env!("CARGO_PKG_VERSION") }),
        );
        init_options.insert(
            "editorPluginInfo".to_string(),
            json!({ "name": "betterquery-copilot", "version": env!("CARGO_PKG_VERSION") }),
        );
        if let Some(ent) = &clean_ent {
            init_options.insert("github-enterprise".to_string(), json!({ "uri": ent }));
        }

        let init_params = json!({
            "processId": std::process::id(),
            "clientInfo": { "name": "BetterQuery", "version": env!("CARGO_PKG_VERSION") },
            "rootUri": ws_uri,
            "workspaceFolders": [
                {
                    "uri": ws_uri,
                    "name": "betterquery"
                }
            ],
            "capabilities": {
                "workspace": {
                    "configuration": true,
                    "workspaceFolders": true
                },
                "window": {
                    "workDoneProgress": true
                },
                "textDocument": {
                    "synchronization": {
                        "dynamicRegistration": false,
                        "didSave": false
                    },
                    "inlineCompletion": {
                        "dynamicRegistration": false
                    }
                }
            },
            "initializationOptions": Value::Object(init_options),
        });

        client
            .send_request("initialize", init_params, Duration::from_secs(15))
            .await
            .map_err(|e| AppError::Internal(format!("Copilot LSP initialize failed: {e}")))?;

        client
            .send_notification("initialized", json!({}))
            .await
            .map_err(AppError::Internal)?;

        let _ = client
            .send_notification(
                "workspace/didChangeConfiguration",
                json!({ "settings": build_copilot_settings_object(clean_ent.as_deref()) }),
            )
            .await;

        // Check initial auth status
        let mut auth_status = "NotSignedIn".to_string();
        let mut username = None;
        if let Ok(res) = client
            .send_request("checkStatus", json!({ "options": {} }), Duration::from_secs(5))
            .await
        {
            auth_status = res
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("NotSignedIn")
                .to_string();
            username = res
                .get("user")
                .and_then(|v| v.as_str())
                .map(str::to_string);
        }

        {
            let mut guard = self.runtime.lock().await;
            guard.client = Some(Arc::clone(&client));
            guard.enterprise_uri = clean_ent;
            guard.engine_path = clean_custom;
            guard.auth_status = auth_status;
            guard.username = username;
            guard.last_error = None;
            guard.opened_uris.clear();
            guard.doc_versions.clear();
            guard.doc_texts.clear();
            guard.last_focused_uri = None;
            guard.last_schema_hash.clear();
        }

        Ok(client)
    }

    fn apply_progress_payload(
        turns: &mut HashMap<String, ActiveTurnTracker>,
        params: &Value,
    ) -> Option<CopilotProgressEvent> {
        let token = params.get("token").and_then(|t| t.as_str())?;
        let value = params.get("value")?;

        let kind = value
            .get("kind")
            .and_then(|k| k.as_str())
            .unwrap_or("report")
            .to_string();

        let mut delta_text = value
            .get("reply")
            .or_else(|| value.get("delta"))
            .or_else(|| value.get("message"))
            .and_then(|v| v.as_str())
            .map(str::to_string);

        if delta_text.is_none() {
            if let Some(rounds) = value.get("editAgentRounds").and_then(|v| v.as_array()) {
                let mut combined = String::new();
                for r in rounds {
                    if let Some(part) = r.get("reply").and_then(|v| v.as_str()) {
                        combined.push_str(part);
                    }
                }
                if !combined.is_empty() {
                    delta_text = Some(combined);
                }
            }
        }

        let err_msg = value
            .get("error")
            .and_then(|e| e.get("message").or(Some(e)))
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let conv_id_hint = value
            .get("conversationId")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let turn_id_hint = value
            .get("turnId")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let tracker = turns.get_mut(token)?;
        if let Some(cid) = conv_id_hint {
            if !cid.is_empty() {
                tracker.conversation_id = cid;
            }
        }
        if let Some(tid) = turn_id_hint {
            if !tid.is_empty() {
                tracker.turn_id = tid;
            }
        }
        if let Some(d) = &delta_text {
            tracker.accumulated.push_str(d);
        }
        let _ = &tracker.tab_id;

        Some(CopilotProgressEvent {
            conversation_id: tracker.conversation_id.clone(),
            turn_id: tracker.turn_id.clone(),
            kind,
            delta: delta_text,
            full_text: tracker.accumulated.clone(),
            error: err_msg,
        })
    }

    fn handle_progress_notification(
        app: &AppHandle,
        turns: &Arc<StdMutex<HashMap<String, ActiveTurnTracker>>>,
        params: &Value,
    ) {
        let event_payload = {
            let mut guard = turns.lock().unwrap_or_else(|e| e.into_inner());
            Self::apply_progress_payload(&mut guard, params)
        };
        if let Some(payload) = event_payload {
            let _ = app.emit("copilot://chat-progress", payload);
        }
    }

    pub async fn stop(&self) {
        let client = {
            let mut guard = self.runtime.lock().await;
            guard.opened_uris.clear();
            guard.doc_versions.clear();
            guard.doc_texts.clear();
            guard.last_focused_uri = None;
            guard.last_schema_hash.clear();
            guard.last_schema_tables_key.clear();
            guard.inline_request_seqs.clear();
            guard.cached_models.clear();
            guard.cached_quota = None;
            guard.client.take()
        };
        if let Some(c) = client {
            c.shutdown().await;
        }
    }

    pub async fn sign_in_initiate(
        &self,
        app: &AppHandle,
        enterprise_uri: Option<String>,
        custom_path: Option<String>,
    ) -> Result<CopilotSignInInitiateResult, AppError> {
        let client = self
            .ensure_started(app, enterprise_uri, custom_path)
            .await?;

        let res = client
            .send_request("signInInitiate", json!({}), Duration::from_secs(15))
            .await
            .map_err(|e| AppError::Auth(format!("Copilot sign-in initiation failed: {e}")))?;

        let status = res
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("PromptUser")
            .to_string();
        let user_code = res
            .get("userCode")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let verification_uri = res
            .get("verificationUri")
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let expires_in = res.get("expiresIn").and_then(|v| v.as_u64());
        let username = res
            .get("user")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        if status.eq_ignore_ascii_case("AlreadySignedIn") || status.eq_ignore_ascii_case("OK") {
            let mut guard = self.runtime.lock().await;
            guard.auth_status = "OK".to_string();
            if username.is_some() {
                guard.username = username.clone();
            }
        }

        Ok(CopilotSignInInitiateResult {
            status,
            user_code,
            verification_uri,
            expires_in,
            username,
        })
    }

    pub async fn sign_in_confirm(
        &self,
        app: &AppHandle,
        user_code: &str,
        enterprise_uri: Option<String>,
        custom_path: Option<String>,
    ) -> Result<CopilotStatusPayload, AppError> {
        let client = self
            .ensure_started(app, enterprise_uri.clone(), custom_path.clone())
            .await?;

        let res = client
            .send_request(
                "signInConfirm",
                json!({ "userCode": user_code }),
                Duration::from_secs(120),
            )
            .await
            .map_err(|e| AppError::Auth(format!("Copilot sign-in confirmation failed: {e}")))?;

        let status = res
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("NotAuthorized")
            .to_string();
        let username = res
            .get("user")
            .and_then(|v| v.as_str())
            .map(str::to_string);

        {
            let mut guard = self.runtime.lock().await;
            guard.auth_status = status;
            if username.is_some() {
                guard.username = username;
            }
        }

        Ok(self.status(enterprise_uri, custom_path).await)
    }

    pub async fn sign_out(
        &self,
        enterprise_uri: Option<String>,
        custom_path: Option<String>,
    ) -> Result<CopilotStatusPayload, AppError> {
        let client_opt = self.runtime.lock().await.client.clone();
        if let Some(client) = client_opt {
            let _ = client
                .send_request("signOut", json!({}), Duration::from_secs(10))
                .await;
        }
        {
            let mut guard = self.runtime.lock().await;
            guard.auth_status = "NotSignedIn".to_string();
            guard.username = None;
            guard.cached_models.clear();
            guard.cached_quota = None;
        }
        Ok(self.status(enterprise_uri, custom_path).await)
    }

    async fn fetch_models_with_client(&self, client: &LspClient) -> Result<Vec<CopilotModelInfo>, AppError> {
        let res = client
            .send_request("copilot/models", json!({}), Duration::from_secs(15))
            .await
            .map_err(|e| AppError::Internal(format!("Failed fetching Copilot models: {e}")))?;

        let arr = if let Some(a) = res.as_array() {
            a.clone()
        } else if let Some(a) = res.get("models").and_then(|m| m.as_array()) {
            a.clone()
        } else {
            Vec::new()
        };

        let mut models = Vec::new();
        for item in arr {
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if id.is_empty() {
                continue;
            }
            let name = item
                .get("modelName")
                .or_else(|| item.get("name"))
                .and_then(|v| v.as_str())
                .unwrap_or(&id)
                .to_string();
            let scopes = item
                .get("scopes")
                .and_then(|v| v.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|s| s.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let preview = item
                .get("preview")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let is_chat_default = item
                .get("isChatDefault")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let is_chat_fallback = item
                .get("isChatFallback")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let billing = item.get("billing");
            let billing_multiplier = billing
                .and_then(|b| b.get("multiplier"))
                .and_then(|v| v.as_f64());
            let is_premium = billing
                .and_then(|b| b.get("isPremium").or_else(|| b.get("is_premium")))
                .and_then(|v| v.as_bool());
            models.push(CopilotModelInfo {
                id,
                name,
                scopes,
                preview,
                is_chat_default,
                is_chat_fallback,
                billing_multiplier,
                is_premium,
            });
        }

        if !models.is_empty() {
            let mut guard = self.runtime.lock().await;
            guard.cached_models = models.clone();
        }

        Ok(models)
    }

    pub async fn list_models(
        &self,
        app: &AppHandle,
        enterprise_uri: Option<String>,
        custom_path: Option<String>,
    ) -> Result<Vec<CopilotModelInfo>, AppError> {
        let client = self
            .ensure_started(app, enterprise_uri, custom_path)
            .await?;
        self.fetch_models_with_client(&client).await
    }

    pub async fn check_quota(
        &self,
        app: &AppHandle,
        enterprise_uri: Option<String>,
        custom_path: Option<String>,
    ) -> Result<Option<CopilotQuotaPayload>, AppError> {
        let client = self
            .ensure_started(app, enterprise_uri, custom_path)
            .await?;

        match client
            .send_request("checkQuota", json!({}), Duration::from_secs(10))
            .await
        {
            Ok(res) => {
                if let Some(quota) = parse_copilot_quota(&res) {
                    {
                        let mut guard = self.runtime.lock().await;
                        guard.cached_quota = Some(quota.clone());
                    }
                    let _ = app.emit("copilot://quota", quota.clone());
                    Ok(Some(quota))
                } else {
                    Ok(self.runtime.lock().await.cached_quota.clone())
                }
            }
            Err(_) => Ok(self.runtime.lock().await.cached_quota.clone()),
        }
    }

    pub async fn build_schema_context(
        &self,
        db: &Database,
        bq: &Arc<BigQueryClient>,
        tables: &[(String, String, String)],
        include_view_definitions: bool,
    ) -> Result<String, AppError> {
        resolve_schema_context_ddl(
            db,
            bq,
            &self.view_query_cache,
            tables,
            include_view_definitions,
        )
        .await
    }

    pub async fn sync_document_and_schema(
        &self,
        app: &AppHandle,
        db: &Database,
        bq: &Arc<BigQueryClient>,
        params: SyncDocParams,
    ) -> Result<(), AppError> {
        let client = self
            .ensure_started(app, params.enterprise_uri, params.custom_path)
            .await?;

        let effective_uri = self.normalize_doc_uri(&params.uri);

        sync_uri_text_with_runtime(
            &self.runtime,
            &client,
            &effective_uri,
            &params.language_id,
            params.version,
            &params.text,
        )
        .await?;

        sync_focus_with_runtime(&self.runtime, &client, &effective_uri).await;

        if params.share_schema_context {
            let tables_key =
                schema_tables_cache_key(&params.schema_tables, params.include_view_definitions);
            let already_synced_tables = {
                let guard = self.runtime.lock().await;
                guard.last_schema_tables_key == tables_key
            };
            if !already_synced_tables {
                let ddl = resolve_schema_context_ddl(
                    db,
                    bq,
                    &self.view_query_cache,
                    &params.schema_tables,
                    params.include_view_definitions,
                )
                .await
                .unwrap_or_default();

                let needs_sync = {
                    let mut guard = self.runtime.lock().await;
                    guard.last_schema_tables_key = tables_key;
                    if guard.last_schema_hash != ddl {
                        guard.last_schema_hash = ddl.clone();
                        true
                    } else {
                        false
                    }
                };

                if needs_sync {
                    let schema_uri = self.schema_context_uri();
                    sync_uri_text_with_runtime(&self.runtime, &client, &schema_uri, "sql", 1, &ddl)
                        .await?;
                }
            }
        }

        Ok(())
    }

    pub async fn inline_complete(
        &self,
        app: &AppHandle,
        db: &Database,
        bq: &Arc<BigQueryClient>,
        params: InlineCompleteParams,
    ) -> Result<Vec<CopilotInlineItem>, AppError> {
        let client = self
            .ensure_started(app, params.enterprise_uri, params.custom_path)
            .await?;

        {
            let mut guard = self.runtime.lock().await;
            let latest = guard
                .inline_request_seqs
                .get(&params.tab_id)
                .copied()
                .unwrap_or(0);
            if params.request_seq > 0 && params.request_seq < latest {
                return Ok(Vec::new());
            }
            if params.request_seq > latest {
                guard
                    .inline_request_seqs
                    .insert(params.tab_id.clone(), params.request_seq);
            }
        }

        let effective_uri = self.normalize_doc_uri(&params.uri);

        let version = if let Some(text) = &params.text {
            let synced_ver = sync_uri_text_with_runtime(
                &self.runtime,
                &client,
                &effective_uri,
                &params.language_id,
                params.version,
                text,
            )
            .await?;
            sync_focus_with_runtime(&self.runtime, &client, &effective_uri).await;
            synced_ver
        } else {
            let guard = self.runtime.lock().await;
            guard
                .doc_versions
                .get(&effective_uri)
                .copied()
                .unwrap_or(params.version)
        };

        // Never block the hot completion path on SQLite or BigQuery view lookups;
        // refresh schema-context.sql in the background when referenced tables change.
        if params.share_schema_context && !params.schema_tables.is_empty() {
            let tables_key =
                schema_tables_cache_key(&params.schema_tables, params.include_view_definitions);
            let should_spawn = {
                let mut guard = self.runtime.lock().await;
                if guard.last_schema_tables_key != tables_key {
                    guard.last_schema_tables_key = tables_key;
                    true
                } else {
                    false
                }
            };
            if should_spawn {
                let db_clone = db.clone();
                let bq_clone = Arc::clone(bq);
                let cache_clone = Arc::clone(&self.view_query_cache);
                let runtime_clone = Arc::clone(&self.runtime);
                let client_clone = Arc::clone(&client);
                let schema_uri = self.schema_context_uri();
                let tables_vec = params.schema_tables.clone();
                let include_views = params.include_view_definitions;
                tokio::spawn(async move {
                    let ddl = resolve_schema_context_ddl(
                        &db_clone,
                        &bq_clone,
                        &cache_clone,
                        &tables_vec,
                        include_views,
                    )
                    .await
                    .unwrap_or_default();

                    let needs_sync = {
                        let mut guard = runtime_clone.lock().await;
                        if guard.last_schema_hash != ddl {
                            guard.last_schema_hash = ddl.clone();
                            true
                        } else {
                            false
                        }
                    };
                    if needs_sync {
                        let _ = sync_uri_text_with_runtime(
                            &runtime_clone,
                            &client_clone,
                            &schema_uri,
                            "sql",
                            1,
                            &ddl,
                        )
                        .await;
                    }
                });
            }
        }

        if params.request_seq > 0 {
            let guard = self.runtime.lock().await;
            let latest = guard
                .inline_request_seqs
                .get(&params.tab_id)
                .copied()
                .unwrap_or(0);
            if latest > params.request_seq {
                return Ok(Vec::new());
            }
        }

        let mut context_obj = serde_json::Map::new();
        context_obj.insert("triggerKind".to_string(), json!(params.trigger_kind));
        if let Some(sel) = params.selected_completion_info {
            context_obj.insert(
                "selectedCompletionInfo".to_string(),
                json!({
                    "text": sel.text,
                    "range": {
                        "start": { "line": sel.start_line, "character": sel.start_character },
                        "end": { "line": sel.end_line, "character": sel.end_character },
                    }
                }),
            );
        }

        let lsp_params = json!({
            "textDocument": {
                "uri": effective_uri,
                "version": version,
            },
            "position": {
                "line": params.line,
                "character": params.character,
            },
            "context": Value::Object(context_obj),
            "formattingOptions": {
                "tabSize": params.tab_size.max(1),
                "insertSpaces": params.insert_spaces,
            }
        });

        let cancel_key = format!("inline:{}", params.tab_id);
        let res = client
            .send_request_cancellable(
                Some(&cancel_key),
                "textDocument/inlineCompletion",
                lsp_params,
                Duration::from_secs(10),
            )
            .await
            .map_err(|e| AppError::Internal(format!("Copilot completion failed: {e}")))?;

        Ok(parse_inline_completion_items(
            &res,
            params.line,
            params.character,
        ))
    }

    pub async fn inline_cancel(&self, tab_id: &str, request_seq: u64) {
        let client_opt = {
            let guard = self.runtime.lock().await;
            let latest = guard.inline_request_seqs.get(tab_id).copied().unwrap_or(0);
            if request_seq != 0 && latest != request_seq {
                return;
            }
            guard.client.clone()
        };
        if let Some(client) = client_opt {
            client.cancel_by_key(&format!("inline:{tab_id}")).await;
        }
    }

    pub async fn notify_accepted(
        &self,
        command_id: Option<String>,
        command_arguments: Option<Value>,
        uri: Option<String>,
        accepted_length: Option<u32>,
    ) -> Result<(), AppError> {
        let client_opt = self.runtime.lock().await.client.clone();
        let Some(client) = client_opt else {
            return Ok(());
        };

        if let Some(cmd) = command_id {
            let _ = client
                .send_request(
                    "workspace/executeCommand",
                    json!({
                        "command": cmd,
                        "arguments": command_arguments.unwrap_or_else(|| json!([])),
                    }),
                    Duration::from_secs(5),
                )
                .await;
        } else if let (Some(doc_uri), Some(len)) = (uri, accepted_length) {
            let effective_uri = self.normalize_doc_uri(&doc_uri);
            let _ = client
                .send_notification(
                    "textDocument/didPartiallyAcceptCompletion",
                    json!({
                        "textDocument": { "uri": effective_uri },
                        "acceptedLength": len,
                    }),
                )
                .await;
        }
        Ok(())
    }

    pub async fn chat_send(
        &self,
        app: &AppHandle,
        params: ChatSendParams,
    ) -> Result<CopilotChatSendResult, AppError> {
        let client = self
            .ensure_started(app, params.enterprise_uri, params.custom_path)
            .await?;

        let work_done_token = Uuid::new_v4().to_string();
        let initial_conv_id = params
            .conversation_id
            .clone()
            .unwrap_or_else(|| format!("pending-{}", work_done_token));
        let turn_id = Uuid::new_v4().to_string();

        {
            let mut guard = self.turns.lock().unwrap_or_else(|e| e.into_inner());
            guard.insert(
                work_done_token.clone(),
                ActiveTurnTracker {
                    conversation_id: initial_conv_id.clone(),
                    turn_id: turn_id.clone(),
                    accumulated: String::new(),
                    tab_id: params.tab_id.clone(),
                },
            );
        }

        let mut payload = serde_json::Map::new();
        payload.insert("workDoneToken".to_string(), json!(work_done_token));
        payload.insert("source".to_string(), json!("panel"));
        payload.insert("userLanguage".to_string(), json!("en"));

        let mut resolved_model_id = params
            .model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        if resolved_model_id.is_none() {
            let cached = {
                let guard = self.runtime.lock().await;
                guard.cached_models.clone()
            };
            resolved_model_id = pick_default_chat_model(&cached);

            if resolved_model_id.is_none() {
                if let Ok(fetched) = self.fetch_models_with_client(&client).await {
                    resolved_model_id = pick_default_chat_model(&fetched);
                }
            }
        }

        let effective_model_id = resolved_model_id.unwrap_or_else(|| "gpt-4.1".to_string());
        let fallback_multiplier = {
            let guard = self.runtime.lock().await;
            guard
                .cached_models
                .iter()
                .find(|m| m.id == effective_model_id)
                .and_then(|m| m.billing_multiplier)
        };
        payload.insert("model".to_string(), json!(effective_model_id));
        payload.insert("modelInfo".to_string(), json!({ "id": effective_model_id }));

        let rpc_result = if let Some(existing_conv) = &params.conversation_id {
            payload.insert("conversationId".to_string(), json!(existing_conv));
            payload.insert("message".to_string(), json!(params.prompt));
            payload.insert("references".to_string(), json!([]));
            client
                .send_request_cancellable(
                    Some(&format!("chat:{}", params.tab_id)),
                    "conversation/turn",
                    Value::Object(payload),
                    Duration::from_secs(120),
                )
                .await
        } else {
            payload.insert("turns".to_string(), json!([{ "request": params.prompt }]));
            payload.insert("computeSuggestions".to_string(), json!(false));
            payload.insert(
                "capabilities".to_string(),
                json!({ "allSkills": false, "skills": [] }),
            );
            payload.insert("workspaceFolders".to_string(), json!([]));
            payload.insert("references".to_string(), json!([]));
            payload.insert("ignoredSkills".to_string(), json!([]));
            client
                .send_request_cancellable(
                    Some(&format!("chat:{}", params.tab_id)),
                    "conversation/create",
                    Value::Object(payload),
                    Duration::from_secs(120),
                )
                .await
        };

        let tracker = {
            let mut guard = self.turns.lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(&work_done_token)
        };

        let res = rpc_result.map_err(|e| AppError::Internal(format!("Copilot chat failed: {e}")))?;

        let final_conv_id = res
            .get("conversationId")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .or_else(|| tracker.as_ref().map(|t| t.conversation_id.clone()))
            .unwrap_or(initial_conv_id);

        let final_turn_id = res
            .get("turnId")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .or_else(|| tracker.as_ref().map(|t| t.turn_id.clone()))
            .unwrap_or(turn_id);

        let direct_reply = res
            .get("reply")
            .or_else(|| res.get("message"))
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let streamed = tracker.map(|t| t.accumulated).unwrap_or_default();
        let reply = match direct_reply {
            Some(r) if !r.trim().is_empty() && r.len() >= streamed.len() => r,
            _ if !streamed.is_empty() => streamed,
            Some(r) => r,
            None => String::new(),
        };

        let (model_name, credits_used, billing_multiplier) =
            parse_chat_turn_billing(&res, fallback_multiplier);

        Ok(CopilotChatSendResult {
            conversation_id: final_conv_id,
            turn_id: final_turn_id,
            reply,
            model_name,
            credits_used,
            billing_multiplier,
        })
    }

    pub async fn chat_cancel(&self, tab_id: &str) {
        let client_opt = self.runtime.lock().await.client.clone();
        if let Some(client) = client_opt {
            let key = format!("chat:{tab_id}");
            // Send dummy cancel lookup via transport cancel_key
            let _ = client
                .send_request_cancellable(Some(&key), "checkStatus", json!({ "options": {} }), Duration::from_secs(2))
                .await;
        }
    }

    pub async fn chat_destroy(&self, conversation_id: &str) {
        let client_opt = self.runtime.lock().await.client.clone();
        if let Some(client) = client_opt {
            let _ = client
                .send_request(
                    "conversation/destroy",
                    json!({ "conversationId": conversation_id }),
                    Duration::from_secs(5),
                )
                .await;
        }
    }
}

async fn resolve_schema_context_ddl(
    db: &Database,
    bq: &Arc<BigQueryClient>,
    view_query_cache: &ViewQueryCache,
    tables: &[(String, String, String)],
    include_view_definitions: bool,
) -> Result<String, AppError> {
    if tables.is_empty() {
        return Ok(String::new());
    }

    let db_clone = db.clone();
    let tables_vec = tables.to_vec();
    let details: Vec<ResourceSchemaDetail> = tokio::task::spawn_blocking(move || {
        let mut out = Vec::new();
        for (p, d, r) in &tables_vec {
            if let Ok(Some(detail)) = get_resource_schema(&db_clone, p, d, r) {
                out.push(detail);
            }
        }
        out
    })
    .await
    .map_err(|e| AppError::Internal(format!("Schema metadata lookup failed: {e}")))?;

    if details.is_empty() {
        return Ok(String::new());
    }

    let mut view_queries = HashMap::new();
    if include_view_definitions {
        let now = Instant::now();
        let mut missing_views = Vec::new();

        {
            let cache = view_query_cache.lock().await;
            for detail in &details {
                let r = &detail.resource;
                let is_view = r.resource_type.eq_ignore_ascii_case("VIEW")
                    || r.resource_type.eq_ignore_ascii_case("MATERIALIZED_VIEW");
                if !is_view {
                    continue;
                }
                let key = schema_key(&r.project_id, &r.dataset_id, &r.resource_name);
                if let Some((cached_sql, ts)) = cache.get(&key) {
                    if now.duration_since(*ts) < VIEW_QUERY_CACHE_TTL {
                        if let Some(sql) = cached_sql {
                            view_queries.insert(key, sql.clone());
                        }
                        continue;
                    }
                }
                missing_views.push((
                    r.project_id.clone(),
                    r.dataset_id.clone(),
                    r.resource_name.clone(),
                    r.resource_type.clone(),
                ));
            }
        }

        if !missing_views.is_empty() {
            if let Ok(profile) = get_or_create_active_profile(db) {
                for (proj, ds, res, rtype) in missing_views.into_iter().take(4) {
                    let key = schema_key(&proj, &ds, &res);
                    let fetched = tokio::time::timeout(
                        Duration::from_secs(3),
                        metadata::inspect_object_detail(
                            bq,
                            &profile,
                            &proj,
                            &ds,
                            &res,
                            Some(rtype.as_str()),
                        ),
                    )
                    .await;

                    let view_sql = match fetched {
                        Ok(Ok((inspector, _))) => inspector.view_query,
                        _ => None,
                    };
                    if let Some(sql) = &view_sql {
                        view_queries.insert(key.clone(), sql.clone());
                    }
                    view_query_cache
                        .lock()
                        .await
                        .insert(key, (view_sql, Instant::now()));
                }
            }
        }
    }

    Ok(format_schema_context_ddl(
        &details,
        &view_queries,
        include_view_definitions,
        MAX_SCHEMA_CONTEXT_CHARS,
    ))
}

async fn sync_uri_text_with_runtime(
    runtime: &Arc<Mutex<CopilotRuntime>>,
    client: &LspClient,
    uri: &str,
    language_id: &str,
    version: i64,
    text: &str,
) -> Result<i64, AppError> {
    let (already_open, unchanged, effective_ver) = {
        let mut guard = runtime.lock().await;
        let is_open = guard.opened_uris.contains(uri);
        if is_open && guard.doc_texts.get(uri).map(String::as_str) == Some(text) {
            (true, true, guard.doc_versions.get(uri).copied().unwrap_or(1))
        } else {
            let prev = guard.doc_versions.get(uri).copied().unwrap_or(0);
            let next_ver = version.max(prev + 1);
            guard.doc_versions.insert(uri.to_string(), next_ver);
            guard.doc_texts.insert(uri.to_string(), text.to_string());
            guard.opened_uris.insert(uri.to_string());
            (is_open, false, next_ver)
        }
    };

    if unchanged {
        return Ok(effective_ver);
    }

    if !already_open {
        client
            .send_notification(
                "textDocument/didOpen",
                json!({
                    "textDocument": {
                        "uri": uri,
                        "languageId": language_id,
                        "version": effective_ver,
                        "text": text,
                    }
                }),
            )
            .await
            .map_err(AppError::Internal)?;
    } else {
        client
            .send_notification(
                "textDocument/didChange",
                json!({
                    "textDocument": {
                        "uri": uri,
                        "version": effective_ver,
                    },
                    "contentChanges": [{ "text": text }]
                }),
            )
            .await
            .map_err(AppError::Internal)?;
    }

    Ok(effective_ver)
}

async fn sync_focus_with_runtime(
    runtime: &Arc<Mutex<CopilotRuntime>>,
    client: &LspClient,
    uri: &str,
) {
    let focus_changed = {
        let mut guard = runtime.lock().await;
        if guard.last_focused_uri.as_deref() != Some(uri) {
            guard.last_focused_uri = Some(uri.to_string());
            true
        } else {
            false
        }
    };
    if focus_changed {
        let _ = client
            .send_notification(
                "textDocument/didFocus",
                json!({ "textDocument": { "uri": uri } }),
            )
            .await;
    }
}

pub struct SyncDocParams {
    pub uri: String,
    pub language_id: String,
    pub version: i64,
    pub text: String,
    pub schema_tables: Vec<(String, String, String)>,
    pub share_schema_context: bool,
    pub include_view_definitions: bool,
    pub enterprise_uri: Option<String>,
    pub custom_path: Option<String>,
}

pub struct InlineCompleteParams {
    pub tab_id: String,
    pub request_seq: u64,
    pub uri: String,
    pub language_id: String,
    pub version: i64,
    pub text: Option<String>,
    pub schema_tables: Vec<(String, String, String)>,
    pub share_schema_context: bool,
    pub include_view_definitions: bool,
    pub line: u32,
    pub character: u32,
    pub trigger_kind: u32,
    pub tab_size: u32,
    pub insert_spaces: bool,
    pub selected_completion_info: Option<CopilotSelectedCompletionInfo>,
    pub enterprise_uri: Option<String>,
    pub custom_path: Option<String>,
}

pub struct ChatSendParams {
    pub tab_id: String,
    pub conversation_id: Option<String>,
    pub prompt: String,
    pub model_id: Option<String>,
    pub enterprise_uri: Option<String>,
    pub custom_path: Option<String>,
}

fn parse_inline_completion_items(
    res: &Value,
    default_line: u32,
    default_char: u32,
) -> Vec<CopilotInlineItem> {
    let arr = if let Some(items) = res.get("items").and_then(|v| v.as_array()) {
        items.as_slice()
    } else if let Some(items) = res.get("completions").and_then(|v| v.as_array()) {
        items.as_slice()
    } else if let Some(items) = res.as_array() {
        items.as_slice()
    } else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in arr {
        let insert_text = item
            .get("insertText")
            .or_else(|| item.get("displayText"))
            .or_else(|| item.get("text"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if insert_text.is_empty() {
            continue;
        }

        let range = item.get("range");
        let start_line = range
            .and_then(|r| r.get("start"))
            .and_then(|p| p.get("line"))
            .and_then(|v| v.as_u64())
            .map(|n| n as u32)
            .unwrap_or(default_line);
        let start_character = range
            .and_then(|r| r.get("start"))
            .and_then(|p| p.get("character"))
            .and_then(|v| v.as_u64())
            .map(|n| n as u32)
            .unwrap_or(default_char);
        let end_line = range
            .and_then(|r| r.get("end"))
            .and_then(|p| p.get("line"))
            .and_then(|v| v.as_u64())
            .map(|n| n as u32)
            .unwrap_or(default_line);
        let end_character = range
            .and_then(|r| r.get("end"))
            .and_then(|p| p.get("character"))
            .and_then(|v| v.as_u64())
            .map(|n| n as u32)
            .unwrap_or(default_char);

        let command_id = item
            .get("command")
            .and_then(|c| c.get("command"))
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let command_arguments = item
            .get("command")
            .and_then(|c| c.get("arguments"))
            .cloned();

        out.push(CopilotInlineItem {
            insert_text,
            start_line,
            start_character,
            end_line,
            end_character,
            command_id,
            command_arguments,
        });
    }
    out
}

pub fn pick_default_chat_model(models: &[CopilotModelInfo]) -> Option<String> {
    if models.is_empty() {
        return None;
    }

    if let Some(m) = models.iter().find(|m| m.is_chat_default) {
        return Some(m.id.clone());
    }
    if let Some(m) = models.iter().find(|m| m.is_chat_fallback) {
        return Some(m.id.clone());
    }
    if let Some(m) = models
        .iter()
        .find(|m| m.scopes.iter().any(|s| s == "chat-panel"))
    {
        return Some(m.id.clone());
    }
    if let Some(m) = models
        .iter()
        .find(|m| m.scopes.iter().any(|s| s.contains("chat")))
    {
        return Some(m.id.clone());
    }
    if let Some(m) = models
        .iter()
        .find(|m| !m.scopes.is_empty() && !m.scopes.iter().all(|s| s == "completion"))
    {
        return Some(m.id.clone());
    }

    models.first().map(|m| m.id.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accumulates_fragmented_progress_chunks_in_fifo_order() {
        let mut turns = HashMap::new();
        turns.insert(
            "tok-1".to_string(),
            ActiveTurnTracker {
                conversation_id: "pending".to_string(),
                turn_id: "turn-1".to_string(),
                accumulated: String::new(),
                tab_id: "tab-1".to_string(),
            },
        );

        let chunks = [
            "```sql\n",
            "-- betterquery-edit: full\n",
            "SELECT\n",
            "  row_label,\n",
            "  SUM(col_int64) AS total\n",
            "FROM `myproj.ide_test.all_data_types`\n",
            "GROUP BY row_label;\n",
            "```",
        ];

        for chunk in chunks {
            let evt = CopilotManager::apply_progress_payload(
                &mut turns,
                &json!({
                    "token": "tok-1",
                    "value": {
                        "kind": "report",
                        "conversationId": "conv-123",
                        "reply": chunk
                    }
                }),
            )
            .expect("progress event");
            assert_eq!(evt.conversation_id, "conv-123");
        }

        assert_eq!(turns["tok-1"].accumulated, chunks.concat());
    }

    #[test]
    fn picks_default_chat_model_by_priority() {
        let completion_only = CopilotModelInfo {
            id: "gpt-41-copilot".to_string(),
            name: "GPT-4.1 Copilot".to_string(),
            scopes: vec!["completion".to_string()],
            preview: false,
            is_chat_default: false,
            is_chat_fallback: false,
            billing_multiplier: Some(0.0),
            is_premium: Some(false),
        };
        let chat_panel = CopilotModelInfo {
            id: "claude-3.7-sonnet".to_string(),
            name: "Claude 3.7 Sonnet".to_string(),
            scopes: vec!["chat-panel".to_string()],
            preview: false,
            is_chat_default: false,
            is_chat_fallback: false,
            billing_multiplier: Some(1.0),
            is_premium: Some(true),
        };
        let chat_default = CopilotModelInfo {
            id: "gpt-4.1".to_string(),
            name: "GPT-4.1".to_string(),
            scopes: vec!["chat-panel".to_string()],
            preview: false,
            is_chat_default: true,
            is_chat_fallback: false,
            billing_multiplier: Some(0.0),
            is_premium: Some(false),
        };

        assert_eq!(
            pick_default_chat_model(&[
                completion_only.clone(),
                chat_panel.clone(),
                chat_default.clone()
            ]),
            Some("gpt-4.1".to_string())
        );

        assert_eq!(
            pick_default_chat_model(&[completion_only, chat_panel]),
            Some("claude-3.7-sonnet".to_string())
        );
    }

    #[test]
    fn parses_lsp_inline_completion_list() {
        let raw = json!({
            "items": [
                {
                    "insertText": "SELECT id, name FROM `proj.ds.users` LIMIT 100;",
                    "range": {
                        "start": { "line": 0, "character": 0 },
                        "end": { "line": 0, "character": 6 }
                    },
                    "command": {
                        "command": "github.copilot.didAccept",
                        "arguments": ["uuid-1"]
                    }
                }
            ]
        });

        let parsed = parse_inline_completion_items(&raw, 0, 0);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].end_character, 6);
        assert_eq!(
            parsed[0].command_id.as_deref(),
            Some("github.copilot.didAccept")
        );
    }

    #[test]
    fn normalizes_enterprise_uri_and_builds_file_uris() {
        assert_eq!(
            normalize_enterprise_uri(Some(" company.ghe.com/ ")).as_deref(),
            Some("https://company.ghe.com")
        );
        assert_eq!(
            normalize_enterprise_uri(Some("https://acme.ghe.com/")).as_deref(),
            Some("https://acme.ghe.com")
        );
        assert_eq!(normalize_enterprise_uri(Some("   ")), None);
        assert_eq!(normalize_enterprise_uri(None), None);

        assert_eq!(
            path_to_file_uri(Path::new(r"C:\Users\Alice Smith\queries\my#1.sql")),
            "file:///C:/Users/Alice%20Smith/queries/my%231.sql"
        );
        assert_eq!(
            path_to_file_uri(Path::new("/home/alice/my queries/test.sql")),
            "file:///home/alice/my%20queries/test.sql"
        );
    }

    #[test]
    fn builds_workspace_configuration_reply_matching_items_length() {
        let req = json!({
            "items": [
                { "section": "github.copilot" },
                { "section": "github-enterprise" },
                { "section": "http" },
                { "section": "telemetry" },
                { "section": "copilot.file.encoding" },
                { "section": "unknown.section" }
            ]
        });
        let reply = build_workspace_configuration_reply(&req, Some("acme.ghe.com/"));
        let arr = reply.as_array().expect("array reply");
        assert_eq!(arr.len(), 6);
        assert_eq!(arr[0]["enable"]["*"], true);
        assert_eq!(arr[0]["editor"]["enableAutoCompletions"], true);
        assert_eq!(arr[1]["uri"], "https://acme.ghe.com");
        assert!(arr[2].is_null());
        assert_eq!(arr[3]["telemetryLevel"], "off");
        assert_eq!(arr[4], "utf-8");
        assert!(arr[5].is_null());
    }

    #[test]
    fn parses_check_quota_and_quota_change_payloads() {
        let check_quota_res = json!({
            "chat": { "percentRemaining": 100.0, "unlimited": true, "overagePermitted": false },
            "completions": { "percentRemaining": 100.0, "unlimited": true, "overagePermitted": false },
            "premiumInteractions": {
                "percentRemaining": 72.5,
                "unlimited": false,
                "overagePermitted": false,
                "entitlement": 1000.0,
                "quotaRemaining": 725.0
            },
            "resetDateUtc": "2026-12-31T23:59:59Z",
            "copilotPlan": "enterprise",
            "tokenBasedBillingEnabled": true
        });
        let parsed = parse_copilot_quota(&check_quota_res).expect("parse checkQuota");
        assert_eq!(parsed.copilot_plan.as_deref(), Some("enterprise"));
        assert!(parsed.token_based_billing);
        let prem = parsed.premium_interactions.expect("premium bucket");
        assert!((prem.percent_remaining - 72.5).abs() < 0.01);
        assert!((prem.percent_used - 27.5).abs() < 0.01);
        assert_eq!(prem.used, Some(275.0));

        let quota_change_notif = json!({
            "copilotPlan": "individual",
            "premium_interactions": {
                "percentRemaining": 40.0,
                "unlimited": false,
                "overageEnabled": true,
                "overageUsed": 5.0,
                "quota": 300.0,
                "used": 180.0,
                "resetDate": "2027-01-01"
            }
        });
        let parsed_notif = parse_copilot_quota(&quota_change_notif).expect("parse notification");
        let prem_notif = parsed_notif.premium_interactions.expect("premium");
        assert!((prem_notif.percent_used - 60.0).abs() < 0.01);
        assert!(prem_notif.overage_permitted);
        assert_eq!(prem_notif.overage_count, Some(5.0));
        assert_eq!(parsed_notif.reset_date.as_deref(), Some("2027-01-01"));
    }

    #[test]
    fn parses_chat_turn_billing_and_schema_cache_keys() {
        let with_credits = json!({
            "modelName": "Claude Sonnet 4",
            "billingMultiplier": 1.0,
            "credits": "1",
            "preciseCredits": 1.25
        });
        let (model, credits, mult) = parse_chat_turn_billing(&with_credits, Some(0.0));
        assert_eq!(model.as_deref(), Some("Claude Sonnet 4"));
        assert_eq!(credits, Some(1.25));
        assert_eq!(mult, Some(1.0));

        let string_credits_only = json!({
            "credits": "0.3",
            "billingMultiplier": 0.33
        });
        let (_, credits2, mult2) = parse_chat_turn_billing(&string_credits_only, None);
        assert_eq!(credits2, Some(0.3));
        assert_eq!(mult2, Some(0.33));

        let fallback_only = json!({});
        let (_, credits3, mult3) = parse_chat_turn_billing(&fallback_only, Some(0.0));
        assert_eq!(credits3, None);
        assert_eq!(mult3, Some(0.0));

        let key_a = schema_tables_cache_key(
            &[
                ("P".into(), "D".into(), "B".into()),
                ("p".into(), "d".into(), "a".into()),
            ],
            true,
        );
        let key_b = schema_tables_cache_key(
            &[
                ("p".into(), "d".into(), "a".into()),
                ("P".into(), "D".into(), "B".into()),
                ("p".into(), "d".into(), "a".into()),
            ],
            true,
        );
        let key_c = schema_tables_cache_key(&[("p".into(), "d".into(), "a".into())], false);
        assert_eq!(key_a, key_b);
        assert_ne!(key_a, key_c);
    }
}

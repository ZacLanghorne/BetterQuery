use crate::db::Database;
use crate::error::AppError;
use chrono::{DateTime, Duration, FixedOffset, NaiveDate, TimeZone, Timelike, Utc};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AuthType {
    Adc,
    ServiceAccount,
    OauthPkce,
}

impl AuthType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Adc => "adc",
            Self::ServiceAccount => "service_account",
            Self::OauthPkce => "oauth_pkce",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, AppError> {
        match raw {
            "adc" => Ok(Self::Adc),
            "service_account" => Ok(Self::ServiceAccount),
            "oauth_pkce" => Ok(Self::OauthPkce),
            other => Err(AppError::Database(format!("Unknown auth_type: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProfile {
    pub id: String,
    pub name: String,
    pub auth_type: AuthType,
    pub service_account_path: Option<String>,
    pub oauth_client_id: Option<String>,
    pub oauth_client_secret: Option<String>,
    pub oauth_account_email: Option<String>,
    pub billing_project_id: String,
    pub default_location: String,
    pub visible_projects: Vec<String>,
    pub is_active: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

fn default_row_limit_value() -> Option<i64> {
    Some(200)
}

fn default_true() -> bool {
    true
}

fn default_editor_font_size() -> f64 {
    13.5
}

fn default_two() -> u32 {
    2
}

fn default_upper() -> String {
    "upper".to_string()
}

fn default_trailing() -> String {
    "trailing".to_string()
}

fn default_dry_run_debounce_ms() -> u32 {
    600
}

fn default_max_result_tabs() -> u32 {
    20
}

fn default_eda_auto_run_max_bytes() -> i64 {
    1_073_741_824
}

fn default_autocomplete_column_order() -> String {
    "schema".to_string()
}

fn default_copilot_trigger_mode() -> String {
    "auto".to_string()
}

fn default_copilot_debounce_ms() -> u32 {
    0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub cost_per_tib_usd: f64,
    pub default_max_bytes_billed: Option<i64>,
    #[serde(default = "default_row_limit_value")]
    pub default_row_limit: Option<i64>,
    pub theme: String,
    #[serde(default)]
    pub last_workspace_folder: Option<String>,
    #[serde(default)]
    pub recent_folders: Vec<String>,
    // Appearance & Editor
    #[serde(default = "default_editor_font_size")]
    pub editor_font_size: f64,
    #[serde(default = "default_two")]
    pub editor_tab_size: u32,
    #[serde(default)]
    pub editor_word_wrap: bool,
    #[serde(default)]
    pub editor_show_minimap: bool,
    #[serde(default = "default_true")]
    pub editor_font_ligatures: bool,
    #[serde(default = "default_true")]
    pub editor_autocomplete: bool,
    #[serde(default = "default_autocomplete_column_order")]
    pub autocomplete_column_order: String,
    #[serde(default)]
    pub autocomplete_debounce_ms: u32,
    #[serde(default)]
    pub auto_capitalize_keywords: bool,
    #[serde(default = "default_true")]
    pub editor_render_markdown: bool,
    // SQL Formatter
    #[serde(default = "default_upper")]
    pub formatter_keyword_case: String,
    #[serde(default = "default_upper")]
    pub formatter_function_case: String,
    #[serde(default = "default_two")]
    pub formatter_indent_size: u32,
    #[serde(default = "default_trailing")]
    pub formatter_comma_style: String,
    #[serde(default)]
    pub formatter_break_logical_operators: bool,
    #[serde(default)]
    pub formatter_custom_config: Option<String>,
    // Query Execution & Cost Safety
    #[serde(default = "default_true")]
    pub auto_dry_run: bool,
    #[serde(default = "default_dry_run_debounce_ms")]
    pub dry_run_debounce_ms: u32,
    #[serde(default = "default_true")]
    pub confirm_before_exceeding_guard: bool,
    #[serde(default = "default_max_result_tabs")]
    pub max_result_tabs: u32,
    #[serde(default = "default_eda_auto_run_max_bytes")]
    pub eda_auto_run_max_bytes: i64,
    // Files & Workspace
    #[serde(default)]
    pub auto_save_on_run: bool,
    #[serde(default)]
    pub format_on_save: bool,
    #[serde(default = "default_true")]
    pub restore_last_workspace_folder: bool,
    #[serde(default = "default_true")]
    pub confirm_close_dirty_tab: bool,
    // Updates
    #[serde(default = "default_true")]
    pub auto_check_updates: bool,
    #[serde(default)]
    pub skipped_update_version: Option<String>,
    // GitHub Copilot
    #[serde(default)]
    pub copilot_enabled: bool,
    #[serde(default = "default_true")]
    pub copilot_inline_enabled: bool,
    #[serde(default = "default_copilot_trigger_mode")]
    pub copilot_inline_trigger_mode: String,
    #[serde(default = "default_copilot_debounce_ms")]
    pub copilot_inline_debounce_ms: u32,
    #[serde(default)]
    pub copilot_chat_model: Option<String>,
    #[serde(default = "default_true")]
    pub copilot_share_schema_context: bool,
    #[serde(default = "default_true")]
    pub copilot_include_view_definitions: bool,
    #[serde(default)]
    pub copilot_enterprise_uri: Option<String>,
    #[serde(default)]
    pub copilot_server_path: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            cost_per_tib_usd: 6.25,
            default_max_bytes_billed: None,
            default_row_limit: Some(200),
            theme: "dark".to_string(),
            last_workspace_folder: None,
            recent_folders: Vec::new(),
            editor_font_size: 13.5,
            editor_tab_size: 2,
            editor_word_wrap: false,
            editor_show_minimap: false,
            editor_font_ligatures: true,
            editor_autocomplete: true,
            autocomplete_column_order: "schema".to_string(),
            autocomplete_debounce_ms: 0,
            auto_capitalize_keywords: false,
            editor_render_markdown: true,
            formatter_keyword_case: "upper".to_string(),
            formatter_function_case: "upper".to_string(),
            formatter_indent_size: 2,
            formatter_comma_style: "trailing".to_string(),
            formatter_break_logical_operators: false,
            formatter_custom_config: None,
            auto_dry_run: true,
            dry_run_debounce_ms: 600,
            confirm_before_exceeding_guard: true,
            max_result_tabs: 20,
            eda_auto_run_max_bytes: 1_073_741_824,
            auto_save_on_run: false,
            format_on_save: false,
            restore_last_workspace_folder: true,
            confirm_close_dirty_tab: true,
            auto_check_updates: true,
            skipped_update_version: None,
            copilot_enabled: false,
            copilot_inline_enabled: true,
            copilot_inline_trigger_mode: "auto".to_string(),
            copilot_inline_debounce_ms: 0,
            copilot_chat_model: None,
            copilot_share_schema_context: true,
            copilot_include_view_definitions: true,
            copilot_enterprise_uri: None,
            copilot_server_path: None,
        }
    }
}

/// Persisted tab layout & SQL content. Session Mode runtime state is intentionally
/// NOT stored here so BigQuery sessions do not survive app restarts.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTab {
    pub id: String,
    pub profile_id: Option<String>,
    pub title: String,
    pub sql_content: String,
    pub sort_order: i64,
    pub location: String,
    pub max_bytes_billed: Option<i64>,
    pub row_limit: Option<i64>,
    pub file_path: Option<String>,
    pub is_active: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryHistoryEntry {
    pub id: String,
    pub tab_id: Option<String>,
    pub job_id: Option<String>,
    pub billing_project_id: String,
    pub location: Option<String>,
    pub session_id: Option<String>,
    pub sql_text: String,
    pub status: String,
    pub error_message: Option<String>,
    pub elapsed_ms: i64,
    pub bytes_processed: Option<i64>,
    pub bytes_billed: Option<i64>,
    pub cache_hit: bool,
    pub estimated_cost_usd: Option<f64>,
    pub row_count: Option<i64>,
    pub started_at: i64,
    pub finished_at: i64,
}

#[derive(Debug, Clone)]
pub struct QueryHistoryInsert {
    pub profile_id: Option<String>,
    pub tab_id: Option<String>,
    pub job_id: Option<String>,
    pub billing_project_id: String,
    pub location: Option<String>,
    pub session_id: Option<String>,
    pub sql_text: String,
    pub status: String,
    pub error_message: Option<String>,
    pub elapsed_ms: i64,
    pub bytes_processed: Option<i64>,
    pub bytes_billed: Option<i64>,
    pub cache_hit: bool,
    pub estimated_cost_usd: Option<f64>,
    pub row_count: Option<i64>,
    pub started_at: i64,
    pub finished_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryWindowSummary {
    pub run_count: u64,
    pub success_count: u64,
    pub error_count: u64,
    pub cancelled_count: u64,
    pub cache_hit_count: u64,
    pub total_bytes_processed: i64,
    pub total_bytes_billed: i64,
    pub total_cost_usd: f64,
    pub avg_elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyHistoryPoint {
    pub date: String,
    pub run_count: u64,
    pub success_count: u64,
    pub error_count: u64,
    pub cache_hit_count: u64,
    pub bytes_processed: i64,
    pub bytes_billed: i64,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HourlyHistoryPoint {
    pub hour: u32,
    pub label: String,
    pub run_count: u64,
    pub success_count: u64,
    pub error_count: u64,
    pub cache_hit_count: u64,
    pub bytes_processed: i64,
    pub bytes_billed: i64,
    pub cost_usd: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectHistoryBreakdown {
    pub billing_project_id: String,
    pub run_count: u64,
    pub bytes_processed: i64,
    pub bytes_billed: i64,
    pub cost_usd: f64,
    pub cache_hit_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryHistoryStats {
    pub range_days: Option<u32>,
    pub today: HistoryWindowSummary,
    pub last_7_days: HistoryWindowSummary,
    pub last_30_days: HistoryWindowSummary,
    pub all_time: HistoryWindowSummary,
    pub selected_range: HistoryWindowSummary,
    pub daily: Vec<DailyHistoryPoint>,
    pub today_hourly: Vec<HourlyHistoryPoint>,
    pub by_project: Vec<ProjectHistoryBreakdown>,
    pub heaviest_queries: Vec<QueryHistoryEntry>,
}

const SETTINGS_KEY: &str = "app_settings";

pub fn get_or_create_active_profile(db: &Database) -> Result<ConnectionProfile, AppError> {
    db.with_conn(|conn| {
        let existing: Option<ConnectionProfile> = conn
            .query_row(
                "SELECT id, name, auth_type, service_account_path, oauth_client_id, oauth_client_secret,
                        oauth_account_email, billing_project_id, default_location, visible_projects_json,
                        is_active, created_at, updated_at
                 FROM profiles
                 ORDER BY is_active DESC, updated_at DESC
                 LIMIT 1",
                [],
                row_to_profile,
            )
            .optional()?;

        if let Some(profile) = existing {
            return Ok(profile);
        }

        let now = Utc::now().timestamp();
        let default_profile = ConnectionProfile {
            id: Uuid::new_v4().to_string(),
            name: "Default".to_string(),
            auth_type: AuthType::Adc,
            service_account_path: None,
            oauth_client_id: None,
            oauth_client_secret: None,
            oauth_account_email: None,
            billing_project_id: String::new(),
            default_location: "US".to_string(),
            visible_projects: vec!["bigquery-public-data".to_string()],
            is_active: true,
            created_at: now,
            updated_at: now,
        };
        insert_or_update_profile(conn, &default_profile)?;
        Ok(default_profile)
    })
}

pub fn save_profile(
    db: &Database,
    mut profile: ConnectionProfile,
) -> Result<ConnectionProfile, AppError> {
    profile.updated_at = Utc::now().timestamp();
    if profile.id.trim().is_empty() {
        profile.id = Uuid::new_v4().to_string();
    }
    if profile.name.trim().is_empty() {
        profile.name = "Default".to_string();
    } else {
        profile.name = profile.name.trim().to_string();
    }
    if profile.created_at == 0 {
        profile.created_at = profile.updated_at;
    }
    if profile.default_location.trim().is_empty() {
        profile.default_location = "US".to_string();
    }

    db.with_conn(|conn| {
        if profile.is_active {
            conn.execute("UPDATE profiles SET is_active = 0", [])?;
        }
        insert_or_update_profile(conn, &profile)?;
        Ok(profile)
    })
}

pub fn list_profiles(db: &Database) -> Result<Vec<ConnectionProfile>, AppError> {
    let _ = get_or_create_active_profile(db)?;
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, name, auth_type, service_account_path, oauth_client_id, oauth_client_secret,
                    oauth_account_email, billing_project_id, default_location, visible_projects_json,
                    is_active, created_at, updated_at
             FROM profiles
             ORDER BY is_active DESC, created_at ASC, updated_at DESC",
        )?;
        let rows = stmt.query_map([], row_to_profile)?;
        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    })
}

pub fn set_active_profile(
    db: &Database,
    profile_id: &str,
) -> Result<ConnectionProfile, AppError> {
    let now = Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let exists: Option<String> = tx
            .query_row(
                "SELECT id FROM profiles WHERE id = ?1",
                params![profile_id],
                |r| r.get(0),
            )
            .optional()?;
        if exists.is_none() {
            return Err(AppError::Config(format!(
                "Connection profile not found: {profile_id}"
            )));
        }

        tx.execute("UPDATE profiles SET is_active = 0", [])?;
        tx.execute(
            "UPDATE profiles SET is_active = 1, updated_at = ?2 WHERE id = ?1",
            params![profile_id, now],
        )?;
        let active: ConnectionProfile = tx.query_row(
            "SELECT id, name, auth_type, service_account_path, oauth_client_id, oauth_client_secret,
                    oauth_account_email, billing_project_id, default_location, visible_projects_json,
                    is_active, created_at, updated_at
             FROM profiles
             WHERE id = ?1",
            params![profile_id],
            row_to_profile,
        )?;
        tx.commit()?;
        Ok(active)
    })
}

pub fn delete_profile(db: &Database, profile_id: &str) -> Result<ConnectionProfile, AppError> {
    let now = Utc::now().timestamp();
    db.with_conn(|conn| {
        let tx = conn.unchecked_transaction()?;
        let total: i64 = tx.query_row("SELECT COUNT(*) FROM profiles", [], |r| r.get(0))?;
        if total <= 1 {
            return Err(AppError::Config(
                "Cannot delete the last remaining connection profile.".to_string(),
            ));
        }

        let target_active: Option<i64> = tx
            .query_row(
                "SELECT is_active FROM profiles WHERE id = ?1",
                params![profile_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(was_active_int) = target_active else {
            return Err(AppError::Config(format!(
                "Connection profile not found: {profile_id}"
            )));
        };

        tx.execute("DELETE FROM profiles WHERE id = ?1", params![profile_id])?;

        if was_active_int != 0 {
            let next_id: String = tx.query_row(
                "SELECT id FROM profiles ORDER BY created_at ASC, updated_at DESC LIMIT 1",
                [],
                |r| r.get(0),
            )?;
            tx.execute("UPDATE profiles SET is_active = 0", [])?;
            tx.execute(
                "UPDATE profiles SET is_active = 1, updated_at = ?2 WHERE id = ?1",
                params![next_id, now],
            )?;
        }

        let active: ConnectionProfile = tx.query_row(
            "SELECT id, name, auth_type, service_account_path, oauth_client_id, oauth_client_secret,
                    oauth_account_email, billing_project_id, default_location, visible_projects_json,
                    is_active, created_at, updated_at
             FROM profiles
             ORDER BY is_active DESC, created_at ASC
             LIMIT 1",
            [],
            row_to_profile,
        )?;
        tx.commit()?;
        Ok(active)
    })
}

fn insert_or_update_profile(
    conn: &rusqlite::Connection,
    profile: &ConnectionProfile,
) -> Result<(), AppError> {
    let visible_projects_json = serde_json::to_string(&profile.visible_projects)?;
    conn.execute(
        "INSERT INTO profiles (
            id, name, auth_type, service_account_path, oauth_client_id, oauth_client_secret,
            oauth_account_email, billing_project_id, default_location, visible_projects_json,
            is_active, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            auth_type = excluded.auth_type,
            service_account_path = excluded.service_account_path,
            oauth_client_id = excluded.oauth_client_id,
            oauth_client_secret = excluded.oauth_client_secret,
            oauth_account_email = excluded.oauth_account_email,
            billing_project_id = excluded.billing_project_id,
            default_location = excluded.default_location,
            visible_projects_json = excluded.visible_projects_json,
            is_active = excluded.is_active,
            updated_at = excluded.updated_at",
        params![
            profile.id,
            profile.name,
            profile.auth_type.as_str(),
            profile.service_account_path,
            profile.oauth_client_id,
            profile.oauth_client_secret,
            profile.oauth_account_email,
            profile.billing_project_id.trim(),
            profile.default_location.trim(),
            visible_projects_json,
            if profile.is_active { 1 } else { 0 },
            profile.created_at,
            profile.updated_at,
        ],
    )?;
    Ok(())
}

fn row_to_profile(row: &rusqlite::Row<'_>) -> rusqlite::Result<ConnectionProfile> {
    let auth_raw: String = row.get(2)?;
    let visible_raw: String = row.get(9)?;
    let is_active_int: i64 = row.get(10)?;
    let auth_type = AuthType::parse(&auth_raw).unwrap_or(AuthType::Adc);
    let visible_projects: Vec<String> = serde_json::from_str(&visible_raw).unwrap_or_default();

    Ok(ConnectionProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        auth_type,
        service_account_path: row.get(3)?,
        oauth_client_id: row.get(4)?,
        oauth_client_secret: row.get(5)?,
        oauth_account_email: row.get(6)?,
        billing_project_id: row.get(7)?,
        default_location: row.get(8)?,
        visible_projects,
        is_active: is_active_int != 0,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

pub fn get_settings(db: &Database) -> Result<AppSettings, AppError> {
    db.with_conn(|conn| {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = ?1",
                params![SETTINGS_KEY],
                |r| r.get(0),
            )
            .optional()?;

        match raw {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(AppSettings::default()),
        }
    })
}

pub fn save_settings(db: &Database, mut settings: AppSettings) -> Result<AppSettings, AppError> {
    settings.autocomplete_debounce_ms = settings.autocomplete_debounce_ms.min(2000);
    settings.eda_auto_run_max_bytes = settings.eda_auto_run_max_bytes.max(0);
    let now = Utc::now().timestamp();
    let json = serde_json::to_string(&settings)?;
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![SETTINGS_KEY, json, now],
        )?;
        Ok(settings)
    })
}

pub fn list_tabs(db: &Database, profile_id: Option<&str>) -> Result<Vec<WorkspaceTab>, AppError> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, profile_id, title, sql_content, sort_order, location,
                    max_bytes_billed, row_limit, file_path, is_active, updated_at
             FROM tabs
             WHERE (?1 IS NULL OR profile_id = ?1 OR profile_id IS NULL)
             ORDER BY sort_order ASC, updated_at ASC",
        )?;
        let rows = stmt.query_map(params![profile_id], |r| {
            let active_int: i64 = r.get(9)?;
            Ok(WorkspaceTab {
                id: r.get(0)?,
                profile_id: r.get(1)?,
                title: r.get(2)?,
                sql_content: r.get(3)?,
                sort_order: r.get(4)?,
                location: r.get(5)?,
                max_bytes_billed: r.get(6)?,
                row_limit: r.get(7)?,
                file_path: r.get(8)?,
                is_active: active_int != 0,
                updated_at: r.get(10)?,
            })
        })?;
        let mut tabs = Vec::new();
        for item in rows {
            tabs.push(item?);
        }
        Ok(tabs)
    })
}

pub fn upsert_tab(db: &Database, mut tab: WorkspaceTab) -> Result<WorkspaceTab, AppError> {
    tab.updated_at = Utc::now().timestamp();
    db.with_conn(|conn| {
        if tab.is_active {
            conn.execute("UPDATE tabs SET is_active = 0", [])?;
        }
        conn.execute(
            "INSERT INTO tabs (
                id, profile_id, title, sql_content, sort_order, location,
                max_bytes_billed, row_limit, file_path, is_active, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
                profile_id = excluded.profile_id,
                title = excluded.title,
                sql_content = excluded.sql_content,
                sort_order = excluded.sort_order,
                location = excluded.location,
                max_bytes_billed = excluded.max_bytes_billed,
                row_limit = excluded.row_limit,
                file_path = excluded.file_path,
                is_active = excluded.is_active,
                updated_at = excluded.updated_at",
            params![
                tab.id,
                tab.profile_id,
                tab.title,
                tab.sql_content,
                tab.sort_order,
                tab.location,
                tab.max_bytes_billed,
                tab.row_limit,
                tab.file_path,
                if tab.is_active { 1 } else { 0 },
                tab.updated_at,
            ],
        )?;
        Ok(tab)
    })
}

pub fn delete_tab(db: &Database, tab_id: &str) -> Result<(), AppError> {
    db.with_conn(|conn| {
        conn.execute("DELETE FROM tabs WHERE id = ?1", params![tab_id])?;
        Ok(())
    })
}

pub fn set_active_tab(db: &Database, tab_id: &str) -> Result<(), AppError> {
    db.with_conn(|conn| {
        conn.execute("UPDATE tabs SET is_active = 0", [])?;
        conn.execute(
            "UPDATE tabs SET is_active = 1 WHERE id = ?1",
            params![tab_id],
        )?;
        Ok(())
    })
}

pub fn insert_query_history(db: &Database, item: &QueryHistoryInsert) -> Result<(), AppError> {
    let id = Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO query_history (
                id, profile_id, tab_id, job_id, billing_project_id, location, session_id,
                sql_text, status, error_message, elapsed_ms, bytes_processed, bytes_billed,
                cache_hit, estimated_cost_usd, row_count, started_at, finished_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
            params![
                id,
                item.profile_id,
                item.tab_id,
                item.job_id,
                item.billing_project_id,
                item.location,
                item.session_id,
                item.sql_text,
                item.status,
                item.error_message,
                item.elapsed_ms,
                item.bytes_processed,
                item.bytes_billed,
                if item.cache_hit { 1 } else { 0 },
                item.estimated_cost_usd,
                item.row_count,
                item.started_at,
                item.finished_at,
            ],
        )?;
        Ok(())
    })
}

fn row_to_history_entry(r: &rusqlite::Row<'_>) -> rusqlite::Result<QueryHistoryEntry> {
    let cache_int: i64 = r.get(12)?;
    Ok(QueryHistoryEntry {
        id: r.get(0)?,
        tab_id: r.get(1)?,
        job_id: r.get(2)?,
        billing_project_id: r.get(3)?,
        location: r.get(4)?,
        session_id: r.get(5)?,
        sql_text: r.get(6)?,
        status: r.get(7)?,
        error_message: r.get(8)?,
        elapsed_ms: r.get(9)?,
        bytes_processed: r.get(10)?,
        bytes_billed: r.get(11)?,
        cache_hit: cache_int != 0,
        estimated_cost_usd: r.get(13)?,
        row_count: r.get(14)?,
        started_at: r.get(15)?,
        finished_at: r.get(16)?,
    })
}

pub fn list_query_history(
    db: &Database,
    limit: usize,
    search: Option<&str>,
    status_filter: Option<&str>,
) -> Result<Vec<QueryHistoryEntry>, AppError> {
    let capped = limit.clamp(1, 500) as i64;
    let pattern = search
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| format!("%{s}%"));

    let (status_eq, cached_only): (Option<&str>, i64) = match status_filter
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("success") => (Some("success"), 0),
        Some("error") => (Some("error"), 0),
        Some("cancelled") => (Some("cancelled"), 0),
        Some("cached") => (None, 1),
        _ => (None, 0),
    };

    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, tab_id, job_id, billing_project_id, location, session_id, sql_text,
                    status, error_message, elapsed_ms, bytes_processed, bytes_billed,
                    cache_hit, estimated_cost_usd, row_count, started_at, finished_at
             FROM query_history
             WHERE (?1 IS NULL OR sql_text LIKE ?1 OR COALESCE(job_id, '') LIKE ?1)
               AND (?2 IS NULL OR status = ?2)
               AND (?3 = 0 OR cache_hit != 0)
             ORDER BY started_at DESC
             LIMIT ?4",
        )?;
        let rows = stmt.query_map(
            params![pattern, status_eq, cached_only, capped],
            row_to_history_entry,
        )?;

        let mut list = Vec::new();
        for item in rows {
            list.push(item?);
        }
        Ok(list)
    })
}

pub fn clear_query_history(db: &Database) -> Result<usize, AppError> {
    db.with_conn(|conn| {
        let deleted = conn.execute("DELETE FROM query_history", [])?;
        Ok(deleted)
    })
}

#[derive(Default)]
struct WindowAccum {
    run_count: u64,
    success_count: u64,
    error_count: u64,
    cancelled_count: u64,
    cache_hit_count: u64,
    total_bytes_processed: i64,
    total_bytes_billed: i64,
    total_cost_usd: f64,
    total_elapsed_ms: i128,
}

impl WindowAccum {
    fn push(
        &mut self,
        status: &str,
        elapsed_ms: i64,
        bytes_processed: i64,
        bytes_billed: i64,
        cache_hit: bool,
        cost_usd: f64,
    ) {
        self.run_count += 1;
        match status {
            "success" => self.success_count += 1,
            "cancelled" => self.cancelled_count += 1,
            _ => self.error_count += 1,
        }
        if cache_hit {
            self.cache_hit_count += 1;
        }
        self.total_bytes_processed = self.total_bytes_processed.saturating_add(bytes_processed);
        self.total_bytes_billed = self.total_bytes_billed.saturating_add(bytes_billed);
        self.total_cost_usd += cost_usd;
        self.total_elapsed_ms += elapsed_ms.max(0) as i128;
    }

    fn finish(&self) -> HistoryWindowSummary {
        HistoryWindowSummary {
            run_count: self.run_count,
            success_count: self.success_count,
            error_count: self.error_count,
            cancelled_count: self.cancelled_count,
            cache_hit_count: self.cache_hit_count,
            total_bytes_processed: self.total_bytes_processed,
            total_bytes_billed: self.total_bytes_billed,
            total_cost_usd: self.total_cost_usd,
            avg_elapsed_ms: if self.run_count > 0 {
                (self.total_elapsed_ms as f64) / (self.run_count as f64)
            } else {
                0.0
            },
        }
    }
}

fn local_midnight_unix(date: NaiveDate, offset: FixedOffset) -> i64 {
    let naive = date.and_hms_opt(0, 0, 0).expect("valid midnight");
    offset
        .from_local_datetime(&naive)
        .earliest()
        .map(|dt| dt.timestamp())
        .unwrap_or_else(|| naive.and_utc().timestamp())
}

pub fn get_query_history_stats(
    db: &Database,
    range_days: Option<u32>,
    tz_offset_secs: i32,
) -> Result<QueryHistoryStats, AppError> {
    let now_unix = Utc::now().timestamp();
    get_query_history_stats_at(db, range_days, now_unix, tz_offset_secs)
}

pub fn get_query_history_stats_at(
    db: &Database,
    range_days: Option<u32>,
    now_unix: i64,
    tz_offset_secs: i32,
) -> Result<QueryHistoryStats, AppError> {
    let clamped_offset = tz_offset_secs.clamp(-86_400, 86_400);
    let offset = FixedOffset::east_opt(clamped_offset)
        .unwrap_or_else(|| FixedOffset::east_opt(0).expect("UTC offset"));
    let now_dt = DateTime::from_timestamp(now_unix, 0)
        .unwrap_or_else(Utc::now)
        .with_timezone(&offset);
    let today_date = now_dt.date_naive();

    let normalized_range = range_days.map(|d| d.clamp(1, 365));
    let today_start = local_midnight_unix(today_date, offset);
    let last_7_start = local_midnight_unix(today_date - Duration::days(6), offset);
    let last_30_start = local_midnight_unix(today_date - Duration::days(29), offset);
    let selected_start =
        normalized_range.map(|d| local_midnight_unix(today_date - Duration::days((d - 1) as i64), offset));

    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT started_at, billing_project_id, status, elapsed_ms,
                    COALESCE(bytes_processed, 0), COALESCE(bytes_billed, 0),
                    cache_hit, COALESCE(estimated_cost_usd, 0.0)
             FROM query_history",
        )?;

        let mut today_acc = WindowAccum::default();
        let mut last_7_acc = WindowAccum::default();
        let mut last_30_acc = WindowAccum::default();
        let mut all_time_acc = WindowAccum::default();
        let mut selected_acc = WindowAccum::default();

        let mut daily_map: BTreeMap<NaiveDate, WindowAccum> = BTreeMap::new();
        let mut hourly_buckets: [WindowAccum; 24] = std::array::from_fn(|_| WindowAccum::default());
        let mut project_map: HashMap<String, WindowAccum> = HashMap::new();
        let mut earliest_selected_date: Option<NaiveDate> = None;

        let rows = stmt.query_map([], |r| {
            let started_at: i64 = r.get(0)?;
            let project: String = r.get(1)?;
            let status: String = r.get(2)?;
            let elapsed_ms: i64 = r.get(3)?;
            let bytes_processed: i64 = r.get(4)?;
            let bytes_billed: i64 = r.get(5)?;
            let cache_hit_int: i64 = r.get(6)?;
            let cost_usd: f64 = r.get(7)?;
            Ok((
                started_at,
                project,
                status,
                elapsed_ms,
                bytes_processed.max(0),
                bytes_billed.max(0),
                cache_hit_int != 0,
                cost_usd.max(0.0),
            ))
        })?;

        for row_res in rows {
            let (
                started_at,
                project,
                status,
                elapsed_ms,
                bytes_processed,
                bytes_billed,
                cache_hit,
                cost_usd,
            ) = row_res?;

            all_time_acc.push(
                &status,
                elapsed_ms,
                bytes_processed,
                bytes_billed,
                cache_hit,
                cost_usd,
            );
            if started_at >= today_start {
                today_acc.push(
                    &status,
                    elapsed_ms,
                    bytes_processed,
                    bytes_billed,
                    cache_hit,
                    cost_usd,
                );
                let local_dt = DateTime::from_timestamp(started_at, 0)
                    .unwrap_or_else(Utc::now)
                    .with_timezone(&offset);
                if local_dt.date_naive() == today_date {
                    let hr = (local_dt.hour() as usize).min(23);
                    hourly_buckets[hr].push(
                        &status,
                        elapsed_ms,
                        bytes_processed,
                        bytes_billed,
                        cache_hit,
                        cost_usd,
                    );
                }
            }
            if started_at >= last_7_start {
                last_7_acc.push(
                    &status,
                    elapsed_ms,
                    bytes_processed,
                    bytes_billed,
                    cache_hit,
                    cost_usd,
                );
            }
            if started_at >= last_30_start {
                last_30_acc.push(
                    &status,
                    elapsed_ms,
                    bytes_processed,
                    bytes_billed,
                    cache_hit,
                    cost_usd,
                );
            }

            let in_selected = selected_start.is_none_or(|s| started_at >= s);
            if in_selected {
                selected_acc.push(
                    &status,
                    elapsed_ms,
                    bytes_processed,
                    bytes_billed,
                    cache_hit,
                    cost_usd,
                );

                let local_date = DateTime::from_timestamp(started_at, 0)
                    .unwrap_or_else(Utc::now)
                    .with_timezone(&offset)
                    .date_naive();
                earliest_selected_date = Some(match earliest_selected_date {
                    Some(cur) if cur <= local_date => cur,
                    _ => local_date,
                });
                daily_map.entry(local_date).or_default().push(
                    &status,
                    elapsed_ms,
                    bytes_processed,
                    bytes_billed,
                    cache_hit,
                    cost_usd,
                );

                let proj_key = if project.trim().is_empty() {
                    "(unset)".to_string()
                } else {
                    project
                };
                project_map.entry(proj_key).or_default().push(
                    &status,
                    elapsed_ms,
                    bytes_processed,
                    bytes_billed,
                    cache_hit,
                    cost_usd,
                );
            }
        }

        // Build continuous daily series up to today_date
        let chart_start_date = match normalized_range {
            Some(d) => today_date - Duration::days((d - 1) as i64),
            None => {
                let min_cap = today_date - Duration::days(89);
                match earliest_selected_date {
                    Some(earliest) if earliest > min_cap && earliest <= today_date => earliest,
                    Some(_) => min_cap,
                    None => today_date - Duration::days(29),
                }
            }
        };

        let mut daily = Vec::new();
        let mut cursor = chart_start_date;
        while cursor <= today_date {
            let entry = daily_map.get(&cursor);
            daily.push(DailyHistoryPoint {
                date: cursor.format("%Y-%m-%d").to_string(),
                run_count: entry.map_or(0, |a| a.run_count),
                success_count: entry.map_or(0, |a| a.success_count),
                error_count: entry.map_or(0, |a| a.error_count),
                cache_hit_count: entry.map_or(0, |a| a.cache_hit_count),
                bytes_processed: entry.map_or(0, |a| a.total_bytes_processed),
                bytes_billed: entry.map_or(0, |a| a.total_bytes_billed),
                cost_usd: entry.map_or(0.0, |a| a.total_cost_usd),
            });
            cursor += Duration::days(1);
        }

        let today_hourly: Vec<HourlyHistoryPoint> = hourly_buckets
            .iter()
            .enumerate()
            .map(|(hr, acc)| HourlyHistoryPoint {
                hour: hr as u32,
                label: format!("{hr:02}:00"),
                run_count: acc.run_count,
                success_count: acc.success_count,
                error_count: acc.error_count,
                cache_hit_count: acc.cache_hit_count,
                bytes_processed: acc.total_bytes_processed,
                bytes_billed: acc.total_bytes_billed,
                cost_usd: acc.total_cost_usd,
            })
            .collect();

        let mut by_project: Vec<ProjectHistoryBreakdown> = project_map
            .into_iter()
            .map(|(billing_project_id, acc)| ProjectHistoryBreakdown {
                billing_project_id,
                run_count: acc.run_count,
                bytes_processed: acc.total_bytes_processed,
                bytes_billed: acc.total_bytes_billed,
                cost_usd: acc.total_cost_usd,
                cache_hit_count: acc.cache_hit_count,
            })
            .collect();
        by_project.sort_by(|a, b| {
            b.bytes_processed
                .cmp(&a.bytes_processed)
                .then_with(|| b.run_count.cmp(&a.run_count))
                .then_with(|| a.billing_project_id.cmp(&b.billing_project_id))
        });
        by_project.truncate(10);

        let mut heavy_stmt = conn.prepare(
            "SELECT id, tab_id, job_id, billing_project_id, location, session_id, sql_text,
                    status, error_message, elapsed_ms, bytes_processed, bytes_billed,
                    cache_hit, estimated_cost_usd, row_count, started_at, finished_at
             FROM query_history
             WHERE (?1 IS NULL OR started_at >= ?1)
             ORDER BY COALESCE(bytes_processed, 0) DESC, started_at DESC
             LIMIT 5",
        )?;
        let heavy_rows = heavy_stmt.query_map(params![selected_start], row_to_history_entry)?;
        let mut heaviest_queries = Vec::new();
        for item in heavy_rows {
            heaviest_queries.push(item?);
        }

        Ok(QueryHistoryStats {
            range_days: normalized_range,
            today: today_acc.finish(),
            last_7_days: last_7_acc.finish(),
            last_30_days: last_30_acc.finish(),
            all_time: all_time_acc.finish(),
            selected_range: selected_acc.finish(),
            daily,
            today_hourly,
            by_project,
            heaviest_queries,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_and_updates_active_profile() {
        let db = Database::open_in_memory().expect("db");
        let mut p = get_or_create_active_profile(&db).expect("default profile");
        assert_eq!(p.auth_type, AuthType::Adc);
        assert_eq!(p.default_location, "US");

        p.billing_project_id = "my-analytics-prod".to_string();
        p.default_location = "EU".to_string();
        p.visible_projects = vec!["my-analytics-prod".into(), "bigquery-public-data".into()];
        let saved = save_profile(&db, p).expect("save");
        assert_eq!(saved.billing_project_id, "my-analytics-prod");

        let reloaded = get_or_create_active_profile(&db).expect("reload");
        assert_eq!(reloaded.default_location, "EU");
        assert_eq!(reloaded.visible_projects.len(), 2);
    }

    #[test]
    fn settings_round_trip() {
        let db = Database::open_in_memory().expect("db");
        let defaults = get_settings(&db).expect("defaults");
        assert!((defaults.cost_per_tib_usd - 6.25).abs() < f64::EPSILON);
        assert_eq!(defaults.default_row_limit, Some(200));

        // Legacy JSON missing newer settings fields should populate all defaults cleanly
        let legacy: AppSettings =
            serde_json::from_str(r#"{"costPerTibUsd":6.25,"defaultMaxBytesBilled":null,"theme":"dark"}"#)
                .expect("legacy json");
        assert_eq!(legacy.default_row_limit, Some(200));
        assert!((legacy.editor_font_size - 13.5).abs() < f64::EPSILON);
        assert_eq!(legacy.formatter_keyword_case, "upper");
        assert_eq!(legacy.max_result_tabs, 20);
        assert!(legacy.restore_last_workspace_folder);
        assert!(!legacy.auto_capitalize_keywords);
        assert!(legacy.editor_render_markdown);
        assert_eq!(legacy.autocomplete_column_order, "schema");

        // Explicit null means Unlimited
        let unlimited: AppSettings = serde_json::from_str(
            r#"{"costPerTibUsd":6.25,"defaultMaxBytesBilled":null,"defaultRowLimit":null,"theme":"dark"}"#,
        )
        .expect("explicit null json");
        assert_eq!(unlimited.default_row_limit, None);
        assert_eq!(unlimited.autocomplete_debounce_ms, 0);
        assert_eq!(unlimited.eda_auto_run_max_bytes, 1_073_741_824);
        assert!(unlimited.auto_check_updates);
        assert_eq!(unlimited.skipped_update_version, None);

        let updated = save_settings(
            &db,
            AppSettings {
                cost_per_tib_usd: 7.50,
                default_max_bytes_billed: Some(1_073_741_824),
                default_row_limit: Some(500),
                theme: "light".to_string(),
                last_workspace_folder: Some(r"C:\sql\analytics".to_string()),
                recent_folders: vec![r"C:\sql\analytics".to_string()],
                autocomplete_column_order: "alphabetical".to_string(),
                autocomplete_debounce_ms: 250,
                auto_capitalize_keywords: true,
                editor_render_markdown: false,
                auto_save_on_run: true,
                formatter_comma_style: "leading".to_string(),
                auto_check_updates: false,
                skipped_update_version: Some("1.2.0".to_string()),
                ..AppSettings::default()
            },
        )
        .expect("save settings");
        assert_eq!(updated.default_max_bytes_billed, Some(1_073_741_824));
        assert_eq!(updated.default_row_limit, Some(500));
        assert_eq!(updated.autocomplete_column_order, "alphabetical");
        assert_eq!(updated.autocomplete_debounce_ms, 250);
        assert!(updated.auto_capitalize_keywords);
        assert!(!updated.editor_render_markdown);
        assert!(updated.auto_save_on_run);
        assert_eq!(updated.formatter_comma_style, "leading");
        assert!(!updated.auto_check_updates);
        assert_eq!(updated.skipped_update_version.as_deref(), Some("1.2.0"));

        let loaded = get_settings(&db).expect("load settings");
        assert!((loaded.cost_per_tib_usd - 7.50).abs() < f64::EPSILON);
        assert_eq!(loaded.default_row_limit, Some(500));
        assert_eq!(
            loaded.last_workspace_folder.as_deref(),
            Some(r"C:\sql\analytics")
        );
        assert_eq!(loaded.autocomplete_column_order, "alphabetical");
        assert_eq!(loaded.autocomplete_debounce_ms, 250);
        assert!(loaded.auto_capitalize_keywords);
        assert!(!loaded.editor_render_markdown);
        assert!(loaded.auto_save_on_run);
        assert_eq!(loaded.formatter_comma_style, "leading");
        assert!(!loaded.auto_check_updates);
        assert_eq!(loaded.skipped_update_version.as_deref(), Some("1.2.0"));

        let clamped = save_settings(
            &db,
            AppSettings {
                autocomplete_debounce_ms: 5000,
                eda_auto_run_max_bytes: -100,
                ..AppSettings::default()
            },
        )
        .expect("save clamped settings");
        assert_eq!(clamped.autocomplete_debounce_ms, 2000);
        assert_eq!(clamped.eda_auto_run_max_bytes, 0);
        assert_eq!(get_settings(&db).unwrap().autocomplete_debounce_ms, 2000);
        assert_eq!(get_settings(&db).unwrap().eda_auto_run_max_bytes, 0);
    }

    #[test]
    fn tabs_and_history_crud_work() {
        let db = Database::open_in_memory().expect("db");
        let profile = get_or_create_active_profile(&db).expect("profile");

        upsert_tab(
            &db,
            WorkspaceTab {
                id: "t1".into(),
                profile_id: Some(profile.id.clone()),
                title: "Query 1".into(),
                sql_content: "SELECT 1".into(),
                sort_order: 0,
                location: "US".into(),
                max_bytes_billed: None,
                row_limit: Some(500),
                file_path: Some(r"C:\sql\query_1.sql".into()),
                is_active: true,
                updated_at: 0,
            },
        )
        .expect("upsert t1");

        upsert_tab(
            &db,
            WorkspaceTab {
                id: "t2".into(),
                profile_id: Some(profile.id.clone()),
                title: "Query 2".into(),
                sql_content: "SELECT 2".into(),
                sort_order: 1,
                location: "EU".into(),
                max_bytes_billed: None,
                row_limit: Some(-1),
                file_path: None,
                is_active: true,
                updated_at: 0,
            },
        )
        .expect("upsert t2");

        let tabs = list_tabs(&db, Some(&profile.id)).expect("list tabs");
        assert_eq!(tabs.len(), 2);
        assert!(!tabs[0].is_active);
        assert_eq!(tabs[0].row_limit, Some(500));
        assert_eq!(tabs[0].file_path.as_deref(), Some(r"C:\sql\query_1.sql"));
        assert!(tabs[1].is_active);
        assert_eq!(tabs[1].row_limit, Some(-1));
        assert_eq!(tabs[1].file_path, None);

        set_active_tab(&db, "t1").expect("activate t1");
        let tabs2 = list_tabs(&db, Some(&profile.id)).expect("list tabs2");
        assert!(tabs2[0].is_active);

        delete_tab(&db, "t2").expect("delete t2");
        assert_eq!(list_tabs(&db, Some(&profile.id)).unwrap().len(), 1);

        insert_query_history(
            &db,
            &QueryHistoryInsert {
                profile_id: Some(profile.id),
                tab_id: Some("t1".into()),
                job_id: Some("bq_job_1".into()),
                billing_project_id: "proj".into(),
                location: Some("US".into()),
                session_id: Some("sess_1".into()),
                sql_text: "SELECT * FROM users".into(),
                status: "success".into(),
                error_message: None,
                elapsed_ms: 350,
                bytes_processed: Some(1024),
                bytes_billed: Some(10_485_760),
                cache_hit: false,
                estimated_cost_usd: Some(0.0001),
                row_count: Some(10),
                started_at: 100,
                finished_at: 101,
            },
        )
        .expect("insert history");

        let found = list_query_history(&db, 50, Some("users"), None).expect("search history");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].session_id.as_deref(), Some("sess_1"));
    }

    #[test]
    fn multiple_profiles_switch_and_delete_work() {
        let db = Database::open_in_memory().expect("db");
        let dev = get_or_create_active_profile(&db).expect("default profile");
        assert_eq!(list_profiles(&db).expect("list").len(), 1);

        let prod = save_profile(
            &db,
            ConnectionProfile {
                id: String::new(),
                name: "Prod".to_string(),
                auth_type: AuthType::Adc,
                service_account_path: None,
                oauth_client_id: None,
                oauth_client_secret: None,
                oauth_account_email: None,
                billing_project_id: "analytics-prod".to_string(),
                default_location: "EU".to_string(),
                visible_projects: vec!["analytics-prod".to_string()],
                is_active: true,
                created_at: 0,
                updated_at: 0,
            },
        )
        .expect("save prod");

        let all = list_profiles(&db).expect("list all");
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].id, prod.id);
        assert!(all[0].is_active);

        let switched = set_active_profile(&db, &dev.id).expect("switch to dev");
        assert_eq!(switched.id, dev.id);
        assert!(switched.is_active);
        assert_eq!(get_or_create_active_profile(&db).unwrap().id, dev.id);

        // Deleting active profile promotes remaining profile
        let remaining_active = delete_profile(&db, &dev.id).expect("delete active dev");
        assert_eq!(remaining_active.id, prod.id);
        assert!(remaining_active.is_active);

        // Deleting last remaining profile is rejected
        let err = delete_profile(&db, &prod.id).expect_err("cannot delete last profile");
        assert!(err.to_string().contains("last remaining"));
    }

    #[test]
    fn computes_query_history_stats_across_windows_projects_and_days() {
        let db = Database::open_in_memory().expect("db");
        let now = Utc.with_ymd_and_hms(2026, 6, 15, 14, 0, 0).unwrap().timestamp();
        let day = 86_400i64;

        let entries = [
            // Today: 2 runs (1 cached, 1 processed 2 GiB) on proj-a
            ("proj-a", "success", 400, Some(2_000_000_000), false, Some(0.012), now - 300),
            ("proj-a", "success", 50, Some(0), true, Some(0.0), now - 600),
            // 3 days ago: 1 error on proj-b (500 MB)
            ("proj-b", "error", 200, Some(500_000_000), false, Some(0.003), now - 3 * day),
            // 15 days ago: 1 run on proj-b (5 GiB)
            ("proj-b", "success", 1200, Some(5_000_000_000), false, Some(0.03), now - 15 * day),
            // 45 days ago: 1 run on proj-c (10 GiB)
            ("proj-c", "success", 3000, Some(10_000_000_000), false, Some(0.06), now - 45 * day),
        ];

        for (idx, (proj, status, elapsed, bytes, cache_hit, cost, ts)) in entries.into_iter().enumerate() {
            insert_query_history(
                &db,
                &QueryHistoryInsert {
                    profile_id: None,
                    tab_id: None,
                    job_id: Some(format!("job_{idx}")),
                    billing_project_id: proj.into(),
                    location: Some("US".into()),
                    session_id: None,
                    sql_text: format!("SELECT {idx}"),
                    status: status.into(),
                    error_message: None,
                    elapsed_ms: elapsed,
                    bytes_processed: bytes,
                    bytes_billed: bytes,
                    cache_hit,
                    estimated_cost_usd: cost,
                    row_count: Some(1),
                    started_at: ts,
                    finished_at: ts + 1,
                },
            )
            .expect("insert");
        }

        let stats_7d = get_query_history_stats_at(&db, Some(7), now, 0).expect("stats 7d");
        assert_eq!(stats_7d.today.run_count, 2);
        assert_eq!(stats_7d.today.cache_hit_count, 1);
        assert_eq!(stats_7d.today.total_bytes_processed, 2_000_000_000);

        assert_eq!(stats_7d.last_7_days.run_count, 3);
        assert_eq!(stats_7d.last_7_days.error_count, 1);
        assert_eq!(stats_7d.last_7_days.total_bytes_processed, 2_500_000_000);

        assert_eq!(stats_7d.last_30_days.run_count, 4);
        assert_eq!(stats_7d.last_30_days.total_bytes_processed, 7_500_000_000);

        assert_eq!(stats_7d.all_time.run_count, 5);
        assert_eq!(stats_7d.all_time.total_bytes_processed, 17_500_000_000);

        assert_eq!(stats_7d.selected_range.run_count, 3);
        assert_eq!(stats_7d.daily.len(), 7);
        assert_eq!(stats_7d.daily.last().unwrap().date, "2026-06-15");
        assert_eq!(stats_7d.daily.last().unwrap().bytes_processed, 2_000_000_000);
        assert_eq!(stats_7d.today_hourly.len(), 24);
        assert_eq!(stats_7d.today_hourly[13].label, "13:00");
        assert_eq!(stats_7d.today_hourly[13].run_count, 2);
        assert_eq!(stats_7d.today_hourly[13].cache_hit_count, 1);
        assert_eq!(stats_7d.today_hourly[13].bytes_processed, 2_000_000_000);
        assert_eq!(stats_7d.today_hourly[0].run_count, 0);
        assert_eq!(stats_7d.by_project.len(), 2);
        assert_eq!(stats_7d.by_project[0].billing_project_id, "proj-a");
        assert_eq!(stats_7d.heaviest_queries[0].job_id.as_deref(), Some("job_0"));

        let stats_all = get_query_history_stats_at(&db, None, now, 0).expect("stats all");
        assert_eq!(stats_all.selected_range.run_count, 5);
        assert_eq!(stats_all.by_project.len(), 3);
        assert_eq!(stats_all.by_project[0].billing_project_id, "proj-c");
        assert_eq!(stats_all.heaviest_queries[0].job_id.as_deref(), Some("job_4"));
    }

    #[test]
    fn filters_and_clears_query_history() {
        let db = Database::open_in_memory().expect("db");
        let rows = [
            ("job_ok", "SELECT * FROM orders", "success", false, 100),
            ("job_cached", "SELECT * FROM cached_users", "success", true, 200),
            ("job_err", "SELECT * FROM broken_orders", "error", false, 300),
            ("job_cancel", "SELECT * FROM slow_orders", "cancelled", false, 400),
        ];

        for (job_id, sql, status, cache_hit, ts) in rows {
            insert_query_history(
                &db,
                &QueryHistoryInsert {
                    profile_id: None,
                    tab_id: None,
                    job_id: Some(job_id.into()),
                    billing_project_id: "proj-test".into(),
                    location: Some("US".into()),
                    session_id: None,
                    sql_text: sql.into(),
                    status: status.into(),
                    error_message: None,
                    elapsed_ms: 50,
                    bytes_processed: Some(1024),
                    bytes_billed: Some(1024),
                    cache_hit,
                    estimated_cost_usd: Some(0.0),
                    row_count: Some(1),
                    started_at: ts,
                    finished_at: ts + 1,
                },
            )
            .expect("insert history row");
        }

        assert_eq!(
            list_query_history(&db, 50, None, Some("all")).unwrap().len(),
            4
        );
        assert_eq!(
            list_query_history(&db, 50, None, Some("success")).unwrap().len(),
            2
        );

        let errs = list_query_history(&db, 50, None, Some("error")).unwrap();
        assert_eq!(errs.len(), 1);
        assert_eq!(errs[0].job_id.as_deref(), Some("job_err"));

        let cancelled = list_query_history(&db, 50, None, Some("cancelled")).unwrap();
        assert_eq!(cancelled.len(), 1);
        assert_eq!(cancelled[0].job_id.as_deref(), Some("job_cancel"));

        let cached = list_query_history(&db, 50, None, Some("cached")).unwrap();
        assert_eq!(cached.len(), 1);
        assert_eq!(cached[0].job_id.as_deref(), Some("job_cached"));

        let combined = list_query_history(&db, 50, Some("orders"), Some("error")).unwrap();
        assert_eq!(combined.len(), 1);
        assert_eq!(combined[0].job_id.as_deref(), Some("job_err"));

        let deleted = clear_query_history(&db).expect("clear history");
        assert_eq!(deleted, 4);
        assert!(list_query_history(&db, 50, None, None).unwrap().is_empty());
    }
}

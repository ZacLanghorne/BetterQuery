use crate::db::workspace_repo::{
    delete_tab, get_or_create_active_profile, get_settings, list_query_history, list_tabs,
    save_settings, set_active_tab, upsert_tab, AppSettings, QueryHistoryEntry, WorkspaceTab,
};
use crate::error::AppError;
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use tauri::State;

const REPO_URL: &str = "https://github.com/ZacLanghorne/BetterQuery";
const RELEASES_URL: &str = "https://github.com/ZacLanghorne/BetterQuery/releases";
const ISSUES_URL: &str = "https://github.com/ZacLanghorne/BetterQuery/issues";
const PRIVACY_URL: &str = "https://github.com/ZacLanghorne/BetterQuery/blob/main/PRIVACY.md";
const LATEST_RELEASE_API_URL: &str =
    "https://api.github.com/repos/ZacLanghorne/BetterQuery/releases/latest";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppAboutInfo {
    pub version: String,
    pub platform: String,
    pub arch: String,
    pub repository_url: String,
    pub releases_url: String,
    pub issues_url: String,
    pub privacy_policy_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub release_name: Option<String>,
    pub published_at: Option<String>,
    pub release_notes: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GithubReleaseResponse {
    tag_name: Option<String>,
    name: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    body: Option<String>,
}

fn parse_semver_triplet(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next()?.trim();
    if core.is_empty() {
        return None;
    }
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_semver(current: &str, latest: &str) -> bool {
    match (parse_semver_triplet(current), parse_semver_triplet(latest)) {
        (Some(cur), Some(lat)) => lat > cur,
        _ => false,
    }
}

fn truncate_release_notes(raw: Option<String>) -> Option<String> {
    let text = raw?.trim().to_string();
    if text.is_empty() {
        return None;
    }
    const MAX_CHARS: usize = 600;
    if text.chars().count() <= MAX_CHARS {
        return Some(text);
    }
    let truncated: String = text.chars().take(MAX_CHARS).collect();
    Some(format!("{truncated}..."))
}

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> Result<AppSettings, AppError> {
    get_settings(&state.db)
}

#[tauri::command]
pub async fn settings_update(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, AppError> {
    save_settings(&state.db, settings)
}

#[tauri::command]
pub async fn tabs_load(state: State<'_, AppState>) -> Result<Vec<WorkspaceTab>, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    list_tabs(&state.db, Some(&profile.id))
}

#[tauri::command]
pub async fn tab_save(
    state: State<'_, AppState>,
    tab: WorkspaceTab,
) -> Result<WorkspaceTab, AppError> {
    upsert_tab(&state.db, tab)
}

#[tauri::command]
pub async fn tab_delete(state: State<'_, AppState>, tab_id: String) -> Result<(), AppError> {
    state.results.evict_tab(&tab_id).await;
    delete_tab(&state.db, &tab_id)
}

#[tauri::command]
pub async fn tabs_set_active(state: State<'_, AppState>, tab_id: String) -> Result<(), AppError> {
    set_active_tab(&state.db, &tab_id)
}

#[tauri::command]
pub async fn history_list(
    state: State<'_, AppState>,
    limit: Option<usize>,
    search: Option<String>,
) -> Result<Vec<QueryHistoryEntry>, AppError> {
    list_query_history(&state.db, limit.unwrap_or(100), search.as_deref())
}

#[tauri::command]
pub fn window_set_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), AppError> {
    crate::window_theme::apply_window_theme(&window, &theme);
    Ok(())
}

#[tauri::command]
pub async fn window_confirm_close(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    state.copilot.stop().await;
    let _ = window.destroy();
    Ok(())
}

#[tauri::command]
pub fn app_get_about_info() -> AppAboutInfo {
    AppAboutInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        repository_url: REPO_URL.to_string(),
        releases_url: RELEASES_URL.to_string(),
        issues_url: ISSUES_URL.to_string(),
        privacy_policy_url: PRIVACY_URL.to_string(),
    }
}

#[tauri::command]
pub async fn app_check_update(state: State<'_, AppState>) -> Result<UpdateCheckResult, AppError> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let ua = format!("BetterQuery/{current_version}");
    let resp = state
        .auth
        .http_client()
        .get(LATEST_RELEASE_API_URL)
        .header("User-Agent", ua)
        .header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| AppError::Network(format!("Failed to check for updates: {e}")))?;

    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(UpdateCheckResult {
            latest_version: current_version.clone(),
            current_version,
            update_available: false,
            release_url: RELEASES_URL.to_string(),
            release_name: None,
            published_at: None,
            release_notes: None,
        });
    }

    if !resp.status().is_success() {
        return Err(AppError::Network(format!(
            "GitHub Releases returned HTTP {}",
            resp.status().as_u16()
        )));
    }

    let parsed: GithubReleaseResponse = resp
        .json()
        .await
        .map_err(|e| AppError::Network(format!("Invalid update response: {e}")))?;

    let raw_tag = parsed
        .tag_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&current_version);
    let latest_version = raw_tag.trim_start_matches(['v', 'V']).to_string();
    let update_available = is_newer_semver(&current_version, raw_tag);

    Ok(UpdateCheckResult {
        current_version,
        latest_version,
        update_available,
        release_url: parsed
            .html_url
            .filter(|u| !u.trim().is_empty())
            .unwrap_or_else(|| RELEASES_URL.to_string()),
        release_name: parsed.name.filter(|s| !s.trim().is_empty()),
        published_at: parsed.published_at.filter(|s| !s.trim().is_empty()),
        release_notes: truncate_release_notes(parsed.body),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_tags_correctly() {
        assert!(is_newer_semver("0.2.0", "v0.3.0"));
        assert!(is_newer_semver("0.2.0", "1.0.0"));
        assert!(is_newer_semver("0.2.0", "0.2.1"));
        assert!(!is_newer_semver("0.2.0", "v0.2.0"));
        assert!(!is_newer_semver("0.2.1", "v0.2.0"));
        assert!(!is_newer_semver("1.0.0", "v1.0.0-rc.1"));
        assert!(!is_newer_semver("0.2.0", "invalid"));
    }
}

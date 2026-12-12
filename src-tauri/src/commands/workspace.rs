use crate::db::workspace_repo::{
    clear_query_history, delete_tab, get_or_create_active_profile, get_query_history_stats,
    get_settings, list_query_history, list_tabs, save_settings, set_active_tab, upsert_tab,
    AppSettings, QueryHistoryEntry, QueryHistoryStats, WorkspaceTab,
};
use crate::error::AppError;
use crate::state::AppState;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::State;

const REPO_URL: &str = "https://github.com/ZacLanghorne/BetterQuery";
const RELEASES_URL: &str = "https://github.com/ZacLanghorne/BetterQuery/releases";
const ISSUES_URL: &str = "https://github.com/ZacLanghorne/BetterQuery/issues";
const PRIVACY_URL: &str = "https://github.com/ZacLanghorne/BetterQuery/blob/main/PRIVACY.md";
const LATEST_RELEASE_API_URL: &str =
    "https://api.github.com/repos/ZacLanghorne/BetterQuery/releases/latest";
const MS_STORE_PRODUCT_ID: &str = "9PF8J6GW2Z0D";
const MS_STORE_WEB_URL: &str = "https://apps.microsoft.com/detail/9PF8J6GW2Z0D";
const WINGET_COMMUNITY_ID: &str = "BetterQuery.BetterQuery";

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
    pub install_channel: String,
    pub winget_package_id: String,
    pub winget_upgrade_command: String,
    pub store_url: Option<String>,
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
    status_filter: Option<String>,
) -> Result<Vec<QueryHistoryEntry>, AppError> {
    list_query_history(
        &state.db,
        limit.unwrap_or(100),
        search.as_deref(),
        status_filter.as_deref(),
    )
}

#[tauri::command]
pub async fn history_clear(state: State<'_, AppState>) -> Result<usize, AppError> {
    clear_query_history(&state.db)
}

#[tauri::command]
pub async fn history_stats(
    state: State<'_, AppState>,
    days: Option<u32>,
    tz_offset_secs: Option<i32>,
) -> Result<QueryHistoryStats, AppError> {
    get_query_history_stats(&state.db, days, tz_offset_secs.unwrap_or(0))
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
    let channel = detect_install_channel();
    AppAboutInfo {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        repository_url: REPO_URL.to_string(),
        releases_url: RELEASES_URL.to_string(),
        issues_url: ISSUES_URL.to_string(),
        privacy_policy_url: PRIVACY_URL.to_string(),
        install_channel: channel.to_string(),
        winget_package_id: winget_package_id_for_channel(channel).to_string(),
        winget_upgrade_command: build_winget_display_command(channel),
        store_url: if channel == "msstore" {
            Some(MS_STORE_WEB_URL.to_string())
        } else {
            None
        },
    }
}

pub fn classify_package_family_name_result(win32_error: u32) -> &'static str {
    // ERROR_SUCCESS (0) or ERROR_INSUFFICIENT_BUFFER (122) means process has an MSIX package identity.
    if win32_error == 0 || win32_error == 122 {
        "msstore"
    } else {
        "unpackaged"
    }
}

pub fn winget_package_id_for_channel(channel: &str) -> &'static str {
    if channel == "msstore" {
        MS_STORE_PRODUCT_ID
    } else {
        WINGET_COMMUNITY_ID
    }
}

pub fn build_winget_display_command(channel: &str) -> String {
    if channel == "msstore" {
        format!("winget upgrade --id {MS_STORE_PRODUCT_ID} --source msstore")
    } else {
        format!("winget upgrade --id {WINGET_COMMUNITY_ID}")
    }
}

pub fn build_winget_powershell_script(channel: &str) -> String {
    let display = build_winget_display_command(channel);
    let exec_line = if channel == "msstore" {
        format!(
            "winget upgrade --id {MS_STORE_PRODUCT_ID} --source msstore --accept-package-agreements --accept-source-agreements"
        )
    } else {
        format!(
            "winget upgrade --id {WINGET_COMMUNITY_ID} --accept-package-agreements --accept-source-agreements"
        )
    };
    format!(
        "Write-Host 'BetterQuery Updater: running {display}' -ForegroundColor Cyan\n\
         {exec_line}\n\
         if ($LASTEXITCODE -eq 0) {{\n\
           Write-Host 'BetterQuery upgrade finished. You may relaunch BetterQuery now.' -ForegroundColor Green\n\
         }} else {{\n\
           Write-Host \"WinGet exited with code $LASTEXITCODE. If WinGet or Microsoft Store is restricted by policy, download the latest release from {RELEASES_URL}\" -ForegroundColor Yellow\n\
         }}"
    )
}

pub fn encode_powershell_utf16le_base64(script: &str) -> String {
    let mut bytes = Vec::with_capacity(script.len() * 2);
    for unit in script.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    BASE64_STANDARD.encode(bytes)
}

#[cfg(windows)]
fn detect_install_channel() -> &'static str {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentPackageFamilyName(
            package_family_name_length: *mut u32,
            package_family_name: *mut u16,
        ) -> u32;
    }
    let mut len: u32 = 0;
    let code = unsafe { GetCurrentPackageFamilyName(&mut len, std::ptr::null_mut()) };
    classify_package_family_name_result(code)
}

#[cfg(not(windows))]
fn detect_install_channel() -> &'static str {
    "unpackaged"
}

#[cfg(windows)]
fn has_winget_cli() -> bool {
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    if let Ok(output) = Command::new("where.exe")
        .arg("winget")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if output.status.success() {
            return true;
        }
    }

    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let fallback = PathBuf::from(local_app_data)
            .join("Microsoft")
            .join("WindowsApps")
            .join("winget.exe");
        if fallback.is_file() {
            return true;
        }
    }

    false
}

#[tauri::command]
pub fn app_launch_winget_upgrade() -> Result<String, AppError> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Command;

        const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

        if !has_winget_cli() {
            return Err(AppError::Config(
                "WinGet (winget.exe) was not found on this machine. Please download the update from GitHub Releases or install App Installer."
                    .to_string(),
            ));
        }

        let channel = detect_install_channel();
        let display = build_winget_display_command(channel);
        let script = build_winget_powershell_script(channel);
        let encoded = encode_powershell_utf16le_base64(&script);

        Command::new("powershell.exe")
            .args(["-NoLogo", "-NoExit", "-EncodedCommand", &encoded])
            .creation_flags(CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(|e| {
                AppError::Internal(format!("Failed to launch WinGet upgrade terminal: {e}"))
            })?;

        Ok(display)
    }

    #[cfg(not(windows))]
    {
        Err(AppError::Config(
            "WinGet upgrade is only supported on Windows.".to_string(),
        ))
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

    #[test]
    fn classifies_install_channel_and_builds_winget_commands() {
        assert_eq!(classify_package_family_name_result(0), "msstore");
        assert_eq!(classify_package_family_name_result(122), "msstore");
        assert_eq!(classify_package_family_name_result(15700), "unpackaged");

        assert_eq!(winget_package_id_for_channel("msstore"), "9PF8J6GW2Z0D");
        assert_eq!(
            winget_package_id_for_channel("unpackaged"),
            "BetterQuery.BetterQuery"
        );

        assert_eq!(
            build_winget_display_command("msstore"),
            "winget upgrade --id 9PF8J6GW2Z0D --source msstore"
        );
        assert_eq!(
            build_winget_display_command("unpackaged"),
            "winget upgrade --id BetterQuery.BetterQuery"
        );

        let script = build_winget_powershell_script("msstore");
        assert!(script.contains(
            "winget upgrade --id 9PF8J6GW2Z0D --source msstore --accept-package-agreements --accept-source-agreements"
        ));
        assert!(script.contains("$LASTEXITCODE"));

        let encoded = encode_powershell_utf16le_base64("Write-Host 'hi'");
        let decoded_bytes = BASE64_STANDARD.decode(encoded).expect("valid base64");
        let (chunks, remainder) = decoded_bytes.as_chunks::<2>();
        assert!(remainder.is_empty());
        let u16_units: Vec<u16> = chunks
            .iter()
            .map(|&[lo, hi]| u16::from_le_bytes([lo, hi]))
            .collect();
        assert_eq!(String::from_utf16(&u16_units).unwrap(), "Write-Host 'hi'");
    }
}

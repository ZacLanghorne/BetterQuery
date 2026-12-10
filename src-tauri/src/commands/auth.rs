use crate::auth::adc::{detect_adc_status, run_gcloud_adc_login, AdcStatus};
use crate::auth::{
    keyring_store, oauth_pkce, resolve_oauth_client_config_with_keyring, OAuthClientConfig,
};
use crate::bigquery::jobs;
use crate::bigquery::types::ConnectionTestResult;
use crate::db::workspace_repo::{
    delete_profile, get_or_create_active_profile, list_profiles, save_profile, set_active_profile,
    AuthType, ConnectionProfile,
};
use crate::db::Database;
use crate::error::AppError;
use crate::state::AppState;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

fn clean_optional_secret(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn hydrate_profile_secrets(db: &Database, mut profile: ConnectionProfile) -> ConnectionProfile {
    if let Some(legacy_secret) = clean_optional_secret(profile.oauth_client_secret.clone()) {
        if keyring_store::store_oauth_client_secret(&profile.id, &legacy_secret).is_ok() {
            let mut sanitized = profile.clone();
            sanitized.oauth_client_secret = None;
            let _ = save_profile(db, sanitized);
        }
        profile.oauth_client_secret = Some(legacy_secret);
        return profile;
    }

    if let Ok(Some(secret)) = keyring_store::load_oauth_client_secret(&profile.id) {
        profile.oauth_client_secret = clean_optional_secret(Some(secret));
    } else {
        profile.oauth_client_secret = None;
    }
    profile
}

fn persist_profile_with_keyring(
    db: &Database,
    mut profile: ConnectionProfile,
) -> Result<ConnectionProfile, AppError> {
    let secret = clean_optional_secret(profile.oauth_client_secret.take());
    match secret.as_deref() {
        Some(val) => keyring_store::store_oauth_client_secret(&profile.id, val)?,
        None => keyring_store::delete_oauth_client_secret(&profile.id)?,
    }
    let mut saved = save_profile(db, profile)?;
    saved.oauth_client_secret = secret;
    Ok(saved)
}

#[tauri::command]
pub async fn profile_get_active(state: State<'_, AppState>) -> Result<ConnectionProfile, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    Ok(hydrate_profile_secrets(&state.db, profile))
}

#[tauri::command]
pub async fn profiles_list(state: State<'_, AppState>) -> Result<Vec<ConnectionProfile>, AppError> {
    let profiles = list_profiles(&state.db)?;
    Ok(profiles
        .into_iter()
        .map(|p| hydrate_profile_secrets(&state.db, p))
        .collect())
}

#[tauri::command]
pub async fn profile_set_active(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<ConnectionProfile, AppError> {
    let active = set_active_profile(&state.db, &profile_id)?;
    state.auth.invalidate_token().await;
    Ok(hydrate_profile_secrets(&state.db, active))
}

#[tauri::command]
pub async fn profile_delete(
    state: State<'_, AppState>,
    profile_id: String,
) -> Result<ConnectionProfile, AppError> {
    let next_active = delete_profile(&state.db, &profile_id)?;
    let _ = keyring_store::delete_refresh_token(&profile_id);
    let _ = keyring_store::delete_oauth_client_secret(&profile_id);
    state.auth.invalidate_token().await;
    Ok(hydrate_profile_secrets(&state.db, next_active))
}

#[tauri::command]
pub async fn profile_save(
    state: State<'_, AppState>,
    profile: ConnectionProfile,
) -> Result<ConnectionProfile, AppError> {
    let saved = persist_profile_with_keyring(&state.db, profile)?;
    state.auth.invalidate_token().await;
    Ok(saved)
}

#[tauri::command]
pub async fn auth_detect_adc() -> Result<AdcStatus, AppError> {
    Ok(detect_adc_status())
}

#[tauri::command]
pub async fn auth_gcloud_adc_login(state: State<'_, AppState>) -> Result<AdcStatus, AppError> {
    let status = run_gcloud_adc_login().await?;
    state.auth.invalidate_token().await;
    Ok(status)
}

#[tauri::command]
pub async fn auth_get_oauth_defaults(
    state: State<'_, AppState>,
) -> Result<OAuthClientConfig, AppError> {
    let profile = hydrate_profile_secrets(&state.db, get_or_create_active_profile(&state.db)?);
    Ok(resolve_oauth_client_config_with_keyring(&profile))
}

#[tauri::command]
pub async fn auth_test_connection(
    state: State<'_, AppState>,
    profile_override: Option<ConnectionProfile>,
) -> Result<ConnectionTestResult, AppError> {
    let profile = match profile_override {
        Some(p) => p,
        None => hydrate_profile_secrets(&state.db, get_or_create_active_profile(&state.db)?),
    };
    jobs::test_connection(&state.bq, &profile).await
}

#[tauri::command]
pub async fn auth_oauth_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
    profile_override: Option<ConnectionProfile>,
) -> Result<ConnectionProfile, AppError> {
    let mut profile = match profile_override {
        Some(p) => p,
        None => hydrate_profile_secrets(&state.db, get_or_create_active_profile(&state.db)?),
    };
    profile.auth_type = AuthType::OauthPkce;
    profile.is_active = true;

    let login = oauth_pkce::run_browser_oauth_login(state.auth.http_client(), &profile, |url| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| AppError::Auth(format!("Failed to launch browser for OAuth2: {e}")))
    })
    .await?;

    profile.oauth_account_email = login.email;
    let saved = persist_profile_with_keyring(&state.db, profile)?;
    state.auth.cache_token(login.cached_token).await;
    Ok(saved)
}

#[tauri::command]
pub async fn auth_oauth_sign_out(state: State<'_, AppState>) -> Result<ConnectionProfile, AppError> {
    let mut profile = hydrate_profile_secrets(&state.db, get_or_create_active_profile(&state.db)?);
    keyring_store::delete_refresh_token(&profile.id)?;
    profile.oauth_account_email = None;
    let saved = persist_profile_with_keyring(&state.db, profile)?;
    state.auth.invalidate_token().await;
    Ok(saved)
}

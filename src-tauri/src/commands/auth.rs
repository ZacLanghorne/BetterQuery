use crate::auth::adc::{detect_adc_status, AdcStatus};
use crate::auth::{
    keyring_store, oauth_pkce, resolve_oauth_client_config, OAuthClientConfig,
};
use crate::bigquery::jobs;
use crate::bigquery::types::ConnectionTestResult;
use crate::db::workspace_repo::{
    get_or_create_active_profile, save_profile, AuthType, ConnectionProfile,
};
use crate::error::AppError;
use crate::state::AppState;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
pub async fn profile_get_active(state: State<'_, AppState>) -> Result<ConnectionProfile, AppError> {
    get_or_create_active_profile(&state.db)
}

#[tauri::command]
pub async fn profile_save(
    state: State<'_, AppState>,
    profile: ConnectionProfile,
) -> Result<ConnectionProfile, AppError> {
    let saved = save_profile(&state.db, profile)?;
    state.auth.invalidate_token().await;
    Ok(saved)
}

#[tauri::command]
pub async fn auth_detect_adc() -> Result<AdcStatus, AppError> {
    Ok(detect_adc_status())
}

#[tauri::command]
pub async fn auth_get_oauth_defaults(
    state: State<'_, AppState>,
) -> Result<OAuthClientConfig, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    Ok(resolve_oauth_client_config(&profile))
}

#[tauri::command]
pub async fn auth_test_connection(
    state: State<'_, AppState>,
    profile_override: Option<ConnectionProfile>,
) -> Result<ConnectionTestResult, AppError> {
    let profile = match profile_override {
        Some(p) => p,
        None => get_or_create_active_profile(&state.db)?,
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
        None => get_or_create_active_profile(&state.db)?,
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
    let saved = save_profile(&state.db, profile)?;
    state.auth.cache_token(login.cached_token).await;
    Ok(saved)
}

#[tauri::command]
pub async fn auth_oauth_sign_out(state: State<'_, AppState>) -> Result<ConnectionProfile, AppError> {
    let mut profile = get_or_create_active_profile(&state.db)?;
    keyring_store::delete_refresh_token(&profile.id)?;
    profile.oauth_account_email = None;
    let saved = save_profile(&state.db, profile)?;
    state.auth.invalidate_token().await;
    Ok(saved)
}

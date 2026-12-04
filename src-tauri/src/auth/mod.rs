pub mod adc;
pub mod keyring_store;
pub mod oauth_pkce;
pub mod service_account;

use crate::db::workspace_repo::{AuthType, ConnectionProfile};
use crate::error::AppError;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, RwLock};

pub const BIGQUERY_SCOPE: &str = "https://www.googleapis.com/auth/bigquery";

/// Build-time overrideable default Google Desktop OAuth2 client configuration.
/// Users can also override either value per connection profile in Settings.
const FALLBACK_OAUTH_CLIENT_ID: &str =
    "764086051850-6qr4p6gpi6hn506pt8ejuq83di341hur.apps.googleusercontent.com";
const FALLBACK_OAUTH_CLIENT_SECRET: &str = "";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OAuthClientConfig {
    pub client_id: String,
    pub client_secret: Option<String>,
    pub using_default: bool,
}

pub fn default_oauth_client_id() -> &'static str {
    option_env!("BETTERQUERY_OAUTH_CLIENT_ID").unwrap_or(FALLBACK_OAUTH_CLIENT_ID)
}

pub fn default_oauth_client_secret() -> Option<&'static str> {
    match option_env!("BETTERQUERY_OAUTH_CLIENT_SECRET") {
        Some(s) if !s.trim().is_empty() => Some(s),
        _ if !FALLBACK_OAUTH_CLIENT_SECRET.is_empty() => Some(FALLBACK_OAUTH_CLIENT_SECRET),
        _ => None,
    }
}

pub fn resolve_oauth_client_config(profile: &ConnectionProfile) -> OAuthClientConfig {
    let custom_id = profile
        .oauth_client_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let custom_secret = profile
        .oauth_client_secret
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    match custom_id {
        Some(id) => OAuthClientConfig {
            client_id: id.to_string(),
            client_secret: custom_secret,
            using_default: false,
        },
        None => OAuthClientConfig {
            client_id: default_oauth_client_id().to_string(),
            client_secret: custom_secret
                .or_else(|| default_oauth_client_secret().map(ToOwned::to_owned)),
            using_default: true,
        },
    }
}

/// Resolves the active OAuth client configuration, falling back to the Windows
/// Credential Manager keyring entry when `profile.oauth_client_secret` is omitted
/// from SQLite.
pub fn resolve_oauth_client_config_with_keyring(profile: &ConnectionProfile) -> OAuthClientConfig {
    let mut cfg = resolve_oauth_client_config(profile);
    let has_inline_secret = profile
        .oauth_client_secret
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    if !has_inline_secret {
        if let Ok(Some(keyring_secret)) = keyring_store::load_oauth_client_secret(&profile.id) {
            let trimmed = keyring_secret.trim();
            if !trimmed.is_empty() {
                cfg.client_secret = Some(trimmed.to_string());
            }
        }
    }
    cfg
}

#[derive(Debug, Clone)]
pub struct CachedToken {
    pub access_token: String,
    pub expires_at: DateTime<Utc>,
    pub signature: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct OAuthTokenResponse {
    pub access_token: String,
    pub expires_in: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct OAuthErrorResponse {
    error: Option<String>,
    error_description: Option<String>,
}

pub struct AuthManager {
    http: reqwest::Client,
    cache: RwLock<Option<CachedToken>>,
    refresh_lock: Mutex<()>,
}

impl AuthManager {
    pub fn new(http: reqwest::Client) -> Self {
        Self {
            http,
            cache: RwLock::new(None),
            refresh_lock: Mutex::new(()),
        }
    }

    pub fn http_client(&self) -> &reqwest::Client {
        &self.http
    }

    pub async fn invalidate_token(&self) {
        let mut guard = self.cache.write().await;
        *guard = None;
    }

    pub async fn cache_token(&self, token: CachedToken) {
        let mut guard = self.cache.write().await;
        *guard = Some(token);
    }

    pub async fn access_token(&self, profile: &ConnectionProfile) -> Result<String, AppError> {
        let sig = profile_auth_signature(profile);
        {
            let guard = self.cache.read().await;
            if let Some(cached) = guard.as_ref() {
                if cached.signature == sig
                    && cached.expires_at - Utc::now() > Duration::seconds(300)
                {
                    return Ok(cached.access_token.clone());
                }
            }
        }

        let _refresh_guard = self.refresh_lock.lock().await;
        {
            let guard = self.cache.read().await;
            if let Some(cached) = guard.as_ref() {
                if cached.signature == sig
                    && cached.expires_at - Utc::now() > Duration::seconds(300)
                {
                    return Ok(cached.access_token.clone());
                }
            }
        }

        let fresh = self.fetch_fresh_token(profile, &sig).await?;
        let token_str = fresh.access_token.clone();
        let mut guard = self.cache.write().await;
        *guard = Some(fresh);
        Ok(token_str)
    }

    async fn fetch_fresh_token(
        &self,
        profile: &ConnectionProfile,
        sig: &str,
    ) -> Result<CachedToken, AppError> {
        match profile.auth_type {
            AuthType::Adc => adc::fetch_adc_token(&self.http, sig).await,
            AuthType::ServiceAccount => {
                let path = profile
                    .service_account_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        AppError::Config(
                            "Service Account JSON file path is required for Service Account auth."
                                .to_string(),
                        )
                    })?;
                service_account::fetch_service_account_token(
                    &self.http,
                    std::path::Path::new(path),
                    sig,
                )
                .await
            }
            AuthType::OauthPkce => oauth_pkce::refresh_oauth_token(&self.http, profile, sig).await,
        }
    }
}

pub(crate) fn profile_auth_signature(profile: &ConnectionProfile) -> String {
    format!(
        "{}:{}:{}:{}:{}",
        profile.id,
        profile.auth_type.as_str(),
        profile.service_account_path.as_deref().unwrap_or(""),
        profile.oauth_client_id.as_deref().unwrap_or(""),
        profile.oauth_account_email.as_deref().unwrap_or(""),
    )
}

pub(crate) fn parse_oauth_error(status: reqwest::StatusCode, body: &str) -> AppError {
    if let Ok(parsed) = serde_json::from_str::<OAuthErrorResponse>(body) {
        let code = parsed.error.unwrap_or_else(|| status.to_string());
        let desc = parsed.error_description.unwrap_or_default();
        if desc.is_empty() {
            return AppError::Auth(format!("Google OAuth failed ({code})"));
        }
        return AppError::Auth(format!("Google OAuth failed ({code}): {desc}"));
    }
    AppError::Auth(format!("Google OAuth failed ({status}): {body}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::workspace_repo::AuthType;

    fn sample_profile(client_id: Option<&str>, client_secret: Option<&str>) -> ConnectionProfile {
        ConnectionProfile {
            id: "p1".into(),
            name: "Default".into(),
            auth_type: AuthType::OauthPkce,
            service_account_path: None,
            oauth_client_id: client_id.map(ToOwned::to_owned),
            oauth_client_secret: client_secret.map(ToOwned::to_owned),
            oauth_account_email: None,
            billing_project_id: "proj".into(),
            default_location: "US".into(),
            visible_projects: vec![],
            is_active: true,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn resolves_default_and_custom_oauth_client_config() {
        let default_cfg = resolve_oauth_client_config(&sample_profile(None, None));
        assert!(default_cfg.using_default);
        assert!(!default_cfg.client_id.is_empty());

        let custom_cfg = resolve_oauth_client_config(&sample_profile(
            Some("123-custom.apps.googleusercontent.com"),
            Some("sec"),
        ));
        assert!(!custom_cfg.using_default);
        assert_eq!(custom_cfg.client_id, "123-custom.apps.googleusercontent.com");
        assert_eq!(custom_cfg.client_secret.as_deref(), Some("sec"));
    }
}

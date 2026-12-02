use crate::auth::{parse_oauth_error, service_account, CachedToken, OAuthTokenResponse};
use crate::error::AppError;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdcStatus {
    pub found: bool,
    pub source_path: Option<String>,
    pub credential_type: Option<String>,
    pub client_email: Option<String>,
    pub quota_project_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AdcCredentialFile {
    AuthorizedUser {
        client_id: String,
        client_secret: String,
        refresh_token: String,
        quota_project_id: Option<String>,
    },
    ServiceAccount {
        client_email: String,
        private_key: String,
        token_uri: Option<String>,
    },
}

pub fn resolve_adc_path() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("GOOGLE_APPLICATION_CREDENTIALS") {
        let trimmed = env_path.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.exists() {
                return Some(p);
            }
        }
    }

    if let Ok(appdata) = std::env::var("APPDATA") {
        let p = PathBuf::from(appdata)
            .join("gcloud")
            .join("application_default_credentials.json");
        if p.exists() {
            return Some(p);
        }
    }

    if let Ok(home) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(home)
            .join(".config")
            .join("gcloud")
            .join("application_default_credentials.json");
        if p.exists() {
            return Some(p);
        }
    }

    None
}

pub fn parse_adc_json(raw: &str) -> Result<AdcCredentialFile, AppError> {
    serde_json::from_str::<AdcCredentialFile>(raw).map_err(|e| {
        AppError::Auth(format!(
            "Unsupported or invalid ADC JSON format: {e}"
        ))
    })
}

pub fn detect_adc_status() -> AdcStatus {
    let Some(path) = resolve_adc_path() else {
        return AdcStatus {
            found: false,
            source_path: None,
            credential_type: None,
            client_email: None,
            quota_project_id: None,
            message: "No ADC file found. Run `gcloud auth application-default login` or select a Service Account JSON file.".to_string(),
        };
    };

    let path_str = path.display().to_string();
    let Ok(contents) = std::fs::read_to_string(&path) else {
        return AdcStatus {
            found: false,
            source_path: Some(path_str),
            credential_type: None,
            client_email: None,
            quota_project_id: None,
            message: "ADC file exists but could not be read.".to_string(),
        };
    };

    match parse_adc_json(&contents) {
        Ok(AdcCredentialFile::AuthorizedUser { quota_project_id, .. }) => AdcStatus {
            found: true,
            source_path: Some(path_str),
            credential_type: Some("authorized_user".to_string()),
            client_email: None,
            quota_project_id,
            message: "Google Application Default Credentials (authorized_user) detected."
                .to_string(),
        },
        Ok(AdcCredentialFile::ServiceAccount { client_email, .. }) => AdcStatus {
            found: true,
            source_path: Some(path_str),
            credential_type: Some("service_account".to_string()),
            client_email: Some(client_email),
            quota_project_id: None,
            message: "Service Account credentials detected via GOOGLE_APPLICATION_CREDENTIALS."
                .to_string(),
        },
        Err(err) => AdcStatus {
            found: false,
            source_path: Some(path_str),
            credential_type: None,
            client_email: None,
            quota_project_id: None,
            message: err.to_string(),
        },
    }
}

pub async fn fetch_adc_token(http: &reqwest::Client, sig: &str) -> Result<CachedToken, AppError> {
    let path = resolve_adc_path().ok_or_else(|| {
        AppError::Auth(
            "Application Default Credentials not found. Run `gcloud auth application-default login`, set GOOGLE_APPLICATION_CREDENTIALS, or switch to Service Account JSON in Connection Settings."
                .to_string(),
        )
    })?;
    fetch_adc_token_from_path(http, &path, sig).await
}

async fn fetch_adc_token_from_path(
    http: &reqwest::Client,
    path: &Path,
    sig: &str,
) -> Result<CachedToken, AppError> {
    let raw = std::fs::read_to_string(path).map_err(|e| {
        AppError::Auth(format!(
            "Failed to read ADC credentials at {}: {e}",
            path.display()
        ))
    })?;

    match parse_adc_json(&raw)? {
        AdcCredentialFile::AuthorizedUser {
            client_id,
            client_secret,
            refresh_token,
            ..
        } => {
            let form = [
                ("client_id", client_id.as_str()),
                ("client_secret", client_secret.as_str()),
                ("refresh_token", refresh_token.as_str()),
                ("grant_type", "refresh_token"),
            ];
            let resp = http.post(GOOGLE_TOKEN_URL).form(&form).send().await?;
            let status = resp.status();
            let body = resp.text().await?;
            if !status.is_success() {
                return Err(parse_oauth_error(status, &body));
            }
            let parsed: OAuthTokenResponse = serde_json::from_str(&body)?;
            let ttl = parsed.expires_in.unwrap_or(3600);
            Ok(CachedToken {
                access_token: parsed.access_token,
                expires_at: Utc::now() + Duration::seconds(ttl),
                signature: sig.to_string(),
            })
        }
        AdcCredentialFile::ServiceAccount {
            client_email,
            private_key,
            token_uri,
        } => {
            service_account::exchange_service_account_claims(
                http,
                &client_email,
                &private_key,
                token_uri.as_deref(),
                sig,
            )
            .await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_authorized_user_adc_json() {
        let json = r#"{
            "client_id": "123.apps.googleusercontent.com",
            "client_secret": "secret",
            "refresh_token": "1//abc",
            "type": "authorized_user",
            "quota_project_id": "demo-project"
        }"#;
        let parsed = parse_adc_json(json).expect("parse authorized_user");
        match parsed {
            AdcCredentialFile::AuthorizedUser {
                client_id,
                quota_project_id,
                ..
            } => {
                assert_eq!(client_id, "123.apps.googleusercontent.com");
                assert_eq!(quota_project_id.as_deref(), Some("demo-project"));
            }
            _ => panic!("expected authorized_user"),
        }
    }

    #[test]
    fn parses_service_account_adc_json() {
        let json = r#"{
            "type": "service_account",
            "client_email": "bq@demo.iam.gserviceaccount.com",
            "private_key": "-----BEGIN PRIVATE KEY-----\nABC\n-----END PRIVATE KEY-----\n"
        }"#;
        let parsed = parse_adc_json(json).expect("parse service_account");
        match parsed {
            AdcCredentialFile::ServiceAccount { client_email, .. } => {
                assert_eq!(client_email, "bq@demo.iam.gserviceaccount.com");
            }
            _ => panic!("expected service_account"),
        }
    }
}

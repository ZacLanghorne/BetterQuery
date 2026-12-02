use crate::auth::{parse_oauth_error, CachedToken, OAuthTokenResponse, BIGQUERY_SCOPE};
use crate::error::AppError;
use chrono::{Duration, Utc};
use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::{Deserialize, Serialize};
use std::path::Path;

const DEFAULT_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";

#[derive(Debug, Deserialize)]
pub struct ServiceAccountKeyFile {
    #[serde(rename = "type")]
    pub key_type: Option<String>,
    pub client_email: String,
    pub private_key: String,
    pub token_uri: Option<String>,
    pub project_id: Option<String>,
}

#[derive(Debug, Serialize)]
struct JwtClaims<'a> {
    iss: &'a str,
    scope: &'a str,
    aud: &'a str,
    iat: i64,
    exp: i64,
}

pub fn parse_service_account_json(raw: &str) -> Result<ServiceAccountKeyFile, AppError> {
    let parsed: ServiceAccountKeyFile = serde_json::from_str(raw).map_err(|e| {
        AppError::Auth(format!("Invalid Service Account JSON file: {e}"))
    })?;
    if let Some(ref kt) = parsed.key_type {
        if kt != "service_account" {
            return Err(AppError::Auth(format!(
                "Expected key type 'service_account', found '{kt}'"
            )));
        }
    }
    if parsed.client_email.trim().is_empty() || parsed.private_key.trim().is_empty() {
        return Err(AppError::Auth(
            "Service Account JSON is missing client_email or private_key".to_string(),
        ));
    }
    Ok(parsed)
}

pub fn build_signed_jwt(
    client_email: &str,
    private_key_pem: &str,
    token_uri: &str,
    now_ts: i64,
) -> Result<String, AppError> {
    let key = EncodingKey::from_rsa_pem(private_key_pem.as_bytes()).map_err(|e| {
        AppError::Auth(format!("Failed to parse Service Account RSA private key: {e}"))
    })?;
    let claims = JwtClaims {
        iss: client_email,
        scope: BIGQUERY_SCOPE,
        aud: token_uri,
        iat: now_ts,
        exp: now_ts + 3600,
    };
    encode(&Header::new(Algorithm::RS256), &claims, &key)
        .map_err(|e| AppError::Auth(format!("Failed to sign Service Account JWT: {e}")))
}

pub async fn fetch_service_account_token(
    http: &reqwest::Client,
    path: &Path,
    sig: &str,
) -> Result<CachedToken, AppError> {
    let raw = std::fs::read_to_string(path).map_err(|e| {
        AppError::Auth(format!(
            "Cannot read Service Account JSON at {}: {e}",
            path.display()
        ))
    })?;
    let key_file = parse_service_account_json(&raw)?;
    exchange_service_account_claims(
        http,
        &key_file.client_email,
        &key_file.private_key,
        key_file.token_uri.as_deref(),
        sig,
    )
    .await
}

pub async fn exchange_service_account_claims(
    http: &reqwest::Client,
    client_email: &str,
    private_key: &str,
    token_uri: Option<&str>,
    sig: &str,
) -> Result<CachedToken, AppError> {
    let aud = token_uri.unwrap_or(DEFAULT_TOKEN_URI);
    let assertion = build_signed_jwt(client_email, private_key, aud, Utc::now().timestamp())?;
    let form = [
        ("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer"),
        ("assertion", assertion.as_str()),
    ];

    let resp = http.post(aud).form(&form).send().await?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_service_account_json() {
        let bad = r#"{"type": "authorized_user", "client_email": "a", "private_key": "b"}"#;
        let err = parse_service_account_json(bad).expect_err("should reject authorized_user");
        assert!(err.to_string().contains("service_account"));
    }

    #[test]
    fn parses_valid_service_account_metadata() {
        let raw = r#"{
            "type": "service_account",
            "project_id": "my-proj",
            "client_email": "runner@my-proj.iam.gserviceaccount.com",
            "private_key": "-----BEGIN PRIVATE KEY-----\nTEST\n-----END PRIVATE KEY-----\n",
            "token_uri": "https://oauth2.googleapis.com/token"
        }"#;
        let parsed = parse_service_account_json(raw).expect("valid metadata");
        assert_eq!(parsed.project_id.as_deref(), Some("my-proj"));
        assert_eq!(parsed.client_email, "runner@my-proj.iam.gserviceaccount.com");
    }
}

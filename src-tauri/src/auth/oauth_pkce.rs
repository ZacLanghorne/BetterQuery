use crate::auth::{
    keyring_store, parse_oauth_error, profile_auth_signature,
    resolve_oauth_client_config_with_keyring, CachedToken, BIGQUERY_SCOPE,
};
use crate::db::workspace_repo::ConnectionProfile;
use crate::error::AppError;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chrono::{Duration, Utc};
use rand::RngCore;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::Duration as StdDuration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use urlencoding::{decode, encode};

const GOOGLE_AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";

#[derive(Debug, Deserialize)]
struct OAuthPkceTokenResponse {
    access_token: String,
    expires_in: Option<i64>,
    refresh_token: Option<String>,
    id_token: Option<String>,
}

#[derive(Debug, Clone)]
pub struct OAuthLoginResult {
    pub email: Option<String>,
    pub cached_token: CachedToken,
}

pub fn generate_pkce_pair() -> (String, String) {
    let mut verifier_bytes = [0_u8; 32];
    rand::thread_rng().fill_bytes(&mut verifier_bytes);
    let verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);

    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(hasher.finalize());
    (verifier, challenge)
}

pub fn extract_email_from_id_token(id_token: &str) -> Option<String> {
    let payload_b64 = id_token.split('.').nth(1)?;
    let decoded = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
    let json: serde_json::Value = serde_json::from_slice(&decoded).ok()?;
    json.get("email")
        .and_then(|v| v.as_str())
        .map(ToOwned::to_owned)
}

#[derive(Debug, PartialEq, Eq)]
pub struct CallbackParams {
    pub code: Option<String>,
    pub state: Option<String>,
    pub error: Option<String>,
}

pub fn parse_oauth_callback_request(http_request: &str) -> Option<CallbackParams> {
    let first_line = http_request.lines().next()?;
    let path_and_query = first_line.split_whitespace().nth(1)?;
    let (_, query) = path_and_query.split_once('?')?;
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            let dk = decode(k).ok()?.into_owned();
            let dv = decode(v).ok()?.into_owned();
            map.insert(dk, dv);
        }
    }
    Some(CallbackParams {
        code: map.remove("code"),
        state: map.remove("state"),
        error: map.remove("error"),
    })
}

pub async fn run_browser_oauth_login<F>(
    http: &reqwest::Client,
    profile: &ConnectionProfile,
    open_browser: F,
) -> Result<OAuthLoginResult, AppError>
where
    F: FnOnce(&str) -> Result<(), AppError>,
{
    let cfg = resolve_oauth_client_config_with_keyring(profile);
    let (verifier, challenge) = generate_pkce_pair();

    let mut state_bytes = [0_u8; 16];
    rand::thread_rng().fill_bytes(&mut state_bytes);
    let expected_state = URL_SAFE_NO_PAD.encode(state_bytes);

    let listener = TcpListener::bind("127.0.0.1:0").await.map_err(|e| {
        AppError::Auth(format!("Failed to start local OAuth callback listener: {e}"))
    })?;
    let port = listener
        .local_addr()
        .map_err(|e| AppError::Auth(format!("Failed reading callback port: {e}")))?
        .port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");
    let scope = format!("{BIGQUERY_SCOPE} openid email");

    let auth_url = format!(
        "{GOOGLE_AUTH_URL}?client_id={}&redirect_uri={}&response_type=code&scope={}&access_type=offline&prompt=consent&code_challenge={}&code_challenge_method=S256&state={}",
        encode(&cfg.client_id),
        encode(&redirect_uri),
        encode(&scope),
        encode(&challenge),
        encode(&expected_state),
    );

    open_browser(&auth_url)?;

    let (mut socket, _) = tokio::time::timeout(StdDuration::from_secs(180), listener.accept())
        .await
        .map_err(|_| AppError::Auth("Timed out waiting for Google OAuth sign-in in browser.".to_string()))?
        .map_err(|e| AppError::Auth(format!("OAuth callback accept error: {e}")))?;

    let mut buf = [0_u8; 8192];
    let n = socket
        .read(&mut buf)
        .await
        .map_err(|e| AppError::Auth(format!("Failed reading OAuth callback request: {e}")))?;
    let req_text = String::from_utf8_lossy(&buf[..n]);

    let params = parse_oauth_callback_request(&req_text).ok_or_else(|| {
        AppError::Auth("Received malformed OAuth2 callback response.".to_string())
    })?;

    if let Some(err) = params.error {
        let _ = write_html_response(
            &mut socket,
            "Sign-in cancelled",
            "Google OAuth sign-in was cancelled or denied. You can close this tab.",
        )
        .await;
        return Err(AppError::Auth(format!("Google OAuth denied: {err}")));
    }

    if params.state.as_deref() != Some(expected_state.as_str()) {
        let _ = write_html_response(
            &mut socket,
            "Invalid OAuth state",
            "Security state mismatch. Please retry signing in from BetterQuery.",
        )
        .await;
        return Err(AppError::Auth("OAuth2 state parameter mismatch.".to_string()));
    }

    let code = params.code.ok_or_else(|| {
        AppError::Auth("Google OAuth callback did not include an authorization code.".to_string())
    })?;

    let _ = write_html_response(
        &mut socket,
        "BetterQuery Connected",
        "Authentication succeeded! You can close this browser tab and return to BetterQuery.",
    )
    .await;

    let mut form: Vec<(&str, &str)> = vec![
        ("client_id", cfg.client_id.as_str()),
        ("code", code.as_str()),
        ("code_verifier", verifier.as_str()),
        ("grant_type", "authorization_code"),
        ("redirect_uri", redirect_uri.as_str()),
    ];
    if let Some(ref secret) = cfg.client_secret {
        form.push(("client_secret", secret.as_str()));
    }

    let resp = http.post(GOOGLE_TOKEN_URL).form(&form).send().await?;
    let status = resp.status();
    let body = resp.text().await?;
    if !status.is_success() {
        return Err(parse_oauth_error(status, &body));
    }

    let parsed: OAuthPkceTokenResponse = serde_json::from_str(&body)?;
    if let Some(ref rt) = parsed.refresh_token {
        keyring_store::store_refresh_token(&profile.id, rt)?;
    }

    let email = parsed
        .id_token
        .as_deref()
        .and_then(extract_email_from_id_token);
    let ttl = parsed.expires_in.unwrap_or(3600);
    let sig = profile_auth_signature(profile);

    Ok(OAuthLoginResult {
        email,
        cached_token: CachedToken {
            access_token: parsed.access_token,
            expires_at: Utc::now() + Duration::seconds(ttl),
            signature: sig,
        },
    })
}

pub async fn refresh_oauth_token(
    http: &reqwest::Client,
    profile: &ConnectionProfile,
    sig: &str,
) -> Result<CachedToken, AppError> {
    let refresh_token = keyring_store::load_refresh_token(&profile.id)?.ok_or_else(|| {
        AppError::Auth(
            "Not signed in with Browser OAuth2. Open Connection Settings and click Sign in with Google."
                .to_string(),
        )
    })?;

    let cfg = resolve_oauth_client_config_with_keyring(profile);
    let mut form: Vec<(&str, &str)> = vec![
        ("client_id", cfg.client_id.as_str()),
        ("refresh_token", refresh_token.as_str()),
        ("grant_type", "refresh_token"),
    ];
    if let Some(ref secret) = cfg.client_secret {
        form.push(("client_secret", secret.as_str()));
    }

    let resp = http.post(GOOGLE_TOKEN_URL).form(&form).send().await?;
    let status = resp.status();
    let body = resp.text().await?;
    if !status.is_success() {
        return Err(parse_oauth_error(status, &body));
    }

    let parsed: OAuthPkceTokenResponse = serde_json::from_str(&body)?;
    if let Some(ref rotated) = parsed.refresh_token {
        let _ = keyring_store::store_refresh_token(&profile.id, rotated);
    }
    let ttl = parsed.expires_in.unwrap_or(3600);
    Ok(CachedToken {
        access_token: parsed.access_token,
        expires_at: Utc::now() + Duration::seconds(ttl),
        signature: sig.to_string(),
    })
}

async fn write_html_response(
    socket: &mut tokio::net::TcpStream,
    title: &str,
    message: &str,
) -> Result<(), std::io::Error> {
    let html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title}</title>\
         <style>body{{font-family:'Segoe UI',sans-serif;background:#09090b;color:#e4e4e7;\
         display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}}\
         .card{{border:1px solid #27272a;border-radius:12px;padding:28px 32px;max-width:420px;background:#18181b;}}\
         h1{{font-size:18px;margin:0 0 8px 0;color:#38bdf8;}}p{{font-size:14px;color:#a1a1aa;margin:0;line-height:1.5;}}</style>\
         </head><body><div class=\"card\"><h1>{title}</h1><p>{message}</p></div></body></html>"
    );
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        html.len(),
        html
    );
    socket.write_all(response.as_bytes()).await?;
    socket.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_pkce_s256_pair() {
        let (verifier, challenge) = generate_pkce_pair();
        assert!(verifier.len() >= 43);
        let mut hasher = Sha256::new();
        hasher.update(verifier.as_bytes());
        let expected = URL_SAFE_NO_PAD.encode(hasher.finalize());
        assert_eq!(challenge, expected);
    }

    #[test]
    fn parses_http_callback_params() {
        let req = "GET /callback?code=4%2F0abc&state=xyz123 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
        let parsed = parse_oauth_callback_request(req).expect("parse callback");
        assert_eq!(
            parsed,
            CallbackParams {
                code: Some("4/0abc".into()),
                state: Some("xyz123".into()),
                error: None,
            }
        );
    }

    #[test]
    fn extracts_email_from_jwt_id_token() {
        let header = URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256"}"#);
        let payload = URL_SAFE_NO_PAD.encode(r#"{"email":"analyst@example.com","sub":"1"}"#);
        let token = format!("{header}.{payload}.sig");
        assert_eq!(
            extract_email_from_id_token(&token).as_deref(),
            Some("analyst@example.com")
        );
    }
}

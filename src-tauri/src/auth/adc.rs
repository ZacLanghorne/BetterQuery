use crate::auth::{parse_oauth_error, service_account, CachedToken, OAuthTokenResponse};
use crate::error::AppError;
use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration as StdDuration;
use tokio::io::AsyncReadExt;

const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GCLOUD_LOGIN_TIMEOUT_SECS: u64 = 300;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static GCLOUD_LOGIN_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn gcloud_login_lock() -> &'static tokio::sync::Mutex<()> {
    GCLOUD_LOGIN_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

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

pub(crate) fn select_gcloud_candidate_for_os(candidates: &[PathBuf], windows: bool) -> Option<PathBuf> {
    for candidate in candidates {
        if candidate.as_os_str().is_empty() {
            continue;
        }
        if !windows {
            return Some(candidate.clone());
        }
        let is_exec = candidate
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                ext.eq_ignore_ascii_case("cmd")
                    || ext.eq_ignore_ascii_case("bat")
                    || ext.eq_ignore_ascii_case("exe")
            });
        if is_exec {
            return Some(candidate.clone());
        }
    }
    None
}

pub fn summarize_gcloud_error(stdout: &str, stderr: &str, exit_code: Option<i32>) -> String {
    let stderr_lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let stdout_lines: Vec<&str> = stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();

    let lines = if !stderr_lines.is_empty() {
        stderr_lines
    } else {
        stdout_lines
    };

    let error_lines: Vec<&str> = lines
        .iter()
        .copied()
        .filter(|line| line.starts_with("ERROR:") || line.contains("ERROR:"))
        .collect();

    let joined = if !error_lines.is_empty() {
        error_lines.join(" | ")
    } else {
        let start = lines.len().saturating_sub(4);
        lines[start..].join(" | ")
    };

    let detail: String = joined.trim().chars().take(500).collect();

    if detail.is_empty() {
        return match exit_code {
            Some(code) => format!(
                "gcloud auth application-default login failed (exit code {code}) without error output."
            ),
            None => "gcloud auth application-default login failed without error output.".to_string(),
        };
    }

    match exit_code {
        Some(code) => format!("gcloud auth application-default login failed (exit code {code}): {detail}"),
        None => format!("gcloud auth application-default login failed: {detail}"),
    }
}

fn find_gcloud_via_which(query: &str) -> Vec<PathBuf> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("where.exe");
        c.arg(query);
        c.creation_flags(CREATE_NO_WINDOW);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = std::process::Command::new("which");
        c.arg(query);
        c
    };

    let Ok(out) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    else {
        return Vec::new();
    };

    if !out.status.success() {
        return Vec::new();
    }

    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(PathBuf::from)
        .collect()
}

fn default_gcloud_install_paths() -> Vec<PathBuf> {
    #[cfg(windows)]
    {
        let mut paths = Vec::new();
        if let Ok(local_appdata) = std::env::var("LOCALAPPDATA") {
            let trimmed = local_appdata.trim();
            if !trimmed.is_empty() {
                paths.push(
                    PathBuf::from(trimmed)
                        .join("Google")
                        .join("Cloud SDK")
                        .join("google-cloud-sdk")
                        .join("bin")
                        .join("gcloud.cmd"),
                );
            }
        }
        if let Ok(program_files_x86) = std::env::var("ProgramFiles(x86)") {
            let trimmed = program_files_x86.trim();
            if !trimmed.is_empty() {
                paths.push(
                    PathBuf::from(trimmed)
                        .join("Google")
                        .join("Cloud SDK")
                        .join("google-cloud-sdk")
                        .join("bin")
                        .join("gcloud.cmd"),
                );
            }
        }
        if let Ok(program_files) = std::env::var("ProgramFiles") {
            let trimmed = program_files.trim();
            if !trimmed.is_empty() {
                paths.push(
                    PathBuf::from(trimmed)
                        .join("Google")
                        .join("Cloud SDK")
                        .join("google-cloud-sdk")
                        .join("bin")
                        .join("gcloud.cmd"),
                );
            }
        }
        if let Ok(user_profile) = std::env::var("USERPROFILE") {
            let trimmed = user_profile.trim();
            if !trimmed.is_empty() {
                let base = PathBuf::from(trimmed);
                paths.push(base.join("scoop").join("shims").join("gcloud.cmd"));
                paths.push(
                    base.join("scoop")
                        .join("apps")
                        .join("gcloud")
                        .join("current")
                        .join("bin")
                        .join("gcloud.cmd"),
                );
            }
        }
        paths
    }
    #[cfg(not(windows))]
    {
        let mut paths = vec![
            PathBuf::from("/usr/local/bin/gcloud"),
            PathBuf::from("/opt/homebrew/bin/gcloud"),
        ];
        if let Ok(home) = std::env::var("HOME") {
            let trimmed = home.trim();
            if !trimmed.is_empty() {
                paths.push(
                    PathBuf::from(trimmed)
                        .join("google-cloud-sdk")
                        .join("bin")
                        .join("gcloud"),
                );
            }
        }
        paths
    }
}

pub fn resolve_gcloud_executable() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(found) = select_gcloud_candidate_for_os(&find_gcloud_via_which("gcloud.cmd"), true) {
            return Some(found);
        }
        if let Some(found) = select_gcloud_candidate_for_os(&find_gcloud_via_which("gcloud"), true) {
            return Some(found);
        }
        default_gcloud_install_paths()
            .into_iter()
            .find(|p| p.is_file())
    }
    #[cfg(not(windows))]
    {
        if let Some(found) = select_gcloud_candidate_for_os(&find_gcloud_via_which("gcloud"), false) {
            return Some(found);
        }
        default_gcloud_install_paths()
            .into_iter()
            .find(|p| p.is_file())
    }
}

async fn terminate_process_tree(pid: Option<u32>) {
    #[cfg(windows)]
    {
        if let Some(pid) = pid {
            let mut cmd = tokio::process::Command::new("taskkill");
            cmd.args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd.status().await;
        }
    }
    #[cfg(not(windows))]
    {
        let _ = pid;
    }
}

async fn drain_pipe_with_timeout(task: tokio::task::JoinHandle<Vec<u8>>) -> Vec<u8> {
    let abort_handle = task.abort_handle();
    match tokio::time::timeout(StdDuration::from_secs(2), task).await {
        Ok(Ok(bytes)) => bytes,
        _ => {
            abort_handle.abort();
            Vec::new()
        }
    }
}

pub async fn run_gcloud_adc_login() -> Result<AdcStatus, AppError> {
    let _guard = gcloud_login_lock().try_lock().map_err(|_| {
        AppError::Auth(
            "A gcloud ADC login is already in progress. Complete sign-in in your browser first."
                .to_string(),
        )
    })?;

    let gcloud_path = resolve_gcloud_executable().ok_or_else(|| {
        AppError::Auth(
            "Google Cloud CLI (`gcloud`) was not found on PATH or in standard install locations. Install Google Cloud CLI and restart BetterQuery, or run `gcloud auth application-default login` in a terminal."
                .to_string(),
        )
    })?;

    let mut cmd = tokio::process::Command::new(&gcloud_path);
    cmd.args(["auth", "application-default", "login", "--quiet"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd.spawn().map_err(|e| {
        AppError::Auth(format!(
            "Failed to start `{}`: {e}",
            gcloud_path.display()
        ))
    })?;

    let pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        buf
    });
    let stderr_task = tokio::spawn(async move {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf).await;
        }
        buf
    });

    let wait_result =
        tokio::time::timeout(StdDuration::from_secs(GCLOUD_LOGIN_TIMEOUT_SECS), child.wait())
            .await;

    let status = match wait_result {
        Err(_) => {
            terminate_process_tree(pid).await;
            let _ = child.kill().await;
            stdout_task.abort();
            stderr_task.abort();
            return Err(AppError::Auth(
                "Timed out waiting for `gcloud auth application-default login` to complete in your browser."
                    .to_string(),
            ));
        }
        Ok(Err(e)) => {
            stdout_task.abort();
            stderr_task.abort();
            return Err(AppError::Auth(format!(
                "Failed waiting for gcloud process: {e}"
            )));
        }
        Ok(Ok(status)) => status,
    };

    if status.success() {
        stdout_task.abort();
        stderr_task.abort();
        return Ok(detect_adc_status());
    }

    let (stdout_bytes, stderr_bytes) = tokio::join!(
        drain_pipe_with_timeout(stdout_task),
        drain_pipe_with_timeout(stderr_task)
    );
    let stdout_str = String::from_utf8_lossy(&stdout_bytes);
    let stderr_str = String::from_utf8_lossy(&stderr_bytes);

    Err(AppError::Auth(summarize_gcloud_error(
        &stdout_str,
        &stderr_str,
        status.code(),
    )))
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

    #[test]
    fn selects_windows_cmd_over_posix_gcloud_script() {
        let candidates = vec![
            PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud"),
            PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud.cmd"),
        ];
        assert_eq!(
            select_gcloud_candidate_for_os(&candidates, true),
            Some(PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud.cmd"))
        );
    }

    #[test]
    fn skips_ps1_and_extensionless_on_windows() {
        let candidates = vec![
            PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud"),
            PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud.ps1"),
        ];
        assert_eq!(select_gcloud_candidate_for_os(&candidates, true), None);

        let with_bat = vec![
            PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud.ps1"),
            PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud.BAT"),
        ];
        assert_eq!(
            select_gcloud_candidate_for_os(&with_bat, true),
            Some(PathBuf::from(r"C:\Users\dev\google-cloud-sdk\bin\gcloud.BAT"))
        );
    }

    #[test]
    fn selects_first_candidate_on_unix() {
        let candidates = vec![
            PathBuf::from(""),
            PathBuf::from("/usr/local/bin/gcloud"),
            PathBuf::from("/opt/homebrew/bin/gcloud"),
        ];
        assert_eq!(
            select_gcloud_candidate_for_os(&candidates, false),
            Some(PathBuf::from("/usr/local/bin/gcloud"))
        );
    }

    #[test]
    fn summarizes_gcloud_error_from_stderr_and_stdout() {
        let msg = summarize_gcloud_error(
            "Opening browser...",
            "Some warning\nERROR: (gcloud.auth.application-default.login) Access denied\n",
            Some(1),
        );
        assert_eq!(
            msg,
            "gcloud auth application-default login failed (exit code 1): ERROR: (gcloud.auth.application-default.login) Access denied"
        );

        let stdout_fallback = summarize_gcloud_error(
            "line 1\nline 2\nline 3\nline 4\nline 5",
            "   \n",
            None,
        );
        assert_eq!(
            stdout_fallback,
            "gcloud auth application-default login failed: line 2 | line 3 | line 4 | line 5"
        );

        let empty = summarize_gcloud_error("", "", Some(2));
        assert_eq!(
            empty,
            "gcloud auth application-default login failed (exit code 2) without error output."
        );
    }
}

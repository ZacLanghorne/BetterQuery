pub mod error_parser;
pub mod jobs;
pub mod limit_rewriter;
pub mod load;
pub mod metadata;
pub mod types;
pub mod value_decoder;

use crate::auth::AuthManager;
use crate::db::workspace_repo::ConnectionProfile;
use crate::error::AppError;
use reqwest::{Method, StatusCode};
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::sleep;

pub const BQ_API_BASE: &str = "https://bigquery.googleapis.com/bigquery/v2";
pub const BQ_UPLOAD_API_BASE: &str = "https://bigquery.googleapis.com/upload/bigquery/v2";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum RetryDecision {
    RefreshTokenAndRetry,
    BackoffAndRetry,
    ReturnResponse,
}

pub(crate) fn decide_http_retry(
    status: StatusCode,
    idempotent: bool,
    refreshed_on_401: bool,
    attempt: usize,
    max_attempts: usize,
) -> RetryDecision {
    if status == StatusCode::UNAUTHORIZED && !refreshed_on_401 {
        return RetryDecision::RefreshTokenAndRetry;
    }

    if idempotent
        && matches!(
            status,
            StatusCode::TOO_MANY_REQUESTS
                | StatusCode::INTERNAL_SERVER_ERROR
                | StatusCode::BAD_GATEWAY
                | StatusCode::SERVICE_UNAVAILABLE
                | StatusCode::GATEWAY_TIMEOUT
        )
        && attempt + 1 < max_attempts
    {
        return RetryDecision::BackoffAndRetry;
    }

    RetryDecision::ReturnResponse
}

pub struct BigQueryClient {
    http: reqwest::Client,
    auth: Arc<AuthManager>,
}

impl BigQueryClient {
    pub fn new(http: reqwest::Client, auth: Arc<AuthManager>) -> Self {
        Self { http, auth }
    }

    pub(crate) fn http_client(&self) -> &reqwest::Client {
        &self.http
    }

    pub(crate) fn auth(&self) -> &Arc<AuthManager> {
        &self.auth
    }

    pub async fn get_json(
        &self,
        profile: &ConnectionProfile,
        path: &str,
        query_params: &[(&str, &str)],
    ) -> Result<(StatusCode, String), AppError> {
        self.request_with_retry::<()>(profile, Method::GET, path, query_params, None, true)
            .await
    }

    pub async fn post_json<B: Serialize + Sync>(
        &self,
        profile: &ConnectionProfile,
        path: &str,
        query_params: &[(&str, &str)],
        body: Option<&B>,
        idempotent: bool,
    ) -> Result<(StatusCode, String), AppError> {
        self.request_with_retry(profile, Method::POST, path, query_params, body, idempotent)
            .await
    }

    async fn request_with_retry<B: Serialize + Sync>(
        &self,
        profile: &ConnectionProfile,
        method: Method,
        path: &str,
        query_params: &[(&str, &str)],
        body: Option<&B>,
        idempotent: bool,
    ) -> Result<(StatusCode, String), AppError> {
        let url = format!("{BQ_API_BASE}{path}");
        self.request_absolute_url(profile, method, &url, query_params, &[], body, idempotent)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn request_absolute_url<B: Serialize + Sync>(
        &self,
        profile: &ConnectionProfile,
        method: Method,
        url: &str,
        query_params: &[(&str, &str)],
        extra_headers: &[(&str, &str)],
        body: Option<&B>,
        idempotent: bool,
    ) -> Result<(StatusCode, String), AppError> {
        let mut refreshed_on_401 = false;
        let max_attempts = if idempotent { 4 } else { 1 };

        let mut attempt = 0_usize;
        loop {
            let token = self.auth.access_token(profile).await?;
            let req = build_http_request(
                &self.http,
                method.clone(),
                url,
                &token,
                query_params,
                extra_headers,
                body,
            );

            let resp = match req.send().await {
                Ok(r) => r,
                Err(err) if idempotent && attempt + 1 < max_attempts => {
                    let backoff_ms = 250 * (1_u64 << attempt);
                    sleep(Duration::from_millis(backoff_ms)).await;
                    attempt += 1;
                    let _ = err;
                    continue;
                }
                Err(err) => return Err(AppError::Network(err.to_string())),
            };

            let status = resp.status();
            let text = resp.text().await?;

            match decide_http_retry(status, idempotent, refreshed_on_401, attempt, max_attempts) {
                RetryDecision::RefreshTokenAndRetry => {
                    refreshed_on_401 = true;
                    self.auth.invalidate_token().await;
                    continue;
                }
                RetryDecision::BackoffAndRetry => {
                    let backoff_ms = 250 * (1_u64 << attempt);
                    sleep(Duration::from_millis(backoff_ms)).await;
                    attempt += 1;
                    continue;
                }
                RetryDecision::ReturnResponse => return Ok((status, text)),
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn build_http_request<B: Serialize + Sync>(
    http: &reqwest::Client,
    method: Method,
    url: &str,
    token: &str,
    query_params: &[(&str, &str)],
    extra_headers: &[(&str, &str)],
    body: Option<&B>,
) -> reqwest::RequestBuilder {
    let mut req = http
        .request(method.clone(), url)
        .bearer_auth(token)
        .query(query_params);

    for (k, v) in extra_headers {
        req = req.header(*k, *v);
    }

    if let Some(payload) = body {
        req = req.json(payload);
    } else if method == Method::POST {
        req = req
            .header(reqwest::header::CONTENT_LENGTH, "0")
            .body(Vec::new());
    }

    req
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_post_request_sets_explicit_content_length_zero() {
        let client = reqwest::Client::new();
        let post_req = build_http_request::<()>(
            &client,
            Method::POST,
            "https://dataplex.googleapis.com/v1/projects/p/locations/global:searchEntries",
            "tok",
            &[("query", "system=bigquery orders")],
            &[("x-goog-user-project", "p")],
            None,
        )
        .build()
        .expect("build empty POST");

        assert_eq!(
            post_req
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some("0")
        );
        assert_eq!(
            post_req
                .headers()
                .get("x-goog-user-project")
                .and_then(|v| v.to_str().ok()),
            Some("p")
        );

        let get_req = build_http_request::<()>(
            &client,
            Method::GET,
            "https://bigquery.googleapis.com/bigquery/v2/projects",
            "tok",
            &[],
            &[],
            None,
        )
        .build()
        .expect("build GET");
        assert!(get_req.headers().get(reqwest::header::CONTENT_LENGTH).is_none());
    }

    #[test]
    fn non_idempotent_401_refreshes_once_even_with_single_attempt_budget() {
        assert_eq!(
            decide_http_retry(StatusCode::UNAUTHORIZED, false, false, 0, 1),
            RetryDecision::RefreshTokenAndRetry
        );
        assert_eq!(
            decide_http_retry(StatusCode::UNAUTHORIZED, false, true, 0, 1),
            RetryDecision::ReturnResponse
        );
        assert_eq!(
            decide_http_retry(StatusCode::INTERNAL_SERVER_ERROR, false, false, 0, 1),
            RetryDecision::ReturnResponse
        );
    }

    #[test]
    fn idempotent_transient_errors_backoff_until_max_attempts() {
        assert_eq!(
            decide_http_retry(StatusCode::TOO_MANY_REQUESTS, true, false, 0, 4),
            RetryDecision::BackoffAndRetry
        );
        assert_eq!(
            decide_http_retry(StatusCode::SERVICE_UNAVAILABLE, true, false, 3, 4),
            RetryDecision::ReturnResponse
        );
        assert_eq!(
            decide_http_retry(StatusCode::BAD_REQUEST, true, false, 0, 4),
            RetryDecision::ReturnResponse
        );
    }
}

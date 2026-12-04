use crate::error::AppError;
use keyring::Entry;

const KEYRING_SERVICE: &str = "com.betterquery.app";

fn secret_entry(kind: &str, profile_id: &str) -> Result<Entry, AppError> {
    let account = format!("{kind}:{profile_id}");
    Entry::new(KEYRING_SERVICE, &account)
        .map_err(|e| AppError::Auth(format!("Failed to access Windows Credential Manager: {e}")))
}

fn store_secret(kind: &str, label: &str, profile_id: &str, value: &str) -> Result<(), AppError> {
    let entry = secret_entry(kind, profile_id)?;
    entry.set_password(value).map_err(|e| {
        AppError::Auth(format!(
            "Failed to store {label} in Windows Credential Manager: {e}"
        ))
    })
}

fn load_secret(kind: &str, label: &str, profile_id: &str) -> Result<Option<String>, AppError> {
    let entry = secret_entry(kind, profile_id)?;
    match entry.get_password() {
        Ok(val) => Ok(Some(val)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(AppError::Auth(format!(
            "Failed to read {label} from Windows Credential Manager: {e}"
        ))),
    }
}

fn delete_secret(kind: &str, label: &str, profile_id: &str) -> Result<(), AppError> {
    let entry = secret_entry(kind, profile_id)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Auth(format!(
            "Failed to remove {label} from Windows Credential Manager: {e}"
        ))),
    }
}

pub fn store_refresh_token(profile_id: &str, refresh_token: &str) -> Result<(), AppError> {
    store_secret("oauth_refresh", "OAuth refresh token", profile_id, refresh_token)
}

pub fn load_refresh_token(profile_id: &str) -> Result<Option<String>, AppError> {
    load_secret("oauth_refresh", "OAuth refresh token", profile_id)
}

pub fn delete_refresh_token(profile_id: &str) -> Result<(), AppError> {
    delete_secret("oauth_refresh", "OAuth refresh token", profile_id)
}

pub fn store_oauth_client_secret(profile_id: &str, client_secret: &str) -> Result<(), AppError> {
    store_secret(
        "oauth_client_secret",
        "OAuth client secret",
        profile_id,
        client_secret,
    )
}

pub fn load_oauth_client_secret(profile_id: &str) -> Result<Option<String>, AppError> {
    load_secret("oauth_client_secret", "OAuth client secret", profile_id)
}

pub fn delete_oauth_client_secret(profile_id: &str) -> Result<(), AppError> {
    delete_secret("oauth_client_secret", "OAuth client secret", profile_id)
}

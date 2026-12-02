use crate::error::AppError;
use keyring::Entry;

const KEYRING_SERVICE: &str = "com.betterquery.app";

fn entry_for_profile(profile_id: &str) -> Result<Entry, AppError> {
    let account = format!("oauth_refresh:{profile_id}");
    Entry::new(KEYRING_SERVICE, &account)
        .map_err(|e| AppError::Auth(format!("Failed to access Windows Credential Manager: {e}")))
}

pub fn store_refresh_token(profile_id: &str, refresh_token: &str) -> Result<(), AppError> {
    let entry = entry_for_profile(profile_id)?;
    entry.set_password(refresh_token).map_err(|e| {
        AppError::Auth(format!(
            "Failed to store OAuth refresh token in Windows Credential Manager: {e}"
        ))
    })
}

pub fn load_refresh_token(profile_id: &str) -> Result<Option<String>, AppError> {
    let entry = entry_for_profile(profile_id)?;
    match entry.get_password() {
        Ok(tok) => Ok(Some(tok)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(AppError::Auth(format!(
            "Failed to read OAuth refresh token from Windows Credential Manager: {e}"
        ))),
    }
}

pub fn delete_refresh_token(profile_id: &str) -> Result<(), AppError> {
    let entry = entry_for_profile(profile_id)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(AppError::Auth(format!(
            "Failed to remove OAuth refresh token from Windows Credential Manager: {e}"
        ))),
    }
}

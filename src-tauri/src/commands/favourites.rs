use crate::db::favourites_repo::{
    create_favourite_folder, create_query_favourite, delete_favourite, delete_favourite_folder,
    export_favourites_bundle, import_favourites_bundle, list_favourite_folders, list_favourites,
    move_favourite, move_favourite_folder, rename_favourite, rename_favourite_folder,
    toggle_favourite, update_query_favourite, CreateQueryFavouriteInput, FavouriteFolder,
    FavouriteItem, FavouritesExportBundle, FavouritesImportSummary, ToggleFavouriteInput,
    UpdateQueryFavouriteInput,
};
use crate::error::AppError;
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub async fn favourites_list(state: State<'_, AppState>) -> Result<Vec<FavouriteItem>, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || list_favourites(&db))
        .await
        .map_err(|e| AppError::Internal(format!("Favourites list failed: {e}")))?
}

#[tauri::command]
pub async fn favourites_toggle(
    state: State<'_, AppState>,
    input: ToggleFavouriteInput,
) -> Result<bool, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || toggle_favourite(&db, input))
        .await
        .map_err(|e| AppError::Internal(format!("Favourites toggle failed: {e}")))?
}

#[tauri::command]
pub async fn favourites_create_query(
    state: State<'_, AppState>,
    input: CreateQueryFavouriteInput,
) -> Result<FavouriteItem, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || create_query_favourite(&db, input))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite query create failed: {e}")))?
}

#[tauri::command]
pub async fn favourites_update_query(
    state: State<'_, AppState>,
    input: UpdateQueryFavouriteInput,
) -> Result<FavouriteItem, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || update_query_favourite(&db, input))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite query update failed: {e}")))?
}

#[tauri::command]
pub async fn favourites_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || delete_favourite(&db, &id))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite delete failed: {e}")))?
}

#[tauri::command]
pub async fn favourites_rename(
    state: State<'_, AppState>,
    id: String,
    label: Option<String>,
) -> Result<FavouriteItem, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || rename_favourite(&db, &id, label))
        .await
        .map_err(|e| AppError::Internal(format!("Favourites rename failed: {e}")))?
}

#[tauri::command]
pub async fn favourites_move(
    state: State<'_, AppState>,
    id: String,
    folder_id: Option<String>,
) -> Result<FavouriteItem, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || move_favourite(&db, &id, folder_id))
        .await
        .map_err(|e| AppError::Internal(format!("Favourites move failed: {e}")))?
}

#[tauri::command]
pub async fn favourite_folders_list(
    state: State<'_, AppState>,
) -> Result<Vec<FavouriteFolder>, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || list_favourite_folders(&db))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite folders list failed: {e}")))?
}

#[tauri::command]
pub async fn favourite_folders_create(
    state: State<'_, AppState>,
    name: String,
    parent_id: Option<String>,
) -> Result<FavouriteFolder, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || create_favourite_folder(&db, &name, parent_id))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite folder create failed: {e}")))?
}

#[tauri::command]
pub async fn favourite_folders_move(
    state: State<'_, AppState>,
    id: String,
    parent_id: Option<String>,
) -> Result<FavouriteFolder, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || move_favourite_folder(&db, &id, parent_id))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite folder move failed: {e}")))?
}

#[tauri::command]
pub async fn favourite_folders_rename(
    state: State<'_, AppState>,
    id: String,
    name: String,
) -> Result<FavouriteFolder, AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || rename_favourite_folder(&db, &id, &name))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite folder rename failed: {e}")))?
}

#[tauri::command]
pub async fn favourite_folders_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || delete_favourite_folder(&db, &id))
        .await
        .map_err(|e| AppError::Internal(format!("Favourite folder delete failed: {e}")))?
}

#[tauri::command]
pub async fn favourites_export_json(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<usize, AppError> {
    let db = state.db.clone();
    let bundle = tokio::task::spawn_blocking(move || export_favourites_bundle(&db))
        .await
        .map_err(|e| AppError::Internal(format!("Favourites export failed: {e}")))??;
    let count = bundle.favourites.len();
    let json = serde_json::to_string_pretty(&bundle)?;
    tokio::fs::write(&file_path, json.as_bytes())
        .await
        .map_err(|e| AppError::Internal(format!("Failed to write favourites export: {e}")))?;
    Ok(count)
}

#[tauri::command]
pub async fn favourites_import_json(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<FavouritesImportSummary, AppError> {
    let meta = tokio::fs::metadata(&file_path)
        .await
        .map_err(|e| AppError::Config(format!("Cannot access favourites file: {e}")))?;
    const MAX_BUNDLE_BYTES: u64 = 10 * 1024 * 1024;
    if meta.len() > MAX_BUNDLE_BYTES {
        return Err(AppError::Config(
            "Favourites JSON file exceeds the 10 MiB limit.".to_string(),
        ));
    }
    let raw = tokio::fs::read_to_string(&file_path)
        .await
        .map_err(|e| AppError::Config(format!("Failed to read favourites JSON file: {e}")))?;
    let bundle: FavouritesExportBundle = serde_json::from_str(&raw)?;
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || import_favourites_bundle(&db, bundle))
        .await
        .map_err(|e| AppError::Internal(format!("Favourites import failed: {e}")))?
}

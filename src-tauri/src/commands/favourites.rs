use crate::db::favourites_repo::{
    create_favourite_folder, create_query_favourite, delete_favourite, delete_favourite_folder,
    list_favourite_folders, list_favourites, move_favourite, move_favourite_folder,
    rename_favourite, rename_favourite_folder, toggle_favourite, update_query_favourite,
    CreateQueryFavouriteInput, FavouriteFolder, FavouriteItem, ToggleFavouriteInput,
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

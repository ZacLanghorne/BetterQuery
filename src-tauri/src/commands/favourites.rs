use crate::db::favourites_repo::{
    list_favourites, toggle_favourite, FavouriteItem, ToggleFavouriteInput,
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

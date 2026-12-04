use crate::db::workspace_repo::{
    delete_tab, get_or_create_active_profile, get_settings, list_query_history, list_tabs,
    save_settings, set_active_tab, upsert_tab, AppSettings, QueryHistoryEntry, WorkspaceTab,
};
use crate::error::AppError;
use crate::state::AppState;
use tauri::State;

#[tauri::command]
pub async fn settings_get(state: State<'_, AppState>) -> Result<AppSettings, AppError> {
    get_settings(&state.db)
}

#[tauri::command]
pub async fn settings_update(
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<AppSettings, AppError> {
    save_settings(&state.db, settings)
}

#[tauri::command]
pub async fn tabs_load(state: State<'_, AppState>) -> Result<Vec<WorkspaceTab>, AppError> {
    let profile = get_or_create_active_profile(&state.db)?;
    list_tabs(&state.db, Some(&profile.id))
}

#[tauri::command]
pub async fn tab_save(
    state: State<'_, AppState>,
    tab: WorkspaceTab,
) -> Result<WorkspaceTab, AppError> {
    upsert_tab(&state.db, tab)
}

#[tauri::command]
pub async fn tab_delete(state: State<'_, AppState>, tab_id: String) -> Result<(), AppError> {
    state.results.evict_tab(&tab_id).await;
    delete_tab(&state.db, &tab_id)
}

#[tauri::command]
pub async fn tabs_set_active(state: State<'_, AppState>, tab_id: String) -> Result<(), AppError> {
    set_active_tab(&state.db, &tab_id)
}

#[tauri::command]
pub async fn history_list(
    state: State<'_, AppState>,
    limit: Option<usize>,
    search: Option<String>,
) -> Result<Vec<QueryHistoryEntry>, AppError> {
    list_query_history(&state.db, limit.unwrap_or(100), search.as_deref())
}

#[tauri::command]
pub fn window_set_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), AppError> {
    crate::window_theme::apply_window_theme(&window, &theme);
    Ok(())
}

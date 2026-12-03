use crate::error::AppError;
use crate::fs_workspace::{
    self, FileReadResult, FileStatResult, FileWriteResult, FsEntry,
};
use std::path::PathBuf;

#[tauri::command]
pub async fn fs_list_directory(dir_path: String) -> Result<Vec<FsEntry>, AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::list_directory(&PathBuf::from(dir_path)))
        .await
        .map_err(|e| AppError::Internal(format!("Directory list failed: {e}")))?
}

#[tauri::command]
pub async fn fs_search_files(
    root_path: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<FsEntry>, AppError> {
    tokio::task::spawn_blocking(move || {
        fs_workspace::search_files(&PathBuf::from(root_path), &query, limit.unwrap_or(100))
    })
    .await
    .map_err(|e| AppError::Internal(format!("File search failed: {e}")))?
}

#[tauri::command]
pub async fn fs_read_file(path: String) -> Result<FileReadResult, AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::read_file(&PathBuf::from(path)))
        .await
        .map_err(|e| AppError::Internal(format!("File read failed: {e}")))?
}

#[tauri::command]
pub async fn fs_write_file(path: String, content: String) -> Result<FileWriteResult, AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::write_file(&PathBuf::from(path), &content))
        .await
        .map_err(|e| AppError::Internal(format!("File write failed: {e}")))?
}

#[tauri::command]
pub async fn fs_create_file(
    parent_dir: String,
    name: String,
    initial_content: Option<String>,
) -> Result<FsEntry, AppError> {
    tokio::task::spawn_blocking(move || {
        fs_workspace::create_file(
            &PathBuf::from(parent_dir),
            &name,
            initial_content.as_deref().unwrap_or(""),
        )
    })
    .await
    .map_err(|e| AppError::Internal(format!("File creation failed: {e}")))?
}

#[tauri::command]
pub async fn fs_create_folder(parent_dir: String, name: String) -> Result<FsEntry, AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::create_folder(&PathBuf::from(parent_dir), &name))
        .await
        .map_err(|e| AppError::Internal(format!("Folder creation failed: {e}")))?
}

#[tauri::command]
pub async fn fs_rename_entry(old_path: String, new_name: String) -> Result<FsEntry, AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::rename_entry(&PathBuf::from(old_path), &new_name))
        .await
        .map_err(|e| AppError::Internal(format!("Rename failed: {e}")))?
}

#[tauri::command]
pub async fn fs_move_entry(source_path: String, target_dir: String) -> Result<FsEntry, AppError> {
    tokio::task::spawn_blocking(move || {
        fs_workspace::move_entry(&PathBuf::from(source_path), &PathBuf::from(target_dir))
    })
    .await
    .map_err(|e| AppError::Internal(format!("Move failed: {e}")))?
}

#[tauri::command]
pub async fn fs_delete_entry(path: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::delete_entry(&PathBuf::from(path)))
        .await
        .map_err(|e| AppError::Internal(format!("Delete failed: {e}")))?
}

#[tauri::command]
pub async fn fs_stat_file(path: String) -> Result<FileStatResult, AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::stat_file(&PathBuf::from(path)))
        .await
        .map_err(|e| AppError::Internal(format!("Stat failed: {e}")))?
}

#[tauri::command]
pub async fn fs_reveal_in_explorer(path: String) -> Result<(), AppError> {
    tokio::task::spawn_blocking(move || fs_workspace::reveal_in_explorer(&PathBuf::from(path)))
        .await
        .map_err(|e| AppError::Internal(format!("Reveal failed: {e}")))?
}

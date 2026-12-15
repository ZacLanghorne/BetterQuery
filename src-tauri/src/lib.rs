pub mod auth;
pub mod bigquery;
pub mod commands;
pub mod copilot;
pub mod db;
pub mod eda;
pub mod error;
pub mod fs_workspace;
pub mod indexer;
pub mod os_file_drop;
pub mod results;
pub mod state;
pub mod window_theme;

use crate::auth::AuthManager;
use crate::bigquery::BigQueryClient;
use crate::copilot::CopilotManager;
use crate::db::Database;
use crate::eda::EdaJobTracker;
use crate::indexer::MetadataIndexer;
use crate::results::ResultStore;
use crate::state::{AppState, JobRegistry};
use std::sync::Arc;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let http = reqwest::Client::builder()
        .gzip(true)
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .expect("failed to build reqwest client");

    let auth = Arc::new(AuthManager::new(http.clone()));
    let bq = Arc::new(BigQueryClient::new(http, Arc::clone(&auth)));

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let data_dir = app.path().app_data_dir()?;
            let db_path = data_dir.join("state.db");
            let db = Database::open_file(&db_path)?;
            let copilot = Arc::new(CopilotManager::new(data_dir));
            let initial_theme = crate::db::workspace_repo::get_settings(&db)
                .map(|s| s.theme)
                .unwrap_or_else(|_| "dark".to_string());
            if let Some(main_win) = app.get_webview_window("main") {
                window_theme::apply_window_theme(&main_win, &initial_theme);
                os_file_drop::install_os_file_drop_bridge(&main_win);
            }

            app.manage(AppState {
                db,
                auth,
                bq,
                copilot,
                jobs: JobRegistry::default(),
                eda_jobs: EdaJobTracker::default(),
                results: ResultStore::default(),
                indexer: MetadataIndexer::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::auth::profile_get_active,
            commands::auth::profiles_list,
            commands::auth::profile_set_active,
            commands::auth::profile_delete,
            commands::auth::profile_save,
            commands::auth::auth_detect_adc,
            commands::auth::auth_gcloud_adc_login,
            commands::auth::auth_get_oauth_defaults,
            commands::auth::auth_test_connection,
            commands::auth::auth_oauth_sign_in,
            commands::auth::auth_oauth_sign_out,
            commands::workspace::settings_get,
            commands::workspace::settings_update,
            commands::workspace::tabs_load,
            commands::workspace::tab_save,
            commands::workspace::tab_delete,
            commands::workspace::tabs_set_active,
            commands::workspace::history_list,
            commands::workspace::history_stats,
            commands::workspace::history_clear,
            commands::workspace::window_set_theme,
            commands::workspace::window_confirm_close,
            commands::workspace::app_get_about_info,
            commands::workspace::app_check_update,
            commands::workspace::app_launch_winget_upgrade,
            commands::query::query_dry_run,
            commands::query::query_execute,
            commands::query::query_cancel,
            commands::query::session_abort,
            commands::results::results_fetch_window,
            commands::results::results_compute_stats,
            commands::results::results_export_csv,
            commands::results::results_export_json,
            commands::results::results_evict,
            commands::results::results_evict_tab,
            commands::upload::upload_inspect_file,
            commands::upload::upload_table_data,
            commands::upload::upload_cancel,
            commands::explorer::metadata_sync_all,
            commands::explorer::metadata_sync_project,
            commands::explorer::metadata_sync_dataset,
            commands::explorer::metadata_sync_cancel,
            commands::explorer::explorer_list_projects,
            commands::explorer::explorer_list_discovered_projects,
            commands::explorer::explorer_discover_projects,
            commands::explorer::explorer_add_projects,
            commands::explorer::explorer_remove_project,
            commands::explorer::explorer_list_datasets,
            commands::explorer::explorer_list_resources,
            commands::explorer::explorer_get_resource_schema,
            commands::explorer::explorer_inspect_object,
            commands::explorer::explorer_get_columns_batch,
            commands::explorer::explorer_search_resources,
            commands::explorer::explorer_search_all_projects,
            commands::explorer::explorer_preview_table,
            commands::favourites::favourites_list,
            commands::favourites::favourites_toggle,
            commands::favourites::favourites_create_query,
            commands::favourites::favourites_update_query,
            commands::favourites::favourites_delete,
            commands::favourites::favourites_rename,
            commands::favourites::favourites_move,
            commands::favourites::favourite_folders_list,
            commands::favourites::favourite_folders_create,
            commands::favourites::favourite_folders_rename,
            commands::favourites::favourite_folders_move,
            commands::favourites::favourite_folders_delete,
            commands::favourites::favourites_export_json,
            commands::favourites::favourites_import_json,
            commands::files::fs_list_directory,
            commands::files::fs_search_files,
            commands::files::fs_read_file,
            commands::files::fs_write_file,
            commands::files::fs_create_file,
            commands::files::fs_create_folder,
            commands::files::fs_rename_entry,
            commands::files::fs_move_entry,
            commands::files::fs_delete_entry,
            commands::files::fs_stat_file,
            commands::files::fs_reveal_in_explorer,
            commands::copilot::copilot_status,
            commands::copilot::copilot_install_engine,
            commands::copilot::copilot_sign_in_initiate,
            commands::copilot::copilot_sign_in_confirm,
            commands::copilot::copilot_sign_out,
            commands::copilot::copilot_stop,
            commands::copilot::copilot_list_models,
            commands::copilot::copilot_sync_document,
            commands::copilot::copilot_inline_complete,
            commands::copilot::copilot_inline_cancel,
            commands::copilot::copilot_notify_accepted,
            commands::copilot::copilot_build_schema_context,
            commands::copilot::copilot_chat_send,
            commands::copilot::copilot_chat_cancel,
            commands::copilot::copilot_chat_destroy,
            commands::copilot::copilot_quota,
            commands::eda::eda_preflight,
            commands::eda::eda_estimate_cost,
            commands::eda::eda_profile_columns,
            commands::eda::eda_profile_column_drilldown,
            commands::eda::eda_build_sql,
            commands::eda::eda_cancel,
            commands::eda::eda_estimate_group_by_cost,
            commands::eda::eda_run_group_by,
            commands::eda::eda_preview_rows,
        ])
        .build(tauri::generate_context!())
        .expect("error while building BetterQuery")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    tauri::async_runtime::block_on(state.copilot.stop());
                }
            }
        });
}

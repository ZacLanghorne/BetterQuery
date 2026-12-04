use crate::copilot::{
    ChatSendParams, CopilotChatSendResult, CopilotInlineItem, CopilotModelInfo,
    CopilotQuotaPayload, CopilotSelectedCompletionInfo, CopilotSignInInitiateResult,
    CopilotStatusPayload, InlineCompleteParams, SyncDocParams,
};
use crate::db::workspace_repo::get_settings;
use crate::error::AppError;
use crate::state::AppState;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;
use tauri::{AppHandle, State};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotSyncDocumentInput {
    pub uri: String,
    pub language_id: String,
    pub version: i64,
    pub text: String,
    pub schema_tables: Vec<(String, String, String)>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotInlineCompleteInput {
    pub tab_id: String,
    #[serde(default)]
    pub request_seq: u64,
    pub uri: String,
    pub language_id: Option<String>,
    pub version: i64,
    pub text: Option<String>,
    #[serde(default)]
    pub schema_tables: Vec<(String, String, String)>,
    pub line: u32,
    pub character: u32,
    pub trigger_kind: u32,
    pub tab_size: u32,
    pub insert_spaces: bool,
    pub selected_completion_info: Option<CopilotSelectedCompletionInfo>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotNotifyAcceptedInput {
    pub command_id: Option<String>,
    pub command_arguments: Option<Value>,
    pub uri: Option<String>,
    pub accepted_length: Option<u32>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotBuildSchemaContextInput {
    pub tables: Vec<(String, String, String)>,
    pub include_view_definitions: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotChatSendInput {
    pub tab_id: String,
    pub conversation_id: Option<String>,
    pub prompt: String,
    pub model_id: Option<String>,
}

fn load_copilot_runtime_prefs(state: &AppState) -> (Option<String>, Option<String>, bool, bool) {
    match get_settings(&state.db) {
        Ok(s) => (
            s.copilot_enterprise_uri,
            s.copilot_server_path,
            s.copilot_share_schema_context,
            s.copilot_include_view_definitions,
        ),
        Err(_) => (None, None, true, true),
    }
}

#[tauri::command]
pub async fn copilot_status(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CopilotStatusPayload, AppError> {
    let (ent, path, _, _) = load_copilot_runtime_prefs(&state);
    let enabled = get_settings(&state.db)
        .map(|s| s.copilot_enabled)
        .unwrap_or(false);
    let current = state.copilot.status(ent.clone(), path.clone()).await;
    if enabled && current.engine_installed && !current.running {
        let _ = state.copilot.ensure_started(&app, ent.clone(), path.clone()).await;
        return Ok(state.copilot.status(ent, path).await);
    }
    Ok(current)
}

#[tauri::command]
pub async fn copilot_install_engine(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CopilotStatusPayload, AppError> {
    state.copilot.install_engine(&app).await
}

#[tauri::command]
pub async fn copilot_sign_in_initiate(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CopilotSignInInitiateResult, AppError> {
    let (ent, path, _, _) = load_copilot_runtime_prefs(&state);
    state.copilot.sign_in_initiate(&app, ent, path).await
}

#[tauri::command]
pub async fn copilot_sign_in_confirm(
    app: AppHandle,
    state: State<'_, AppState>,
    user_code: String,
) -> Result<CopilotStatusPayload, AppError> {
    let (ent, path, _, _) = load_copilot_runtime_prefs(&state);
    state
        .copilot
        .sign_in_confirm(&app, &user_code, ent, path)
        .await
}

#[tauri::command]
pub async fn copilot_sign_out(
    state: State<'_, AppState>,
) -> Result<CopilotStatusPayload, AppError> {
    let (ent, path, _, _) = load_copilot_runtime_prefs(&state);
    state.copilot.sign_out(ent, path).await
}

#[tauri::command]
pub async fn copilot_stop(state: State<'_, AppState>) -> Result<(), AppError> {
    state.copilot.stop().await;
    Ok(())
}

#[tauri::command]
pub async fn copilot_list_models(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<CopilotModelInfo>, AppError> {
    let (ent, path, _, _) = load_copilot_runtime_prefs(&state);
    state.copilot.list_models(&app, ent, path).await
}

#[tauri::command]
pub async fn copilot_sync_document(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CopilotSyncDocumentInput,
) -> Result<(), AppError> {
    let (ent, path, share_schema, include_views) = load_copilot_runtime_prefs(&state);
    state
        .copilot
        .sync_document_and_schema(
            &app,
            &state.db,
            &state.bq,
            SyncDocParams {
                uri: input.uri,
                language_id: input.language_id,
                version: input.version,
                text: input.text,
                schema_tables: input.schema_tables,
                share_schema_context: share_schema,
                include_view_definitions: include_views,
                enterprise_uri: ent,
                custom_path: path,
            },
        )
        .await
}

#[tauri::command]
pub async fn copilot_inline_complete(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CopilotInlineCompleteInput,
) -> Result<Vec<CopilotInlineItem>, AppError> {
    let (ent, path, share_schema, include_views) = load_copilot_runtime_prefs(&state);
    state
        .copilot
        .inline_complete(
            &app,
            &state.db,
            &state.bq,
            InlineCompleteParams {
                tab_id: input.tab_id,
                request_seq: input.request_seq,
                uri: input.uri,
                language_id: input.language_id.unwrap_or_else(|| "sql".to_string()),
                version: input.version,
                text: input.text,
                schema_tables: input.schema_tables,
                share_schema_context: share_schema,
                include_view_definitions: include_views,
                line: input.line,
                character: input.character,
                trigger_kind: input.trigger_kind,
                tab_size: input.tab_size,
                insert_spaces: input.insert_spaces,
                selected_completion_info: input.selected_completion_info,
                enterprise_uri: ent,
                custom_path: path,
            },
        )
        .await
}

#[tauri::command]
pub async fn copilot_inline_cancel(
    state: State<'_, AppState>,
    tab_id: String,
    request_seq: u64,
) -> Result<(), AppError> {
    state.copilot.inline_cancel(&tab_id, request_seq).await;
    Ok(())
}

#[tauri::command]
pub async fn copilot_notify_accepted(
    state: State<'_, AppState>,
    input: CopilotNotifyAcceptedInput,
) -> Result<(), AppError> {
    state
        .copilot
        .notify_accepted(
            input.command_id,
            input.command_arguments,
            input.uri,
            input.accepted_length,
        )
        .await
}

#[tauri::command]
pub async fn copilot_build_schema_context(
    state: State<'_, AppState>,
    input: CopilotBuildSchemaContextInput,
) -> Result<String, AppError> {
    let (_, _, _, default_include_views) = load_copilot_runtime_prefs(&state);
    let include_views = input
        .include_view_definitions
        .unwrap_or(default_include_views);
    state
        .copilot
        .build_schema_context(&state.db, &state.bq, &input.tables, include_views)
        .await
}

#[tauri::command]
pub async fn copilot_chat_send(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CopilotChatSendInput,
) -> Result<CopilotChatSendResult, AppError> {
    let (ent, path, _, _) = load_copilot_runtime_prefs(&state);
    let copilot = Arc::clone(&state.copilot);
    copilot
        .chat_send(
            &app,
            ChatSendParams {
                tab_id: input.tab_id,
                conversation_id: input.conversation_id,
                prompt: input.prompt,
                model_id: input.model_id,
                enterprise_uri: ent,
                custom_path: path,
            },
        )
        .await
}

#[tauri::command]
pub async fn copilot_chat_cancel(
    state: State<'_, AppState>,
    tab_id: String,
) -> Result<(), AppError> {
    state.copilot.chat_cancel(&tab_id).await;
    Ok(())
}

#[tauri::command]
pub async fn copilot_chat_destroy(
    state: State<'_, AppState>,
    conversation_id: String,
) -> Result<(), AppError> {
    state.copilot.chat_destroy(&conversation_id).await;
    Ok(())
}

#[tauri::command]
pub async fn copilot_quota(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<CopilotQuotaPayload>, AppError> {
    let (ent, path, _, _) = load_copilot_runtime_prefs(&state);
    state.copilot.check_quota(&app, ent, path).await
}

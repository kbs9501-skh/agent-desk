use agent_desk_core::model::ConversationMessage;
use agent_desk_core::sessions::{SessionStore, SessionSummary, StoredStep};
use agent_desk_core::settings::{
    normalize_settings, write_settings_file, StoredSettings,
};
use agent_desk_core::tools::perform_tool;
use serde::{Deserialize, Serialize};
use tauri::State;
use zeroize::Zeroize;

use crate::secrets;
use crate::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSettingsRequest {
    pub settings: StoredSettings,
    pub api_key: Option<String>,
    pub clear_api_key: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedSession {
    pub messages: Vec<PersistedMessage>,
    pub steps: Vec<StoredStep>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub tool_calls: Vec<agent_desk_core::model::ToolCall>,
    pub tool_call_id: Option<String>,
    pub name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppendMessageRequest {
    pub session_id: String,
    pub id: String,
    pub message: ConversationMessage,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertStepRequest {
    pub session_id: String,
    pub step: StoredStep,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteToolRequest {
    pub name: String,
    pub arguments: String,
    pub user_confirmed: bool,
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<StoredSettings, String> {
    let guard = state.inner.lock().map_err(|_| "설정을 읽지 못했습니다.".to_string())?;
    Ok(guard.settings.clone())
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, mut request: SaveSettingsRequest) -> Result<StoredSettings, String> {
    let settings = normalize_settings(request.settings)?;
    {
        let guard = state.inner.lock().map_err(|_| "설정을 저장하지 못했습니다.".to_string())?;
        write_settings_file(&guard.settings_path, &settings)?;
        if let Some(parent) = std::path::Path::new(&settings.workspace_dir).parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::create_dir_all(&settings.workspace_dir);
    }
    if let Some(secret) = request.api_key.as_mut() {
        let trimmed = secret.trim().to_string();
        secret.zeroize();
        if !trimmed.is_empty() {
            let stored = secrets::store_api_key(&trimmed);
            let mut trimmed = trimmed;
            trimmed.zeroize();
            stored?;
        } else if request.clear_api_key {
            secrets::clear_api_key()?;
        }
    } else if request.clear_api_key {
        secrets::clear_api_key()?;
    }
    let mut guard = state.inner.lock().map_err(|_| "설정을 저장하지 못했습니다.".to_string())?;
    guard.settings = settings.clone();
    Ok(settings)
}

#[tauri::command]
pub fn has_api_key() -> Result<bool, String> {
    secrets::has_api_key()
}

#[tauri::command]
pub fn clear_api_key() -> Result<(), String> {
    secrets::clear_api_key()
}

#[tauri::command]
pub fn list_sessions(state: State<'_, AppState>) -> Result<Vec<SessionSummary>, String> {
    let guard = state.inner.lock().map_err(|_| "세션을 읽지 못했습니다.".to_string())?;
    SessionStore::open(&guard.database_path)?.list()
}

#[tauri::command]
pub fn create_session(state: State<'_, AppState>) -> Result<SessionSummary, String> {
    let guard = state.inner.lock().map_err(|_| "세션을 만들지 못했습니다.".to_string())?;
    SessionStore::open(&guard.database_path)?.create("새 작업")
}

#[tauri::command]
pub fn delete_session(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let guard = state.inner.lock().map_err(|_| "세션을 삭제하지 못했습니다.".to_string())?;
    SessionStore::open(&guard.database_path)?.delete(&id)
}

#[tauri::command]
pub fn set_session_title(state: State<'_, AppState>, id: String, title: String) -> Result<(), String> {
    let guard = state.inner.lock().map_err(|_| "세션 제목을 바꾸지 못했습니다.".to_string())?;
    let title = title.trim();
    if title.is_empty() {
        return Ok(());
    }
    SessionStore::open(&guard.database_path)?.set_title(&id, title)
}

#[tauri::command]
pub fn load_session(state: State<'_, AppState>, id: String) -> Result<LoadedSession, String> {
    let guard = state.inner.lock().map_err(|_| "세션을 열지 못했습니다.".to_string())?;
    let store = SessionStore::open(&guard.database_path)?;
    let messages = store
        .messages(&id)?
        .into_iter()
        .map(|(message_id, message)| PersistedMessage {
            id: message_id,
            role: message.role,
            content: message.content,
            tool_calls: message.tool_calls,
            tool_call_id: message.tool_call_id,
            name: message.name,
        })
        .collect();
    Ok(LoadedSession {
        messages,
        steps: store.steps(&id)?,
    })
}

#[tauri::command]
pub fn append_message(state: State<'_, AppState>, request: AppendMessageRequest) -> Result<(), String> {
    let guard = state.inner.lock().map_err(|_| "메시지를 저장하지 못했습니다.".to_string())?;
    SessionStore::open(&guard.database_path)?.append_message(&request.session_id, &request.id, &request.message)
}

#[tauri::command]
pub fn upsert_step(state: State<'_, AppState>, request: UpsertStepRequest) -> Result<(), String> {
    let guard = state.inner.lock().map_err(|_| "진행 상태를 저장하지 못했습니다.".to_string())?;
    SessionStore::open(&guard.database_path)?.upsert_step(&request.session_id, &request.step)
}

#[tauri::command]
pub fn execute_tool(state: State<'_, AppState>, request: ExecuteToolRequest) -> Result<ToolResponse, String> {
    let workspace = {
        let guard = state.inner.lock().map_err(|_| "작업 폴더를 읽지 못했습니다.".to_string())?;
        guard.settings.workspace_dir.clone()
    };
    let outcome = perform_tool(&workspace, &request.name, &request.arguments, request.user_confirmed);
    Ok(ToolResponse {
        content: outcome.content,
        is_error: outcome.is_error,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolResponse {
    pub content: String,
    pub is_error: bool,
}

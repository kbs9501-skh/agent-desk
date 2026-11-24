use std::time::Duration;

use agent_desk_core::model::{completion_body, ConversationMessage};
use agent_desk_core::settings::{completions_url, redact_for_display, StoredSettings};
use agent_desk_core::sse::{parse_unary_completion, AssistantTurn, SseParser};
use futures_util::StreamExt;
use serde::Deserialize;
use tauri::ipc::Channel;
use tauri::State;
use zeroize::Zeroize;

use crate::secrets;
use crate::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub messages: Vec<ConversationMessage>,
    pub tools: serde_json::Value,
}

#[tauri::command]
pub async fn chat_complete(
    state: State<'_, AppState>,
    request: ChatRequest,
    on_delta: Channel<String>,
) -> Result<AssistantTurn, String> {
    let settings = {
        let guard = state.inner.lock().map_err(|_| "설정을 읽지 못했습니다.".to_string())?;
        guard.settings.clone()
    };
    let mut api_key = secrets::load_api_key()?
        .ok_or_else(|| "API 키가 없습니다. 설정에서 Windows 자격 증명 관리자에 저장하세요.".to_string())?;
    let result = stream_chat(&settings, &api_key, &request.messages, &request.tools, |delta| {
        let _ = on_delta.send(delta.to_string());
    })
    .await;
    api_key.zeroize();
    result
}

async fn stream_chat(
    settings: &StoredSettings,
    api_key: &str,
    messages: &[ConversationMessage],
    tools: &serde_json::Value,
    on_delta: impl Fn(&str),
) -> Result<AssistantTurn, String> {
    let url = completions_url(&settings.base_url)?;
    let body = completion_body(settings, messages, tools);
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::limited(3))
        .build()
        .map_err(|error| format!("HTTP 클라이언트를 만들지 못했습니다: {error}"))?;
    let response = client
        .post(url)
        .bearer_auth(api_key)
        .header("accept", "text/event-stream")
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("모델 요청 실패: {}", redact_for_display(&error.to_string())))?;
    if !response.status().is_success() {
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        return Err(format!("모델 응답 {status}: {}", redact_for_display(&text)));
    }

    let mut parser = SseParser::new();
    let mut raw = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(item) = stream.next().await {
        let bytes = item.map_err(|error| format!("모델 스트림 오류: {}", redact_for_display(&error.to_string())))?;
        if !parser.saw_data() {
            raw.extend_from_slice(&bytes);
        }
        for delta in parser.push_bytes(&bytes)? {
            on_delta(&delta);
        }
    }
    if parser.saw_data() {
        return parser.finish();
    }
    let text = String::from_utf8_lossy(&raw);
    parse_unary_completion(text.trim())
}

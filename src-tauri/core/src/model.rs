use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::settings::StoredSettings;

pub const SYSTEM_PROMPT: &str = "\
당신은 Agent Desk다. 회사 Windows PC에서 사용자의 작업을 처리하는 데스크톱 에이전트다.\n\
도구로 작업 폴더의 파일을 읽고, 파일 쓰기와 PowerShell은 사용자가 승인한 뒤에만 실행된다.\n\
도구 결과가 \"denied by user\"이면 같은 호출을 반복하지 말고 다른 방법을 묻거나 멈춰라.\n\
실행하지 않은 도구를 실행했다고 말하지 마라. 경로는 작업 폴더 기준 상대 경로를 우선한다.";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

pub fn completion_body(settings: &StoredSettings, messages: &[ConversationMessage], tools: &Value) -> Value {
    let mut outbound = Vec::with_capacity(messages.len() + 1);
    outbound.push(json!({
        "role": "system",
        "content": SYSTEM_PROMPT
    }));
    for message in messages {
        outbound.push(to_openai(message));
    }
    json!({
        "model": settings.selected_model,
        "messages": outbound,
        "tools": tools,
        "stream": true
    })
}

fn to_openai(message: &ConversationMessage) -> Value {
    if message.role == "assistant" && !message.tool_calls.is_empty() {
        json!({
            "role": "assistant",
            "content": if message.content.is_empty() { Value::Null } else { Value::String(message.content.clone()) },
            "tool_calls": message.tool_calls.iter().map(|call| json!({
                "id": call.id,
                "type": "function",
                "function": {
                    "name": call.name,
                    "arguments": call.arguments
                }
            })).collect::<Vec<_>>()
        })
    } else if message.role == "tool" {
        json!({
            "role": "tool",
            "tool_call_id": message.tool_call_id,
            "content": message.content
        })
    } else {
        json!({
            "role": message.role,
            "content": message.content
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{default_settings, DEFAULT_UPDATE_ENDPOINT};

    #[test]
    fn completion_body_has_no_credential_and_requests_a_stream() {
        let mut settings = default_settings(r"C:\work");
        settings.base_url = "https://proxy.example/v1".to_string();
        settings.update_endpoint = DEFAULT_UPDATE_ENDPOINT.to_string();
        let messages = vec![ConversationMessage {
            role: "user".to_string(),
            content: "작업 폴더의 파일 목록을 보여 줘".to_string(),
            tool_calls: Vec::new(),
            tool_call_id: None,
            name: None,
        }];
        let body = completion_body(&settings, &messages, &json!([]));
        let text = serde_json::to_string(&body).unwrap();
        assert!(text.contains("\"stream\":true"));
        assert!(text.contains("Agent Desk"));
        assert!(!text.contains("apiKey"));
        assert!(!text.contains("sk-"));
        assert!(!text.contains("authorization"));
    }
}

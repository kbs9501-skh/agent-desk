use serde::Serialize;
use serde_json::Value;

use crate::model::ToolCall;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantTurn {
    pub content: String,
    pub tool_calls: Vec<ToolCall>,
}

#[derive(Default)]
struct Draft {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Default)]
struct Assembler {
    content: String,
    drafts: Vec<Draft>,
}

impl Assembler {
    fn push_content(&mut self, piece: &str) -> Option<String> {
        if piece.is_empty() {
            return None;
        }
        self.content.push_str(piece);
        Some(piece.to_string())
    }

    fn push_tool_delta(&mut self, value: &Value) {
        let index = value.get("index").and_then(Value::as_u64).unwrap_or(0) as usize;
        while self.drafts.len() <= index {
            self.drafts.push(Draft::default());
        }
        let draft = &mut self.drafts[index];
        if let Some(id) = value.get("id").and_then(Value::as_str) {
            draft.id.push_str(id);
        }
        if let Some(function) = value.get("function") {
            if let Some(name) = function.get("name").and_then(Value::as_str) {
                draft.name.push_str(name);
            }
            if let Some(arguments) = function.get("arguments").and_then(Value::as_str) {
                draft.arguments.push_str(arguments);
            }
        }
    }

    fn finish(self) -> AssistantTurn {
        AssistantTurn {
            content: self.content,
            tool_calls: self
                .drafts
                .into_iter()
                .map(|draft| ToolCall {
                    id: draft.id,
                    name: draft.name,
                    arguments: draft.arguments,
                })
                .filter(|call| !call.name.is_empty() || !call.arguments.is_empty() || !call.id.is_empty())
                .collect(),
        }
    }
}

pub struct SseParser {
    pending: Vec<u8>,
    assembler: Assembler,
    done: bool,
    saw_data: bool,
}

impl SseParser {
    pub fn new() -> Self {
        Self {
            pending: Vec::new(),
            assembler: Assembler::default(),
            done: false,
            saw_data: false,
        }
    }

    pub fn saw_data(&self) -> bool {
        self.saw_data
    }

    pub fn push_bytes(&mut self, chunk: &[u8]) -> Result<Vec<String>, String> {
        if self.done {
            return Ok(Vec::new());
        }
        self.pending.extend_from_slice(chunk);
        let mut deltas = Vec::new();
        loop {
            let Some(pos) = self.pending.iter().position(|byte| *byte == b'\n') else {
                break;
            };
            let mut line = self.pending.drain(..=pos).collect::<Vec<_>>();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let text = String::from_utf8(line).map_err(|_| "모델 스트림이 UTF-8이 아닙니다.".to_string())?;
            if let Some(delta) = self.consume_line(&text)? {
                deltas.push(delta);
            }
        }
        Ok(deltas)
    }

    pub fn finish(mut self) -> Result<AssistantTurn, String> {
        if !self.pending.is_empty() && !self.done {
            let line = String::from_utf8(std::mem::take(&mut self.pending))
                .map_err(|_| "모델 스트림이 UTF-8이 아닙니다.".to_string())?;
            let line = line.trim_end_matches('\r').to_string();
            if !line.is_empty() {
                let _ = self.consume_line(&line)?;
            }
        }
        Ok(self.assembler.finish())
    }

    fn consume_line(&mut self, line: &str) -> Result<Option<String>, String> {
        if line.is_empty() || line.starts_with(':') {
            return Ok(None);
        }
        let Some(payload) = line.strip_prefix("data:") else {
            return Ok(None);
        };
        let payload = payload.trim();
        self.saw_data = true;
        if payload == "[DONE]" {
            self.done = true;
            return Ok(None);
        }
        let value: Value = serde_json::from_str(payload).map_err(|error| format!("스트림 JSON 오류: {error}"))?;
        let Some(choice) = value.pointer("/choices/0") else {
            return Ok(None);
        };
        let mut delta_text = None;
        if let Some(content) = choice.pointer("/delta/content").and_then(Value::as_str) {
            delta_text = self.assembler.push_content(content);
        }
        if let Some(calls) = choice.pointer("/delta/tool_calls").and_then(Value::as_array) {
            for call in calls {
                self.assembler.push_tool_delta(call);
            }
        }
        Ok(delta_text)
    }
}

impl Default for SseParser {
    fn default() -> Self {
        Self::new()
    }
}

pub fn parse_unary_completion(json_text: &str) -> Result<AssistantTurn, String> {
    let value: Value = serde_json::from_str(json_text).map_err(|error| format!("응답 JSON 오류: {error}"))?;
    let message = value
        .pointer("/choices/0/message")
        .ok_or_else(|| "모델 응답에 message가 없습니다.".to_string())?;
    let content = message.get("content").and_then(Value::as_str).unwrap_or("").to_string();
    let mut tool_calls = Vec::new();
    if let Some(calls) = message.get("tool_calls").and_then(Value::as_array) {
        for call in calls {
            tool_calls.push(ToolCall {
                id: call.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
                name: call
                    .pointer("/function/name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                arguments: call
                    .pointer("/function/arguments")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            });
        }
    }
    Ok(AssistantTurn { content, tool_calls })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_stream() -> String {
        [
            "data: {\"choices\":[{\"delta\":{\"content\":\"안\"}}]}",
            "",
            "data: {\"choices\":[{\"delta\":{\"content\":\"녕\"}}]}",
            "",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"read_file\",\"arguments\":\"\"}}]}}]}",
            "",
            "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"{\\\"path\\\":\\\"a.txt\\\"}\"}}]}}]}",
            "",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"tool_calls\"}]}",
            "",
            "data: [DONE]",
            "",
        ]
        .join("\n")
    }

    #[test]
    fn assembles_split_sse_chunks_and_tool_arguments() {
        let raw = sample_stream();
        let bytes = raw.as_bytes();
        let split = 11;
        let mut parser = SseParser::new();
        let mut text = String::new();
        for delta in parser.push_bytes(&bytes[..split]).unwrap() {
            text.push_str(&delta);
        }
        for delta in parser.push_bytes(&bytes[split..]).unwrap() {
            text.push_str(&delta);
        }
        let turn = parser.finish().unwrap();
        assert_eq!(text, "안녕");
        assert_eq!(turn.content, "안녕");
        assert_eq!(turn.tool_calls.len(), 1);
        assert_eq!(turn.tool_calls[0].name, "read_file");
        assert_eq!(turn.tool_calls[0].id, "call_1");
        assert_eq!(turn.tool_calls[0].arguments, "{\"path\":\"a.txt\"}");
    }

    #[test]
    fn utf8_multibyte_character_can_split_across_chunks() {
        let mut parser = SseParser::new();
        let prefix = "data: {\"choices\":[{\"delta\":{\"content\":\"";
        let hangul = "안".as_bytes();
        let suffix = "\"}}]}\n\ndata: [DONE]\n";
        assert!(parser.push_bytes(prefix.as_bytes()).unwrap().is_empty());
        assert!(parser.push_bytes(&hangul[..1]).unwrap().is_empty());
        let deltas = parser.push_bytes(&hangul[1..]).unwrap();
        let more = parser.push_bytes(suffix.as_bytes()).unwrap();
        let turn = parser.finish().unwrap();
        let mut text = deltas.concat();
        text.push_str(&more.concat());
        assert_eq!(text, "안");
        assert_eq!(turn.content, "안");
    }

    #[test]
    fn unary_completion_reads_tool_calls() {
        let raw = r#"{
          "choices":[{"message":{
            "role":"assistant",
            "content":null,
            "tool_calls":[{"id":"call_9","type":"function","function":{"name":"list_dir","arguments":"{\"path\":\".\"}"}}]
          }}]
        }"#;
        let turn = parse_unary_completion(raw).unwrap();
        assert_eq!(turn.tool_calls[0].name, "list_dir");
        assert_eq!(turn.tool_calls[0].arguments, "{\"path\":\".\"}");
    }
}

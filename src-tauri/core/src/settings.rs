use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub const DEFAULT_UPDATE_ENDPOINT: &str =
    "https://updates.example.invalid/agent-desk/{{target}}/{{arch}}/{{current_version}}";

const FORBIDDEN_KEYS: &[&str] = &["apiKey", "api_key", "apikey", "password", "secret"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredSettings {
    pub base_url: String,
    pub models: Vec<String>,
    pub selected_model: String,
    pub workspace_dir: String,
    pub update_endpoint: String,
    pub max_steps: u32,
}

pub fn default_settings(workspace_dir: &str) -> StoredSettings {
    StoredSettings {
        base_url: "https://proxy.example.internal/v1".to_string(),
        models: vec!["company-model".to_string()],
        selected_model: "company-model".to_string(),
        workspace_dir: workspace_dir.to_string(),
        update_endpoint: DEFAULT_UPDATE_ENDPOINT.to_string(),
        max_steps: 8,
    }
}

pub fn settings_to_json(settings: &StoredSettings) -> Result<String, String> {
    serde_json::to_string_pretty(settings).map_err(|error| error.to_string())
}

/// Drop secret-shaped keys from a settings document. The removed values are not returned.
pub fn scrub_forbidden(value: &mut Value) -> bool {
    let Some(object) = value.as_object_mut() else {
        return false;
    };
    let mut removed = false;
    let keys: Vec<String> = object.keys().cloned().collect();
    for key in keys {
        if FORBIDDEN_KEYS.iter().any(|forbidden| *forbidden == key) {
            object.remove(&key);
            removed = true;
        }
    }
    removed
}

pub fn load_settings_value(text: &str) -> Result<(StoredSettings, bool), String> {
    let mut value: Value = serde_json::from_str(text).map_err(|error| error.to_string())?;
    let scrubbed = scrub_forbidden(&mut value);
    let settings = StoredSettings::deserialize(&value).map_err(|error| error.to_string())?;
    Ok((normalize_settings(settings)?, scrubbed))
}

pub fn write_settings_file(path: &Path, settings: &StoredSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let text = settings_to_json(settings)?;
    if contains_forbidden_key(&text) {
        return Err("refusing to write settings that still name a secret field".to_string());
    }
    fs::write(path, text).map_err(|error| error.to_string())
}

pub fn read_settings_file(path: &Path) -> Result<StoredSettings, String> {
    let text = fs::read_to_string(path).map_err(|error| error.to_string())?;
    let (settings, scrubbed) = load_settings_value(&text)?;
    if scrubbed {
        write_settings_file(path, &settings)?;
    }
    Ok(settings)
}

pub fn normalize_settings(mut settings: StoredSettings) -> Result<StoredSettings, String> {
    settings.base_url = settings.base_url.trim().trim_end_matches('/').to_string();
    completions_url(&settings.base_url)?;
    settings.models = settings
        .models
        .into_iter()
        .map(|model| model.trim().to_string())
        .filter(|model| !model.is_empty())
        .collect();
    if settings.models.is_empty() {
        return Err("모델 이름이 하나 이상 필요합니다.".to_string());
    }
    if !settings.models.iter().any(|model| model == &settings.selected_model) {
        settings.selected_model = settings.models[0].clone();
    }
    settings.workspace_dir = settings.workspace_dir.trim().to_string();
    if settings.workspace_dir.is_empty() {
        return Err("작업 폴더가 필요합니다.".to_string());
    }
    settings.update_endpoint = validate_update_endpoint(&settings.update_endpoint)?;
    settings.max_steps = settings.max_steps.clamp(1, 16);
    Ok(settings)
}

pub fn completions_url(base: &str) -> Result<String, String> {
    let trimmed = base.trim().trim_end_matches('/');
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("모델 베이스 URL은 http:// 또는 https:// 여야 합니다.".to_string());
    }
    if trimmed.chars().any(|ch| ch.is_whitespace()) {
        return Err("모델 베이스 URL이 올바르지 않습니다.".to_string());
    }
    Ok(format!("{trimmed}/chat/completions"))
}

pub fn validate_update_endpoint(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if !trimmed.starts_with("https://") {
        return Err("업데이트 주소는 https:// 여야 합니다.".to_string());
    }
    if trimmed.chars().any(|ch| ch.is_whitespace()) {
        return Err("업데이트 주소가 올바르지 않습니다.".to_string());
    }
    Ok(trimmed.to_string())
}

fn contains_forbidden_key(text: &str) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return true;
    };
    let Some(object) = value.as_object() else {
        return true;
    };
    object_has_forbidden(object)
}

fn object_has_forbidden(object: &Map<String, Value>) -> bool {
    object
        .keys()
        .any(|key| FORBIDDEN_KEYS.iter().any(|forbidden| *forbidden == key))
}

pub fn redact_for_display(text: &str) -> String {
    let mut output = String::new();
    for token in text.split_whitespace() {
        let lower = token.to_ascii_lowercase();
        let sensitive = lower.starts_with("bearer")
            || lower.contains("sk-")
            || lower.contains("api-key")
            || lower.contains("apikey")
            || lower.contains("api_key");
        if sensitive {
            output.push_str("[redacted]");
        } else {
            output.push_str(token);
        }
        output.push(' ');
        if output.len() >= 400 {
            break;
        }
    }
    output.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializing_settings_drops_api_key_field() {
        let raw = r#"{
            "baseUrl":"https://proxy.example/v1",
            "models":["company-model"],
            "selectedModel":"company-model",
            "workspaceDir":"C:\\work",
            "updateEndpoint":"https://updates.example.invalid/agent-desk/{{target}}/{{arch}}/{{current_version}}",
            "maxSteps":8,
            "apiKey":"sk-super-secret-value",
            "password":"pw-should-not-remain"
        }"#;
        let (settings, scrubbed) = load_settings_value(raw).unwrap();
        assert!(scrubbed);
        let text = settings_to_json(&settings).unwrap();
        assert!(!text.contains("sk-super-secret-value"));
        assert!(!text.contains("pw-should-not-remain"));
        assert!(!text.to_lowercase().contains("apikey"));
        assert!(!text.contains("password"));
        assert_eq!(settings.base_url, "https://proxy.example/v1");
    }

    #[test]
    fn settings_file_never_contains_a_plaintext_api_key() {
        let dir = std::env::temp_dir().join(format!("agent-desk-settings-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("settings.json");
        let poisoned = r#"{
            "baseUrl":"https://proxy.example/v1",
            "models":["company-model"],
            "selectedModel":"company-model",
            "workspaceDir":"C:\\work",
            "updateEndpoint":"https://updates.example.invalid/agent-desk/{{target}}/{{arch}}/{{current_version}}",
            "maxSteps":8,
            "apiKey":"sk-live-plaintext-should-not-persist"
        }"#;
        fs::write(&path, poisoned).unwrap();
        let loaded = read_settings_file(&path).unwrap();
        let disk = fs::read_to_string(&path).unwrap();
        assert!(!disk.contains("sk-live-plaintext-should-not-persist"));
        assert!(!disk.to_lowercase().contains("apikey"));
        assert_eq!(loaded.selected_model, "company-model");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn redact_strips_bearer_and_sk_tokens() {
        let text = redact_for_display("status 401 Bearer sk-abcdef api_key=nope more");
        assert!(!text.contains("sk-abcdef"));
        assert!(!text.contains("Bearer"));
        assert!(text.contains("[redacted]"));
        assert!(text.contains("status"));
    }

    #[test]
    fn updater_endpoint_must_be_https() {
        assert!(validate_update_endpoint("http://updates.example/app").is_err());
        assert!(validate_update_endpoint(DEFAULT_UPDATE_ENDPOINT).is_ok());
    }
}

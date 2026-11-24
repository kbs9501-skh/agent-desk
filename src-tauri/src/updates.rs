use agent_desk_core::settings::{redact_for_display, validate_update_endpoint};
use serde::Serialize;
use tauri::AppHandle;
use tauri::State;
use tauri_plugin_updater::UpdaterExt;

use crate::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub available: bool,
    pub version: String,
    pub notes: String,
}

#[tauri::command]
pub async fn check_for_update(app: AppHandle, state: State<'_, AppState>) -> Result<UpdateStatus, String> {
    let update = find_update(&app, &state).await?;
    Ok(match update {
        Some(update) => UpdateStatus {
            available: true,
            version: update.version.clone(),
            notes: update.body.clone().unwrap_or_default(),
        },
        None => UpdateStatus {
            available: false,
            version: String::new(),
            notes: String::new(),
        },
    })
}

#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let Some(update) = find_update(&app, &state).await? else {
        return Err("설치할 업데이트가 없습니다.".to_string());
    };
    let version = update.version.clone();
    update
        .download_and_install(|_downloaded, _total| {}, || {})
        .await
        .map_err(|error| format!("업데이트 설치 실패: {}", redact_for_display(&error.to_string())))?;
    Ok(version)
}

async fn find_update(
    app: &AppHandle,
    state: &State<'_, AppState>,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    let endpoint = {
        let guard = state.inner.lock().map_err(|_| "설정을 읽지 못했습니다.".to_string())?;
        validate_update_endpoint(&guard.settings.update_endpoint)?
    };
    let endpoint = url::Url::parse(&endpoint).map_err(|error| format!("업데이트 주소 오류: {error}"))?;
    let builder = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| format!("업데이트 주소 오류: {}", redact_for_display(&error.to_string())))?;
    let updater = builder
        .build()
        .map_err(|error| format!("업데이터를 준비하지 못했습니다: {}", redact_for_display(&error.to_string())))?;
    updater
        .check()
        .await
        .map_err(|error| format!("업데이트 확인 실패: {}", redact_for_display(&error.to_string())))
}

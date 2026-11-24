mod chat;
mod commands;
mod secrets;
mod updates;

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use agent_desk_core::settings::{default_settings, read_settings_file, write_settings_file, StoredSettings};
use tauri::Manager;

pub struct DeskPaths {
    pub settings: StoredSettings,
    pub settings_path: PathBuf,
    pub database_path: PathBuf,
}

pub struct AppState {
    pub inner: Mutex<DeskPaths>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            fs::create_dir_all(&dir)?;
            let settings_path = dir.join("settings.json");
            let workspace = dir.join("workspace");
            fs::create_dir_all(&workspace)?;
            if !settings_path.exists() {
                let settings = default_settings(&workspace.display().to_string());
                write_settings_file(&settings_path, &settings).map_err(std::io::Error::other)?;
            }
            let settings = read_settings_file(&settings_path).map_err(std::io::Error::other)?;
            fs::create_dir_all(&settings.workspace_dir)?;
            app.manage(AppState {
                inner: Mutex::new(DeskPaths {
                    settings,
                    settings_path,
                    database_path: dir.join("sessions.db"),
                }),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::has_api_key,
            commands::clear_api_key,
            commands::list_sessions,
            commands::create_session,
            commands::delete_session,
            commands::set_session_title,
            commands::load_session,
            commands::append_message,
            commands::upsert_step,
            commands::execute_tool,
            chat::chat_complete,
            updates::check_for_update,
            updates::install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Agent Desk");
}

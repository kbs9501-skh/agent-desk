static COMMANDS: &[&str] = &[
    "get_settings",
    "save_settings",
    "has_api_key",
    "clear_api_key",
    "list_sessions",
    "create_session",
    "delete_session",
    "set_session_title",
    "load_session",
    "append_message",
    "upsert_step",
    "execute_tool",
    "chat_complete",
    "check_for_update",
    "install_update",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}

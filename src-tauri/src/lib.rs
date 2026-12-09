pub mod commands;
pub mod crypto;
pub mod domain;
pub mod formats;
pub mod redactor;
pub mod restore;
pub mod settings;
pub mod updater;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            commands::cmd_redact_batch,
            commands::cmd_restore_batch,
            commands::cmd_load_files,
            commands::cmd_export_redacted,
            commands::cmd_export_restored,
            commands::cmd_export_wmap,
            commands::cmd_import_wmap,
            commands::cmd_export_department_toml,
            commands::cmd_load_dictionary_profile,
            commands::cmd_save_dictionary_profile,
            commands::cmd_import_department_toml,
            commands::cmd_list_models,
            commands::cmd_rescan_models,
            commands::cmd_uninstall_model,
            commands::cmd_download_model,
            commands::cmd_cancel_model_download,
            commands::cmd_get_settings,
            commands::cmd_save_settings,
            commands::cmd_get_hardware_info,
            commands::cmd_open_models_dir,
            commands::cmd_get_export_dir_info,
            commands::cmd_open_export_dir,
            commands::cmd_import_offline_model,
            commands::cmd_reveal_path,
            commands::cmd_get_app_version,
            commands::cmd_get_update_status,
            commands::cmd_check_for_update,
            commands::cmd_install_ready_update,
            commands::cmd_exit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

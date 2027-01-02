pub mod commands;
pub mod crypto;
pub mod domain;
pub mod feedback;
pub mod formats;
pub mod mapping_history;
pub mod opened_files;
pub mod profiles;
pub mod redactor;
pub mod restore;
pub mod settings;
pub mod telemetry;
pub mod updater;
pub mod wmap_discovery;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();

    // Explorer starts one process per selected file; all but the first hand their file over and
    // exit. This plugin has to be registered first.
    #[cfg(target_os = "windows")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
        commands::show_main_window(app);
        let (action, paths) = opened_files::parse_opened_args(&args, cwd.as_ref());
        opened_files::receive_with_action(app, action, paths);
    }));

    let builder = builder
        .manage(opened_files::OpenedFiles::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_global_shortcut::Builder::new().build());

    builder
        .setup(|app| {
            mapping_history::start_history_maintenance();

            #[cfg(desktop)]
            {
                use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
                use tauri::tray::TrayIconBuilder;

                let show_item = MenuItem::with_id(app, "tray_show", "打开主窗口", true, None::<&str>)?;
                let quick_redact =
                    MenuItem::with_id(app, "tray_quick_redact", "从剪贴板新建脱敏", true, None::<&str>)?;
                let quick_restore =
                    MenuItem::with_id(app, "tray_quick_restore", "从剪贴板新建还原", true, None::<&str>)?;
                let sep = PredefinedMenuItem::separator(app)?;
                let quit_item = MenuItem::with_id(app, "tray_quit", "退出", true, None::<&str>)?;
                let menu = Menu::with_items(
                    app,
                    &[&show_item, &quick_redact, &quick_restore, &sep, &quit_item],
                )?;

                let mut tray_builder = TrayIconBuilder::new()
                    .menu(&menu)
                    .tooltip("悟鸣文档脱敏专家")
                    .on_menu_event(|app_handle, event| match event.id.as_ref() {
                        "tray_show" => {
                            commands::show_main_window(app_handle);
                        }
                        "tray_quick_redact" => {
                            commands::trigger_quick_clipboard_action(app_handle, "redact");
                        }
                        "tray_quick_restore" => {
                            commands::trigger_quick_clipboard_action(app_handle, "restore");
                        }
                        "tray_quit" => {
                            app_handle.exit(0);
                        }
                        _ => {}
                    });

                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }
                let _ = tray_builder.build(app);

                let saved = settings::load_settings().unwrap_or_default();
                commands::sync_global_shortcut(
                    app.handle(),
                    saved.global_shortcut_enabled,
                    &saved.global_shortcut,
                );
            }

            #[cfg(target_os = "macos")]
            opened_files::finder_service::register(app.handle());

            #[cfg(target_os = "windows")]
            {
                use tauri::Manager;
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_decorations(false);
                    let _ = win.set_shadow(true);
                }
                let args: Vec<String> = std::env::args().collect();
                let cwd = std::env::current_dir().unwrap_or_default();
                let (action, paths) = opened_files::parse_opened_args(&args, &cwd);
                opened_files::receive_with_action(app.handle(), action, paths);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::cmd_redact_batch,
            commands::cmd_restore_batch,
            commands::cmd_load_files,
            commands::cmd_cancel_load_files,
            commands::cmd_find_wmaps_in_dirs,
            opened_files::cmd_take_opened_files,
            opened_files::cmd_take_opened_batches,
            commands::cmd_inspect_documents_metadata,
            commands::cmd_read_clipboard_text,
            commands::cmd_write_clipboard_text,
            commands::cmd_export_redacted,
            commands::cmd_export_restored,
            commands::cmd_cancel_export,
            commands::cmd_export_wmap,
            commands::cmd_import_wmap,
            commands::cmd_wmap_revision,
            commands::cmd_find_matching_wmaps,
            commands::cmd_record_mapping_history,
            commands::cmd_match_mapping_history,
            commands::cmd_clear_mapping_history,
            commands::cmd_get_mapping_history_stats,
            commands::cmd_burn_session,
            commands::cmd_export_audit_report,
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
            commands::cmd_get_latest_batch_dir,
            commands::cmd_get_export_storage_stats,
            commands::cmd_cleanup_old_task_batches,
            commands::cmd_open_export_dir,
            commands::cmd_open_redacted_dir,
            commands::cmd_open_website,
            commands::cmd_open_offline_models_page,
            commands::cmd_open_release_notes,
            commands::cmd_import_offline_model,
            commands::cmd_open_source_document,
            commands::cmd_reveal_path,
            commands::cmd_probe_legacy_converters,
            commands::cmd_batch_convert_legacy,
            commands::cmd_cancel_legacy_convert,
            commands::cmd_get_app_version,
            commands::cmd_get_update_status,
            commands::cmd_check_for_update,
            commands::cmd_install_ready_update,
            commands::cmd_exit_app,
            commands::cmd_get_security_status,
            commands::cmd_submit_feedback,
            commands::cmd_inspect_feedback_files,
            commands::cmd_list_profiles,
            commands::cmd_get_profile,
            commands::cmd_create_profile,
            commands::cmd_save_profile,
            commands::cmd_replace_profile_with_backup,
            commands::cmd_rename_profile,
            commands::cmd_delete_profile,
            commands::cmd_switch_profile,
            commands::cmd_export_profile_json,
            commands::cmd_import_profile_json,
            commands::cmd_bootstrap_profiles,
            commands::cmd_list_dict_backups,
            commands::cmd_restore_dict_backup,
            commands::cmd_open_dict_dir,
            commands::cmd_create_pre_upgrade_backup,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // Finder "Open with": all selected files arrive in one event.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = _event {
                opened_files::receive(_app, urls.iter().filter_map(|u| u.to_file_path().ok()));
            }
        });
}

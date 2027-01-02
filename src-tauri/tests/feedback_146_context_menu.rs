use std::path::Path;
use tempfile::tempdir;
use wuming_redaction_lib::domain::AppSettings;
use wuming_redaction_lib::opened_files::{
    parse_opened_args, windows_context_menu, OpenAction, OpenedFiles, OpenedFilesBatch,
};
use wuming_redaction_lib::settings::{load_settings_from_path, save_settings_to_path};

#[test]
fn feedback_146_cli_args_parse_redact_restore_and_default_bare_paths() {
    let cwd = Path::new("/tmp/work");

    let (act, paths) = parse_opened_args(&["app.exe", "--action=restore", "a.docx"], cwd);
    assert_eq!(act, OpenAction::Restore);
    assert_eq!(paths, vec![cwd.join("a.docx")]);

    let (act, paths) = parse_opened_args(&["app.exe", "--action", "restore", "dir"], cwd);
    assert_eq!(act, OpenAction::Restore);
    assert_eq!(paths, vec![cwd.join("dir")]);

    let (act, paths) = parse_opened_args(&["app.exe", "--restore", "key.wmap"], cwd);
    assert_eq!(act, OpenAction::Restore);
    assert_eq!(paths, vec![cwd.join("key.wmap")]);

    let (act, paths) = parse_opened_args(&["app.exe", "--action=redact", "b.xlsx"], cwd);
    assert_eq!(act, OpenAction::Redact);
    assert_eq!(paths, vec![cwd.join("b.xlsx")]);

    let (act, paths) = parse_opened_args(&["app.exe", "--unknown-flag", "c.pdf"], cwd);
    assert_eq!(act, OpenAction::Redact);
    assert_eq!(paths, vec![cwd.join("c.pdf")]);
}

#[test]
fn feedback_146_opened_files_buckets_by_action_and_preserves_raw_dirs_and_wmap() {
    let dir = tempdir().unwrap();
    let restore_dir = dir.path().join("脱敏审计稿");
    let empty_dir = dir.path().join("空目录");
    std::fs::create_dir_all(&restore_dir).unwrap();
    std::fs::create_dir_all(&empty_dir).unwrap();
    let doc_a = dir.path().join("a.docx");
    let key_file = restore_dir.join("钥匙.wmap");
    std::fs::write(&doc_a, b"x").unwrap();
    std::fs::write(&key_file, b"wmap").unwrap();

    let queue = OpenedFiles::default();
    assert!(queue.add_with_action(OpenAction::Restore, [restore_dir.clone()]));
    // Empty directories must NOT be silently dropped; frontend needs the path to show a toast.
    assert!(queue.add_with_action(OpenAction::Restore, [empty_dir.clone()]));
    // Duplicate path in the same bucket is ignored.
    assert!(!queue.add_with_action(OpenAction::Restore, [restore_dir.clone()]));
    // Different action starts a separate bucket preserving arrival order.
    assert!(queue.add_with_action(OpenAction::Redact, [doc_a.clone()]));

    let batches = queue.take_batches();
    assert_eq!(
        batches,
        vec![
            OpenedFilesBatch {
                action: OpenAction::Restore,
                paths: vec![
                    restore_dir.to_string_lossy().into_owned(),
                    empty_dir.to_string_lossy().into_owned(),
                ],
            },
            OpenedFilesBatch {
                action: OpenAction::Redact,
                paths: vec![doc_a.to_string_lossy().into_owned()],
            },
        ]
    );
    assert!(queue.take_batches().is_empty());
}

#[test]
fn feedback_146_bare_wmap_file_routes_to_restore() {
    let dir = tempdir().unwrap();
    let key = dir.path().join("batch.wmap");
    std::fs::write(&key, b"wmap").unwrap();

    let queue = OpenedFiles::default();
    assert!(queue.add_with_action(OpenAction::Redact, [key.clone()]));
    let batches = queue.take_batches();
    assert_eq!(batches.len(), 1);
    assert_eq!(batches[0].action, OpenAction::Restore);
    assert_eq!(batches[0].paths, vec![key.to_string_lossy().into_owned()]);
}

#[test]
fn feedback_146_windows_registry_spec_deletes_legacy_verb_and_builds_cascading_submenu() {
    let spec = windows_context_menu::build_registry_spec(r"C:\Program Files\Wuming\wuming-redaction.exe");

    // Must clean up legacy WumingRedaction verb on all 14 extensions, .wmap, and Directory
    assert!(spec
        .delete_keys
        .contains(&r"Software\Classes\Directory\shell\WumingRedaction".to_string()));
    assert!(spec
        .delete_keys
        .contains(&r"Software\Classes\SystemFileAssociations\.docx\shell\WumingRedaction".to_string()));
    assert!(spec
        .delete_keys
        .contains(&r"Software\Classes\SystemFileAssociations\.wmap\shell\WumingRedaction".to_string()));

    // Directory parent must use MUIVerb + empty SubCommands + Player multi-select
    let dir_parent = spec
        .write_entries
        .iter()
        .find(|e| e.key == r"Software\Classes\Directory\shell\WumingRedaction")
        .expect("Directory parent key");
    assert!(dir_parent
        .values
        .iter()
        .any(|(k, v)| k == "MUIVerb" && v == "悟鸣文档脱敏"));
    assert!(dir_parent
        .values
        .iter()
        .any(|(k, v)| k == "SubCommands" && v.is_empty()));
    assert!(dir_parent
        .values
        .iter()
        .any(|(k, v)| k == "MultiSelectModel" && v == "Player"));

    // Cascading subcommands must pass --action=redact and --action=restore with MultiSelectModel=Player
    let redact_cmd = spec
        .write_entries
        .iter()
        .find(|e| e.key == r"Software\Classes\Directory\shell\WumingRedaction\shell\01_redact\command")
        .expect("Directory 01_redact command");
    assert!(redact_cmd
        .values
        .iter()
        .any(|(k, v)| k.is_empty() && v.contains("--action=redact") && v.contains("\"%1\"")));

    let restore_cmd = spec
        .write_entries
        .iter()
        .find(|e| e.key == r"Software\Classes\Directory\shell\WumingRedaction\shell\02_restore\command")
        .expect("Directory 02_restore command");
    assert!(restore_cmd
        .values
        .iter()
        .any(|(k, v)| k.is_empty() && v.contains("--action=restore") && v.contains("\"%1\"")));

    // .wmap direct restore verb
    let wmap_cmd = spec
        .write_entries
        .iter()
        .find(|e| e.key == r"Software\Classes\SystemFileAssociations\.wmap\shell\WumingRedaction\command")
        .expect(".wmap command");
    assert!(wmap_cmd
        .values
        .iter()
        .any(|(k, v)| k.is_empty() && v.contains("--action=restore")));
}

#[test]
fn feedback_146_nsis_script_and_macos_plist_have_dual_redact_restore_entries() {
    let nsh = include_str!("../windows/context-menu.nsh");
    // Must delete legacy verb BEFORE writing cascading subcommands
    assert!(nsh.contains("DeleteRegKey SHCTX \"Software\\Classes\\Directory\\shell\\${WR_VERB}\""));
    assert!(nsh.contains("\"SubCommands\" \"\""));
    assert!(nsh.contains("\"MUIVerb\" \"悟鸣文档脱敏\""));
    assert!(nsh.contains("01_redact"));
    assert!(nsh.contains("02_restore"));
    assert!(nsh.contains("--action=redact"));
    assert!(nsh.contains("--action=restore"));
    assert!(nsh.contains(".wmap"));

    let plist = include_str!("../Info.plist");
    assert!(plist.contains("加入悟鸣脱敏队列"));
    assert!(plist.contains("addToRedactionQueue"));
    assert!(plist.contains("加入悟鸣还原队列"));
    assert!(plist.contains("addToRestoreQueue"));
}

#[test]
fn feedback_146_app_settings_roundtrips_windows_context_menu_flag_with_default_true() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("settings.json");

    // Legacy settings.json without the new field defaults to true
    std::fs::write(&path, r#"{"version":1}"#).unwrap();
    let loaded = load_settings_from_path(&path).unwrap();
    assert!(loaded.windows_context_menu_enabled);

    // Explicitly disabled roundtrips cleanly
    let disabled = AppSettings {
        windows_context_menu_enabled: false,
        ..AppSettings::default()
    };
    save_settings_to_path(&path, &disabled).unwrap();
    let reloaded = load_settings_from_path(&path).unwrap();
    assert!(!reloaded.windows_context_menu_enabled);
}

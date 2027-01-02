//! Files handed over by the system: Finder / Explorer context menus and "Open with".
//!
//! Paths wait here (bucketed by `OpenAction`) until the window asks for them, so files that
//! launched the app are not lost while the page is still loading. Directory paths and `.wmap`
//! keys are preserved as-is so downstream Redact / Restore loaders can apply workspace-specific
//! scanning (`skip_restored_subdir`, `.wmap` discovery, and empty-folder user notifications).

use crate::commands::show_main_window;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

pub const FILES_OPENED_EVENT: &str = "files-opened";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum OpenAction {
    #[default]
    Redact,
    Restore,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFilesBatch {
    pub action: OpenAction,
    pub paths: Vec<String>,
}

#[derive(Default)]
pub struct OpenedFiles(Mutex<Vec<OpenedFilesBatch>>);

fn is_wmap_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("wmap"))
}

impl OpenedFiles {
    /// Queues existing files and raw directory paths under `action`, merging adjacent entries of
    /// the same action and skipping duplicates or missing paths. If an implicit `Redact` batch
    /// consists solely of `.wmap` files (e.g. "Open with" on a key file), it routes to `Restore`.
    pub fn add_with_action(
        &self,
        action: OpenAction,
        paths: impl IntoIterator<Item = PathBuf>,
    ) -> bool {
        let mut valid_paths: Vec<PathBuf> = Vec::new();
        for path in paths {
            if path.is_file() || path.is_dir() {
                valid_paths.push(path);
            }
        }
        if valid_paths.is_empty() {
            return false;
        }
        let effective_action = if action == OpenAction::Redact
            && valid_paths.iter().all(|p| p.is_file() && is_wmap_path(p))
        {
            OpenAction::Restore
        } else {
            action
        };

        let mut waiting = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut added_any = false;
        let target_paths = match waiting.last_mut() {
            Some(last) if last.action == effective_action => &mut last.paths,
            _ => {
                waiting.push(OpenedFilesBatch {
                    action: effective_action,
                    paths: Vec::new(),
                });
                &mut waiting.last_mut().expect("just pushed").paths
            }
        };

        for p in valid_paths {
            let s = p.to_string_lossy().into_owned();
            if !target_paths.contains(&s) {
                target_paths.push(s);
                added_any = true;
            }
        }
        if target_paths.is_empty() {
            waiting.pop();
        }
        added_any
    }

    /// Convenience wrapper defaulting to `OpenAction::Redact`.
    pub fn add(&self, paths: impl IntoIterator<Item = PathBuf>) -> bool {
        self.add_with_action(OpenAction::Redact, paths)
    }

    pub fn take_batches(&self) -> Vec<OpenedFilesBatch> {
        let mut waiting = self.0.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *waiting)
    }

    pub fn take(&self) -> Vec<String> {
        self.take_batches()
            .into_iter()
            .flat_map(|b| b.paths)
            .collect()
    }
}

pub fn receive_with_action(
    app: &AppHandle,
    action: OpenAction,
    paths: impl IntoIterator<Item = PathBuf>,
) {
    if app.state::<OpenedFiles>().add_with_action(action, paths) {
        show_main_window(app);
        let _ = app.emit(FILES_OPENED_EVENT, ());
    }
}

pub fn receive(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    receive_with_action(app, OpenAction::Redact, paths);
}

/// Parses command line arguments (whose first item is the program itself) into `(OpenAction, paths)`.
/// Recognizes `--action=restore`, `--action restore`, `--restore`, `--action=redact`,
/// `--action redact`, `--redact`; bare paths default to `OpenAction::Redact`.
pub fn parse_opened_args<S: AsRef<str>>(args: &[S], cwd: &Path) -> (OpenAction, Vec<PathBuf>) {
    let mut action = OpenAction::Redact;
    let mut paths = Vec::new();
    let mut iter = args.iter().skip(1);
    while let Some(arg) = iter.next() {
        let s = arg.as_ref().trim();
        if s.is_empty() || s == "." {
            continue;
        }
        if s.eq_ignore_ascii_case("--action=restore") || s.eq_ignore_ascii_case("--restore") {
            action = OpenAction::Restore;
            continue;
        }
        if s.eq_ignore_ascii_case("--action=redact") || s.eq_ignore_ascii_case("--redact") {
            action = OpenAction::Redact;
            continue;
        }
        if s.eq_ignore_ascii_case("--action") {
            if let Some(next_val) = iter.next() {
                let v = next_val.as_ref().trim();
                if v.eq_ignore_ascii_case("restore") {
                    action = OpenAction::Restore;
                } else if v.eq_ignore_ascii_case("redact") {
                    action = OpenAction::Redact;
                }
            }
            continue;
        }
        if s.starts_with('-') {
            continue;
        }
        paths.push(cwd.join(s));
    }
    (action, paths)
}

/// Paths in a command line whose first item is the program itself.
pub fn paths_from_args<S: AsRef<str>>(args: &[S], cwd: &Path) -> Vec<PathBuf> {
    parse_opened_args(args, cwd).1
}

#[tauri::command]
pub fn cmd_take_opened_files(files: State<'_, OpenedFiles>) -> Vec<String> {
    files.take()
}

#[tauri::command]
pub fn cmd_take_opened_batches(files: State<'_, OpenedFiles>) -> Vec<OpenedFilesBatch> {
    files.take_batches()
}

/// Windows Explorer cascading context menu registry specification and runtime HKCU sync.
pub mod windows_context_menu {
    pub const WR_VERB: &str = "WumingRedaction";
    pub const MENU_PARENT_LABEL: &str = "悟鸣文档脱敏";
    pub const MENU_REDACT_LABEL: &str = "加入脱敏队列";
    pub const MENU_RESTORE_LABEL: &str = "加入还原队列";
    pub const MENU_WMAP_LABEL: &str = "用悟鸣载入还原钥匙";

    pub const CONTEXT_MENU_EXTENSIONS: &[&str] = &[
        ".docx", ".doc", ".wps", ".xlsx", ".xls", ".et", ".pptx", ".ppt", ".dps", ".csv", ".pdf",
        ".md", ".markdown", ".txt",
    ];
    pub const WMAP_EXTENSION: &str = ".wmap";

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct RegWriteEntry {
        pub key: String,
        /// `(value_name, string_data)` where empty `value_name` sets the default `(Default)` value.
        pub values: Vec<(String, String)>,
    }

    #[derive(Debug, Clone, PartialEq, Eq)]
    pub struct ContextMenuRegSpec {
        /// Registry subkeys under `HKCU` that must be deleted first (clears v0.3.95 legacy `\command`).
        pub delete_keys: Vec<String>,
        /// Registry subkeys and values to write under `HKCU` when enabled.
        pub write_entries: Vec<RegWriteEntry>,
    }

    fn push_cascading_entries(base_key: &str, exe_path: &str, out: &mut Vec<RegWriteEntry>) {
        out.push(RegWriteEntry {
            key: base_key.to_string(),
            values: vec![
                ("MUIVerb".into(), MENU_PARENT_LABEL.into()),
                ("Icon".into(), exe_path.into()),
                ("SubCommands".into(), String::new()),
                ("MultiSelectModel".into(), "Player".into()),
            ],
        });
        out.push(RegWriteEntry {
            key: format!(r"{base_key}\shell\01_redact"),
            values: vec![
                ("MUIVerb".into(), MENU_REDACT_LABEL.into()),
                ("Icon".into(), exe_path.into()),
                ("MultiSelectModel".into(), "Player".into()),
            ],
        });
        out.push(RegWriteEntry {
            key: format!(r"{base_key}\shell\01_redact\command"),
            values: vec![(
                String::new(),
                format!(r#""{exe_path}" --action=redact "%1""#),
            )],
        });
        out.push(RegWriteEntry {
            key: format!(r"{base_key}\shell\02_restore"),
            values: vec![
                ("MUIVerb".into(), MENU_RESTORE_LABEL.into()),
                ("Icon".into(), exe_path.into()),
                ("MultiSelectModel".into(), "Player".into()),
            ],
        });
        out.push(RegWriteEntry {
            key: format!(r"{base_key}\shell\02_restore\command"),
            values: vec![(
                String::new(),
                format!(r#""{exe_path}" --action=restore "%1""#),
            )],
        });
    }

    pub fn build_registry_spec(exe_path: &str) -> ContextMenuRegSpec {
        let mut delete_keys = Vec::with_capacity(CONTEXT_MENU_EXTENSIONS.len() + 2);
        let mut write_entries = Vec::new();

        for ext in CONTEXT_MENU_EXTENSIONS {
            let base = format!(r"Software\Classes\SystemFileAssociations\{ext}\shell\{WR_VERB}");
            delete_keys.push(base.clone());
            push_cascading_entries(&base, exe_path, &mut write_entries);
        }

        let dir_base = format!(r"Software\Classes\Directory\shell\{WR_VERB}");
        delete_keys.push(dir_base.clone());
        push_cascading_entries(&dir_base, exe_path, &mut write_entries);

        let wmap_base =
            format!(r"Software\Classes\SystemFileAssociations\{WMAP_EXTENSION}\shell\{WR_VERB}");
        delete_keys.push(wmap_base.clone());
        write_entries.push(RegWriteEntry {
            key: wmap_base.clone(),
            values: vec![
                (String::new(), MENU_WMAP_LABEL.into()),
                ("Icon".into(), exe_path.into()),
                ("MultiSelectModel".into(), "Player".into()),
            ],
        });
        write_entries.push(RegWriteEntry {
            key: format!(r"{wmap_base}\command"),
            values: vec![(
                String::new(),
                format!(r#""{exe_path}" --action=restore "%1""#),
            )],
        });

        ContextMenuRegSpec {
            delete_keys,
            write_entries,
        }
    }

    #[cfg(target_os = "windows")]
    pub fn sync_windows_context_menu(enabled: bool) -> Result<(), String> {
        use std::ffi::{c_void, OsStr};
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;

        type Hkey = isize;
        const HKEY_CURRENT_USER: Hkey = -2147483647isize; // 0x80000001
        const KEY_WRITE: u32 = 0x20006;
        const REG_SZ: u32 = 1;
        const ERROR_SUCCESS: i32 = 0;
        const ERROR_FILE_NOT_FOUND: i32 = 2;
        const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
        const SHCNF_IDLIST: u32 = 0x0000;

        #[link(name = "advapi32")]
        extern "system" {
            fn RegCreateKeyExW(
                h_key: Hkey,
                lp_sub_key: *const u16,
                reserved: u32,
                lp_class: *mut u16,
                dw_options: u32,
                sam_desired: u32,
                lp_security_attributes: *const c_void,
                phk_result: *mut Hkey,
                lpdw_disposition: *mut u32,
            ) -> i32;
            fn RegSetValueExW(
                h_key: Hkey,
                lp_value_name: *const u16,
                reserved: u32,
                dw_type: u32,
                lp_data: *const u8,
                cb_data: u32,
            ) -> i32;
            fn RegDeleteTreeW(h_key: Hkey, lp_sub_key: *const u16) -> i32;
            fn RegCloseKey(h_key: Hkey) -> i32;
        }

        #[link(name = "shell32")]
        extern "system" {
            fn SHChangeNotify(
                w_event_id: i32,
                u_flags: u32,
                dw_item1: *const c_void,
                dw_item2: *const c_void,
            );
        }

        fn to_wide(s: &str) -> Vec<u16> {
            OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
        }

        let exe_path = std::env::current_exe()
            .map_err(|e| format!("无法获取当前程序路径：{e}"))?
            .to_string_lossy()
            .into_owned();
        let spec = build_registry_spec(&exe_path);

        unsafe {
            // Always clean legacy/existing verb subtrees first so stale `\command` keys never break cascading.
            for subkey in &spec.delete_keys {
                let w_subkey = to_wide(subkey);
                let rc = RegDeleteTreeW(HKEY_CURRENT_USER, w_subkey.as_ptr());
                if rc != ERROR_SUCCESS && rc != ERROR_FILE_NOT_FOUND {
                    return Err(format!("清理右键菜单注册表失败 ({subkey}): 错误码 {rc}"));
                }
            }

            if enabled {
                for entry in &spec.write_entries {
                    let w_subkey = to_wide(&entry.key);
                    let mut hkey: Hkey = 0;
                    let rc = RegCreateKeyExW(
                        HKEY_CURRENT_USER,
                        w_subkey.as_ptr(),
                        0,
                        ptr::null_mut(),
                        0,
                        KEY_WRITE,
                        ptr::null(),
                        &mut hkey,
                        ptr::null_mut(),
                    );
                    if rc != ERROR_SUCCESS {
                        return Err(format!("写入右键菜单注册表键失败 ({}): 错误码 {rc}", entry.key));
                    }
                    for (name, val) in &entry.values {
                        let w_name = to_wide(name);
                        let w_val = to_wide(val);
                        let name_ptr = if name.is_empty() {
                            ptr::null()
                        } else {
                            w_name.as_ptr()
                        };
                        let byte_len = (w_val.len() * std::mem::size_of::<u16>()) as u32;
                        let vrc = RegSetValueExW(
                            hkey,
                            name_ptr,
                            0,
                            REG_SZ,
                            w_val.as_ptr() as *const u8,
                            byte_len,
                        );
                        if vrc != ERROR_SUCCESS {
                            RegCloseKey(hkey);
                            return Err(format!(
                                "写入右键菜单注册表值失败 ({} -> {}): 错误码 {vrc}",
                                entry.key, name
                            ));
                        }
                    }
                    RegCloseKey(hkey);
                }
            }

            SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, ptr::null(), ptr::null());
        }

        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    pub fn sync_windows_context_menu(_enabled: bool) -> Result<(), String> {
        Ok(())
    }
}

/// The "加入悟鸣脱敏队列" and "加入悟鸣还原队列" items in Finder, declared under `NSServices`
/// in Info.plist.
#[cfg(target_os = "macos")]
pub mod finder_service {
    use super::{receive_with_action, OpenAction};
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSPasteboard, NSPasteboardTypeFileURL};
    use objc2_foundation::{NSObject, NSString, NSURL};
    use std::path::PathBuf;
    use tauri::AppHandle;

    define_class!(
        // SAFETY: NSObject has no subclassing requirements and the class does not implement Drop.
        #[unsafe(super(NSObject))]
        #[name = "WumingRedactionServiceProvider"]
        #[ivars = AppHandle]
        struct ServiceProvider;

        impl ServiceProvider {
            #[unsafe(method(addToRedactionQueue:userData:error:))]
            fn add_to_redaction_queue(
                &self,
                pasteboard: &NSPasteboard,
                _user_data: Option<&NSString>,
                _error: *mut *mut NSString,
            ) {
                receive_with_action(self.ivars(), OpenAction::Redact, file_paths(pasteboard));
            }

            #[unsafe(method(addToRestoreQueue:userData:error:))]
            fn add_to_restore_queue(
                &self,
                pasteboard: &NSPasteboard,
                _user_data: Option<&NSString>,
                _error: *mut *mut NSString,
            ) {
                receive_with_action(self.ivars(), OpenAction::Restore, file_paths(pasteboard));
            }
        }
    );

    fn file_paths(pasteboard: &NSPasteboard) -> Vec<PathBuf> {
        let Some(items) = pasteboard.pasteboardItems() else {
            return Vec::new();
        };
        items
            .iter()
            .filter_map(|item| {
                // SAFETY: the constant is provided by AppKit for the whole process lifetime.
                let url = item.stringForType(unsafe { NSPasteboardTypeFileURL })?;
                // Finder may send `file:///.file/id=…`; filePathURL turns it into a real path.
                let path = NSURL::URLWithString(&url)?.filePathURL()?.path()?;
                Some(PathBuf::from(path.to_string()))
            })
            .collect()
    }

    pub fn register(app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let provider = ServiceProvider::alloc().set_ivars(app.clone());
        // SAFETY: plain NSObject initializer.
        let provider: Retained<ServiceProvider> = unsafe { msg_send![super(provider), init] };
        let object: &AnyObject = provider.as_ref();
        // SAFETY: the provider implements the selectors declared in Info.plist.
        unsafe { NSApplication::sharedApplication(mtm).setServicesProvider(Some(object)) };
        // AppKit does not retain the provider, and it is needed until the app exits.
        std::mem::forget(provider);
    }
}

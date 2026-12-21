//! Files handed over by the system: Finder / Explorer context menus and "Open with".
//!
//! Paths wait here until the window asks for them, so files that launched the app are not lost
//! while the page is still loading.

use crate::commands::show_main_window;
use crate::formats::collect_supported_files_in_dir;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

pub const FILES_OPENED_EVENT: &str = "files-opened";

#[derive(Default)]
pub struct OpenedFiles(Mutex<Vec<String>>);

impl OpenedFiles {
    /// Keeps existing files and expands directories into supported document files,
    /// dropping command line flags and missing paths. Returns whether any were added.
    pub fn add(&self, paths: impl IntoIterator<Item = PathBuf>) -> bool {
        // Scan disk outside the Mutex lock so large directories never block the UI thread.
        let mut discovered = Vec::new();
        for path in paths {
            if path.is_file() {
                discovered.push(path.to_string_lossy().into_owned());
            } else if path.is_dir() {
                for file in collect_supported_files_in_dir(&path) {
                    discovered.push(file.to_string_lossy().into_owned());
                }
            }
        }
        if discovered.is_empty() {
            return false;
        }
        let mut waiting = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let before = waiting.len();
        for s in discovered {
            if !waiting.contains(&s) {
                waiting.push(s);
            }
        }
        waiting.len() > before
    }

    pub fn take(&self) -> Vec<String> {
        let mut waiting = self.0.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::take(&mut *waiting)
    }
}

pub fn receive(app: &AppHandle, paths: impl IntoIterator<Item = PathBuf>) {
    if app.state::<OpenedFiles>().add(paths) {
        show_main_window(app);
        let _ = app.emit(FILES_OPENED_EVENT, ());
    }
}

/// Paths in a command line whose first item is the program itself.
pub fn paths_from_args<S: AsRef<str>>(args: &[S], cwd: &Path) -> Vec<PathBuf> {
    args.iter()
        .skip(1)
        .filter_map(|a| {
            let s = a.as_ref().trim();
            if s.is_empty() || s == "." || s.starts_with('-') {
                return None;
            }
            Some(cwd.join(s))
        })
        .collect()
}

#[tauri::command]
pub fn cmd_take_opened_files(files: State<'_, OpenedFiles>) -> Vec<String> {
    files.take()
}

/// The "加入悟鸣脱敏队列" item in Finder, declared under `NSServices` in Info.plist.
#[cfg(target_os = "macos")]
pub mod finder_service {
    use super::receive;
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
                receive(self.ivars(), file_paths(pasteboard));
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
        // SAFETY: the provider implements the selector declared in Info.plist.
        unsafe { NSApplication::sharedApplication(mtm).setServicesProvider(Some(object)) };
        // AppKit does not retain the provider, and it is needed until the app exits.
        std::mem::forget(provider);
    }
}

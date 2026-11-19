//! First-run welcome window (step 10.5): one sentence about the app, the
//! capture shortcut with "Change", and the Screen Recording step on macOS.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::capture::Permission;

pub const WINDOW: &str = "welcome";

/// What the welcome window shows for the permission step.
pub fn permission_label(permission: Permission, needs_permission: bool) -> &'static str {
    match (needs_permission, permission) {
        (false, _) => "notNeeded",
        (true, Permission::Granted) => "granted",
        (true, Permission::Denied) => "denied",
    }
}

/// Only macOS asks the user for a capture permission.
pub const NEEDS_PERMISSION: bool = cfg!(target_os = "macos");

/// Open (or bring back) the welcome window.
pub fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(WINDOW) {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
        .title("Welcome to Freezr")
        .inner_size(480.0, 400.0)
        .resizable(false)
        .center()
        .focused(true)
        .build();
    match built {
        Ok(w) => {
            let _ = w.set_focus();
        }
        Err(e) => {
            eprintln!("[freezr] could not open the welcome window: {e}");
            crate::show_main_window(app, crate::MainTab::History);
        }
    }
}

/// Windows the frontend may close itself (button or Esc).
pub fn closable_by_frontend(label: &str) -> bool {
    label == WINDOW || label == crate::overlay::PERMISSION_WINDOW
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_step_is_hidden_where_no_permission_is_needed() {
        assert_eq!(permission_label(Permission::Granted, false), "notNeeded");
        assert_eq!(permission_label(Permission::Denied, false), "notNeeded");
        assert_eq!(permission_label(Permission::Granted, true), "granted");
        assert_eq!(permission_label(Permission::Denied, true), "denied");
    }

    #[test]
    fn only_welcome_and_permission_close_themselves() {
        assert!(closable_by_frontend("welcome"));
        assert!(closable_by_frontend("permission"));
        assert!(!closable_by_frontend("main"));
        assert!(!closable_by_frontend("overlay-1"));
    }
}

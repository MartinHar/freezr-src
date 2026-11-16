mod hotkeys;
mod ipc;
mod settings;
mod tray;

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_store::StoreExt;

use settings::{SETTINGS_KEY, STORE_FILE, Settings};

/// Store key that records whether the app was started before. The main window
/// is shown on the very first launch only; after that the app starts in the tray.
const LAUNCHED_BEFORE_KEY: &str = "launchedBefore";

pub const MAIN_WINDOW: &str = "main";

pub struct AppState {
    pub settings: Mutex<Settings>,
}

/// Tab of the main window. Sent to the frontend with the `navigate` event.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MainTab {
    History,
    Settings,
}

/// Show and focus the main window on the given tab.
pub fn show_main_window(app: &AppHandle, tab: MainTab) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.emit("navigate", tab);
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(target_os = "macos")]
pub fn apply_dock_visibility(app: &AppHandle, visible: bool) {
    let policy = if visible {
        tauri::ActivationPolicy::Regular
    } else {
        tauri::ActivationPolicy::Accessory
    };
    let _ = app.set_activation_policy(policy);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(hotkeys::Hotkeys::on_shortcut)
                .build(),
        )
        .setup(|app| {
            let handle = app.handle();
            let store = handle.store(STORE_FILE)?;
            let settings = Settings::from_stored(store.get(SETTINGS_KEY));

            #[cfg(target_os = "macos")]
            apply_dock_visibility(handle, settings.advanced.show_dock_icon);

            // Manage the state before registering, so a press during start-up
            // finds it.
            app.manage(hotkeys::Hotkeys::default());
            app.state::<hotkeys::Hotkeys>()
                .register_all(handle, &settings.shortcuts);
            app.manage(AppState {
                settings: Mutex::new(settings),
            });

            tray::create(handle)?;

            let launched_before = store
                .get(LAUNCHED_BEFORE_KEY)
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !launched_before {
                store.set(LAUNCHED_BEFORE_KEY, true);
                store.save()?;
                show_main_window(handle, MainTab::History);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window hides it; the app keeps running in the tray.
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == MAIN_WINDOW
            {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            ipc::get_settings,
            ipc::set_settings,
            ipc::get_hotkeys,
            ipc::register_hotkey,
            ipc::pause_hotkeys
        ])
        .build(tauri::generate_context!())
        .expect("error while building the Freezr app")
        // `app` is only read by the macOS-only Reopen arm.
        .run(
            |#[cfg_attr(not(target_os = "macos"), allow(unused_variables))] app, event| match event
            {
                // macOS: clicking the app icon (Finder, Spotlight, Dock) opens the window.
                #[cfg(target_os = "macos")]
                RunEvent::Reopen { .. } => show_main_window(app, MainTab::History),
                // Keep running in the tray when no window is visible.
                RunEvent::ExitRequested { api, code, .. } if code.is_none() => {
                    api.prevent_exit();
                }
                _ => {}
            },
        );
}

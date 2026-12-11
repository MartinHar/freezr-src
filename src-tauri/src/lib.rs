mod capture;
#[cfg(test)]
mod flow_tests;
mod history;
mod hotkeys;
mod ipc;
mod ocr;
mod output;
mod overlay;
mod record;
mod scroll;
mod settings;
mod stitch;
mod toast;
mod tray;
mod tray_preview;
mod welcome;
mod winlist;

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

/// Bring the main window back to the front if it is open (no tab change).
#[cfg(target_os = "macos")]
pub fn refocus_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW)
        && window.is_visible().unwrap_or(false)
    {
        let _ = app.show();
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
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol(
            capture::store::SCHEME,
            |ctx, request, responder| {
                let app = ctx.app_handle().clone();
                let path = request.uri().path().replace("%2F", "/");
                // Copying a 4K frame takes a few ms; keep it off the main thread.
                std::thread::spawn(move || {
                    let res = if path.starts_with(history::URL_PREFIX) {
                        app.state::<history::HistoryState>().respond(&path)
                    } else if path.starts_with("/scroll/") {
                        app.state::<scroll::ScrollState>().respond(&path)
                    } else if path.starts_with("/rec/") {
                        app.state::<record::RecordState>().respond(&path)
                    } else {
                        app.state::<overlay::CaptureState>().frames.respond(&path)
                    };
                    // History file names are never reused, so they can be cached.
                    let cache = if path.starts_with(history::URL_PREFIX) && res.status == 200 {
                        "max-age=31536000, immutable"
                    } else {
                        "no-store"
                    };
                    let response = tauri::http::Response::builder()
                        .status(res.status)
                        .header(tauri::http::header::CACHE_CONTROL, cache)
                        .header(tauri::http::header::CONTENT_TYPE, res.content_type)
                        .header("Access-Control-Allow-Origin", "*")
                        .body(res.body)
                        .expect("valid response");
                    responder.respond(response);
                });
            },
        )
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
            app.manage(overlay::CaptureState::new(capture::platform_capturer()));
            app.manage(scroll::ScrollState::default());
            app.manage(record::RecordState::default());
            app.manage(hotkeys::Hotkeys::default());
            app.state::<hotkeys::Hotkeys>()
                .register_all(handle, &settings.shortcuts);
            app.manage(AppState {
                settings: Mutex::new(settings),
            });
            app.manage(history::HistoryState::open(handle));
            history::start_maintenance(handle);

            tray::create(handle)?;
            overlay::precreate_overlays(handle);
            // Without it, save and copy still work; only the confirmation is missing.
            if let Err(e) = toast::create(handle) {
                eprintln!("[freezr] could not create the toast window: {e}");
            }
            // Leftovers from a crash or a killed process, and the last copied GIF.
            if let Ok(cache) = handle.path().app_cache_dir() {
                std::thread::spawn(move || {
                    output::clean_dir(&output::temp_dir(&cache));
                    output::clean_copies(&cache);
                });
            }

            let launched_before = store
                .get(LAUNCHED_BEFORE_KEY)
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !launched_before {
                store.set(LAUNCHED_BEFORE_KEY, true);
                store.save()?;
                welcome::show(handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window hides it; the app keeps running in the tray.
            // Closing an overlay (for example ⌘W) cancels the capture instead.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN_WINDOW {
                    api.prevent_close();
                    let _ = window.hide();
                } else if window.label().starts_with("overlay-") {
                    api.prevent_close();
                    overlay::cancel(window.app_handle());
                }
            }
            if let WindowEvent::Destroyed = event {
                if window.label() == scroll::EDITOR_WINDOW {
                    scroll::editor_closed(window.app_handle());
                } else if window.label() == record::RESULT_WINDOW {
                    record::result_closed(window.app_handle());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            ipc::get_settings,
            ipc::set_settings,
            ipc::get_hotkeys,
            ipc::register_hotkey,
            ipc::pause_hotkeys,
            ipc::start_capture,
            ipc::cancel_capture,
            ipc::get_frozen_frame,
            ipc::get_window_rects,
            ipc::overlay_ready,
            ipc::overlay_painted,
            ipc::open_screen_recording_settings,
            ipc::restart_app,
            ipc::open_releases_page,
            ipc::screen_permission,
            ipc::request_screen_permission,
            ipc::close_window,
            ipc::overlay_failed,
            ipc::claim_selection,
            ipc::copy_text,
            ipc::copy_image,
            ipc::copy_image_text,
            ipc::recognize_words,
            ipc::recognize_screen_words,
            ipc::copy_selected_text,
            ipc::save_image,
            ipc::reveal_file,
            ipc::default_save_folder,
            ipc::start_scrolling_capture,
            ipc::capture_scroll_step,
            ipc::undo_scroll_step,
            ipc::finish_scrolling_capture,
            ipc::cancel_scrolling_capture,
            ipc::get_scroll_status,
            ipc::get_stitched_image,
            ipc::release_stitched_image,
            ipc::close_scroll_editor,
            ipc::start_recording,
            ipc::stop_recording,
            ipc::cancel_recording,
            ipc::get_recording_status,
            ipc::save_recording,
            ipc::copy_recording_file,
            ipc::history_list,
            ipc::history_usage,
            ipc::history_delete,
            ipc::history_undo_delete,
            ipc::history_purge,
            ipc::history_clear,
            ipc::history_copy,
            ipc::history_copy_text,
            ipc::history_save_as,
            ipc::history_reveal,
            ipc::history_open_in_editor,
            ipc::history_start_drag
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

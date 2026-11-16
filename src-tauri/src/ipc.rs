//! All `#[tauri::command]` handlers.

use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_store::StoreExt;

use crate::AppState;
use crate::hotkeys::{HotkeyAction, HotkeyStatus, Hotkeys};
use crate::settings::{SETTINGS_KEY, STORE_FILE, Settings};

/// Write settings to the store file on disk.
fn persist(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let store = app
        .store(STORE_FILE)
        .map_err(|e| format!("Could not open the settings file: {e}"))?;
    store.set(
        SETTINGS_KEY,
        serde_json::to_value(settings).map_err(|e| e.to_string())?,
    );
    store
        .save()
        .map_err(|e| format!("Could not save settings: {e}"))
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings.lock().expect("settings lock").clone()
}

/// Apply a partial update and persist it. Returns the full new settings.
/// Shortcuts are changed only through [`register_hotkey`].
#[tauri::command]
pub fn set_settings(app: AppHandle, patch: Value) -> Result<Settings, String> {
    if patch.get("shortcuts").is_some() {
        return Err("Change shortcuts with register_hotkey.".into());
    }
    let state = app.state::<AppState>();
    let mut current = state.settings.lock().map_err(|e| e.to_string())?;
    let next = current.merged(&patch)?;
    persist(&app, &next)?;

    #[cfg(target_os = "macos")]
    if next.advanced.show_dock_icon != current.advanced.show_dock_icon {
        crate::apply_dock_visibility(&app, next.advanced.show_dock_icon);
    }

    *current = next.clone();
    Ok(next)
}

/// Shortcut rows for Settings: current combo, default, and any start-up error.
#[tauri::command]
pub fn get_hotkeys(app: AppHandle) -> Result<Vec<HotkeyStatus>, String> {
    let settings = app.state::<AppState>();
    let settings = settings.settings.lock().map_err(|e| e.to_string())?;
    Ok(app.state::<Hotkeys>().status(&settings.shortcuts))
}

/// Register a new combo for an action, persist it, and resume hotkeys.
/// The error string is a human message for the Settings field.
#[tauri::command]
pub fn register_hotkey(
    app: AppHandle,
    action: HotkeyAction,
    combo: String,
) -> Result<Vec<HotkeyStatus>, String> {
    let state = app.state::<AppState>();
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    let hotkeys = app.state::<Hotkeys>();
    let normalized = hotkeys
        .change(&app, &settings.shortcuts, action, &combo)
        .map_err(|e| e.to_string())?;

    let mut next = settings.clone();
    next.shortcuts.set(action, normalized);
    persist(&app, &next)?;
    *settings = next;
    Ok(hotkeys.status(&settings.shortcuts))
}

/// Pause global hotkeys while a shortcut field is recording, resume after.
#[tauri::command]
pub fn pause_hotkeys(app: AppHandle, paused: bool) {
    app.state::<Hotkeys>().set_paused(&app, paused);
}

// ---------------------------------------------------------------------------
// Capture (step 03)

/// Same flow as the capture hotkey (tray item, UI button).
#[tauri::command]
pub fn start_capture(app: AppHandle) {
    crate::overlay::trigger_capture(&app);
}

/// Hide all overlays and free the frozen frames.
#[tauri::command]
pub fn cancel_capture(app: AppHandle) {
    crate::overlay::cancel(&app);
}

/// Metadata of the frozen frame for a display; the pixels come from
/// `freezr://localhost/frame/<display_id>`. `None` when nothing is frozen.
#[tauri::command]
pub fn get_frozen_frame(app: AppHandle, display_id: u32) -> Option<crate::overlay::FrameMeta> {
    crate::overlay::frozen_frame(&app, display_id)
}

/// The overlay drew its frame and can be shown.
#[tauri::command]
pub fn overlay_ready(app: AppHandle, display_id: u32, session: u64) {
    crate::overlay::overlay_ready(&app, display_id, session);
}

/// The overlay painted its first visible frame. Returns hotkey → paint in ms.
#[tauri::command]
pub fn overlay_painted(
    app: AppHandle,
    display_id: u32,
    session: u64,
    timings: crate::overlay::OverlayTimings,
) -> Option<f64> {
    crate::overlay::overlay_painted(&app, display_id, session, &timings)
}

/// macOS: open System Settings → Privacy & Security → Screen Recording.
#[tauri::command]
pub fn open_screen_recording_settings(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(
            "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
            None::<&str>,
        )
        .map_err(|e| format!("Could not open System Settings: {e}"))
}

/// Restart the app (needed on macOS after granting Screen Recording).
#[tauri::command]
pub fn restart_app(app: AppHandle) {
    app.restart();
}

/// The overlay could not load or draw its frame: cancel and tell the user.
#[tauri::command]
pub fn overlay_failed(app: AppHandle, message: String) {
    crate::overlay::fail_from_overlay(&app, &message);
}

/// A selection drag started on this display; the other overlays clear theirs.
#[tauri::command]
pub fn claim_selection(app: AppHandle, display_id: u32) {
    crate::overlay::claim_selection(&app, display_id);
}

/// Copy text to the clipboard (colour picker hex value).
#[tauri::command]
pub fn copy_text(text: String) -> Result<(), String> {
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(text))
        .map_err(|e| format!("Could not copy to the clipboard: {e}"))
}

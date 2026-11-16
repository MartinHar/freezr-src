//! All `#[tauri::command]` handlers.

use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_store::StoreExt;

use crate::AppState;
use crate::settings::{SETTINGS_KEY, STORE_FILE, Settings};

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings.lock().expect("settings lock").clone()
}

/// Apply a partial update and persist it. Returns the full new settings.
#[tauri::command]
pub fn set_settings(app: AppHandle, patch: Value) -> Result<Settings, String> {
    let state = app.state::<AppState>();
    let mut current = state.settings.lock().map_err(|e| e.to_string())?;
    let next = current.merged(&patch)?;

    let store = app
        .store(STORE_FILE)
        .map_err(|e| format!("Could not open the settings file: {e}"))?;
    store.set(
        SETTINGS_KEY,
        serde_json::to_value(&next).map_err(|e| e.to_string())?,
    );
    store
        .save()
        .map_err(|e| format!("Could not save settings: {e}"))?;

    #[cfg(target_os = "macos")]
    if next.advanced.show_dock_icon != current.advanced.show_dock_icon {
        crate::apply_dock_visibility(&app, next.advanced.show_dock_icon);
    }

    *current = next.clone();
    Ok(next)
}

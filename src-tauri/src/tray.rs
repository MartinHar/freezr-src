//! Tray (Windows) / menu bar (macOS) icon and its menu.

use tauri::AppHandle;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;

use crate::{MainTab, show_main_window};

const NEW_CAPTURE: &str = "new_capture";
const SHOW_HISTORY: &str = "show_history";
const SETTINGS: &str = "settings";
const QUIT: &str = "quit";

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let new_capture = MenuItem::with_id(app, NEW_CAPTURE, "New capture", true, None::<&str>)?;
    let show_history = MenuItem::with_id(app, SHOW_HISTORY, "Show history", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, SETTINGS, "Settings…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, QUIT, "Quit Freezr", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let separator2 = PredefinedMenuItem::separator(app)?;

    let menu = Menu::with_items(
        app,
        &[
            &new_capture,
            &separator,
            &show_history,
            &settings,
            &separator2,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Freezr")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            NEW_CAPTURE => crate::overlay::trigger_capture(app),
            SHOW_HISTORY => show_main_window(app, MainTab::History),
            SETTINGS => show_main_window(app, MainTab::Settings),
            QUIT => app.exit(0),
            _ => {}
        });

    // macOS: one-colour template image, tinted by the system for light/dark menu bars.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .icon(tauri::include_image!("icons/tray-template.png"))
            .icon_as_template(true);
    }
    // Windows: the full-colour app icon (template images are a macOS concept).
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

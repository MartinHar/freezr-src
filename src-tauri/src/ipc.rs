//! All `#[tauri::command]` handlers.

use std::path::PathBuf;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_store::StoreExt;

use crate::AppState;
use crate::hotkeys::{HotkeyAction, HotkeyStatus, Hotkeys};
use crate::output::{self, RgbaImage};
use crate::settings::{ImageFormat, SETTINGS_KEY, STORE_FILE, Settings};
use crate::toast;

/// Write settings to the store file on disk.
fn persist(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let store = app.store(STORE_FILE).map_err(|e| {
        format!("Freezr could not open its settings file. Restart Freezr and try again. ({e})")
    })?;
    store.set(
        SETTINGS_KEY,
        serde_json::to_value(settings).map_err(|e| e.to_string())?,
    );
    store
        .save()
        .map_err(|e| format!("Freezr could not save your settings. Check that the disk has free space and try again. ({e})"))
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings.lock().expect("settings lock").clone()
}

/// Payload: the new accent colour (`#rrggbb`) or `null` for the default.
pub const ACCENT_CHANGED_EVENT: &str = "accent-changed";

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
        if !next.advanced.show_dock_icon {
            // Hiding the Dock icon deactivates the app, which sends the
            // Settings window behind other apps: bring it back once the
            // change has taken effect.
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(150));
                crate::refocus_main_window(&app);
            });
        }
    }

    if next.appearance.accent != current.appearance.accent {
        // Every window (overlays are kept alive) recolours at once.
        let _ = app.emit(ACCENT_CHANGED_EVENT, next.appearance.accent.clone());
    }

    let retention_changed = next.history.retention != current.history.retention;
    *current = next.clone();
    drop(current);
    if retention_changed {
        crate::history::prune_now(&app);
    }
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
/// Window rectangles for an overlay that loaded late (SPEC F13).
#[tauri::command]
pub fn get_window_rects(app: AppHandle, display_id: u32) -> Option<crate::overlay::WindowRects> {
    crate::overlay::window_rects(&app, display_id)
}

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

/// System Settings → Privacy & Security → Screen Recording.
const SCREEN_RECORDING_URL: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

/// macOS: open System Settings → Privacy & Security → Screen Recording, in front.
#[tauri::command]
pub fn open_screen_recording_settings(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(macos_settings::open_in_front(SCREEN_RECORDING_URL));
        })
        .map_err(|e| format!("Freezr could not open System Settings. Open System Settings yourself: Privacy & Security → Screen Recording. ({e})"))?;
        rx.recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "Freezr could not open System Settings. Open System Settings yourself: Privacy & Security → Screen Recording.".to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_url(SCREEN_RECORDING_URL, None::<&str>)
            .map_err(|e| format!("Freezr could not open System Settings. Open System Settings yourself: Privacy & Security → Screen Recording. ({e})"))
    }
}

/// The project's GitHub Releases page (Settings → Advanced). Fixed: the
/// frontend cannot open other addresses through this command.
pub const RELEASES_URL: &str = "https://github.com/MartinHar/freezr/releases";

/// Open the Releases page in the default browser. Freezr itself makes no
/// network request; it never checks for updates.
#[tauri::command]
pub fn open_releases_page(app: AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(RELEASES_URL, None::<&str>)
        .map_err(|e| {
            format!("Freezr could not open your browser. The releases are at {RELEASES_URL} ({e})")
        })
}

#[cfg(target_os = "macos")]
mod macos_settings {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool, Sel};
    use objc2::sel;
    use objc2_foundation::NSString;

    const SYSTEM_SETTINGS: &str = "com.apple.systempreferences";

    fn class(name: &std::ffi::CStr) -> Result<&'static AnyClass, String> {
        AnyClass::get(name).ok_or_else(|| format!("{name:?} is missing"))
    }

    /// Open `url` with NSWorkspace and bring System Settings to the front.
    /// Since macOS 14 an app may only activate another app if it yields
    /// activation to it first; without that, System Settings opens behind.
    /// Must run on the main thread.
    pub fn open_in_front(url: &str) -> Result<(), String> {
        let bundle_id = NSString::from_str(SYSTEM_SETTINGS);
        let url_text = NSString::from_str(url);
        // SAFETY: AppKit calls on the main thread with live objects.
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class(c"NSApplication")?, sharedApplication];
            let yield_sel: Sel = sel!(yieldActivationToApplicationWithBundleIdentifier:);
            let can_yield: Bool = msg_send![ns_app, respondsToSelector: yield_sel];
            if can_yield.as_bool() {
                let _: () = msg_send![
                    ns_app,
                    yieldActivationToApplicationWithBundleIdentifier: &*bundle_id
                ];
            }
            let ns_url: *mut AnyObject = msg_send![class(c"NSURL")?, URLWithString: &*url_text];
            if ns_url.is_null() {
                return Err("Freezr could not open System Settings. Open System Settings yourself: Privacy & Security → Screen Recording.".into());
            }
            let workspace: *mut AnyObject = msg_send![class(c"NSWorkspace")?, sharedWorkspace];
            let opened: Bool = msg_send![workspace, openURL: ns_url];
            if !opened.as_bool() {
                return Err("macOS could not open System Settings.".into());
            }
        }
        Ok(())
    }
}

/// Screen Recording permission for the welcome window: "granted", "denied"
/// or "notNeeded" (Windows).
#[tauri::command]
pub fn screen_permission(state: State<'_, crate::overlay::CaptureState>) -> &'static str {
    crate::welcome::permission_label(state.permission(), crate::welcome::NEEDS_PERMISSION)
}

/// Ask for Screen Recording permission (system prompt the first time on
/// macOS); returns the state right after asking.
#[tauri::command]
pub fn request_screen_permission(state: State<'_, crate::overlay::CaptureState>) -> &'static str {
    crate::welcome::permission_label(state.request_permission(), crate::welcome::NEEDS_PERMISSION)
}

/// Close the calling window (welcome and permission windows: their button
/// and Esc). Other windows have their own close logic, so they are ignored.
#[tauri::command]
pub fn close_window(window: tauri::WebviewWindow) {
    if crate::welcome::closable_by_frontend(window.label()) {
        let _ = window.close();
    }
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
    set_clipboard_text(text)
}

fn set_clipboard_text(text: String) -> Result<(), String> {
    arboard::Clipboard::new()
        .and_then(|mut c| c.set_text(text))
        .map_err(|e| {
            format!("Freezr could not copy to the clipboard. Try again, or save it instead. ({e})")
        })
}

/// Text recognition on a background thread (it takes 0.1–2 s). Gives the
/// image back for history.
async fn recognize(image: RgbaImage) -> Result<(RgbaImage, String), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let text = crate::ocr::recognize_text(&image);
        (image, text)
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|(image, text)| text.map(|t| (image, t)).map_err(|e| e.to_string()))
}

// ---------------------------------------------------------------------------
// Output (step 06)
//
// The overlay sends the flattened image as a raw binary body (RGBA bytes) with
// its size and display in headers. No base64, no JSON for the pixels.

/// The flattened image and the display it came from.
fn read_image(request: &tauri::ipc::Request<'_>) -> Result<(RgbaImage, Option<u32>), String> {
    let header =
        |name: &str| -> Option<&str> { request.headers().get(name).and_then(|v| v.to_str().ok()) };
    let number = |name: &str| -> Result<u32, String> {
        header(name).and_then(|v| v.parse().ok()).ok_or_else(|| {
            format!("The image could not be prepared (missing {name}). Take the capture again.")
        })
    };
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The image could not be prepared. Take the capture again.".into());
    };
    let image = RgbaImage::new(number("x-width")?, number("x-height")?, bytes.clone())
        .map_err(|e| e.to_string())?;
    let display = header("x-display").and_then(|v| v.parse().ok());
    Ok((image, display))
}

/// Close the window the image came from (overlays, or the scrolling capture
/// editor) and confirm with a toast on the captured display.
fn finish_with_toast(
    app: &AppHandle,
    from: &tauri::WebviewWindow,
    display: Option<u32>,
    payload: toast::ToastPayload,
) {
    let all = crate::overlay::known_displays(app);
    let shown_on = display.and_then(|id| all.iter().find(|d| d.id == id));
    if from.label() == crate::scroll::EDITOR_WINDOW {
        crate::scroll::close_editor(app);
    } else {
        crate::overlay::cancel(app);
    }
    toast::show(app, shown_on, &all, payload);
}

/// Settings → Saving → standard size: scale down by the display's scale.
fn sized_for_saving(
    app: &AppHandle,
    image: RgbaImage,
    display: Option<u32>,
    saving: &crate::settings::Saving,
) -> RgbaImage {
    if !saving.standard_size {
        return image;
    }
    let scale = display
        .and_then(|id| {
            crate::overlay::known_displays(app)
                .into_iter()
                .find(|d| d.id == id)
        })
        .map_or(1.0, |d| d.scale_factor);
    image.into_standard_size(scale)
}

fn saving_settings(app: &AppHandle) -> Result<crate::settings::Saving, String> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().map_err(|e| e.to_string())?;
    Ok(settings.saving.clone())
}

/// The folder Save writes to when none is configured: `Pictures/Freezr`.
fn default_folder(app: &AppHandle) -> PathBuf {
    app.path()
        .picture_dir()
        .or_else(|_| app.path().home_dir().map(|h| h.join("Pictures")))
        .unwrap_or_else(|_| std::env::temp_dir())
        .join(output::FOLDER_NAME)
}

fn save_folder(app: &AppHandle, saving: &crate::settings::Saving) -> PathBuf {
    saving
        .directory
        .as_ref()
        .map(PathBuf::from)
        .unwrap_or_else(|| default_folder(app))
}

/// Add the copied / saved image to history (background; never fails the capture).
fn record_in_history(
    app: &AppHandle,
    from: &tauri::WebviewWindow,
    image: RgbaImage,
    saved: Option<PathBuf>,
) {
    let kind = if from.label() == crate::scroll::EDITOR_WINDOW {
        crate::scroll::editor_kind(app)
    } else {
        crate::history::Kind::Image
    };
    crate::history::record(app, crate::history::Capture::Image { image, kind }, saved);
}

/// Copy the flattened image to the clipboard, close the overlay, show a toast.
/// On error the overlay stays open and the message is shown there.
#[tauri::command]
pub async fn copy_image(
    app: AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let (image, display) = read_image(&request)?;
    let saving = saving_settings(&app)?;
    let image = sized_for_saving(&app, image, display, &saving);
    output::copy_image(&image, saving.format, saving.jpg_quality).map_err(|e| e.to_string())?;
    record_in_history(&app, &window, image, None);
    finish_with_toast(
        &app,
        &window,
        display,
        toast::ToastPayload {
            message: "Copied to clipboard".into(),
            reveal_path: None,
        },
    );
    Ok(())
}

/// Copy the text in the flattened image (SPEC F12), close the overlay or
/// editor window, show a toast. The image is recorded in history like a copy.
/// No text found (or an error): the message is shown and the window stays.
#[tauri::command]
pub async fn copy_image_text(
    app: AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let (image, display) = read_image(&request)?;
    let (image, text) = recognize(image).await?;
    set_clipboard_text(text)?;
    let saving = saving_settings(&app)?;
    let image = sized_for_saving(&app, image, display, &saving);
    record_in_history(&app, &window, image, None);
    finish_with_toast(
        &app,
        &window,
        display,
        toast::ToastPayload {
            message: "Text copied".into(),
            reveal_path: None,
        },
    );
    Ok(())
}

/// The words on a frozen display, by row in reading order, with boxes in the
/// image's pixels (text selection, SPEC F12). No text: an empty list.
#[tauri::command]
pub async fn recognize_words(
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<Vec<crate::ocr::Word>>, String> {
    let (image, _) = read_image(&request)?;
    tauri::async_runtime::spawn_blocking(move || crate::ocr::recognize_words(&image))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// The words on a frozen display, read in Rust from the captured frame
/// (started at freeze time with the "Copy text" hotkey). `None` when the
/// frame is not held here; the overlay then sends the pixels itself.
#[tauri::command]
pub async fn recognize_screen_words(
    app: AppHandle,
    display_id: crate::capture::DisplayId,
) -> Result<Option<Vec<Vec<crate::ocr::Word>>>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::overlay::screen_words(&app, display_id))
        .await
        .map_err(|e| e.to_string())?
        .transpose()
}

/// Copy the text the user selected on the frozen screen (header `x-text`,
/// percent-encoded), record the area around it in history, close the
/// overlay and confirm with a toast.
#[tauri::command]
pub async fn copy_selected_text(
    app: AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let text = request
        .headers()
        .get("x-text")
        .and_then(|v| v.to_str().ok())
        .and_then(percent_decode)
        .filter(|t| !t.trim().is_empty())
        .ok_or("Select some text first.")?;
    let (image, display) = read_image(&request)?;
    set_clipboard_text(text)?;
    let saving = saving_settings(&app)?;
    let image = sized_for_saving(&app, image, display, &saving);
    record_in_history(&app, &window, image, None);
    finish_with_toast(
        &app,
        &window,
        display,
        toast::ToastPayload {
            message: "Text copied".into(),
            reveal_path: None,
        },
    );
    Ok(())
}

/// Decode `encodeURIComponent` output (UTF-8 `%XX` escapes).
fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod percent_tests {
    use super::percent_decode;

    #[test]
    fn decodes_encode_uri_component_output() {
        assert_eq!(
            percent_decode("Hello%20world").as_deref(),
            Some("Hello world")
        );
        assert_eq!(
            percent_decode("a%0Ab%20%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82").as_deref(),
            Some("a\nb привет")
        );
        assert_eq!(percent_decode("100%25").as_deref(), Some("100%"));
        assert_eq!(percent_decode("bad%2"), None);
        assert_eq!(percent_decode("%FF"), None);
    }
}

/// Save the flattened image. With the header `x-save-as: 1` a native dialog
/// asks for the path first; cancelling it returns `None` and keeps the overlay.
/// On success the overlay closes and a toast offers "Show".
#[tauri::command]
pub async fn save_image(
    app: AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let (image, display) = read_image(&request)?;
    let saving = saving_settings(&app)?;
    let image = sized_for_saving(&app, image, display, &saving);
    let folder = save_folder(&app, &saving);
    let save_as = request
        .headers()
        .get("x-save-as")
        .is_some_and(|v| v.as_bytes() == b"1");

    let path = if save_as {
        let Some(chosen) = choose_save_path(&app, &folder, &saving, display) else {
            return Ok(None);
        };
        output::save_as(&chosen, &image, saving.format, saving.jpg_quality)
    } else {
        let now = chrono::Local::now().naive_local();
        output::save_in_folder(&folder, now, &image, saving.format, saving.jpg_quality)
    }
    .map_err(|e| e.to_string())?;

    let shown_folder = output::display_path(
        path.parent().unwrap_or(&folder),
        app.path().home_dir().ok().as_deref(),
    );
    let mut message = format!("Saved to {shown_folder}");
    if saving.also_copy {
        match output::copy_image(&image, saving.format, saving.jpg_quality) {
            Ok(()) => message.push_str(" and copied"),
            // The file is safe, so the overlay still closes; say what failed.
            Err(_) => message.push_str(" (could not copy to the clipboard)"),
        }
    }
    let path_text = path.to_string_lossy().into_owned();
    record_in_history(&app, &window, image, Some(path));
    finish_with_toast(
        &app,
        &window,
        display,
        toast::ToastPayload {
            message,
            reveal_path: Some(path_text.clone()),
        },
    );
    Ok(Some(path_text))
}

/// Native "Save as…" dialog. The overlays step down while it is open.
fn choose_save_path(
    app: &AppHandle,
    folder: &std::path::Path,
    saving: &crate::settings::Saving,
    display: Option<u32>,
) -> Option<PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let now = chrono::Local::now().naive_local();
    let name = format!("{}.{}", output::file_stem(now), saving.format.extension());
    let mut dialog = app
        .dialog()
        .file()
        .set_file_name(name)
        .set_title("Save screenshot");
    if folder.is_dir() {
        dialog = dialog.set_directory(folder);
    }
    dialog = match saving.format {
        ImageFormat::Png => dialog
            .add_filter("PNG image", &["png"])
            .add_filter("JPG image", &["jpg", "jpeg"]),
        ImageFormat::Jpg => dialog
            .add_filter("JPG image", &["jpg", "jpeg"])
            .add_filter("PNG image", &["png"]),
    };
    crate::overlay::set_lowered(app, true, None);
    let chosen = dialog.blocking_save_file();
    crate::overlay::set_lowered(app, false, display);
    chosen.and_then(|p| p.into_path().ok())
}

/// "Show" in the save toast: reveal the file in Finder / Explorer.
#[tauri::command]
pub fn reveal_file(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    toast::hide(&app);
    app.opener().reveal_item_in_dir(&path).map_err(|e| {
        format!("Freezr could not show the file. It may have been moved or deleted. ({e})")
    })
}

/// Where Save writes when no folder is set (shown in Settings → Saving).
#[tauri::command]
pub fn default_save_folder(app: AppHandle) -> String {
    default_folder(&app).to_string_lossy().into_owned()
}

// ---------------------------------------------------------------------------
// Scrolling capture (step 07)

/// Leave the overlay and enter scroll mode for `region` (device pixels of the
/// display's frame). The first frame is taken right away.
#[tauri::command]
pub fn start_scrolling_capture(
    app: AppHandle,
    region: crate::scroll::Region,
) -> Result<(), String> {
    crate::scroll::start(&app, region)
}

/// Capture the next step (same as Space).
#[tauri::command]
pub fn capture_scroll_step(app: AppHandle) {
    crate::scroll::step(&app);
}

/// Remove the last step (same as Backspace).
#[tauri::command]
pub fn undo_scroll_step(app: AppHandle) {
    crate::scroll::undo(&app);
}

/// Finish and open the stitched image in the editor (same as Enter). The image
/// stays in memory and is served at `freezr://localhost/scroll/result`.
#[tauri::command]
pub fn finish_scrolling_capture(app: AppHandle) {
    crate::scroll::finish(&app);
}

/// Leave scroll mode and drop the steps (same as Esc).
#[tauri::command]
pub fn cancel_scrolling_capture(app: AppHandle) {
    crate::scroll::cancel(&app);
}

/// Current state for the panel (it may load after the first `scroll-status`).
#[tauri::command]
pub fn get_scroll_status(app: AppHandle) -> Option<crate::scroll::ScrollStatus> {
    crate::scroll::status(&app)
}

/// Size of the finished image for the editor window.
#[tauri::command]
pub fn get_stitched_image(app: AppHandle) -> Option<crate::scroll::StitchedMeta> {
    crate::scroll::stitched(&app)
}

/// The editor window has drawn the image: free the Rust copy.
#[tauri::command]
pub fn release_stitched_image(app: AppHandle, version: u64) {
    crate::scroll::release_stitched(&app, version);
}

/// Close the scrolling capture editor without saving (Esc).
#[tauri::command]
pub fn close_scroll_editor(app: AppHandle) {
    crate::scroll::close_editor(&app);
}

// ---------------------------------------------------------------------------
// GIF recording (step 08)

/// Options of `start_recording`; missing values come from the settings.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RecordOptions {
    pub fps: Option<u32>,
}

/// Leave the overlay and record `region` (device pixels of the display's frame).
#[tauri::command]
pub fn start_recording(
    app: AppHandle,
    region: crate::capture::Region,
    options: Option<RecordOptions>,
) -> Result<(), String> {
    crate::record::start(&app, region, options.unwrap_or_default().fps)
}

/// Stop and encode (same as the record hotkey while recording).
#[tauri::command]
pub fn stop_recording(app: AppHandle) {
    crate::record::stop(&app);
}

/// Discard the recording (while recording, encoding, or after).
#[tauri::command]
pub fn cancel_recording(app: AppHandle) {
    crate::record::cancel(&app);
}

#[tauri::command]
pub fn get_recording_status(app: AppHandle) -> crate::record::RecordStatus {
    crate::record::status(&app)
}

/// Save the GIF to the save folder, or with `saveAs` to a path chosen in a
/// native dialog (`None` when the dialog is cancelled).
#[tauri::command]
pub async fn save_recording(app: AppHandle, save_as: bool) -> Result<Option<String>, String> {
    let saving = saving_settings(&app)?;
    let folder = save_folder(&app, &saving);
    let chosen = if save_as {
        use tauri_plugin_dialog::DialogExt;
        let name = format!(
            "{}.gif",
            crate::record::file_stem(chrono::Local::now().naive_local())
        );
        let mut dialog = app
            .dialog()
            .file()
            .set_file_name(name)
            .set_title("Save recording")
            .add_filter("GIF animation", &["gif"]);
        if folder.is_dir() {
            dialog = dialog.set_directory(&folder);
        }
        match dialog.blocking_save_file().and_then(|p| p.into_path().ok()) {
            Some(p) => Some(p),
            None => return Ok(None),
        }
    } else {
        None
    };
    crate::record::save(&app, &folder, chosen).map(|p| Some(p.to_string_lossy().into_owned()))
}

/// Put the GIF on the clipboard as a file.
#[tauri::command]
pub async fn copy_recording_file(app: AppHandle) -> Result<(), String> {
    crate::record::copy_file(&app)
}

// ---------------------------------------------------------------------------
// History (step 09)

use crate::history::{self, Changed, HistoryState, store as hstore};

/// One page of the history grid, newest first.
#[tauri::command]
pub fn history_list(
    state: State<'_, HistoryState>,
    query: hstore::ListQuery,
) -> Result<hstore::ListPage, String> {
    state.with(|s| s.list(&query))
}

#[tauri::command]
pub fn history_usage(state: State<'_, HistoryState>) -> Result<hstore::Usage, String> {
    state.with(|s| s.usage())
}

/// Hide items at once (soft delete). The History tab shows Undo for 5 s,
/// then calls `history_purge`.
#[tauri::command]
pub fn history_delete(app: AppHandle, ids: Vec<i64>) -> Result<Vec<i64>, String> {
    let removed = app
        .state::<HistoryState>()
        .with(|s| s.soft_delete(&ids, history::now_ms()))?;
    history::emit_changed(
        &app,
        Changed {
            added: None,
            removed: removed.clone(),
        },
    );
    Ok(removed)
}

#[tauri::command]
pub fn history_undo_delete(app: AppHandle, ids: Vec<i64>) -> Result<Vec<i64>, String> {
    let restored = app.state::<HistoryState>().with(|s| s.undo_delete(&ids))?;
    history::emit_changed(&app, Changed::default());
    Ok(restored)
}

/// The Undo time is over: remove the files of these soft-deleted items.
#[tauri::command]
pub fn history_purge(state: State<'_, HistoryState>, ids: Vec<i64>) -> Result<(), String> {
    state.with(|s| s.purge(Some(&ids))).map(|_| ())
}

#[tauri::command]
pub fn history_clear(app: AppHandle) -> Result<(), String> {
    app.state::<HistoryState>().with(|s| s.clear())?;
    if let Ok(cache) = app.path().app_cache_dir() {
        output::clean_copies(&cache);
    }
    history::emit_changed(&app, Changed::default());
    Ok(())
}

#[tauri::command]
pub async fn history_copy(app: AppHandle, id: i64) -> Result<(), String> {
    history::copy(&app, id)
}

/// Copy the text in a stored capture (SPEC F12).
#[tauri::command]
pub async fn history_copy_text(app: AppHandle, id: i64) -> Result<(), String> {
    let image = history::load_for_text(&app, id)?;
    let (_, text) = recognize(image).await?;
    set_clipboard_text(text)
}

/// "Save as…": one item asks for a file name, several ask for a folder.
/// Resolves with the number of files written (0 when the dialog was cancelled).
#[tauri::command]
pub async fn history_save_as(app: AppHandle, ids: Vec<i64>) -> Result<usize, String> {
    use tauri_plugin_dialog::DialogExt;
    let saving = saving_settings(&app)?;
    let folder = save_folder(&app, &saving);
    match ids.as_slice() {
        [] => Ok(0),
        [id] => {
            let item = app
                .state::<HistoryState>()
                .with(|s| s.get(*id))?
                .ok_or("This capture is no longer in history.")?;
            let name = history::suggested_name(&item);
            let mut dialog = app
                .dialog()
                .file()
                .set_file_name(&name)
                .set_title("Save capture");
            dialog = if item.kind == history::Kind::Gif {
                dialog.add_filter("GIF animation", &["gif"])
            } else {
                dialog
                    .add_filter("PNG image", &["png"])
                    .add_filter("JPG image", &["jpg", "jpeg"])
            };
            if folder.is_dir() {
                dialog = dialog.set_directory(&folder);
            }
            match dialog.blocking_save_file().and_then(|p| p.into_path().ok()) {
                Some(dest) => history::save_item_to(&app, *id, &dest).map(|_| 1),
                None => Ok(0),
            }
        }
        many => {
            let mut dialog = app.dialog().file().set_title("Save captures to folder");
            if folder.is_dir() {
                dialog = dialog.set_directory(&folder);
            }
            match dialog
                .blocking_pick_folder()
                .and_then(|p| p.into_path().ok())
            {
                Some(dest) => history::save_items_to_folder(&app, many, &dest),
                None => Ok(0),
            }
        }
    }
}

/// Show the item in Finder / Explorer (the saved copy if there is one).
#[tauri::command]
pub fn history_reveal(app: AppHandle, id: i64) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let path = history::reveal_target(&app, id)?;
    app.opener().reveal_item_in_dir(&path).map_err(|e| {
        format!("Freezr could not show the file. It may have been moved or deleted. ({e})")
    })
}

/// Open a stored image in the editor window as a new capture.
#[tauri::command]
pub async fn history_open_in_editor(app: AppHandle, id: i64) -> Result<(), String> {
    let (kind, image) = history::load_for_editor(&app, id)?;
    crate::scroll::open_image(&app, image, kind)
}

/// Start a native file drag of a history item (drop it into Jira, Slack, a
/// browser upload field). Called on mouse drag from the card; the OS drag
/// runs on the main thread.
#[tauri::command]
pub fn history_start_drag(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: i64,
) -> Result<(), String> {
    let (file, thumb) = history::drag_files(&app, id)?;
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let result = drag::start_drag(
                &target,
                drag::DragItem::Files(vec![file]),
                drag::Image::File(thumb),
                |_, _| {},
                drag::Options::default(),
            );
            if let Err(e) = result {
                eprintln!("[freezr] drag: {e:?}");
            }
        })
        .map_err(|e| e.to_string())
}

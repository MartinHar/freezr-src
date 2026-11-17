//! Small always-on-top toast window ("Copied to clipboard", "Saved to … Show").
//!
//! After save / copy the overlay closes (SPEC F10), so the confirmation cannot
//! live in the overlay. This window is created hidden at start-up, placed at
//! the bottom centre of the display that was captured, shown without taking
//! focus, and hidden again after a few seconds.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::capture::{DisplayInfo, Rect};

pub const TOAST_WINDOW: &str = "toast";
/// Logical size of the toast window (the pill inside is centred).
pub const WIDTH: f64 = 460.0;
pub const HEIGHT: f64 = 64.0;
/// Distance from the bottom edge of the display, logical pixels.
const MARGIN: f64 = 72.0;

/// Shown time: short for plain messages (SPEC §4a rule 5), longer with an action.
const PLAIN: Duration = Duration::from_millis(2200);
const WITH_ACTION: Duration = Duration::from_millis(4500);

/// Each toast gets a number; a hide timer only hides its own toast.
static GENERATION: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToastPayload {
    pub message: String,
    /// File to reveal with the "Show" button.
    pub reveal_path: Option<String>,
}

/// Logical rectangle of the toast on `display`: centred, near the bottom.
pub fn toast_rect(display: &DisplayInfo) -> Rect {
    let d = &display.logical;
    Rect {
        x: (d.x + (d.width - WIDTH) / 2.0).round(),
        y: (d.y + d.height - HEIGHT - MARGIN).round(),
        width: WIDTH,
        height: HEIGHT,
    }
}

/// Create the hidden toast window (once, at start-up).
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(TOAST_WINDOW).is_some() {
        return Ok(());
    }
    let builder =
        WebviewWindowBuilder::new(app, TOAST_WINDOW, WebviewUrl::App("index.html".into()))
            .title("Freezr")
            .inner_size(WIDTH, HEIGHT)
            .decorations(false)
            .resizable(false)
            .skip_taskbar(true)
            .always_on_top(true)
            .visible_on_all_workspaces(true)
            .shadow(false)
            .focused(false)
            .visible(false)
            .transparent(true);
    #[cfg(target_os = "macos")]
    let builder = builder.accept_first_mouse(true);
    let window = builder.build()?;
    platform::prepare(&window);
    Ok(())
}

/// Show `message` on `display` (or where the window last was).
pub fn show(
    app: &AppHandle,
    display: Option<&DisplayInfo>,
    all: &[DisplayInfo],
    payload: ToastPayload,
) {
    let Some(window) = app.get_webview_window(TOAST_WINDOW) else {
        eprintln!("[freezr] toast window missing: {}", payload.message);
        return;
    };
    if let Some(display) = display {
        place(&window, display, all);
    }
    let duration = if payload.reveal_path.is_some() {
        WITH_ACTION
    } else {
        PLAIN
    };
    let _ = window.emit_to(TOAST_WINDOW, "toast", payload);
    platform::show(&window);

    let generation = GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(duration);
        if GENERATION.load(Ordering::SeqCst) == generation {
            hide(&app);
        }
    });
}

pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(TOAST_WINDOW) {
        let _ = window.hide();
    }
}

fn place(window: &WebviewWindow, display: &DisplayInfo, all: &[DisplayInfo]) {
    place_rect(window, display, all, toast_rect(display));
}

/// Put a helper window on `rect` (global logical points) of `display`.
/// Mixed-scale safe on macOS (Cocoa frame) and Windows (physical pixels).
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub fn place_rect(window: &WebviewWindow, display: &DisplayInfo, all: &[DisplayInfo], rect: Rect) {
    #[cfg(target_os = "macos")]
    {
        let primary = crate::capture::primary_height(all).unwrap_or(display.logical.height);
        let info = DisplayInfo::from_logical(0, rect, display.scale_factor);
        crate::overlay::platform::set_frame(window, info.cocoa_frame(primary));
    }
    #[cfg(target_os = "windows")]
    {
        use tauri::{PhysicalPosition, PhysicalSize};
        let s = display.scale_factor;
        let (ox, oy) = display.physical_origin;
        let x = ox + ((rect.x - display.logical.x) * s).round() as i32;
        let y = oy + ((rect.y - display.logical.y) * s).round() as i32;
        let _ = window.set_position(PhysicalPosition::new(x, y));
        let _ = window.set_size(PhysicalSize::new(
            (rect.width * s).round() as u32,
            (rect.height * s).round() as u32,
        ));
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        use tauri::{LogicalPosition, LogicalSize};
        let _ = window.set_position(LogicalPosition::new(rect.x, rect.y));
        let _ = window.set_size(LogicalSize::new(rect.width, rect.height));
    }
}

#[cfg(target_os = "macos")]
pub(crate) mod platform {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    use tauri::WebviewWindow;

    /// NSStatusWindowLevel: above normal and floating windows.
    const STATUS_LEVEL: isize = 25;
    const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const STATIONARY: usize = 1 << 4;
    const IGNORES_CYCLE: usize = 1 << 6;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;

    /// Keep the window visible when the app hides itself after a capture
    /// (`canHide = NO`), above other windows, on every Space.
    pub fn prepare(window: &WebviewWindow) {
        let Ok(ns_window) = window.ns_window() else {
            return;
        };
        let ptr = ns_window as usize;
        let _ = window.run_on_main_thread(move || {
            let ns_window = ptr as *mut AnyObject;
            // SAFETY: a live NSWindow owned by Tauri; called on the main thread.
            unsafe {
                let _: () = msg_send![ns_window, setLevel: STATUS_LEVEL];
                let _: () = msg_send![ns_window, setCanHide: false];
                let _: () = msg_send![
                    ns_window,
                    setCollectionBehavior: CAN_JOIN_ALL_SPACES
                        | STATIONARY
                        | IGNORES_CYCLE
                        | FULL_SCREEN_AUXILIARY
                ];
                let _: () = msg_send![ns_window, setHasShadow: false];
            }
        });
    }

    /// Show without activating the app or taking keyboard focus.
    pub fn show(window: &WebviewWindow) {
        let Ok(ns_window) = window.ns_window() else {
            return;
        };
        let ptr = ns_window as usize;
        let _ = window.run_on_main_thread(move || {
            // SAFETY: a live NSWindow owned by Tauri; called on the main thread.
            unsafe {
                let _: () = msg_send![ptr as *mut AnyObject, orderFrontRegardless];
            }
        });
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) mod platform {
    use tauri::WebviewWindow;

    pub fn prepare(_window: &WebviewWindow) {}

    /// The window was built with `focused(false)`, so showing it does not
    /// take focus from the app the user returns to.
    pub fn show(window: &WebviewWindow) {
        let _ = window.show();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toast_sits_bottom_centre_of_its_display() {
        let display = DisplayInfo::from_logical(
            7,
            Rect {
                x: 1728.0,
                y: -200.0,
                width: 2304.0,
                height: 1296.0,
            },
            2.0,
        );
        let r = toast_rect(&display);
        assert_eq!(r.width, WIDTH);
        assert_eq!(r.x, 1728.0 + (2304.0 - WIDTH) / 2.0);
        assert_eq!(r.y + r.height, -200.0 + 1296.0 - MARGIN);
    }
}

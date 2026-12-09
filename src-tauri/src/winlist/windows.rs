//! Windows window list: `EnumWindows` (top-level windows, front to back),
//! keeping visible, not minimised, not cloaked app windows of other
//! processes. Bounds are the DWM extended frame (the visible window without
//! the invisible resize border), in physical pixels.

use windows::Win32::Foundation::{HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{
    DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute,
};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GWL_EXSTYLE, GetClassNameW, GetWindowLongW, GetWindowThreadProcessId, IsIconic,
    IsWindowVisible, WS_EX_TOOLWINDOW,
};
use windows::core::BOOL;

use super::Bounds;

/// Desktop and taskbar windows.
const SKIPPED_CLASSES: [&str; 4] = [
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
];

struct Search {
    own_pid: u32,
    found: Vec<Bounds>,
}

fn class_name(hwnd: HWND) -> String {
    let mut buf = [0u16; 64];
    // SAFETY: valid buffer; a stale handle just returns 0.
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

/// Bounds of `hwnd` if it is an app window worth offering.
fn app_window(hwnd: HWND, own_pid: u32) -> Option<Bounds> {
    // SAFETY: plain queries on a window handle from EnumWindows; a window
    // that closed meanwhile makes them fail, which skips it.
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == own_pid {
            return None;
        }
        // Windows of other virtual desktops and suspended UWP apps are "cloaked".
        let mut cloaked = 0u32;
        if DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            size_of::<u32>() as u32,
        )
        .is_ok()
            && cloaked != 0
        {
            return None;
        }
        let mut r = RECT::default();
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut r as *mut RECT).cast(),
            size_of::<RECT>() as u32,
        )
        .ok()?;
        if r.right <= r.left || r.bottom <= r.top {
            return None;
        }
        if SKIPPED_CLASSES.contains(&class_name(hwnd).as_str()) {
            return None;
        }
        Some(Bounds {
            x: f64::from(r.left),
            y: f64::from(r.top),
            width: f64::from(r.right - r.left),
            height: f64::from(r.bottom - r.top),
        })
    }
}

unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: `lparam` is the `&mut Search` passed to EnumWindows below,
    // alive for the whole (synchronous) enumeration.
    let search = unsafe { &mut *(lparam.0 as *mut Search) };
    if let Some(b) = app_window(hwnd, search.own_pid) {
        search.found.push(b);
    }
    BOOL(1)
}

pub fn list() -> Vec<Bounds> {
    let mut search = Search {
        // SAFETY: no arguments.
        own_pid: unsafe { GetCurrentProcessId() },
        found: Vec::new(),
    };
    // SAFETY: the callback only uses `search`, which outlives the call.
    let _ = unsafe { EnumWindows(Some(visit), LPARAM(&mut search as *mut Search as isize)) };
    search.found
}

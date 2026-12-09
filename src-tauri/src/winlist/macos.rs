//! macOS window list: `CGWindowListCopyWindowInfo`, on-screen windows front
//! to back. Bounds and owner need no permission (names would need Screen
//! Recording, and are not used). The CFArray / CFDictionary results are
//! read through their toll-free bridged Foundation classes.

use std::ffi::c_void;

use objc2::msg_send;
use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2_foundation::NSString;

use super::Bounds;

const ON_SCREEN_ONLY: u32 = 1 << 0;
const EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
/// `kCGNullWindowID`: no reference window.
const NULL_WINDOW: u32 = 0;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(cf: *const c_void);
}

/// `dict[key]` (an NSNumber or NSDictionary), or null.
///
/// # Safety
/// `dict` must be a live NSDictionary.
unsafe fn value(dict: *mut AnyObject, key: &str) -> *mut AnyObject {
    let key = NSString::from_str(key);
    // SAFETY: caller guarantees `dict`; `key` is live.
    unsafe { msg_send![dict, objectForKey: &*key] }
}

/// `dict[key].doubleValue`, if present.
///
/// # Safety
/// `dict` must be a live NSDictionary whose value for `key` is an NSNumber.
unsafe fn number(dict: *mut AnyObject, key: &str) -> Option<f64> {
    // SAFETY: as above.
    unsafe {
        let n = value(dict, key);
        (!n.is_null()).then(|| msg_send![n, doubleValue])
    }
}

pub fn list() -> Vec<Bounds> {
    let own_pid = f64::from(std::process::id());
    autoreleasepool(|_| {
        // SAFETY: documented CoreGraphics call; the +1 array is released below.
        let array = unsafe {
            CGWindowListCopyWindowInfo(ON_SCREEN_ONLY | EXCLUDE_DESKTOP_ELEMENTS, NULL_WINDOW)
        };
        if array.is_null() {
            return Vec::new();
        }
        let array = array as *mut AnyObject;
        let mut out = Vec::new();
        // SAFETY: the array holds CFDictionaries (NSDictionary) with the
        // documented kCGWindow* keys; it lives until CFRelease.
        unsafe {
            let count: usize = msg_send![array, count];
            for i in 0..count {
                let info: *mut AnyObject = msg_send![array, objectAtIndex: i];
                // Layer 0 = normal app windows (menu bar, Dock, overlays are higher).
                if number(info, "kCGWindowLayer") != Some(0.0) {
                    continue;
                }
                if number(info, "kCGWindowOwnerPID") == Some(own_pid) {
                    continue;
                }
                if number(info, "kCGWindowAlpha").is_some_and(|a| a <= 0.0) {
                    continue;
                }
                let rect = value(info, "kCGWindowBounds");
                if rect.is_null() {
                    continue;
                }
                let (Some(x), Some(y), Some(width), Some(height)) = (
                    number(rect, "X"),
                    number(rect, "Y"),
                    number(rect, "Width"),
                    number(rect, "Height"),
                ) else {
                    continue;
                };
                out.push(Bounds {
                    x,
                    y,
                    width,
                    height,
                });
            }
            CFRelease(array as *const c_void);
        }
        out
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn listing_windows_does_not_crash_and_sizes_are_positive() {
        // CI runners may have no windows; a Mac with a session has some.
        for w in super::list() {
            assert!(w.width >= 0.0 && w.height >= 0.0, "{w:?}");
        }
    }
}

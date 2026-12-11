//! App windows on screen at freeze time (SPEC F13): hovering the frozen frame
//! highlights one, a click selects exactly its bounds.
//!
//! The platform part lists window bounds front to back in global desktop
//! coordinates (macOS: points, Windows: physical pixels). The pure part,
//! [`for_display`], turns them into device-pixel rectangles of one display.

use serde::Serialize;

use crate::capture::DisplayInfo;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

/// Pieces smaller than this (device pixels, either side) are not offered.
const MIN_SIDE: f64 = 24.0;

/// Window bounds in global desktop coordinates, in the platform's [`UNITS`].
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What [`Bounds`] are measured in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Units {
    /// Logical points (macOS).
    #[cfg_attr(all(not(test), target_os = "windows"), allow(dead_code))]
    Logical,
    /// Physical pixels (Windows, per-monitor DPI aware).
    #[cfg_attr(not(any(test, target_os = "windows")), allow(dead_code))]
    Physical,
}

#[cfg(target_os = "windows")]
pub const UNITS: Units = Units::Physical;
#[cfg(not(target_os = "windows"))]
pub const UNITS: Units = Units::Logical;

/// A window's part on one display, in device pixels of that display's frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct PixelRect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// App windows on screen now, front to back. Never fails: an empty list
/// just means "no window highlighting".
pub fn list() -> Vec<Bounds> {
    #[cfg(target_os = "macos")]
    return macos::list();
    #[cfg(target_os = "windows")]
    return windows::list();
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Vec::new()
}

/// The windows' parts on `display`, front to back, in device pixels of its
/// frame: clipped to the display, tiny pieces dropped.
pub fn for_display(windows: &[Bounds], units: Units, display: &DisplayInfo) -> Vec<PixelRect> {
    let (dw, dh) = (
        f64::from(display.pixel_width),
        f64::from(display.pixel_height),
    );
    windows
        .iter()
        .filter_map(|w| {
            let (x, y, width, height) = match units {
                Units::Logical => {
                    let s = display.scale_factor;
                    (
                        (w.x - display.logical.x) * s,
                        (w.y - display.logical.y) * s,
                        w.width * s,
                        w.height * s,
                    )
                }
                Units::Physical => (
                    w.x - f64::from(display.physical_origin.0),
                    w.y - f64::from(display.physical_origin.1),
                    w.width,
                    w.height,
                ),
            };
            let left = x.round().clamp(0.0, dw);
            let top = y.round().clamp(0.0, dh);
            let right = (x + width).round().clamp(0.0, dw);
            let bottom = (y + height).round().clamp(0.0, dh);
            (right - left >= MIN_SIDE && bottom - top >= MIN_SIDE).then_some(PixelRect {
                x: left as u32,
                y: top as u32,
                width: (right - left) as u32,
                height: (bottom - top) as u32,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::Rect;

    fn b(x: f64, y: f64, width: f64, height: f64) -> Bounds {
        Bounds {
            x,
            y,
            width,
            height,
        }
    }

    fn retina() -> DisplayInfo {
        DisplayInfo::from_logical(
            1,
            Rect {
                x: 0.0,
                y: 0.0,
                width: 1512.0,
                height: 982.0,
            },
            2.0,
        )
    }

    /// 1× monitor to the right of the Retina screen.
    fn external() -> DisplayInfo {
        DisplayInfo::from_logical(
            2,
            Rect {
                x: 1512.0,
                y: -200.0,
                width: 1920.0,
                height: 1080.0,
            },
            1.0,
        )
    }

    fn px(x: u32, y: u32, width: u32, height: u32) -> PixelRect {
        PixelRect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn retina_points_become_device_pixels() {
        let rects = for_display(&[b(100.0, 50.0, 800.0, 600.0)], Units::Logical, &retina());
        assert_eq!(rects, vec![px(200, 100, 1600, 1200)]);
    }

    #[test]
    fn a_window_across_two_displays_is_split() {
        let w = [b(1312.0, 100.0, 600.0, 400.0)];
        assert_eq!(
            for_display(&w, Units::Logical, &retina()),
            vec![px(2624, 200, 400, 800)]
        );
        // On the external display: from its left edge, 400 points wide, y + 200.
        assert_eq!(
            for_display(&w, Units::Logical, &external()),
            vec![px(0, 300, 400, 400)]
        );
    }

    #[test]
    fn windows_off_the_display_or_tiny_are_dropped_and_order_is_kept() {
        let w = [
            b(10.0, 10.0, 100.0, 100.0),  // front
            b(3000.0, 0.0, 100.0, 100.0), // other display
            b(5.0, 5.0, 8.0, 300.0),      // 16 px wide on Retina: too thin
            b(0.0, 0.0, 1512.0, 982.0),   // back: full screen
        ];
        assert_eq!(
            for_display(&w, Units::Logical, &retina()),
            vec![px(20, 20, 200, 200), px(0, 0, 3024, 1964)]
        );
    }

    #[test]
    fn windows_larger_than_the_display_are_clipped() {
        let w = [b(-50.0, -30.0, 2000.0, 2000.0)];
        assert_eq!(
            for_display(&w, Units::Logical, &retina()),
            vec![px(0, 0, 3024, 1964)]
        );
    }

    #[test]
    fn windows_physical_pixels_use_the_physical_origin() {
        // 150 % monitor whose top-left is at physical (2560, 0).
        let d = DisplayInfo::from_physical(3, (2560, 0), 3840, 2160, 1.5);
        let w = [
            b(2660.0, 40.0, 1200.0, 900.0),
            b(100.0, 100.0, 500.0, 500.0),
        ];
        assert_eq!(
            for_display(&w, Units::Physical, &d),
            vec![px(100, 40, 1200, 900)]
        );
    }
}

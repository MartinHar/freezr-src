//! Screen capture: platform-neutral types, the [`ScreenCapturer`] trait and
//! its per-OS implementations (ScreenCaptureKit on macOS,
//! Windows.Graphics.Capture on Windows).
//!
//! Frames stay in Rust memory ([`store::FrameStore`]) and reach the overlay
//! through the `freezr://` protocol, never as base64 over IPC.

pub mod session;
pub mod store;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(test)]
pub mod fake;

use std::fmt;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// Stable id of a display while the app runs (CGDirectDisplayID on macOS,
/// a hash of the device name on Windows).
pub type DisplayId = u32;

/// A rectangle. Units depend on the field it is used in.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// One monitor, with both coordinate systems the app needs.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: DisplayId,
    /// Bounds in logical points (CSS pixels) in global desktop coordinates.
    /// Used to place overlay windows on macOS.
    pub logical: Rect,
    /// Top-left corner in physical pixels in global desktop coordinates.
    /// Used to place overlay windows on Windows (mixed-DPI safe).
    pub physical_origin: (i32, i32),
    /// Size in device pixels (the size of a captured frame).
    pub pixel_width: u32,
    pub pixel_height: u32,
    /// Device pixels per logical point (2.0 on Retina, 1.25 for 125 % on Windows).
    pub scale_factor: f64,
}

impl DisplayInfo {
    /// Build from logical bounds and a scale factor (macOS model).
    #[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
    pub fn from_logical(id: DisplayId, logical: Rect, scale_factor: f64) -> Self {
        Self {
            id,
            logical,
            physical_origin: (
                (logical.x * scale_factor).round() as i32,
                (logical.y * scale_factor).round() as i32,
            ),
            pixel_width: (logical.width * scale_factor).round() as u32,
            pixel_height: (logical.height * scale_factor).round() as u32,
            scale_factor,
        }
    }

    /// Build from physical bounds and a scale factor (Windows model).
    #[cfg_attr(not(any(test, target_os = "windows")), allow(dead_code))]
    pub fn from_physical(
        id: DisplayId,
        origin: (i32, i32),
        pixel_width: u32,
        pixel_height: u32,
        scale_factor: f64,
    ) -> Self {
        Self {
            id,
            logical: Rect {
                x: f64::from(origin.0) / scale_factor,
                y: f64::from(origin.1) / scale_factor,
                width: f64::from(pixel_width) / scale_factor,
                height: f64::from(pixel_height) / scale_factor,
            },
            physical_origin: origin,
            pixel_width,
            pixel_height,
            scale_factor,
        }
    }

    // Used by selection, colour picker and export (steps 04–06).
    /// Convert a point in logical coordinates (relative to this display) to
    /// device pixels in the frame. Rounds down so the pixel under the point is chosen.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn logical_to_pixel(&self, x: f64, y: f64) -> (u32, u32) {
        let px = (x * self.scale_factor)
            .floor()
            .clamp(0.0, f64::from(self.pixel_width - 1));
        let py = (y * self.scale_factor)
            .floor()
            .clamp(0.0, f64::from(self.pixel_height - 1));
        (px as u32, py as u32)
    }

    /// Convert a device-pixel position in the frame to logical coordinates
    /// relative to this display.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn pixel_to_logical(&self, px: u32, py: u32) -> (f64, f64) {
        (
            f64::from(px) / self.scale_factor,
            f64::from(py) / self.scale_factor,
        )
    }

    /// Window frame in Cocoa screen coordinates (points, origin at the
    /// bottom-left of the primary display, y up). `primary_height` is the
    /// height in points of the display at logical (0, 0).
    #[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
    pub fn cocoa_frame(&self, primary_height: f64) -> Rect {
        Rect {
            x: self.logical.x,
            y: primary_height - (self.logical.y + self.logical.height),
            width: self.logical.width,
            height: self.logical.height,
        }
    }

    /// True when a global logical point lies on this display.
    #[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
    pub fn contains_logical(&self, x: f64, y: f64) -> bool {
        x >= self.logical.x
            && y >= self.logical.y
            && x < self.logical.x + self.logical.width
            && y < self.logical.y + self.logical.height
    }
}

/// Height in points of the primary display (the one at logical 0, 0).
#[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
pub fn primary_height(displays: &[DisplayInfo]) -> Option<f64> {
    displays
        .iter()
        .find(|d| d.logical.x == 0.0 && d.logical.y == 0.0)
        .map(|d| d.logical.height)
}

/// An area of one display, in device pixels of that display's frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub display_id: DisplayId,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl Region {
    /// True when the region lies fully inside a `width` x `height` frame.
    pub fn fits(&self, width: u32, height: u32) -> bool {
        self.width > 0
            && self.height > 0
            && self.x.checked_add(self.width).is_some_and(|r| r <= width)
            && self.y.checked_add(self.height).is_some_and(|b| b <= height)
    }
}

/// The newest frame of a region stream. The OS callback writes it, the
/// recorder samples it at its own frame rate. Frames are tightly packed RGBA
/// of the region size; the `Arc` lets the reader keep a frame without copying.
#[derive(Clone, Default)]
pub struct LatestFrame {
    inner: Arc<Mutex<LatestInner>>,
}

#[derive(Default)]
struct LatestInner {
    frame: Option<Arc<Vec<u8>>>,
    /// Set when the stream stopped by itself (display gone, permission revoked).
    error: Option<CaptureError>,
}

impl LatestFrame {
    pub fn set(&self, rgba: Vec<u8>) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.frame = Some(Arc::new(rgba));
        }
    }

    pub fn get(&self) -> Option<Arc<Vec<u8>>> {
        self.inner.lock().ok().and_then(|i| i.frame.clone())
    }

    /// The stream failed; the first error is kept.
    pub fn fail(&self, error: CaptureError) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.error.get_or_insert(error);
        }
    }

    pub fn error(&self) -> Option<CaptureError> {
        self.inner.lock().ok().and_then(|i| i.error.clone())
    }
}

/// A running region stream (step 08). Dropping it without `stop` also stops it.
pub trait RegionStream: Send {
    fn stop(self: Box<Self>);
}

/// Platform image the OS can show without copying (macOS: `CGImage`).
#[cfg(target_os = "macos")]
pub use macos::NativeImage;

/// No native image path on this platform; frames always carry RGBA.
#[cfg(not(target_os = "macos"))]
#[derive(Debug, Clone)]
pub enum NativeImage {}

#[cfg(not(target_os = "macos"))]
impl NativeImage {
    pub fn to_rgba(&self) -> Result<Vec<u8>, CaptureError> {
        match *self {}
    }
}

/// A captured display. `rgba` is tightly packed, `width * height * 4` bytes.
/// On macOS a capture first holds only `native` (shown directly by the
/// overlay); [`Frame::ensure_rgba`] fills `rgba` later, off the hot path.
#[derive(Debug, Clone)]
pub struct Frame {
    pub display: DisplayInfo,
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
    pub native: Option<NativeImage>,
}

impl Frame {
    /// Make sure `rgba` holds the pixels (converts the native image if needed).
    pub fn ensure_rgba(&mut self) -> Result<(), CaptureError> {
        if self.rgba.is_empty()
            && let Some(native) = &self.native
        {
            let rgba = native.to_rgba()?;
            if rgba.len() != (self.width as usize) * (self.height as usize) * 4 {
                return Err(CaptureError::Failed(format!(
                    "unexpected buffer size {} for {}x{}",
                    rgba.len(),
                    self.width,
                    self.height
                )));
            }
            self.rgba = rgba;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CaptureError {
    /// macOS Screen Recording permission is missing or was revoked.
    PermissionDenied,
    /// The display was disconnected while capturing.
    DisplayGone(DisplayId),
    /// No displays were found at all.
    NoDisplays,
    /// Anything else, with technical detail for the log.
    Failed(String),
}

impl fmt::Display for CaptureError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            CaptureError::PermissionDenied => write!(
                f,
                "Freezr needs Screen Recording permission to capture your screen."
            ),
            CaptureError::DisplayGone(_) => {
                write!(f, "A display was disconnected while capturing. Try again.")
            }
            CaptureError::NoDisplays => write!(
                f,
                "Freezr could not find any display to capture. Check that a display is connected and try again."
            ),
            CaptureError::Failed(_) => write!(
                f,
                "Freezr could not capture the screen. Try again, and restart Freezr if it keeps happening."
            ),
        }
    }
}

impl std::error::Error for CaptureError {}

/// Whether the app may capture the screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Permission {
    Granted,
    Denied,
}

/// Platform capture backend. Implementations must be cheap to call from any
/// thread; [`ScreenCapturer::capture_all`] captures displays in parallel.
pub trait ScreenCapturer: Send + Sync {
    fn permission(&self) -> Permission {
        Permission::Granted
    }

    /// Ask the OS for capture permission (shows the system prompt the first
    /// time on macOS). Returns the state right after asking.
    fn request_permission(&self) -> Permission {
        Permission::Granted
    }

    fn displays(&self) -> Result<Vec<DisplayInfo>, CaptureError>;

    fn capture(&self, display: &DisplayInfo) -> Result<Frame, CaptureError>;

    /// Stream `region` of `display` live (GIF recording) into `sink`, at most
    /// `fps` frames per second. The mouse cursor is included; our own overlay,
    /// scroll and recording windows are not. The OS may skip frames while
    /// nothing changes, so `sink` always holds the newest frame.
    fn stream_region(
        &self,
        display: &DisplayInfo,
        region: Region,
        fps: u32,
        sink: LatestFrame,
    ) -> Result<Box<dyn RegionStream>, CaptureError> {
        let _ = (display, region, fps, sink);
        Err(CaptureError::Failed(
            "region streams are not supported on this OS".into(),
        ))
    }

    /// Capture every display at the same moment (one thread per display).
    /// Displays that vanish mid-capture are skipped; an error is returned only
    /// if nothing could be captured.
    fn capture_all(&self) -> Result<Vec<Frame>, CaptureError> {
        let displays = self.displays()?;
        if displays.is_empty() {
            return Err(CaptureError::NoDisplays);
        }
        let results: Vec<Result<Frame, CaptureError>> = std::thread::scope(|scope| {
            let handles: Vec<_> = displays
                .iter()
                .map(|d| scope.spawn(move || self.capture(d)))
                .collect();
            handles
                .into_iter()
                .map(|h| {
                    h.join().unwrap_or_else(|_| {
                        Err(CaptureError::Failed("capture thread panicked".into()))
                    })
                })
                .collect()
        });

        let mut frames = Vec::new();
        let mut first_error = None;
        for result in results {
            match result {
                Ok(frame) => frames.push(frame),
                Err(e) => {
                    eprintln!("[freezr] capture of one display failed: {e:?}");
                    if first_error.is_none() || e == CaptureError::PermissionDenied {
                        first_error = Some(e);
                    }
                }
            }
        }
        if frames.is_empty() {
            return Err(first_error.unwrap_or(CaptureError::NoDisplays));
        }
        Ok(frames)
    }
}

/// The capturer for the OS the app was built for.
pub fn platform_capturer() -> Box<dyn ScreenCapturer> {
    #[cfg(target_os = "macos")]
    return Box::new(macos::MacCapturer::default());
    #[cfg(target_os = "windows")]
    return Box::new(windows::WindowsCapturer);
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    return Box::new(Unsupported);
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
struct Unsupported;

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
impl ScreenCapturer for Unsupported {
    fn displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Err(CaptureError::Failed(
            "capture is not supported on this OS".into(),
        ))
    }
    fn capture(&self, _: &DisplayInfo) -> Result<Frame, CaptureError> {
        Err(CaptureError::Failed(
            "capture is not supported on this OS".into(),
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::fake::FakeCapturer;
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn retina_display_has_double_pixels() {
        let d = DisplayInfo::from_logical(1, rect(0.0, 0.0, 1512.0, 982.0), 2.0);
        assert_eq!((d.pixel_width, d.pixel_height), (3024, 1964));
        assert_eq!(d.logical_to_pixel(100.5, 10.25), (201, 20));
        assert_eq!(d.pixel_to_logical(201, 20), (100.5, 10.0));
    }

    #[test]
    fn fractional_windows_scale_round_trips() {
        // 2560 x 1440 at 125 % sits right of a 1920 px monitor.
        let d = DisplayInfo::from_physical(2, (1920, 0), 2560, 1440, 1.25);
        assert_eq!(d.logical, rect(1536.0, 0.0, 2048.0, 1152.0));
        for px in [0, 1, 999, 2559] {
            let (lx, ly) = d.pixel_to_logical(px, px.min(1439));
            assert_eq!(d.logical_to_pixel(lx, ly), (px, px.min(1439)), "px {px}");
        }
    }

    #[test]
    fn logical_to_pixel_clamps_to_frame() {
        let d = DisplayInfo::from_logical(1, rect(0.0, 0.0, 100.0, 50.0), 2.0);
        assert_eq!(d.logical_to_pixel(-5.0, 500.0), (0, 99));
        assert_eq!(d.logical_to_pixel(100.0, 50.0), (199, 99));
    }

    #[test]
    fn mixed_scale_displays_keep_their_own_geometry() {
        // Retina laptop at the origin, 1x external monitor on the right.
        let laptop = DisplayInfo::from_logical(1, rect(0.0, 0.0, 1512.0, 982.0), 2.0);
        let external = DisplayInfo::from_logical(2, rect(1512.0, -200.0, 1920.0, 1080.0), 1.0);
        assert!(laptop.contains_logical(1511.0, 500.0));
        assert!(!laptop.contains_logical(1512.0, 500.0));
        assert!(external.contains_logical(1512.0, -200.0));
        assert_eq!((external.pixel_width, external.pixel_height), (1920, 1080));
        assert_eq!(external.logical_to_pixel(10.0, 10.0), (10, 10));
        assert_eq!(laptop.logical_to_pixel(10.0, 10.0), (20, 20));
    }

    #[test]
    fn cocoa_frames_flip_y_around_the_primary_display() {
        // Retina laptop (primary) with an external 1x monitor above it,
        // and a third one to the right, lower.
        let laptop = DisplayInfo::from_logical(1, rect(0.0, 0.0, 1512.0, 982.0), 2.0);
        let above = DisplayInfo::from_logical(2, rect(-200.0, -1080.0, 1920.0, 1080.0), 1.0);
        let right = DisplayInfo::from_logical(3, rect(1512.0, 300.0, 1280.0, 800.0), 1.0);
        let all = [above.clone(), laptop.clone(), right.clone()];
        let h = primary_height(&all).unwrap();
        assert_eq!(h, 982.0);
        assert_eq!(laptop.cocoa_frame(h), rect(0.0, 0.0, 1512.0, 982.0));
        assert_eq!(above.cocoa_frame(h), rect(-200.0, 982.0, 1920.0, 1080.0));
        assert_eq!(right.cocoa_frame(h), rect(1512.0, -118.0, 1280.0, 800.0));
    }

    #[test]
    fn no_primary_display_means_no_height() {
        let d = DisplayInfo::from_logical(2, rect(10.0, 0.0, 100.0, 100.0), 1.0);
        assert_eq!(primary_height(&[d]), None);
    }

    #[test]
    fn capture_all_returns_every_display() {
        let fake = FakeCapturer::two_displays();
        let frames = fake.capture_all().unwrap();
        assert_eq!(frames.len(), 2);
        for f in &frames {
            assert_eq!(f.rgba.len(), (f.width * f.height * 4) as usize);
        }
    }

    #[test]
    fn capture_all_skips_a_display_removed_mid_capture() {
        let mut fake = FakeCapturer::two_displays();
        fake.gone = vec![2];
        let frames = fake.capture_all().unwrap();
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0].display.id, 1);
    }

    #[test]
    fn capture_all_fails_when_nothing_was_captured() {
        let mut fake = FakeCapturer::two_displays();
        fake.gone = vec![1, 2];
        assert!(matches!(
            fake.capture_all(),
            Err(CaptureError::DisplayGone(_))
        ));

        let mut fake = FakeCapturer::two_displays();
        fake.denied = true;
        assert_eq!(
            fake.capture_all().unwrap_err(),
            CaptureError::PermissionDenied
        );

        let fake = FakeCapturer::with_displays(vec![]);
        assert_eq!(fake.capture_all().unwrap_err(), CaptureError::NoDisplays);
    }

    #[test]
    fn region_fits_inside_the_frame() {
        let r = Region {
            display_id: 1,
            x: 10,
            y: 20,
            width: 30,
            height: 40,
        };
        assert!(r.fits(40, 60));
        assert!(!r.fits(39, 60));
        assert!(!r.fits(40, 59));
        assert!(!Region { width: 0, ..r }.fits(100, 100));
        assert!(!Region { x: u32::MAX, ..r }.fits(100, 100));
    }

    #[test]
    fn latest_frame_keeps_the_newest_frame_and_the_first_error() {
        let latest = LatestFrame::default();
        assert!(latest.get().is_none());
        latest.set(vec![1; 4]);
        latest.set(vec![2; 4]);
        assert_eq!(*latest.get().unwrap(), vec![2; 4]);
        latest.fail(CaptureError::DisplayGone(3));
        latest.fail(CaptureError::PermissionDenied);
        assert_eq!(latest.error(), Some(CaptureError::DisplayGone(3)));
    }

    #[test]
    fn fake_stream_delivers_frames_of_the_region_size() {
        let fake = FakeCapturer::two_displays();
        let display = fake.displays[0].clone();
        let region = Region {
            display_id: display.id,
            x: 1,
            y: 1,
            width: 4,
            height: 2,
        };
        let sink = LatestFrame::default();
        let stream = fake
            .stream_region(&display, region, 50, sink.clone())
            .unwrap();
        let started = std::time::Instant::now();
        while sink.get().is_none() && started.elapsed().as_secs() < 2 {
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        stream.stop();
        assert_eq!(sink.get().unwrap().len(), 4 * 2 * 4);
    }

    #[test]
    fn errors_are_human_readable() {
        for e in [
            CaptureError::PermissionDenied,
            CaptureError::DisplayGone(3),
            CaptureError::NoDisplays,
            CaptureError::Failed("CGImage null".into()),
        ] {
            let msg = e.to_string();
            assert!(msg.starts_with("Freezr") || msg.starts_with('A'), "{msg}");
            assert!(!msg.contains("CGImage"), "technical detail leaked: {msg}");
        }
    }
}

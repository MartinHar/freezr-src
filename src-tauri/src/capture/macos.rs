//! macOS capture with ScreenCaptureKit (`SCScreenshotManager`, macOS 14+).

use std::ffi::c_void;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use screencapturekit::CGImage;
use screencapturekit::prelude::*;
use screencapturekit::screenshot_manager::{CGImageExt, SCScreenshotManager};

use super::{CaptureError, DisplayInfo, Frame, Permission, Rect, ScreenCapturer};
use crate::overlay::HIDDEN_FROM_CAPTURE;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGDisplayCopyDisplayMode(display: u32) -> *mut c_void;
    fn CGDisplayModeGetPixelWidth(mode: *mut c_void) -> usize;
    fn CGDisplayModeGetPixelHeight(mode: *mut c_void) -> usize;
    fn CGDisplayModeRelease(mode: *mut c_void);
}

/// Keeps the last `SCShareableContent` (listing it costs tens of ms) and
/// refreshes it in the background after every capture.
/// A captured `CGImage`. Shown directly by the overlay (no copy); converted
/// to RGBA in the background for later use.
#[derive(Debug, Clone)]
pub struct NativeImage(pub CGImage);

impl NativeImage {
    pub fn to_rgba(&self) -> Result<Vec<u8>, CaptureError> {
        self.0
            .rgba_data()
            .map_err(|e| CaptureError::Failed(format!("CGImage to RGBA: {e}")))
    }

    /// Raw `CGImageRef`, valid while `self` lives.
    pub fn as_ptr(&self) -> *mut c_void {
        self.0.as_ptr()
    }
}

#[derive(Default)]
pub struct MacCapturer {
    cache: Arc<Mutex<Option<Arc<SCShareableContent>>>>,
}

impl MacCapturer {
    fn cached(&self) -> Option<Arc<SCShareableContent>> {
        self.cache.lock().ok().and_then(|c| c.clone())
    }

    fn fresh(&self) -> Result<Arc<SCShareableContent>, CaptureError> {
        let content = Arc::new(shareable_content()?);
        if let Ok(mut c) = self.cache.lock() {
            *c = Some(content.clone());
        }
        Ok(content)
    }

    fn refresh_in_background(&self) {
        let cache = self.cache.clone();
        std::thread::spawn(move || {
            if let Ok(content) = SCShareableContent::get()
                && let Ok(mut c) = cache.lock()
            {
                *c = Some(Arc::new(content));
            }
        });
    }

    fn capture_with(&self, content: &SCShareableContent) -> Result<Vec<Frame>, CaptureError> {
        let displays = content.displays();
        if displays.is_empty() {
            return Err(CaptureError::NoDisplays);
        }
        let overlays = overlay_windows(content);
        let exclude: Vec<&SCWindow> = overlays.iter().collect();

        let results: Vec<Result<Frame, CaptureError>> = std::thread::scope(|scope| {
            let handles: Vec<_> = displays
                .iter()
                .map(|d| {
                    let exclude = &exclude;
                    scope.spawn(move || capture_display(d, exclude))
                })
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
                    first_error.get_or_insert(e);
                }
            }
        }
        if frames.is_empty() {
            return Err(first_error.unwrap_or(CaptureError::NoDisplays));
        }
        Ok(frames)
    }
}

/// Pixel size of the display's current mode (accounts for Retina / scaled modes).
fn pixel_size(display_id: u32) -> Option<(u32, u32)> {
    // SAFETY: plain CoreGraphics calls; the mode is released after use.
    unsafe {
        let mode = CGDisplayCopyDisplayMode(display_id);
        if mode.is_null() {
            return None;
        }
        let size = (
            CGDisplayModeGetPixelWidth(mode) as u32,
            CGDisplayModeGetPixelHeight(mode) as u32,
        );
        CGDisplayModeRelease(mode);
        Some(size)
    }
}

fn display_info(display: &SCDisplay) -> DisplayInfo {
    let frame = display.frame();
    let logical = Rect {
        x: frame.origin.x,
        y: frame.origin.y,
        width: frame.size.width,
        height: frame.size.height,
    };
    let scale = pixel_size(display.display_id())
        .filter(|(w, _)| *w > 0 && logical.width > 0.0)
        .map_or(1.0, |(w, _)| f64::from(w) / logical.width);
    DisplayInfo::from_logical(display.display_id(), logical, scale)
}

fn shareable_content() -> Result<SCShareableContent, CaptureError> {
    SCShareableContent::get().map_err(|e| {
        // Without permission ScreenCaptureKit refuses to list content.
        // SAFETY: plain CoreGraphics call.
        if unsafe { !CGPreflightScreenCaptureAccess() } {
            CaptureError::PermissionDenied
        } else {
            CaptureError::Failed(format!("SCShareableContent: {e}"))
        }
    })
}

/// Our own overlay and scroll-mode windows, so a capture never contains them.
fn overlay_windows(content: &SCShareableContent) -> Vec<SCWindow> {
    let pid = std::process::id() as i32;
    content
        .windows()
        .into_iter()
        .filter(|w| {
            w.owning_application()
                .is_some_and(|app| app.process_id() == pid)
                && w.title()
                    .is_some_and(|t| HIDDEN_FROM_CAPTURE.contains(&t.as_str()))
        })
        .collect()
}

fn capture_display(display: &SCDisplay, exclude: &[&SCWindow]) -> Result<Frame, CaptureError> {
    let info = display_info(display);
    let filter = SCContentFilter::create()
        .with_display(display)
        .with_excluding_windows(exclude)
        .build()
        .map_err(|e| CaptureError::Failed(format!("SCContentFilter: {e}")))?;
    let config = SCStreamConfiguration::new()
        .with_width(info.pixel_width)
        .with_height(info.pixel_height)
        .with_shows_cursor(false);

    let t = Instant::now();
    let image = SCScreenshotManager::capture_image(&filter, &config).map_err(|e| {
        // SAFETY: plain CoreGraphics call.
        if unsafe { !CGPreflightScreenCaptureAccess() } {
            CaptureError::PermissionDenied
        } else {
            CaptureError::Failed(format!("SCScreenshotManager: {e}"))
        }
    })?;
    let (width, height) = (image.width() as u32, image.height() as u32);
    eprintln!(
        "[freezr]   display {}: {width}x{height}, screenshot {} ms",
        info.id,
        t.elapsed().as_millis()
    );
    // No RGBA conversion here: the overlay shows the CGImage directly.
    Ok(Frame {
        display: info,
        width,
        height,
        rgba: Vec::new(),
        native: Some(NativeImage(image)),
    })
}

impl ScreenCapturer for MacCapturer {
    fn permission(&self) -> Permission {
        // SAFETY: plain CoreGraphics call.
        if unsafe { CGPreflightScreenCaptureAccess() } {
            Permission::Granted
        } else {
            Permission::Denied
        }
    }

    fn request_permission(&self) -> Permission {
        // SAFETY: plain CoreGraphics call. Shows the system prompt only the
        // first time; afterwards the user must use System Settings.
        if unsafe { CGRequestScreenCaptureAccess() } {
            Permission::Granted
        } else {
            Permission::Denied
        }
    }

    fn displays(&self) -> Result<Vec<DisplayInfo>, CaptureError> {
        Ok(self.fresh()?.displays().iter().map(display_info).collect())
    }

    fn capture(&self, wanted: &DisplayInfo) -> Result<Frame, CaptureError> {
        let content = shareable_content()?;
        let display = content
            .displays()
            .into_iter()
            .find(|d| d.display_id() == wanted.id)
            .ok_or(CaptureError::DisplayGone(wanted.id))?;
        let overlays = overlay_windows(&content);
        let exclude: Vec<&SCWindow> = overlays.iter().collect();
        capture_display(&display, &exclude)
    }

    /// Parallel captures with the cached display list; falls back to a fresh
    /// list if the cached one is missing or out of date.
    fn capture_all(&self) -> Result<Vec<Frame>, CaptureError> {
        if self.permission() == Permission::Denied {
            return Err(CaptureError::PermissionDenied);
        }
        let result = match self.cached() {
            Some(content) => match self.capture_with(&content) {
                Err(e) if e != CaptureError::PermissionDenied => {
                    eprintln!("[freezr] cached display list failed ({e:?}), retrying fresh");
                    let t = Instant::now();
                    let content = self.fresh()?;
                    eprintln!("[freezr]   display list: {} ms", t.elapsed().as_millis());
                    self.capture_with(&content)
                }
                other => other,
            },
            None => {
                let t = Instant::now();
                let content = self.fresh()?;
                eprintln!("[freezr]   display list: {} ms", t.elapsed().as_millis());
                self.capture_with(&content)
            }
        };
        self.refresh_in_background();
        result
    }
}

//! macOS capture with ScreenCaptureKit (`SCScreenshotManager`, macOS 14+).

use std::ffi::c_void;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use screencapturekit::prelude::*;
use screencapturekit::screenshot_manager::SCScreenshotManager;
use screencapturekit::stream::configuration::color_space;
use screencapturekit::{CGImage, SCFrameStatus};

use super::{
    CaptureError, DisplayInfo, Frame, LatestFrame, Permission, Rect, Region, RegionStream,
    ScreenCapturer,
};
use crate::overlay::HIDDEN_FROM_CAPTURE;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGDisplayCopyDisplayMode(display: u32) -> *mut c_void;
    fn CGDisplayModeGetPixelWidth(mode: *mut c_void) -> usize;
    fn CGDisplayModeGetPixelHeight(mode: *mut c_void) -> usize;
    fn CGDisplayModeRelease(mode: *mut c_void);
    fn CGGetActiveDisplayList(max: u32, displays: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(display: u32) -> CgRect;
    fn CGDisplayMirrorsDisplay(display: u32) -> u32;
    static kCGColorSpaceSRGB: *const c_void;
    fn CGColorSpaceCreateWithName(name: *const c_void) -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits_per_component: usize,
        bytes_per_row: usize,
        space: *mut c_void,
        bitmap_info: u32,
    ) -> *mut c_void;
    fn CGContextDrawImage(context: *mut c_void, rect: CgRect, image: *mut c_void);
    fn CGContextRelease(context: *mut c_void);
}

/// `CGRect` as CoreGraphics passes it (four `f64`).
#[repr(C)]
#[derive(Clone, Copy)]
struct CgRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// `kCGImageAlphaNoneSkipLast`: RGBX, the fourth byte is ignored.
const ALPHA_NONE_SKIP_LAST: u32 = 5;

/// Keeps the last `SCShareableContent` (listing it costs tens of ms) and
/// refreshes it in the background after every capture.
/// A captured `CGImage`. Shown directly by the overlay (no copy); converted
/// to RGBA in the background for later use.
#[derive(Debug, Clone)]
pub struct NativeImage(pub CGImage);

impl NativeImage {
    /// Opaque RGBA pixels in **sRGB** (see [`cgimage_to_srgb`]).
    pub fn to_rgba(&self) -> Result<Vec<u8>, CaptureError> {
        // SAFETY: the CGImage lives as long as `self`.
        unsafe { cgimage_to_srgb(self.0.as_ptr(), self.0.width(), self.0.height()) }
    }

    /// Raw `CGImageRef`, valid while `self` lives.
    pub fn as_ptr(&self) -> *mut c_void {
        self.0.as_ptr()
    }
}

/// Draw a `CGImage` into an sRGB bitmap and return opaque RGBA bytes.
///
/// The captured image is in the display's colour space (often Display P3);
/// drawing it into an sRGB context lets ColorSync convert the colours.
/// Without this, P3 values would be saved as if they were sRGB and look
/// faded in every viewer.
///
/// # Safety
/// `image` must be a valid `CGImageRef` of `width` x `height` pixels.
unsafe fn cgimage_to_srgb(
    image: *mut c_void,
    width: usize,
    height: usize,
) -> Result<Vec<u8>, CaptureError> {
    if image.is_null() || width == 0 || height == 0 {
        return Err(CaptureError::Failed("empty CGImage".into()));
    }
    let bytes_per_row = width * 4;
    let mut out = vec![0u8; bytes_per_row * height];
    // SAFETY: `out` is a live buffer of exactly `bytes_per_row * height`
    // bytes for the whole block; every CoreGraphics object created here is
    // released before returning; the caller guarantees `image`.
    unsafe {
        let space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        if space.is_null() {
            return Err(CaptureError::Failed("no sRGB colour space".into()));
        }
        let context = CGBitmapContextCreate(
            out.as_mut_ptr().cast(),
            width,
            height,
            8,
            bytes_per_row,
            space,
            ALPHA_NONE_SKIP_LAST,
        );
        CGColorSpaceRelease(space);
        if context.is_null() {
            return Err(CaptureError::Failed("CGBitmapContextCreate failed".into()));
        }
        let rect = CgRect {
            x: 0.0,
            y: 0.0,
            width: width as f64,
            height: height as f64,
        };
        CGContextDrawImage(context, rect, image);
        CGContextRelease(context);
    }
    // The skipped byte is undefined; the screen is opaque.
    for px in out.as_chunks_mut::<4>().0 {
        px[3] = 255;
    }
    Ok(out)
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

    /// A fresh list. Right after a monitor change ScreenCaptureKit can lag
    /// behind CoreGraphics for a moment, so retry briefly until both agree.
    fn fresh_matching(&self) -> Result<Arc<SCShareableContent>, CaptureError> {
        let t = Instant::now();
        let mut content = self.fresh()?;
        for _ in 0..5 {
            if matches_live_layout(&content) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
            content = self.fresh()?;
        }
        eprintln!("[freezr]   display list: {} ms", t.elapsed().as_millis());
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

/// Displays macOS has now: id and frame in global top-left points (the same
/// coordinates as `SCDisplay::frame`). Mirrors of another display are left
/// out, as ScreenCaptureKit lists only the source. `None` if the call fails.
fn live_layout() -> Option<Vec<(u32, Rect)>> {
    let mut ids = [0u32; 32];
    let mut count = 0u32;
    // SAFETY: `ids` holds 32 entries and we pass that limit.
    let err = unsafe { CGGetActiveDisplayList(32, ids.as_mut_ptr(), &raw mut count) };
    if err != 0 {
        return None;
    }
    let count = (count as usize).min(ids.len());
    Some(
        ids[..count]
            .iter()
            // SAFETY: plain CoreGraphics calls on ids it just returned.
            .filter(|id| unsafe { CGDisplayMirrorsDisplay(**id) } == 0)
            .map(|id| {
                let b = unsafe { CGDisplayBounds(*id) };
                (
                    *id,
                    Rect {
                        x: b.x,
                        y: b.y,
                        width: b.width,
                        height: b.height,
                    },
                )
            })
            .collect(),
    )
}

/// True when the cached list has the same displays at the same places as
/// macOS has now.
fn matches_live_layout(content: &SCShareableContent) -> bool {
    let Some(live) = live_layout() else {
        return true; // Cannot tell: keep the fast path.
    };
    let listed: Vec<(u32, Rect)> = content
        .displays()
        .iter()
        .map(|d| {
            let f = d.frame();
            (
                d.display_id(),
                Rect {
                    x: f.origin.x,
                    y: f.origin.y,
                    width: f.size.width,
                    height: f.size.height,
                },
            )
        })
        .collect();
    same_layout(&listed, &live)
}

/// Same set of display ids, each with the same frame (order does not matter).
fn same_layout(a: &[(u32, Rect)], b: &[(u32, Rect)]) -> bool {
    const EPS: f64 = 0.5;
    let close = |p: &Rect, q: &Rect| {
        (p.x - q.x).abs() < EPS
            && (p.y - q.y).abs() < EPS
            && (p.width - q.width).abs() < EPS
            && (p.height - q.height).abs() < EPS
    };
    a.len() == b.len()
        && a.iter().all(|(id, r)| {
            b.iter()
                .find(|(other, _)| other == id)
                .is_some_and(|(_, s)| close(r, s))
        })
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
        .with_shows_cursor(false)
        .with_color_space_name(color_space::SRGB)
        .map_err(|e| CaptureError::Failed(format!("colour space: {e}")))?;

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

/// A running `SCStream` of one region (GIF recording).
struct MacStream(SCStream);

impl RegionStream for MacStream {
    fn stop(self: Box<Self>) {
        if let Err(e) = self.0.stop_capture() {
            eprintln!("[freezr] stopping the region stream: {e}");
        }
    }
}

/// Copy a BGRA pixel buffer (rows may be padded) into packed RGBA.
pub(crate) fn bgra_rows_to_rgba(
    data: &[u8],
    bytes_per_row: usize,
    width: usize,
    height: usize,
) -> Option<Vec<u8>> {
    if bytes_per_row < width * 4 || data.len() < bytes_per_row * (height.max(1) - 1) + width * 4 {
        return None;
    }
    let mut out = Vec::with_capacity(width * height * 4);
    for y in 0..height {
        let row = &data[y * bytes_per_row..y * bytes_per_row + width * 4];
        for px in row.as_chunks::<4>().0 {
            out.extend_from_slice(&[px[2], px[1], px[0], 255]);
        }
    }
    Some(out)
}

fn start_region_stream(
    content: &SCShareableContent,
    wanted: &DisplayInfo,
    region: Region,
    fps: u32,
    sink: LatestFrame,
) -> Result<Box<dyn RegionStream>, CaptureError> {
    let display = content
        .displays()
        .into_iter()
        .find(|d| d.display_id() == wanted.id)
        .ok_or(CaptureError::DisplayGone(wanted.id))?;
    let excluded = overlay_windows(content);
    let exclude: Vec<&SCWindow> = excluded.iter().collect();
    let filter = SCContentFilter::create()
        .with_display(&display)
        .with_excluding_windows(&exclude)
        .build()
        .map_err(|e| CaptureError::Failed(format!("SCContentFilter: {e}")))?;
    // The source rectangle is in points of the display; the output size in
    // device pixels, so a Retina region is recorded at full resolution.
    let s = wanted.scale_factor;
    let config = SCStreamConfiguration::new()
        .with_source_rect(CGRect::new(
            f64::from(region.x) / s,
            f64::from(region.y) / s,
            f64::from(region.width) / s,
            f64::from(region.height) / s,
        ))
        .with_width(region.width)
        .with_height(region.height)
        .with_pixel_format(PixelFormat::BGRA)
        .with_shows_cursor(true)
        .with_fps(fps.max(1))
        .with_queue_depth(4)
        // Same colours as screenshots: sRGB, not the display's colour space.
        .with_color_space_name(color_space::SRGB)
        .map_err(|e| CaptureError::Failed(format!("colour space: {e}")))?;

    let error_sink = sink.clone();
    let mut stream = SCStream::new_with_delegate(
        &filter,
        &config,
        ErrorHandler::new(move |e| {
            eprintln!("[freezr] region stream stopped: {e}");
            // SAFETY: plain CoreGraphics call.
            let error = if unsafe { !CGPreflightScreenCaptureAccess() } {
                CaptureError::PermissionDenied
            } else {
                CaptureError::Failed(format!("SCStream: {e}"))
            };
            error_sink.fail(error);
        }),
    )
    .map_err(|e| CaptureError::Failed(format!("SCStream: {e}")))?;

    let (width, height) = (region.width as usize, region.height as usize);
    stream
        .add_output_handler(
            move |sample: CMSampleBuffer, kind: SCStreamOutputType| {
                // Idle frames repeat the last one; the recorder keeps it.
                if kind != SCStreamOutputType::Screen
                    || sample.frame_status() != Some(SCFrameStatus::Complete)
                {
                    return;
                }
                let Some(buffer) = sample.pixel_buffer() else {
                    return;
                };
                let Ok(guard) = buffer.lock_read_only() else {
                    return;
                };
                if guard.width() != width || guard.height() != height {
                    return;
                }
                // SAFETY: the buffer stays locked while `data` is used.
                let Some(data) = (unsafe { guard.as_slice() }) else {
                    return;
                };
                if let Some(rgba) = bgra_rows_to_rgba(data, guard.bytes_per_row(), width, height) {
                    sink.set(rgba);
                }
            },
            SCStreamOutputType::Screen,
        )
        .map_err(|e| CaptureError::Failed(format!("SCStream output: {e}")))?;
    stream
        .start_capture()
        .map_err(|e| CaptureError::Failed(format!("SCStream start: {e}")))?;
    Ok(Box::new(MacStream(stream)))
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

    fn stream_region(
        &self,
        display: &DisplayInfo,
        region: Region,
        fps: u32,
        sink: LatestFrame,
    ) -> Result<Box<dyn RegionStream>, CaptureError> {
        if self.permission() == Permission::Denied {
            return Err(CaptureError::PermissionDenied);
        }
        // A fresh list: the recording border and control windows were just
        // created and must be excluded.
        let content = self.fresh()?;
        start_region_stream(&content, display, region, fps, sink)
    }

    /// Parallel captures with the cached display list; falls back to a fresh
    /// list if the cached one is missing or out of date.
    fn capture_all(&self) -> Result<Vec<Frame>, CaptureError> {
        if self.permission() == Permission::Denied {
            return Err(CaptureError::PermissionDenied);
        }
        // A monitor was plugged in, unplugged or rearranged since the list
        // was cached: its displays and frames are stale, and overlays placed
        // from it land on the wrong screen. Fetch a list that matches.
        let cached = self.cached().filter(|c| {
            let ok = matches_live_layout(c);
            if !ok {
                eprintln!("[freezr] display layout changed, refreshing the display list");
            }
            ok
        });
        let cached = match cached {
            Some(c) => Some(c),
            None if self.cached().is_some() => Some(self.fresh_matching()?),
            None => None,
        };
        let result = match cached {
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

#[cfg(test)]
mod tests {
    use std::ffi::c_void;

    use super::{
        ALPHA_NONE_SKIP_LAST, CGBitmapContextCreate, CGColorSpaceCreateWithName,
        CGColorSpaceRelease, CGContextRelease, bgra_rows_to_rgba, cgimage_to_srgb,
        kCGColorSpaceSRGB,
    };
    use super::{Rect, live_layout, same_layout};

    fn r(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn layout_matches_regardless_of_order() {
        let a = [
            (1, r(0.0, 0.0, 1728.0, 1117.0)),
            (2, r(1728.0, -300.0, 2560.0, 1440.0)),
        ];
        let b = [a[1], a[0]];
        assert!(same_layout(&a, &b));
    }

    #[test]
    fn plugged_in_monitor_is_a_change() {
        let laptop = (1, r(0.0, 0.0, 1728.0, 1117.0));
        let monitor = (2, r(1728.0, 0.0, 2560.0, 1440.0));
        assert!(!same_layout(&[laptop], &[laptop, monitor]));
        assert!(!same_layout(&[laptop, monitor], &[laptop]));
    }

    #[test]
    fn moved_display_is_a_change() {
        // The monitor became the main display: the laptop moved.
        let before = [
            (1, r(0.0, 0.0, 1728.0, 1117.0)),
            (2, r(1728.0, 0.0, 2560.0, 1440.0)),
        ];
        let after = [
            (1, r(-1728.0, 0.0, 1728.0, 1117.0)),
            (2, r(0.0, 0.0, 2560.0, 1440.0)),
        ];
        assert!(!same_layout(&before, &after));
    }

    #[test]
    fn live_layout_lists_at_least_one_display() {
        // CI runners and Macs always have a display (headless ones a virtual one).
        let live = live_layout().expect("CGGetActiveDisplayList");
        assert!(!live.is_empty());
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        static kCGColorSpaceDisplayP3: *const c_void;
        fn CGBitmapContextCreateImage(context: *mut c_void) -> *mut c_void;
        fn CGImageRelease(image: *mut c_void);
    }

    /// Convert one pixel `rgb`, given in colour space `space`, to sRGB.
    fn convert(space_name: *const c_void, rgb: [u8; 3]) -> [u8; 4] {
        let mut src = [rgb[0], rgb[1], rgb[2], 255].repeat(4);
        // SAFETY: test-only CoreGraphics calls on a live 2x2 buffer; all
        // objects are released.
        unsafe {
            let space = CGColorSpaceCreateWithName(space_name);
            let context = CGBitmapContextCreate(
                src.as_mut_ptr().cast(),
                2,
                2,
                8,
                8,
                space,
                ALPHA_NONE_SKIP_LAST,
            );
            CGColorSpaceRelease(space);
            assert!(!context.is_null());
            let image = CGBitmapContextCreateImage(context);
            CGContextRelease(context);
            assert!(!image.is_null());
            let out = cgimage_to_srgb(image, 2, 2).unwrap();
            CGImageRelease(image);
            assert_eq!(out.len(), 16);
            [out[0], out[1], out[2], out[3]]
        }
    }

    fn close(a: [u8; 4], b: [u8; 4]) -> bool {
        a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 1)
    }

    #[test]
    fn display_p3_colours_are_converted_to_srgb() {
        // SAFETY: reading CoreGraphics constants.
        let (p3, srgb) = unsafe { (kCGColorSpaceDisplayP3, kCGColorSpaceSRGB) };
        // A muted P3 red is a stronger red in sRGB numbers. Writing the P3
        // numbers unchanged (the old bug) makes it look faded.
        let out = convert(p3, [200, 80, 80]);
        assert_eq!(out[3], 255);
        assert!(
            out[0] > 205 && out[1] < 78 && out[2] < 78,
            "P3 (200,80,80) -> sRGB {out:?}"
        );
        // Grey has the same numbers in both spaces.
        assert!(close(convert(p3, [128, 128, 128]), [128, 128, 128, 255]));
        // sRGB input passes through unchanged.
        assert!(close(convert(srgb, [200, 80, 80]), [200, 80, 80, 255]));
    }

    #[test]
    fn bgra_with_padded_rows_becomes_packed_rgba() {
        // 2x2 pixels, 12 bytes per row (4 bytes of padding).
        let data = [
            1, 2, 3, 0, 4, 5, 6, 0, 9, 9, 9, 9, //
            7, 8, 9, 0, 10, 11, 12, 0, 9, 9, 9, 9,
        ];
        let rgba = bgra_rows_to_rgba(&data, 12, 2, 2).unwrap();
        assert_eq!(
            rgba,
            [3, 2, 1, 255, 6, 5, 4, 255, 9, 8, 7, 255, 12, 11, 10, 255]
        );
        assert!(bgra_rows_to_rgba(&data, 4, 2, 2).is_none());
        assert!(bgra_rows_to_rgba(&data[..10], 12, 2, 2).is_none());
    }
}

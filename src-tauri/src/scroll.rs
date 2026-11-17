//! Scrolling capture mode (SPEC F4).
//!
//! `start_scrolling_capture(region)` hides the overlay, marks the region with
//! a thin click-through border window and shows a small floating panel. While
//! the mode is on, Space / Backspace / Enter / Esc are global keys (the app
//! being scrolled keeps keyboard focus). Each step captures the display, crops
//! the region and hands it to the [`Stitcher`] at once, so problems show
//! immediately. Finish opens the stitched image in the editor window.
//!
//! The border and panel are never part of a step: they sit outside the region
//! where possible, and are excluded from capture (macOS: by window title in the
//! ScreenCaptureKit filter; Windows: `WDA_EXCLUDEFROMCAPTURE`).

use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::capture::store::ProtocolResponse;
use crate::capture::{CaptureError, DisplayInfo, Rect};
use crate::hotkeys::Hotkeys;
use crate::stitch::{ImageRef, StitchError, Stitcher};

pub const BORDER_WINDOW: &str = "scroll-border";
pub const PANEL_WINDOW: &str = "scroll-panel";
pub const EDITOR_WINDOW: &str = "scroll-editor";
/// Window titles the capture filter skips (macOS).
pub const BORDER_TITLE: &str = "Freezr scroll border";
pub const PANEL_TITLE: &str = "Freezr scroll panel";

/// Tallest result, in device pixels (step 07.4).
pub const MAX_ROWS: u32 = 30_000;
/// Largest result in pixels, so memory stays bounded for wide regions
/// (50 M pixels = 200 MB of RGBA).
pub const MAX_PIXELS: u64 = 50_000_000;
/// Width of the panel's preview image, in device pixels.
const PREVIEW_WIDTH: u32 = 480;
/// Logical size of the panel window.
const PANEL_SIZE: (f64, f64) = (280.0, 380.0);
/// Gap between the region and the panel, and from display edges.
const PANEL_MARGIN: f64 = 12.0;
/// The border is drawn this far outside the region (logical pixels).
const BORDER_OUTSET: f64 = 3.0;
/// Let the screen settle after the overlay hides, before the first frame.
const SETTLE: Duration = Duration::from_millis(300);

/// The selected region, in device pixels of the display's frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub display_id: u32,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Size of the panel's preview image; the pixels come from
/// `freezr://localhost/scroll/preview?v=<version>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewMeta {
    pub version: u64,
    pub width: u32,
    pub height: u32,
}

/// Sent to the panel with `scroll-status`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrollStatus {
    /// Frames in the result (0 until the first frame is taken).
    pub steps: usize,
    /// Stitched size so far, device pixels.
    pub width: u32,
    pub height: u32,
    pub max_height: u32,
    /// A capture or stitch is running.
    pub busy: bool,
    pub message: Option<String>,
    pub error: bool,
    pub preview: Option<PreviewMeta>,
    /// Space / Backspace / Enter / Esc work globally (else: use the buttons).
    pub keys_ok: bool,
    /// Device pixels per logical pixel of the captured display.
    pub scale_factor: f64,
}

/// The finished image, waiting for the editor window to fetch it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StitchedMeta {
    pub version: u64,
    pub display_id: u32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

struct Active {
    display: DisplayInfo,
    region: Region,
    stitcher: Option<Stitcher>,
    /// Pixels of the last accepted frame (debug dumps of failed steps).
    last_frame: Vec<u8>,
    busy: bool,
    finish_pending: bool,
    status: ScrollStatus,
}

#[derive(Default)]
struct Inner {
    active: Option<Active>,
    /// Bumped on every start / end, so a late capture result is dropped.
    generation: u64,
    preview: Option<(u64, Vec<u8>)>,
    result: Option<(StitchedMeta, Vec<u8>)>,
}

#[derive(Default)]
pub struct ScrollState {
    inner: Mutex<Inner>,
}

impl ScrollState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("scroll lock")
    }

    /// `freezr://localhost/scroll/preview` and `/scroll/result`.
    pub fn respond(&self, path: &str) -> ProtocolResponse {
        let inner = self.lock();
        let body = match path {
            "/scroll/preview" => inner.preview.as_ref().map(|(_, b)| b.clone()),
            "/scroll/result" => inner.result.as_ref().map(|(_, b)| b.clone()),
            _ => None,
        };
        match body {
            Some(body) => ProtocolResponse {
                status: 200,
                content_type: "application/octet-stream",
                body,
            },
            None => ProtocolResponse {
                status: 404,
                content_type: "text/plain",
                body: b"not found".to_vec(),
            },
        }
    }
}

// ---------------------------------------------------------------------------
// Pure helpers

/// Highest result for a region `width` pixels wide (never below one frame).
pub fn max_rows_for(width: u32, frame_height: u32) -> u32 {
    let by_pixels = (MAX_PIXELS / u64::from(width.max(1))).min(u64::from(MAX_ROWS)) as u32;
    by_pixels.max(frame_height)
}

/// Copy `region` out of a tightly packed RGBA frame. `None` if it does not fit.
pub fn crop(rgba: &[u8], frame_width: u32, frame_height: u32, region: &Region) -> Option<Vec<u8>> {
    if region.width == 0
        || region.height == 0
        || region.x.checked_add(region.width)? > frame_width
        || region.y.checked_add(region.height)? > frame_height
        || rgba.len() != frame_width as usize * frame_height as usize * 4
    {
        return None;
    }
    let stride = frame_width as usize * 4;
    let row = region.width as usize * 4;
    let mut out = Vec::with_capacity(row * region.height as usize);
    for y in region.y as usize..(region.y + region.height) as usize {
        let start = y * stride + region.x as usize * 4;
        out.extend_from_slice(&rgba[start..start + row]);
    }
    Some(out)
}

/// Small preview of the stitched image, at most `max_width` wide. Each output
/// pixel averages 2×2 samples of its source block (cheap even for a tall image).
pub fn thumbnail(img: ImageRef<'_>, max_width: u32) -> (u32, u32, Vec<u8>) {
    let tw = img.width.min(max_width).max(1);
    let th = ((u64::from(img.height) * u64::from(tw)) / u64::from(img.width)).max(1) as u32;
    let sx = f64::from(img.width) / f64::from(tw);
    let sy = f64::from(img.height) / f64::from(th);
    let stride = img.width as usize * 4;
    let mut out = Vec::with_capacity(tw as usize * th as usize * 4);
    for ty in 0..th {
        let y0 = (f64::from(ty) * sy) as usize;
        let y1 = ((f64::from(ty) + 0.5) * sy) as usize;
        let ys = [y0, y1.min(img.height as usize - 1)];
        for tx in 0..tw {
            let x0 = (f64::from(tx) * sx) as usize;
            let x1 = ((f64::from(tx) + 0.5) * sx) as usize;
            let xs = [x0, x1.min(img.width as usize - 1)];
            let mut acc = [0u32; 4];
            for y in ys {
                for x in xs {
                    let i = y * stride + x * 4;
                    for c in 0..4 {
                        acc[c] += u32::from(img.rgba[i + c]);
                    }
                }
            }
            out.extend(acc.map(|v| (v / 4) as u8));
        }
    }
    (tw, th, out)
}

/// Logical rectangle of `region` in global desktop coordinates.
pub fn region_logical(display: &DisplayInfo, region: &Region) -> Rect {
    let s = display.scale_factor;
    Rect {
        x: display.logical.x + f64::from(region.x) / s,
        y: display.logical.y + f64::from(region.y) / s,
        width: f64::from(region.width) / s,
        height: f64::from(region.height) / s,
    }
}

/// Border window: the region grown by a few pixels, kept on the display.
pub fn border_rect(display: &Rect, region: &Rect) -> Rect {
    let x0 = (region.x - BORDER_OUTSET).max(display.x);
    let y0 = (region.y - BORDER_OUTSET).max(display.y);
    let x1 = (region.x + region.width + BORDER_OUTSET).min(display.x + display.width);
    let y1 = (region.y + region.height + BORDER_OUTSET).min(display.y + display.height);
    Rect {
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
    }
}

/// Panel position: right of the region, else left, below, above; if nothing
/// fits, the bottom-right corner of the display (over the region; it is
/// excluded from the capture).
pub fn panel_rect(display: &Rect, region: &Rect, size: (f64, f64)) -> Rect {
    let (w, h) = size;
    let m = PANEL_MARGIN;
    let (dl, dt) = (display.x + m, display.y + m);
    let (dr, db) = (
        display.x + display.width - m,
        display.y + display.height - m,
    );
    let clamp_y = |y: f64| y.min(db - h).max(dt);
    let clamp_x = |x: f64| x.min(dr - w).max(dl);
    let right = region.x + region.width + m;
    let left = region.x - m - w;
    let below = region.y + region.height + m;
    let above = region.y - m - h;
    let (x, y) = if right + w <= dr {
        (right, clamp_y(region.y))
    } else if left >= dl {
        (left, clamp_y(region.y))
    } else if below + h <= db {
        (clamp_x(region.x + region.width - w), below)
    } else if above >= dt {
        (clamp_x(region.x + region.width - w), above)
    } else {
        (dr - w, db - h)
    };
    Rect {
        x: x.round(),
        y: y.round(),
        width: w,
        height: h,
    }
}

/// Debug builds: keep the last failed pair of frames and the stitcher's view of
/// them in `<app cache>/scroll-debug/`, to analyse real-world failures.
fn debug_dump(app: &AppHandle, prev: &[u8], next: &[u8], region: &Region, explain: &str) {
    if !cfg!(debug_assertions) {
        return;
    }
    eprintln!("[freezr] scroll step did not line up:\n{explain}");
    let Ok(cache) = app.path().app_cache_dir() else {
        return;
    };
    let dir = cache.join("scroll-debug");
    let result = std::fs::create_dir_all(&dir).and_then(|()| {
        for (name, rgba) in [("prev.png", prev), ("next.png", next)] {
            image::save_buffer(
                dir.join(name),
                rgba,
                region.width,
                region.height,
                image::ExtendedColorType::Rgba8,
            )
            .map_err(std::io::Error::other)?;
        }
        std::fs::write(dir.join("explain.txt"), explain)
    });
    match result {
        Ok(()) => eprintln!("[freezr] saved the failed pair in {}", dir.display()),
        Err(e) => eprintln!("[freezr] could not save the failed pair: {e}"),
    }
}

/// Human message for a capture failure during a step.
fn capture_message(error: &CaptureError) -> String {
    match error {
        CaptureError::PermissionDenied => {
            "Freezr needs Screen Recording permission. Press Esc and check System Settings.".into()
        }
        CaptureError::DisplayGone(_) => {
            "The display was disconnected. Press Esc and start again.".into()
        }
        _ => "Could not capture the screen. Press Space to try again.".into(),
    }
}

// ---------------------------------------------------------------------------
// Mode control

pub fn is_active(app: &AppHandle) -> bool {
    app.state::<ScrollState>().lock().active.is_some()
}

/// Enter scroll mode for `region`. Must run on the main thread (registers
/// global keys). The first frame is taken in the background.
pub fn start(app: &AppHandle, region: Region) -> Result<(), String> {
    let display = crate::overlay::known_displays(app)
        .into_iter()
        .find(|d| d.id == region.display_id)
        .ok_or("The display is no longer available. Try again.")?;
    if region.width < 16 || region.height < 32 {
        return Err("Select a larger area for a scrolling capture.".into());
    }
    if region.x + region.width > display.pixel_width
        || region.y + region.height > display.pixel_height
    {
        return Err("The selected area is outside the screen.".into());
    }

    let keys_ok = app.state::<Hotkeys>().set_scroll_keys(app, true);
    let generation = {
        let state = app.state::<ScrollState>();
        let mut inner = state.lock();
        if inner.active.is_some() {
            return Err("A scrolling capture is already running.".into());
        }
        inner.generation += 1;
        inner.preview = None;
        inner.active = Some(Active {
            display: display.clone(),
            region,
            stitcher: None,
            last_frame: Vec::new(),
            busy: true,
            finish_pending: false,
            status: ScrollStatus {
                steps: 0,
                width: region.width,
                height: 0,
                max_height: max_rows_for(region.width, region.height),
                busy: true,
                message: Some("Taking the first capture…".into()),
                error: false,
                preview: None,
                keys_ok,
                scale_factor: display.scale_factor,
            },
        });
        inner.generation
    };

    // Hide the frozen overlay; on macOS this also gives focus back to the
    // app under it, so the user can scroll it right away.
    crate::overlay::cancel(app);

    let app = app.clone();
    std::thread::spawn(move || {
        show_mode_windows(&app, &display, &region);
        std::thread::sleep(SETTLE);
        run_step(&app, generation);
    });
    Ok(())
}

/// Space / the scrolling hotkey: capture the next step.
pub fn step(app: &AppHandle) {
    let generation = {
        let state = app.state::<ScrollState>();
        let mut inner = state.lock();
        let generation = inner.generation;
        let Some(active) = inner.active.as_mut() else {
            return;
        };
        // Without a stitcher the first frame failed: this retries it.
        if active.busy {
            return;
        }
        active.busy = true;
        active.status.busy = true;
        generation
    };
    emit_status(app);
    let app = app.clone();
    std::thread::spawn(move || run_step(&app, generation));
}

/// Capture, crop and stitch one frame (worker thread).
fn run_step(app: &AppHandle, generation: u64) {
    let target = {
        let state = app.state::<ScrollState>();
        let inner = state.lock();
        match inner.active.as_ref() {
            Some(a) if inner.generation == generation => Some((a.display.clone(), a.region)),
            _ => None,
        }
    };
    let Some((display, region)) = target else {
        return;
    };

    let pixels = crate::overlay::capture_display(app, &display).and_then(|frame| {
        crop(&frame.rgba, frame.width, frame.height, &region).ok_or_else(|| {
            CaptureError::Failed(format!(
                "region {region:?} outside frame {}x{}",
                frame.width, frame.height
            ))
        })
    });

    let finish_now = {
        let state = app.state::<ScrollState>();
        let mut inner = state.lock();
        if inner.generation != generation {
            return; // cancelled or finished meanwhile
        }
        let mut preview = None;
        let Some(active) = inner.active.as_mut() else {
            return;
        };
        active.busy = false;
        active.status.busy = false;
        match pixels {
            Err(e) => {
                eprintln!("[freezr] scroll step capture failed: {e:?}");
                active.status.message = Some(capture_message(&e));
                active.status.error = true;
            }
            Ok(rgba) => {
                let image = ImageRef::new(region.width, region.height, &rgba)
                    .expect("crop has the region size");
                let outcome = match active.stitcher.as_mut() {
                    None => {
                        active.stitcher = Some(Stitcher::new(image, active.status.max_height));
                        Ok(())
                    }
                    Some(st) => st.push(image).map(|_| ()),
                };
                if let Err(e) = &outcome
                    && matches!(e, StitchError::NoOverlap | StitchError::ScrolledUp)
                    && let Some(st) = active.stitcher.as_ref()
                {
                    debug_dump(app, &active.last_frame, &rgba, &region, &st.explain(image));
                }
                match outcome {
                    Ok(()) => {
                        active.last_frame = rgba.clone();
                        let st = active.stitcher.as_ref().expect("stitcher");
                        active.status.message = None;
                        active.status.error = false;
                        preview = Some(thumbnail(st.image(), PREVIEW_WIDTH));
                    }
                    Err(e) => {
                        active.status.message = Some(e.to_string());
                        active.status.error = !matches!(e, StitchError::NotScrolled);
                    }
                }
            }
        }
        if let Some(st) = active.stitcher.as_ref() {
            active.status.steps = st.steps();
            active.status.height = st.rows();
        }
        let finish_now = active.finish_pending;
        if let Some((w, h, bytes)) = preview {
            let version = inner.preview.as_ref().map_or(1, |(v, _)| v + 1);
            inner.preview = Some((version, bytes));
            if let Some(active) = inner.active.as_mut() {
                active.status.preview = Some(PreviewMeta {
                    version,
                    width: w,
                    height: h,
                });
            }
        }
        finish_now
    };
    emit_status(app);
    if finish_now {
        let app2 = app.clone();
        let _ = app.run_on_main_thread(move || finish(&app2));
    }
}

/// Backspace: remove the last step.
pub fn undo(app: &AppHandle) {
    {
        let state = app.state::<ScrollState>();
        let mut inner = state.lock();
        let Some(active) = inner.active.as_mut() else {
            return;
        };
        if active.busy {
            return;
        }
        let Some(st) = active.stitcher.as_mut() else {
            return;
        };
        if st.undo() {
            active.status.message = Some("Removed the last step.".into());
        } else {
            active.status.message = Some("Nothing to remove: this is the first capture.".into());
        }
        active.status.error = false;
        active.status.steps = st.steps();
        active.status.height = st.rows();
        let (w, h, bytes) = thumbnail(st.image(), PREVIEW_WIDTH);
        let version = inner.preview.as_ref().map_or(1, |(v, _)| v + 1);
        inner.preview = Some((version, bytes));
        if let Some(active) = inner.active.as_mut() {
            active.status.preview = Some(PreviewMeta {
                version,
                width: w,
                height: h,
            });
        }
    }
    emit_status(app);
}

/// Enter: end the mode and open the result in the editor. Must run on the
/// main thread (unregisters global keys).
pub fn finish(app: &AppHandle) {
    let meta = {
        let state = app.state::<ScrollState>();
        let mut inner = state.lock();
        let Some(active) = inner.active.as_mut() else {
            return;
        };
        if active.busy {
            // Finish right after the running step.
            active.finish_pending = true;
            return;
        }
        let Some(active) = inner.active.take() else {
            return;
        };
        inner.generation += 1;
        inner.preview = None;
        let Some(st) = active.stitcher else {
            drop(inner);
            end_mode(app);
            return;
        };
        let meta = StitchedMeta {
            version: inner.generation,
            display_id: active.display.id,
            width: active.region.width,
            height: st.rows(),
            scale_factor: active.display.scale_factor,
        };
        inner.result = Some((meta.clone(), st.into_rgba()));
        (meta, active.display)
    };
    end_mode(app);
    let app = app.clone();
    std::thread::spawn(move || open_editor(&app, &meta.0, &meta.1));
}

/// Esc: leave the mode and drop everything.
pub fn cancel(app: &AppHandle) {
    {
        let state = app.state::<ScrollState>();
        let mut inner = state.lock();
        if inner.active.take().is_none() {
            return;
        }
        inner.generation += 1;
        inner.preview = None;
    }
    end_mode(app);
    crate::overlay::platform::return_focus(app);
}

/// Unregister the keys and hide the border and panel.
fn end_mode(app: &AppHandle) {
    app.state::<Hotkeys>().set_scroll_keys(app, false);
    for label in [BORDER_WINDOW, PANEL_WINDOW] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.hide();
        }
    }
}

pub fn status(app: &AppHandle) -> Option<ScrollStatus> {
    app.state::<ScrollState>()
        .lock()
        .active
        .as_ref()
        .map(|a| a.status.clone())
}

fn emit_status(app: &AppHandle) {
    if let Some(status) = status(app) {
        let _ = app.emit_to(PANEL_WINDOW, "scroll-status", status);
    }
}

// ---------------------------------------------------------------------------
// Result / editor window

/// Size of the finished image for the editor window (pixels at `/scroll/result`).
pub fn stitched(app: &AppHandle) -> Option<StitchedMeta> {
    app.state::<ScrollState>()
        .lock()
        .result
        .as_ref()
        .map(|(m, _)| m.clone())
}

/// The editor has the pixels: free the Rust copy.
pub fn release_stitched(app: &AppHandle, version: u64) {
    let state = app.state::<ScrollState>();
    let mut inner = state.lock();
    if inner
        .result
        .as_ref()
        .is_some_and(|(m, _)| m.version == version)
    {
        inner.result = None;
    }
}

/// Close the editor window (after copy / save, or Esc) and free the result.
pub fn close_editor(app: &AppHandle) {
    app.state::<ScrollState>().lock().result = None;
    if let Some(w) = app.get_webview_window(EDITOR_WINDOW) {
        let _ = w.destroy();
    }
    crate::overlay::platform::return_focus(app);
}

/// The editor window was closed with its close button.
pub fn editor_closed(app: &AppHandle) {
    app.state::<ScrollState>().lock().result = None;
}

fn open_editor(app: &AppHandle, meta: &StitchedMeta, display: &DisplayInfo) {
    if let Some(old) = app.get_webview_window(EDITOR_WINDOW) {
        let _ = old.destroy();
    }
    let d = &display.logical;
    let image_w = f64::from(meta.width) / meta.scale_factor;
    let max_width = d.width * 0.9;
    let width = (image_w + 48.0).clamp(720.0_f64.min(max_width), max_width);
    let height = d.height * 0.85;
    let x = d.x + (d.width - width) / 2.0;
    let y = d.y + (d.height - height) / 2.0;
    let built = WebviewWindowBuilder::new(app, EDITOR_WINDOW, WebviewUrl::App("index.html".into()))
        .title("Scrolling capture — Freezr")
        .inner_size(width, height)
        .min_inner_size(640.0, 400.0)
        .position(x, y)
        .focused(true)
        .visible(true)
        .build();
    match built {
        Ok(window) => {
            #[cfg(target_os = "macos")]
            let _ = app.show();
            let _ = window.show();
            let _ = window.set_focus();
        }
        Err(e) => {
            eprintln!("[freezr] could not open the scrolling capture editor: {e}");
            app.state::<ScrollState>().lock().result = None;
            crate::show_main_window(app, crate::MainTab::History);
            let _ = app.emit_to(
                crate::MAIN_WINDOW,
                "capture-error",
                "Freezr could not open the scrolling capture. Try again.",
            );
        }
    }
}

// ---------------------------------------------------------------------------
// Border and panel windows

fn helper_window(
    app: &AppHandle,
    label: &str,
    title: &str,
    size: (f64, f64),
) -> tauri::Result<WebviewWindow> {
    if let Some(w) = app.get_webview_window(label) {
        return Ok(w);
    }
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(size.0, size.1)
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
    crate::toast::platform::prepare(&window);
    platform::exclude_from_capture(&window);
    Ok(window)
}

/// Create (once) and show the border and the panel for `region`.
fn show_mode_windows(app: &AppHandle, display: &DisplayInfo, region: &Region) {
    let all = crate::overlay::known_displays(app);
    let region_rect = region_logical(display, region);
    let border = border_rect(&display.logical, &region_rect);
    let panel = panel_rect(&display.logical, &region_rect, PANEL_SIZE);

    match helper_window(
        app,
        BORDER_WINDOW,
        BORDER_TITLE,
        (border.width, border.height),
    ) {
        Ok(w) => {
            let _ = w.set_ignore_cursor_events(true);
            crate::toast::place_rect(&w, display, &all, border);
            crate::toast::platform::show(&w);
        }
        Err(e) => eprintln!("[freezr] could not create the scroll border: {e}"),
    }
    match helper_window(app, PANEL_WINDOW, PANEL_TITLE, PANEL_SIZE) {
        Ok(w) => {
            crate::toast::place_rect(&w, display, &all, panel);
            crate::toast::platform::show(&w);
            emit_status(app);
        }
        Err(e) => eprintln!("[freezr] could not create the scroll panel: {e}"),
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use tauri::WebviewWindow;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE,
    };

    /// Keep the window out of screen captures (Windows 10 2004+).
    pub fn exclude_from_capture(window: &WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else {
            return;
        };
        let hwnd = HWND(hwnd.0);
        // SAFETY: a live window handle owned by Tauri.
        if let Err(e) = unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) } {
            eprintln!("[freezr] could not exclude a window from capture: {e}");
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use tauri::WebviewWindow;

    /// macOS: the ScreenCaptureKit filter skips these windows by title.
    pub fn exclude_from_capture(_window: &WebviewWindow) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: f64, y: f64, width: f64, height: f64) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    /// Analyse a dumped pair: `FREEZR_PAIR_DIR=<dir> cargo test real_pair -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a dumped pair of frames"]
    fn real_pair() {
        let dir =
            std::path::PathBuf::from(std::env::var("FREEZR_PAIR_DIR").expect("FREEZR_PAIR_DIR"));
        let load = |name: &str| image::open(dir.join(name)).expect(name).to_rgba8();
        let (a, b) = (load("prev.png"), load("next.png"));
        let (w, h) = a.dimensions();
        let mut st = Stitcher::new(ImageRef::new(w, h, a.as_raw()).unwrap(), MAX_ROWS);
        let next = ImageRef::new(w, h, b.as_raw()).unwrap();
        println!("{}", st.explain(next));
        println!("result: {:?}", st.push(next));
    }

    #[test]
    fn json_field_names_match_the_frontend() {
        let status = ScrollStatus {
            steps: 2,
            width: 10,
            height: 20,
            max_height: 30,
            busy: false,
            message: None,
            error: false,
            preview: Some(PreviewMeta {
                version: 1,
                width: 5,
                height: 6,
            }),
            keys_ok: true,
            scale_factor: 2.0,
        };
        let json = serde_json::to_value(&status).unwrap();
        for key in ["maxHeight", "keysOk", "scaleFactor", "preview"] {
            assert!(json.get(key).is_some(), "{key}");
        }
        let region: Region =
            serde_json::from_str(r#"{"displayId":3,"x":1,"y":2,"width":300,"height":400}"#)
                .unwrap();
        assert_eq!(region.display_id, 3);
        assert_eq!(region.height, 400);
    }

    #[test]
    fn crops_the_region() {
        // 4x3 frame, pixel value = index.
        let frame: Vec<u8> = (0..12u8).flat_map(|i| [i, i, i, 255]).collect();
        let region = Region {
            display_id: 1,
            x: 1,
            y: 1,
            width: 2,
            height: 2,
        };
        let out = crop(&frame, 4, 3, &region).unwrap();
        let firsts: Vec<u8> = out.chunks(4).map(|p| p[0]).collect();
        assert_eq!(firsts, [5, 6, 9, 10]);
        let outside = Region { x: 3, ..region };
        assert!(crop(&frame, 4, 3, &outside).is_none());
    }

    #[test]
    fn height_limit_depends_on_width() {
        assert_eq!(max_rows_for(1000, 800), MAX_ROWS);
        assert_eq!(max_rows_for(2500, 800), 20_000);
        // Never below one frame.
        assert_eq!(max_rows_for(100_000, 800), 800);
    }

    #[test]
    fn thumbnail_keeps_the_aspect_ratio() {
        let rgba = vec![200u8; 1000 * 3000 * 4];
        let (w, h, bytes) = thumbnail(ImageRef::new(1000, 3000, &rgba).unwrap(), 480);
        assert_eq!((w, h), (480, 1440));
        assert_eq!(bytes.len(), 480 * 1440 * 4);
        assert!(bytes.iter().all(|&b| b == 200));
        // Narrow images are not enlarged.
        let small = vec![0u8; 100 * 50 * 4];
        let (w, h, _) = thumbnail(ImageRef::new(100, 50, &small).unwrap(), 480);
        assert_eq!((w, h), (100, 50));
    }

    #[test]
    fn region_converts_to_global_logical_points() {
        let display = DisplayInfo::from_logical(7, rect(1440.0, 0.0, 1920.0, 1080.0), 2.0);
        let region = Region {
            display_id: 7,
            x: 200,
            y: 100,
            width: 800,
            height: 600,
        };
        assert_eq!(
            region_logical(&display, &region),
            rect(1540.0, 50.0, 400.0, 300.0)
        );
    }

    #[test]
    fn border_surrounds_the_region_but_stays_on_the_display() {
        let display = rect(0.0, 0.0, 1000.0, 800.0);
        assert_eq!(
            border_rect(&display, &rect(100.0, 100.0, 200.0, 100.0)),
            rect(97.0, 97.0, 206.0, 106.0)
        );
        assert_eq!(border_rect(&display, &display), display);
    }

    #[test]
    fn panel_goes_beside_the_region_when_it_fits() {
        let display = rect(0.0, 0.0, 1440.0, 900.0);
        let size = (280.0, 380.0);
        // Right of the region.
        let p = panel_rect(&display, &rect(100.0, 100.0, 600.0, 600.0), size);
        assert_eq!((p.x, p.y), (712.0, 100.0));
        // No room on the right: left.
        let p = panel_rect(&display, &rect(700.0, 100.0, 700.0, 600.0), size);
        assert_eq!((p.x, p.y), (408.0, 100.0));
        // Wide region: below.
        let p = panel_rect(&display, &rect(20.0, 20.0, 1400.0, 400.0), size);
        assert_eq!((p.x, p.y), (1140.0, 432.0));
        // Full screen: bottom-right corner.
        let p = panel_rect(&display, &display, size);
        assert_eq!((p.x, p.y), (1148.0, 508.0));
        // Kept inside the display vertically.
        let p = panel_rect(&display, &rect(100.0, 700.0, 300.0, 150.0), size);
        assert_eq!((p.x, p.y), (412.0, 508.0));
    }
}

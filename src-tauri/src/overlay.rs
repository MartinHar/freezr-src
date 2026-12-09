//! Capture flow and overlay windows.
//!
//! hotkey / tray / `start_capture` → [`trigger_capture`] → worker thread:
//! capture all displays → store frames → make sure one overlay per display
//! exists → emit `capture-ready` to each overlay. The overlay draws its frame
//! and calls `overlay_ready`; only then is the window shown, so an old or empty
//! frame never flashes. Esc / `cancel_capture` hides everything and frees the frames.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::AppState;
use crate::capture::session::{Session, SessionId};
use crate::capture::store::FrameStore;
use crate::capture::{CaptureError, DisplayId, DisplayInfo, Frame, Permission, ScreenCapturer};
use crate::winlist::PixelRect;

pub const OVERLAY_TITLE: &str = "Freezr overlay";
/// Titles of our windows that captures never contain (macOS filter).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub const HIDDEN_FROM_CAPTURE: [&str; 5] = [
    OVERLAY_TITLE,
    crate::scroll::BORDER_TITLE,
    crate::scroll::PANEL_TITLE,
    crate::record::BORDER_TITLE,
    crate::record::CONTROL_TITLE,
];
pub const PERMISSION_WINDOW: &str = "permission";

pub fn overlay_label(id: DisplayId) -> String {
    format!("overlay-{id}")
}

pub struct CaptureState {
    capturer: Box<dyn ScreenCapturer>,
    session: Mutex<Session>,
    pub frames: FrameStore,
    /// Displays that currently have an overlay window, with the geometry used.
    overlays: Mutex<HashMap<DisplayId, DisplayInfo>>,
    /// Displays whose overlay reported "ready" in the current session.
    ready: Mutex<Vec<DisplayId>>,
    /// macOS: when each display's native image went on screen (ms after the
    /// hotkey), by display, for the latency badge.
    shown: Mutex<HashMap<DisplayId, (SessionId, f64)>>,
    /// The current capture was started with the scrolling-capture hotkey:
    /// confirming the selection enters scroll mode instead of the editor.
    scrolling: AtomicBool,
    /// Started with the record hotkey: confirming the selection records.
    recording: AtomicBool,
    /// Started with the "Copy text" hotkey: text on the screen can be selected.
    text: AtomicBool,
    /// Started with the "Capture window" hotkey: a click picks a window.
    window: AtomicBool,
    /// App windows of the current session per display (SPEC F13), front to back.
    windows: Mutex<(SessionId, HashMap<DisplayId, Vec<PixelRect>>)>,
    /// Text recognised on each frozen display of the current session, started
    /// in Rust as soon as the pixels are there (SPEC F12): no round trip of
    /// the frame through the overlay page.
    screen_text: Mutex<(SessionId, HashMap<DisplayId, Arc<TextJob>>)>,
}

/// Words found on one frozen display; filled once by a background thread.
#[derive(Default)]
struct TextJob {
    result: Mutex<Option<Result<Vec<Vec<crate::ocr::Word>>, String>>>,
    done: Condvar,
}

impl CaptureState {
    /// Current Screen Recording permission (always granted on Windows).
    pub fn permission(&self) -> Permission {
        self.capturer.permission()
    }

    /// Ask for the permission (macOS shows the system prompt the first time and
    /// adds Freezr to the Screen Recording list).
    pub fn request_permission(&self) -> Permission {
        self.capturer.request_permission()
    }

    pub fn new(capturer: Box<dyn ScreenCapturer>) -> Self {
        Self {
            capturer,
            session: Mutex::new(Session::default()),
            frames: FrameStore::default(),
            overlays: Mutex::new(HashMap::new()),
            ready: Mutex::new(Vec::new()),
            shown: Mutex::new(HashMap::new()),
            scrolling: AtomicBool::new(false),
            recording: AtomicBool::new(false),
            text: AtomicBool::new(false),
            window: AtomicBool::new(false),
            windows: Mutex::new((0, HashMap::new())),
            screen_text: Mutex::new((0, HashMap::new())),
        }
    }
}

/// Sent to an overlay when its frame is ready to fetch.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameMeta {
    pub session: SessionId,
    pub display_id: DisplayId,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
    /// Settings → Advanced → "Show capture latency".
    pub show_latency: bool,
    /// macOS: the frame is already on screen as a native image; the overlay
    /// must not fetch or draw it.
    pub drawn_natively: bool,
    /// Started with the scrolling-capture hotkey (see [`CaptureState`]).
    pub scrolling: bool,
    /// Started with the record hotkey.
    pub recording: bool,
    /// Started with the "Copy text" hotkey (SPEC F12).
    pub text: bool,
    /// Started with the "Capture window" hotkey (SPEC F13).
    pub window: bool,
}

/// Start a capture unless one is already running or shown.
pub fn trigger_capture(app: &AppHandle) {
    trigger(app, Intent::Edit);
}

/// Scrolling-capture hotkey: freeze, select, then scroll mode.
pub fn trigger_scrolling_capture(app: &AppHandle) {
    trigger(app, Intent::Scroll);
}

/// Record hotkey: freeze, select, then record.
pub fn trigger_recording_capture(app: &AppHandle) {
    trigger(app, Intent::Record);
}

/// "Copy text" hotkey: freeze, select, then copy the text in the selection.
pub fn trigger_text_capture(app: &AppHandle) {
    trigger(app, Intent::Text);
}

/// "Capture window" hotkey: freeze, then a click picks a window.
pub fn trigger_window_capture(app: &AppHandle) {
    trigger(app, Intent::Window);
}

/// What confirming the selection does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Intent {
    Edit,
    Scroll,
    Record,
    Text,
    Window,
}

fn trigger(app: &AppHandle, intent: Intent) {
    let started = Instant::now();
    if crate::scroll::is_active(app) {
        eprintln!("[freezr] capture ignored: scrolling capture is running");
        return;
    }
    if crate::record::is_recording(app) {
        eprintln!("[freezr] capture ignored: recording is running");
        return;
    }
    let state = app.state::<CaptureState>();
    let Some(session) = state.session.lock().expect("session lock").begin(started) else {
        eprintln!("[freezr] capture ignored: overlay already open");
        return;
    };
    state
        .scrolling
        .store(intent == Intent::Scroll, Ordering::SeqCst);
    state
        .recording
        .store(intent == Intent::Record, Ordering::SeqCst);
    state.text.store(intent == Intent::Text, Ordering::SeqCst);
    state
        .window
        .store(intent == Intent::Window, Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || run_capture(&app, session));
}

fn run_capture(app: &AppHandle, session: SessionId) {
    let state = app.state::<CaptureState>();

    if state.capturer.permission() == Permission::Denied {
        state.capturer.request_permission();
        state.session.lock().expect("session lock").reset();
        permission_missing(app);
        return;
    }

    // The window list at the frozen moment, read next to the capture (SPEC F13).
    let window_list = std::thread::spawn(crate::winlist::list);

    let t_capture = Instant::now();
    let frames = match state.capturer.capture_all() {
        Ok(frames) => frames,
        Err(e) => {
            state.session.lock().expect("session lock").reset();
            if e == CaptureError::PermissionDenied {
                permission_missing(app);
            } else {
                report_error(app, &e);
            }
            return;
        }
    };
    eprintln!(
        "[freezr] captured {} display(s) in {} ms",
        frames.len(),
        t_capture.elapsed().as_millis()
    );

    let show_latency = app
        .state::<AppState>()
        .settings
        .lock()
        .map(|s| s.advanced.debug_latency_overlay)
        .unwrap_or(false);
    let native = frames.iter().all(|f| f.native.is_some());
    let scrolling = state.scrolling.load(Ordering::SeqCst);
    let recording = state.recording.load(Ordering::SeqCst);
    let text = state.text.load(Ordering::SeqCst);
    let window = state.window.load(Ordering::SeqCst);
    let metas: Vec<FrameMeta> = frames
        .iter()
        .map(|f| FrameMeta {
            session,
            display_id: f.display.id,
            width: f.width,
            height: f.height,
            scale_factor: f.display.scale_factor,
            show_latency,
            drawn_natively: native,
            scrolling,
            recording,
            text,
            window,
        })
        .collect();
    let displays: Vec<DisplayInfo> = frames.iter().map(|f| f.display.clone()).collect();

    state.ready.lock().expect("ready lock").clear();
    let frozen = state
        .session
        .lock()
        .expect("session lock")
        .freeze(session, displays.iter().map(|d| d.id).collect());
    if !frozen {
        return; // Cancelled while capturing; the frames are dropped here.
    }

    if let Err(e) = sync_overlays(app, &displays) {
        eprintln!("[freezr] overlay windows: {e}");
        cancel(app);
        report_error(app, &CaptureError::Failed(e.to_string()));
        return;
    }

    if native {
        // macOS: hand the captured images straight to the windows and show
        // them now. The webview on top is transparent.
        let focus = platform::display_under_cursor(&displays).or(displays.first().map(|d| d.id));
        for frame in &frames {
            if let (Some(image), Some(window)) = (
                frame.native.as_ref(),
                app.get_webview_window(&overlay_label(frame.display.id)),
            ) {
                let app = app.clone();
                let id = frame.display.id;
                platform::show_frozen_image(
                    &window,
                    image,
                    frame.display.scale_factor,
                    focus == Some(id),
                    Box::new(move || record_shown(&app, id, session)),
                );
            }
        }
        log_since_hotkey(app, session, "overlays show requested");
    } else {
        state.frames.replace(frames.clone());
    }
    let ids: Vec<DisplayId> = displays.iter().map(|d| d.id).collect();

    for meta in metas {
        let _ = app.emit_to(
            overlay_label(meta.display_id).as_str(),
            "capture-ready",
            meta,
        );
    }
    log_since_hotkey(app, session, "frames sent to overlays");
    send_window_rects(
        app,
        session,
        &displays,
        window_list.join().unwrap_or_default(),
    );
    if !native {
        emit_pixels_ready(app, session, &ids);
        if text {
            start_screen_text(app);
        }
    }

    if native {
        // Off the hot path: RGBA copies for selection, colour picker and export.
        let t = Instant::now();
        let mut frames = frames;
        let ok = std::thread::scope(|scope| {
            frames
                .iter_mut()
                .map(|f| scope.spawn(move || f.ensure_rgba()))
                .collect::<Vec<_>>()
                .into_iter()
                .all(|h| matches!(h.join(), Ok(Ok(()))))
        });
        if !ok {
            eprintln!("[freezr] could not convert a frame to RGBA");
        }
        for f in &mut frames {
            f.native = None;
        }
        // Store only if this capture is still the one on screen.
        if state.session.lock().expect("session lock").current() == Some(session) {
            state.frames.replace(frames);
            emit_pixels_ready(app, session, &ids);
            if text {
                start_screen_text(app);
            }
        }
        eprintln!(
            "[freezr]   RGBA copies ready in {} ms (background)",
            t.elapsed().as_millis()
        );
    }
}

/// The RGBA copy of each frame can now be fetched (loupe, colour picker).
fn emit_pixels_ready(app: &AppHandle, session: SessionId, ids: &[DisplayId]) {
    for id in ids {
        let _ = app.emit_to(overlay_label(*id).as_str(), "frame-pixels-ready", session);
    }
}

/// A drag started on `display_id`: every other overlay clears its selection,
/// so only one display holds a selection.
pub fn claim_selection(app: &AppHandle, display_id: DisplayId) {
    // Keyboard (Esc, shortcuts) follows the display the user works on.
    if let Some(w) = app.get_webview_window(&overlay_label(display_id)) {
        let _ = w.set_focus();
    }
    let labels: Vec<String> = app
        .state::<CaptureState>()
        .overlays
        .lock()
        .expect("overlays lock")
        .keys()
        .filter(|id| **id != display_id)
        .map(|id| overlay_label(*id))
        .collect();
    for label in labels {
        let _ = app.emit_to(label.as_str(), "selection-claimed", display_id);
    }
}

/// Runs on the main thread right after a native image was put on screen.
fn record_shown(app: &AppHandle, display_id: DisplayId, session: SessionId) {
    let state = app.state::<CaptureState>();
    let Some(started) = state.session.lock().expect("session lock").started(session) else {
        return;
    };
    let ms = started.elapsed().as_secs_f64() * 1000.0;
    eprintln!("[freezr]   display {display_id} on screen {ms:.0} ms after the hotkey");
    state
        .shown
        .lock()
        .expect("shown lock")
        .insert(display_id, (session, ms));
}

fn log_since_hotkey(app: &AppHandle, session: SessionId, what: &str) {
    let state = app.state::<CaptureState>();
    if let Some(started) = state.session.lock().expect("session lock").started(session) {
        eprintln!(
            "[freezr]   {what} {} ms after the hotkey",
            started.elapsed().as_millis()
        );
    }
}

/// Create, move or close overlay windows so there is exactly one per display.
/// Must not run on the main thread (window creation would deadlock on Windows).
pub fn sync_overlays(app: &AppHandle, displays: &[DisplayInfo]) -> tauri::Result<()> {
    let state = app.state::<CaptureState>();
    let mut overlays = state.overlays.lock().expect("overlays lock");

    let wanted: Vec<DisplayId> = displays.iter().map(|d| d.id).collect();
    let gone: Vec<DisplayId> = overlays
        .keys()
        .filter(|id| !wanted.contains(id))
        .copied()
        .collect();
    for id in gone {
        if let Some(w) = app.get_webview_window(&overlay_label(id)) {
            let _ = w.destroy();
        }
        overlays.remove(&id);
    }

    let primary_height = crate::capture::primary_height(displays);
    for display in displays {
        let label = overlay_label(display.id);
        let window = match app.get_webview_window(&label) {
            Some(w) => w,
            None => create_overlay(app, &label)?,
        };
        // Always re-place: macOS moves hidden windows off a display that
        // slept or was reconnected (onto the laptop screen), even when the
        // display geometry itself did not change.
        place(&window, display, primary_height)?;
        overlays.insert(display.id, display.clone());
    }
    Ok(())
}

fn create_overlay(app: &AppHandle, label: &str) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(OVERLAY_TITLE)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .shadow(false)
        .focused(false)
        .visible(false)
        .transparent(true);
    // macOS: the first click on an overlay that is not the key window (another
    // display's) must start the drag, not only focus the window.
    #[cfg(target_os = "macos")]
    let builder = builder.accept_first_mouse(true);
    let window = builder.build()?;
    platform::raise_level(&window);
    Ok(window)
}

#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
fn place(
    window: &WebviewWindow,
    display: &DisplayInfo,
    primary_height: Option<f64>,
) -> tauri::Result<()> {
    #[cfg(target_os = "windows")]
    {
        use tauri::{PhysicalPosition, PhysicalSize};
        window.set_position(PhysicalPosition::new(
            display.physical_origin.0,
            display.physical_origin.1,
        ))?;
        window.set_size(PhysicalSize::new(display.pixel_width, display.pixel_height))?;
    }
    // macOS: set the NSWindow frame directly. Tauri's logical positioning
    // converts with the scale factor of the screen the window is currently on,
    // which misplaces windows when displays have different scale factors.
    #[cfg(target_os = "macos")]
    {
        let h = primary_height.unwrap_or(display.logical.height);
        platform::set_frame(window, display.cocoa_frame(h));
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        use tauri::{LogicalPosition, LogicalSize};
        window.set_position(LogicalPosition::new(display.logical.x, display.logical.y))?;
        window.set_size(LogicalSize::new(
            display.logical.width,
            display.logical.height,
        ))?;
    }
    Ok(())
}

/// The overlay drew its frame: show it. The overlay under the mouse pointer
/// gets keyboard focus.
pub fn overlay_ready(app: &AppHandle, display_id: DisplayId, session: SessionId) {
    let state = app.state::<CaptureState>();
    if state
        .session
        .lock()
        .expect("session lock")
        .started(session)
        .is_none()
    {
        return;
    }
    state.ready.lock().expect("ready lock").push(display_id);
    let Some(window) = app.get_webview_window(&overlay_label(display_id)) else {
        return;
    };
    let _ = window.show();
    let displays: Vec<DisplayInfo> = state
        .overlays
        .lock()
        .expect("overlays lock")
        .values()
        .cloned()
        .collect();
    let focus_id = platform::display_under_cursor(&displays).unwrap_or(display_id);
    if focus_id == display_id {
        let _ = window.set_focus();
    }
}

/// Time the overlay spent on its frame, reported with `overlay_painted`.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayTimings {
    pub fetch_ms: f64,
    pub draw_ms: f64,
}

/// The overlay painted its first visible frame. Returns the latency in ms
/// (hotkey → painted) for the debug badge.
pub fn overlay_painted(
    app: &AppHandle,
    display_id: DisplayId,
    session: SessionId,
    timings: &OverlayTimings,
) -> Option<f64> {
    let state = app.state::<CaptureState>();
    let started = state
        .session
        .lock()
        .expect("session lock")
        .started(session)?;
    // macOS: the native image is what the user sees; report when it went on screen.
    let native = state
        .shown
        .lock()
        .expect("shown lock")
        .get(&display_id)
        .filter(|(s, _)| *s == session)
        .map(|(_, ms)| *ms);
    if let Some(ms) = native {
        eprintln!("[freezr] capture latency (hotkey → on screen) display {display_id}: {ms:.0} ms");
        return Some(ms);
    }
    let ms = started.elapsed().as_secs_f64() * 1000.0;
    eprintln!(
        "[freezr] capture latency (hotkey → painted) display {display_id}: {ms:.0} ms \
         (overlay fetch {:.0} ms, draw {:.0} ms)",
        timings.fetch_ms, timings.draw_ms
    );
    Some(ms)
}

/// Hide every overlay, free the frames, go back to idle.
pub fn cancel(app: &AppHandle) {
    let state = app.state::<CaptureState>();
    let was_active = state.session.lock().expect("session lock").reset();
    state.frames.clear();
    state.ready.lock().expect("ready lock").clear();
    let labels: Vec<String> = state
        .overlays
        .lock()
        .expect("overlays lock")
        .keys()
        .map(|id| overlay_label(*id))
        .collect();
    for label in labels {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.hide();
            platform::clear_frozen_image(&w);
        }
        let _ = app.emit_to(label.as_str(), "capture-cancelled", ());
    }
    if was_active {
        platform::return_focus(app);
    }
}

/// Window rectangles of one display, sent with `window-rects`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowRects {
    pub session: SessionId,
    pub display_id: DisplayId,
    pub rects: Vec<PixelRect>,
}

/// Store and send each overlay its display's window rectangles.
fn send_window_rects(
    app: &AppHandle,
    session: SessionId,
    displays: &[DisplayInfo],
    windows: Vec<crate::winlist::Bounds>,
) {
    let per_display: HashMap<DisplayId, Vec<PixelRect>> = displays
        .iter()
        .map(|d| {
            (
                d.id,
                crate::winlist::for_display(&windows, crate::winlist::UNITS, d),
            )
        })
        .collect();
    let state = app.state::<CaptureState>();
    *state.windows.lock().expect("windows lock") = (session, per_display.clone());
    for (display_id, rects) in per_display {
        let _ = app.emit_to(
            overlay_label(display_id).as_str(),
            "window-rects",
            WindowRects {
                session,
                display_id,
                rects,
            },
        );
    }
}

/// Window rectangles of the current capture on a display (for an overlay
/// that loaded after `window-rects` was sent). `None` until they are known.
/// Start reading the text of every frozen display of the current capture
/// (those whose pixels are ready and that are not read yet).
pub fn start_screen_text(app: &AppHandle) {
    let ids: Vec<DisplayId> = app
        .state::<CaptureState>()
        .overlays
        .lock()
        .expect("overlays lock")
        .keys()
        .copied()
        .collect();
    for id in ids {
        let _ = text_job(app, id);
    }
}

/// The text job of a display in the current capture, started if needed.
/// None when there is no capture or its pixels are not ready.
fn text_job(app: &AppHandle, display_id: DisplayId) -> Option<Arc<TextJob>> {
    let state = app.state::<CaptureState>();
    let session = state.session.lock().expect("session lock").current()?;
    let mut jobs = state.screen_text.lock().expect("screen text lock");
    if jobs.0 != session {
        *jobs = (session, HashMap::new());
    }
    if let Some(job) = jobs.1.get(&display_id) {
        return Some(job.clone());
    }
    let frame = state.frames.get(display_id)?;
    if frame.rgba.is_empty() {
        return None;
    }
    let job = Arc::new(TextJob::default());
    jobs.1.insert(display_id, job.clone());
    let worker = job.clone();
    std::thread::spawn(move || {
        let t = Instant::now();
        let result = crate::output::RgbaImage::new(frame.width, frame.height, frame.rgba.clone())
            .map_err(|e| e.to_string())
            .and_then(|image| crate::ocr::recognize_words(&image).map_err(|e| e.to_string()));
        eprintln!("[freezr] text read in {} ms", t.elapsed().as_millis());
        *worker.result.lock().expect("text job lock") = Some(result);
        worker.done.notify_all();
    });
    Some(job)
}

/// The words on a frozen display of the current capture (waits for the
/// background reading). None when the frame is not available here.
pub fn screen_words(
    app: &AppHandle,
    display_id: DisplayId,
) -> Option<Result<Vec<Vec<crate::ocr::Word>>, String>> {
    let job = text_job(app, display_id)?;
    let mut result = job.result.lock().expect("text job lock");
    while result.is_none() {
        result = job.done.wait(result).expect("text job lock");
    }
    result.clone()
}

pub fn window_rects(app: &AppHandle, display_id: DisplayId) -> Option<WindowRects> {
    let state = app.state::<CaptureState>();
    let session = state.session.lock().expect("session lock").current()?;
    let windows = state.windows.lock().expect("windows lock");
    if windows.0 != session {
        return None;
    }
    Some(WindowRects {
        session,
        display_id,
        rects: windows.1.get(&display_id)?.clone(),
    })
}

/// Metadata of the frozen frame for a display (for an overlay that loaded
/// after `capture-ready` was sent).
pub fn frozen_frame(app: &AppHandle, display_id: DisplayId) -> Option<FrameMeta> {
    let state = app.state::<CaptureState>();
    let session = state.session.lock().expect("session lock").current()?;
    let frame = state.frames.get(display_id)?;
    let show_latency = app
        .state::<AppState>()
        .settings
        .lock()
        .map(|s| s.advanced.debug_latency_overlay)
        .unwrap_or(false);
    Some(FrameMeta {
        session,
        display_id,
        width: frame.width,
        height: frame.height,
        scale_factor: frame.display.scale_factor,
        show_latency,
        // macOS shows every frame natively (see `run_capture`).
        drawn_natively: cfg!(target_os = "macos"),
        scrolling: state.scrolling.load(Ordering::SeqCst),
        recording: state.recording.load(Ordering::SeqCst),
        text: state.text.load(Ordering::SeqCst),
        window: state.window.load(Ordering::SeqCst),
    })
}

/// An overlay is open (capturing or frozen).
pub fn is_open(app: &AppHandle) -> bool {
    app.state::<CaptureState>()
        .session
        .lock()
        .expect("session lock")
        .current()
        .is_some()
}

/// Capture one display with its RGBA pixels (scrolling capture steps).
/// Our overlay and scroll-mode windows are not in the image.
pub fn capture_display(app: &AppHandle, display: &DisplayInfo) -> Result<Frame, CaptureError> {
    let state = app.state::<CaptureState>();
    if state.capturer.permission() == Permission::Denied {
        return Err(CaptureError::PermissionDenied);
    }
    let mut frame = state.capturer.capture(display)?;
    frame.ensure_rgba()?;
    frame.native = None;
    Ok(frame)
}

/// Stream `region` of `display` live (GIF recording). Our own windows are
/// not in the stream; the cursor is.
pub fn stream_region(
    app: &AppHandle,
    display: &DisplayInfo,
    region: crate::capture::Region,
    fps: u32,
    sink: crate::capture::LatestFrame,
) -> Result<Box<dyn crate::capture::RegionStream>, CaptureError> {
    let state = app.state::<CaptureState>();
    if state.capturer.permission() == Permission::Denied {
        return Err(CaptureError::PermissionDenied);
    }
    state.capturer.stream_region(display, region, fps, sink)
}

/// Geometry of every display that has an overlay.
pub fn known_displays(app: &AppHandle) -> Vec<DisplayInfo> {
    app.state::<CaptureState>()
        .overlays
        .lock()
        .expect("overlays lock")
        .values()
        .cloned()
        .collect()
}

/// Lower (or restore) every overlay while a native dialog is open. Restoring
/// gives keyboard focus back to the overlay of `focus_display`.
pub fn set_lowered(app: &AppHandle, lowered: bool, focus_display: Option<DisplayId>) {
    for display in known_displays(app) {
        if let Some(w) = app.get_webview_window(&overlay_label(display.id)) {
            platform::set_lowered(&w, lowered);
            if !lowered && Some(display.id) == focus_display {
                let _ = w.set_focus();
            }
        }
    }
}

/// Pre-create overlays at start-up so the first capture is fast. Skipped when
/// the display list is not available yet (macOS without permission).
pub fn precreate_overlays(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<CaptureState>();
        if state.capturer.permission() == Permission::Denied {
            return;
        }
        match state.capturer.displays() {
            Ok(displays) => {
                if let Err(e) = sync_overlays(&app, &displays) {
                    eprintln!("[freezr] could not pre-create overlays: {e}");
                }
            }
            Err(e) => eprintln!("[freezr] could not list displays: {e:?}"),
        }
    });
}

/// The overlay could not fetch or draw its frame.
pub fn fail_from_overlay(app: &AppHandle, detail: &str) {
    cancel(app);
    report_error(app, &CaptureError::Failed(format!("overlay: {detail}")));
}

fn report_error(app: &AppHandle, error: &CaptureError) {
    eprintln!("[freezr] capture failed: {error:?}");
    crate::show_main_window(app, crate::MainTab::History);
    let _ = app.emit_to(crate::MAIN_WINDOW, "capture-error", error.to_string());
}

/// Show the explainer window and tell listeners.
fn permission_missing(app: &AppHandle) {
    eprintln!("[freezr] Screen Recording permission missing");
    let _ = app.emit("permission-missing", PermissionMissing { kind: "screen" });
    if let Some(w) = app.get_webview_window(PERMISSION_WINDOW) {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let built =
        WebviewWindowBuilder::new(app, PERMISSION_WINDOW, WebviewUrl::App("index.html".into()))
            .title("Screen Recording permission")
            .inner_size(460.0, 340.0)
            .resizable(false)
            .center()
            .focused(true)
            .build();
    match built {
        Ok(w) => {
            let _ = w.set_focus();
        }
        Err(e) => eprintln!("[freezr] could not open the permission window: {e}"),
    }
}

#[derive(Clone, Serialize)]
struct PermissionMissing {
    kind: &'static str,
}

#[cfg(target_os = "macos")]
pub(crate) mod platform {
    use objc2::msg_send;
    use std::collections::HashMap;
    use std::ffi::CStr;
    use std::sync::Mutex;

    use objc2::runtime::{AnyClass, AnyObject};
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    use crate::capture::NativeImage;
    use tauri::{AppHandle, Manager, WebviewWindow};

    use crate::capture::{DisplayId, DisplayInfo};

    /// NSScreenSaverWindowLevel: above the menu bar and the Dock.
    const OVERLAY_LEVEL: isize = 1000;
    // NSWindowCollectionBehavior flags.
    const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const STATIONARY: usize = 1 << 4;
    const IGNORES_CYCLE: usize = 1 << 6;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventCreate(source: *const std::ffi::c_void) -> *mut std::ffi::c_void;
        fn CGEventGetLocation(event: *mut std::ffi::c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const std::ffi::c_void);
    }
    #[repr(C)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    pub fn raise_level(window: &WebviewWindow) {
        let Ok(ns_window) = window.ns_window() else {
            return;
        };
        let ptr = ns_window as usize;
        let _ = window.run_on_main_thread(move || {
            let ns_window = ptr as *mut AnyObject;
            // SAFETY: a live NSWindow owned by Tauri; called on the main thread.
            unsafe {
                let _: () = msg_send![ns_window, setLevel: OVERLAY_LEVEL];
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
        add_frame_layer(window, ptr);
    }

    /// Drop to the normal window level while a dialog ("Save as…") is open,
    /// so the dialog appears above the overlay; back to the overlay level after.
    pub fn set_lowered(window: &WebviewWindow, lowered: bool) {
        let Ok(ns_window) = window.ns_window() else {
            return;
        };
        let ptr = ns_window as usize;
        let _ = window.run_on_main_thread(move || {
            let level: isize = if lowered { 0 } else { OVERLAY_LEVEL };
            // SAFETY: a live NSWindow owned by Tauri; called on the main thread.
            unsafe {
                let _: () = msg_send![ptr as *mut AnyObject, setLevel: level];
            }
        });
    }

    /// Layer that shows the frozen image, per overlay window label. It lives
    /// in a layer-hosting NSView placed below the (transparent) webview.
    static FRAME_LAYERS: Mutex<Option<HashMap<String, usize>>> = Mutex::new(None);

    fn class(name: &CStr) -> &'static AnyClass {
        AnyClass::get(name).expect("AppKit / QuartzCore class")
    }

    /// Add the image view below the webview (once per window).
    fn add_frame_layer(window: &WebviewWindow, ns_window: usize) {
        let label = window.label().to_string();
        let _ = window.run_on_main_thread(move || {
            let ns_window = ns_window as *mut AnyObject;
            // SAFETY: AppKit calls on the main thread with live objects.
            let layer = unsafe {
                let content_view: *mut AnyObject = msg_send![ns_window, contentView];
                let bounds: NSRect = msg_send![content_view, bounds];
                let view: *mut AnyObject = msg_send![class(c"NSView"), alloc];
                let view: *mut AnyObject = msg_send![view, initWithFrame: bounds];
                let layer: *mut AnyObject = msg_send![class(c"CALayer"), layer];
                // Layer-hosting view: set the layer before wantsLayer.
                let _: () = msg_send![view, setLayer: layer];
                let _: () = msg_send![view, setWantsLayer: true];
                // NSViewWidthSizable | NSViewHeightSizable
                let _: () = msg_send![view, setAutoresizingMask: 18usize];
                // NSWindowBelow, relative to nothing: below every other subview.
                let _: () = msg_send![
                    content_view,
                    addSubview: view,
                    positioned: -1isize,
                    relativeTo: std::ptr::null_mut::<AnyObject>()
                ];
                layer as usize
            };
            if let Ok(mut map) = FRAME_LAYERS.lock() {
                map.get_or_insert_with(HashMap::new).insert(label, layer);
            }
        });
    }

    fn frame_layer(label: &str) -> Option<usize> {
        FRAME_LAYERS.lock().ok()?.as_ref()?.get(label).copied()
    }

    /// Put the captured image on the window and show it (focused if asked).
    pub fn show_frozen_image(
        window: &WebviewWindow,
        image: &NativeImage,
        scale: f64,
        focus: bool,
        on_shown: Box<dyn FnOnce() + Send>,
    ) {
        let Ok(ns_window) = window.ns_window() else {
            return;
        };
        let ns_window = ns_window as usize;
        let label = window.label().to_string();
        let image = image.clone(); // keeps the CGImage alive until it is set
        let _ = window.run_on_main_thread(move || {
            let Some(layer) = frame_layer(&label) else {
                return;
            };
            let layer = layer as *mut AnyObject;
            let ns_window = ns_window as *mut AnyObject;
            let transaction = class(c"CATransaction");
            // SAFETY: main thread, live objects; the layer retains the image.
            unsafe {
                let _: () = msg_send![transaction, begin];
                let _: () = msg_send![transaction, setDisableActions: true];
                let _: () = msg_send![layer, setContentsScale: scale];
                let _: () = msg_send![layer, setContents: image.as_ptr().cast::<AnyObject>()];
                let _: () = msg_send![transaction, commit];
                if focus {
                    let app: *mut AnyObject = msg_send![class(c"NSApplication"), sharedApplication];
                    let _: () = msg_send![app, activateIgnoringOtherApps: true];
                    let _: () = msg_send![ns_window, makeKeyAndOrderFront: std::ptr::null_mut::<AnyObject>()];
                } else {
                    let _: () = msg_send![ns_window, orderFrontRegardless];
                }
            }
            on_shown();
        });
    }

    /// Drop the image (frees its memory) once the overlay is hidden.
    pub fn clear_frozen_image(window: &WebviewWindow) {
        let label = window.label().to_string();
        let _ = window.run_on_main_thread(move || {
            if let Some(layer) = frame_layer(&label) {
                // SAFETY: main thread, live layer.
                unsafe {
                    let _: () = msg_send![
                        layer as *mut AnyObject,
                        setContents: std::ptr::null_mut::<AnyObject>()
                    ];
                }
            }
        });
    }

    /// Place the window exactly on `frame` (Cocoa coordinates, points).
    pub fn set_frame(window: &WebviewWindow, frame: crate::capture::Rect) {
        let Ok(ns_window) = window.ns_window() else {
            return;
        };
        let ptr = ns_window as usize;
        let (tx, rx) = std::sync::mpsc::channel();
        let sent = window.run_on_main_thread(move || {
            let ns_window = ptr as *mut AnyObject;
            let rect = NSRect::new(
                NSPoint::new(frame.x, frame.y),
                NSSize::new(frame.width, frame.height),
            );
            // SAFETY: a live NSWindow owned by Tauri; called on the main thread.
            unsafe {
                let _: () = msg_send![ns_window, setFrame: rect, display: true];
            }
            let _ = tx.send(());
        });
        // Wait so the window is in place before it is shown.
        if sent.is_ok() {
            let _ = rx.recv_timeout(std::time::Duration::from_millis(500));
        }
    }

    /// Mouse position in global top-left logical points.
    fn cursor() -> Option<(f64, f64)> {
        // SAFETY: CGEventCreate(NULL) returns a new event we release.
        unsafe {
            let event = CGEventCreate(std::ptr::null());
            if event.is_null() {
                return None;
            }
            let p = CGEventGetLocation(event);
            CFRelease(event);
            Some((p.x, p.y))
        }
    }

    pub fn display_under_cursor(displays: &[DisplayInfo]) -> Option<DisplayId> {
        let (x, y) = cursor()?;
        displays
            .iter()
            .find(|d| d.contains_logical(x, y))
            .map(|d| d.id)
    }

    /// Give focus back to the app the user was in, unless the main window is open.
    pub fn return_focus(app: &AppHandle) {
        let main_visible = app
            .get_webview_window(crate::MAIN_WINDOW)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if !main_visible {
            let _ = app.hide();
        }
    }
}

#[cfg(target_os = "windows")]
pub(crate) mod platform {
    use tauri::{AppHandle, WebviewWindow};
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    use crate::capture::{DisplayId, DisplayInfo};

    use crate::capture::NativeImage;

    /// `always_on_top` already places the overlay above the taskbar.
    pub fn raise_level(_window: &WebviewWindow) {}

    /// Not always-on-top while a dialog ("Save as…") is open.
    pub fn set_lowered(window: &WebviewWindow, lowered: bool) {
        let _ = window.set_always_on_top(!lowered);
    }

    /// No native image path on Windows: frames are drawn by the webview.
    pub fn show_frozen_image(
        _: &WebviewWindow,
        image: &NativeImage,
        _: f64,
        _: bool,
        _: Box<dyn FnOnce() + Send>,
    ) {
        match *image {}
    }

    pub fn clear_frozen_image(_window: &WebviewWindow) {}

    pub fn display_under_cursor(displays: &[DisplayInfo]) -> Option<DisplayId> {
        let mut p = POINT::default();
        // SAFETY: valid out pointer.
        unsafe { GetCursorPos(&mut p) }.ok()?;
        displays
            .iter()
            .find(|d| {
                let (x, y) = d.physical_origin;
                p.x >= x
                    && p.y >= y
                    && p.x < x + d.pixel_width as i32
                    && p.y < y + d.pixel_height as i32
            })
            .map(|d| d.id)
    }

    /// Windows gives focus back to the previous window when ours hide.
    pub fn return_focus(_app: &AppHandle) {}
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) mod platform {
    use tauri::{AppHandle, WebviewWindow};

    use crate::capture::{DisplayId, DisplayInfo};

    pub fn raise_level(_window: &WebviewWindow) {}
    pub fn set_lowered(window: &WebviewWindow, lowered: bool) {
        let _ = window.set_always_on_top(!lowered);
    }
    pub fn show_frozen_image(
        _: &WebviewWindow,
        image: &crate::capture::NativeImage,
        _: f64,
        _: bool,
        _: Box<dyn FnOnce() + Send>,
    ) {
        match *image {}
    }
    pub fn clear_frozen_image(_window: &WebviewWindow) {}
    pub fn display_under_cursor(_displays: &[DisplayInfo]) -> Option<DisplayId> {
        None
    }
    pub fn return_focus(_app: &AppHandle) {}
}

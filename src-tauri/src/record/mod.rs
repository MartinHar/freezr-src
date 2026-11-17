//! GIF recording (SPEC F9, step 08).
//!
//! `start_recording(region)` hides the overlay, marks the region with a thin
//! click-through border and shows a small floating control (timer, Stop,
//! Discard). A region stream ([`crate::capture::ScreenCapturer::stream_region`])
//! feeds the [`recorder`], which spools changed frames to a temp folder.
//! After Stop (button, record hotkey, or the maximum length) the border and
//! control hide, the result window opens and the [`encode`]r writes the GIF
//! on a background thread with `recording-progress` events. The result window
//! offers Save, Save as…, Copy file and Discard; every path ends by deleting
//! the temp folder.

pub mod encode;
pub mod recorder;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::capture::store::ProtocolResponse;
use crate::capture::{CaptureError, DisplayInfo, LatestFrame, Rect, Region};
use crate::settings::Recording as RecordingSettings;
use recorder::{Recorder, Spool, StopReason};

pub const BORDER_WINDOW: &str = "rec-border";
pub const CONTROL_WINDOW: &str = "rec-control";
pub const RESULT_WINDOW: &str = "rec-result";
/// Window titles the capture filter skips (macOS).
pub const BORDER_TITLE: &str = "Freezr recording border";
pub const CONTROL_TITLE: &str = "Freezr recording control";

/// Logical size of the floating control.
const CONTROL_SIZE: (f64, f64) = (232.0, 44.0);
/// Gap between the region and the control, and from display edges.
const CONTROL_MARGIN: f64 = 10.0;
/// Let the screen settle after the overlay hides, before the first frame.
const SETTLE: Duration = Duration::from_millis(250);
/// Smallest region that can be recorded, device pixels.
const MIN_SIZE: u32 = 16;

/// Allowed ranges of the recording settings (Settings → Recording).
pub const FPS_RANGE: (u32, u32) = (5, 30);
pub const MAX_SECONDS_RANGE: (u32, u32) = (5, 300);
pub const MAX_WIDTH_RANGE: (u32, u32) = (320, 3840);

/// Settings clamped to the allowed ranges: `(fps, max_seconds, max_width)`.
pub fn limits(settings: &RecordingSettings, fps_override: Option<u32>) -> (u32, u32, u32) {
    (
        fps_override
            .unwrap_or(settings.fps)
            .clamp(FPS_RANGE.0, FPS_RANGE.1),
        settings
            .max_seconds
            .clamp(MAX_SECONDS_RANGE.0, MAX_SECONDS_RANGE.1),
        settings
            .max_width
            .clamp(MAX_WIDTH_RANGE.0, MAX_WIDTH_RANGE.1),
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Idle,
    Starting,
    Recording,
    Encoding,
    Ready,
    Failed,
}

/// The encoded GIF, served at `freezr://localhost/rec/result.gif?v=<version>`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultMeta {
    pub version: u64,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
    pub duration_ms: u64,
    pub frames: usize,
}

/// Sent with `recording-status` to the control and result windows.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStatus {
    pub phase: Phase,
    /// Recording time so far (updated about once a second).
    pub elapsed_ms: u64,
    pub max_ms: u64,
    /// Encoding progress.
    pub done: usize,
    pub total: usize,
    pub result: Option<ResultMeta>,
    /// Notice (maximum length reached) or error text.
    pub message: Option<String>,
}

impl RecordStatus {
    fn idle() -> Self {
        Self {
            phase: Phase::Idle,
            elapsed_ms: 0,
            max_ms: 0,
            done: 0,
            total: 0,
            result: None,
            message: None,
        }
    }
}

/// Sent with `recording-progress` while encoding.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub done: usize,
    pub total: usize,
}

struct Inner {
    status: RecordStatus,
    /// Bumped on every start, so a late worker never touches a newer recording.
    generation: u64,
    control: Option<Arc<AtomicU8>>,
    encode_cancel: Option<Arc<AtomicBool>>,
    /// Temp folder of the finished recording (holds the GIF).
    spool: Option<Spool>,
    display: Option<DisplayInfo>,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            status: RecordStatus::idle(),
            generation: 0,
            control: None,
            encode_cancel: None,
            spool: None,
            display: None,
        }
    }
}

#[derive(Default)]
pub struct RecordState {
    inner: Mutex<Inner>,
}

impl RecordState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().expect("record lock")
    }

    /// `freezr://localhost/rec/result.gif`.
    pub fn respond(&self, path: &str) -> ProtocolResponse {
        let file = {
            let inner = self.lock();
            match (path, inner.status.phase, inner.spool.as_ref()) {
                ("/rec/result.gif", Phase::Ready, Some(spool)) => Some(spool.gif_path()),
                _ => None,
            }
        };
        match file.and_then(|p| std::fs::read(p).ok()) {
            Some(body) => ProtocolResponse {
                status: 200,
                content_type: "image/gif",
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

/// Width the GIF is scaled to: at most `max_width`, and with Settings →
/// Saving → standard size also at most the region's width in points
/// (half on Retina).
pub fn gif_width(region_width: u32, scale: f64, max_width: u32, standard_size: bool) -> u32 {
    let standard = if standard_size && scale > 1.0 {
        ((f64::from(region_width) / scale).round() as u32).max(1)
    } else {
        region_width
    };
    max_width.min(standard)
}

/// `rec_YYYY-MM-DD_HH-mm-ss` (without extension).
pub fn file_stem(time: chrono::NaiveDateTime) -> String {
    time.format("rec_%Y-%m-%d_%H-%M-%S").to_string()
}

/// Control position: below the region (right-aligned), else above, else
/// inside the region's bottom-right corner (it is excluded from the capture).
pub fn control_rect(display: &Rect, region: &Rect, size: (f64, f64)) -> Rect {
    let (w, h) = size;
    let m = CONTROL_MARGIN;
    let (dl, dt) = (display.x + m, display.y + m);
    let (dr, db) = (
        display.x + display.width - m,
        display.y + display.height - m,
    );
    let x = (region.x + region.width - w).min(dr - w).max(dl);
    let below = region.y + region.height + m;
    let above = region.y - m - h;
    let y = if below + h <= db {
        below
    } else if above >= dt {
        above
    } else {
        (region.y + region.height - m - h).min(db - h).max(dt)
    };
    Rect {
        x: x.round(),
        y: y.round(),
        width: w,
        height: h,
    }
}

fn capture_message(error: &CaptureError) -> String {
    match error {
        CaptureError::PermissionDenied => {
            "Freezr needs Screen Recording permission to record. Check System Settings and try again."
                .into()
        }
        CaptureError::DisplayGone(_) => {
            "The display was disconnected, so the recording stopped.".into()
        }
        _ => "Freezr could not record the screen. Try again.".into(),
    }
}

// ---------------------------------------------------------------------------
// State queries

fn phase(app: &AppHandle) -> Phase {
    app.state::<RecordState>().lock().status.phase
}

/// The border and control are up (starting or recording).
pub fn is_recording(app: &AppHandle) -> bool {
    matches!(phase(app), Phase::Starting | Phase::Recording)
}

/// Anything is going on (recording, encoding, or a result waits).
pub fn is_active(app: &AppHandle) -> bool {
    phase(app) != Phase::Idle
}

pub fn status(app: &AppHandle) -> RecordStatus {
    app.state::<RecordState>().lock().status.clone()
}

fn set_status(app: &AppHandle, generation: u64, update: impl FnOnce(&mut RecordStatus)) -> bool {
    let changed = {
        let state = app.state::<RecordState>();
        let mut inner = state.lock();
        if inner.generation != generation {
            false
        } else {
            update(&mut inner.status);
            true
        }
    };
    if changed {
        emit_status(app);
    }
    changed
}

fn emit_status(app: &AppHandle) {
    let status = status(app);
    for label in [CONTROL_WINDOW, RESULT_WINDOW] {
        let _ = app.emit_to(label, "recording-status", status.clone());
    }
}

// ---------------------------------------------------------------------------
// Flow

/// Leave the overlay and record `region`. `fps` overrides the setting.
pub fn start(app: &AppHandle, region: Region, fps: Option<u32>) -> Result<(), String> {
    if crate::scroll::is_active(app) {
        return Err("Finish the scrolling capture first.".into());
    }
    let display = crate::overlay::known_displays(app)
        .into_iter()
        .find(|d| d.id == region.display_id)
        .ok_or("The display is no longer available. Try again.")?;
    if region.width < MIN_SIZE || region.height < MIN_SIZE {
        return Err("Select a larger area to record.".into());
    }
    if !region.fits(display.pixel_width, display.pixel_height) {
        return Err("The selected area is outside the screen.".into());
    }
    let (settings, standard_size) = {
        let all = app
            .state::<crate::AppState>()
            .settings
            .lock()
            .map_err(|e| e.to_string())?
            .clone();
        (all.recording, all.saving.standard_size)
    };
    let (fps, max_seconds, max_width) = limits(&settings, fps);
    let max_width = gif_width(region.width, display.scale_factor, max_width, standard_size);

    let control = Arc::new(AtomicU8::new(recorder::RUN));
    let generation = {
        let state = app.state::<RecordState>();
        let mut inner = state.lock();
        match inner.status.phase {
            Phase::Idle => {}
            Phase::Encoding | Phase::Ready | Phase::Failed => {
                drop(inner);
                focus_result(app);
                return Err("Save or discard the last recording first.".into());
            }
            Phase::Starting | Phase::Recording => {
                return Err("A recording is already running.".into());
            }
        }
        inner.generation += 1;
        inner.control = Some(control.clone());
        inner.display = Some(display.clone());
        inner.status = RecordStatus {
            phase: Phase::Starting,
            max_ms: u64::from(max_seconds) * 1000,
            ..RecordStatus::idle()
        };
        inner.generation
    };

    // Hide the frozen overlay; on macOS focus goes back to the app below.
    crate::overlay::cancel(app);

    let app = app.clone();
    std::thread::spawn(move || {
        record_thread(
            &app,
            generation,
            &display,
            region,
            &control,
            fps,
            max_seconds,
            max_width,
        );
    });
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn record_thread(
    app: &AppHandle,
    generation: u64,
    display: &DisplayInfo,
    region: Region,
    control: &AtomicU8,
    fps: u32,
    max_seconds: u32,
    max_width: u32,
) {
    show_mode_windows(app, display, &region);
    std::thread::sleep(SETTLE);
    if control.load(Ordering::SeqCst) != recorder::RUN {
        end_recording_windows(app);
        reset(app, generation);
        return;
    }

    let spool = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())
        .and_then(|cache| {
            Spool::create(&crate::output::temp_dir(&cache)).map_err(|e| e.to_string())
        });
    let spool = match spool {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[freezr] recording temp folder: {e}");
            fail(
                app,
                generation,
                "Freezr could not create a temporary folder for the recording.",
            );
            return;
        }
    };

    let sink = LatestFrame::default();
    let stream = match crate::overlay::stream_region(app, display, region, fps, sink.clone()) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("[freezr] could not start recording: {e:?}");
            spool.remove();
            fail(app, generation, &capture_message(&e));
            return;
        }
    };
    set_status(app, generation, |s| s.phase = Phase::Recording);
    eprintln!(
        "[freezr] recording {}x{} at {fps} fps (max {max_seconds} s)",
        region.width, region.height
    );

    let mut rec = Recorder::new(spool, region.width, region.height, fps, max_seconds);
    let (reason, end_tick) = recorder::run(&sink, &mut rec, control, |elapsed| {
        set_status(app, generation, |s| {
            s.elapsed_ms = elapsed.as_millis() as u64;
        });
    });
    stream.stop();
    let stored = rec.stored();
    let (spool, recording) = rec.finish(end_tick);
    eprintln!(
        "[freezr] recording ended ({reason:?}): {stored} frames, {} ms",
        recording.duration_ms
    );
    end_recording_windows(app);

    match reason {
        StopReason::Cancelled => {
            spool.remove();
            reset(app, generation);
            crate::overlay::platform::return_focus(app);
        }
        StopReason::Failed(detail) => {
            spool.remove();
            let message = match sink.error() {
                Some(e) => capture_message(&e),
                None => {
                    eprintln!("[freezr] recording failed: {detail}");
                    "The recording stopped because of an error. Check that the disk has free space and try again.".to_string()
                }
            };
            fail(app, generation, &message);
        }
        StopReason::Stopped | StopReason::MaxLength => {
            let notice = (reason == StopReason::MaxLength)
                .then(|| format!("Recording stopped at the {max_seconds} s limit."));
            encode_and_show(app, generation, spool, &recording, max_width, notice);
        }
    }
}

fn encode_and_show(
    app: &AppHandle,
    generation: u64,
    spool: Spool,
    recording: &recorder::Recording,
    max_width: u32,
    notice: Option<String>,
) {
    let cancel = Arc::new(AtomicBool::new(false));
    let total = recording.frames.len();
    {
        let state = app.state::<RecordState>();
        let mut inner = state.lock();
        if inner.generation != generation {
            spool.remove();
            return;
        }
        inner.encode_cancel = Some(cancel.clone());
        inner.control = None;
        inner.status.phase = Phase::Encoding;
        inner.status.elapsed_ms = recording.duration_ms;
        inner.status.total = total;
        inner.status.done = 0;
        inner.status.message = notice;
    }
    open_result_window(app);
    emit_status(app);

    let out = spool.gif_path();
    let t = std::time::Instant::now();
    let result = encode::encode_gif(recording, max_width, &out, &cancel, |done, total| {
        let _ = app.emit_to(
            RESULT_WINDOW,
            "recording-progress",
            Progress { done, total },
        );
        if let Some(s) = app.state::<RecordState>().inner.lock().ok().as_deref_mut()
            && s.generation == generation
        {
            s.status.done = done;
        }
    });
    // The frames are not needed any more; only the GIF stays.
    for f in &recording.frames {
        let _ = std::fs::remove_file(&f.path);
    }

    match result {
        Ok(encoded) => {
            eprintln!(
                "[freezr] GIF {}x{}, {} frames, {} KB in {} ms",
                encoded.width,
                encoded.height,
                encoded.frames,
                encoded.bytes / 1024,
                t.elapsed().as_millis()
            );
            let kept = {
                let state = app.state::<RecordState>();
                let mut inner = state.lock();
                if inner.generation == generation && inner.status.phase == Phase::Encoding {
                    inner.encode_cancel = None;
                    inner.status.phase = Phase::Ready;
                    inner.status.result = Some(ResultMeta {
                        version: generation,
                        width: encoded.width,
                        height: encoded.height,
                        bytes: encoded.bytes,
                        duration_ms: recording.duration_ms,
                        frames: encoded.frames,
                    });
                    inner.spool = Some(spool);
                    true
                } else {
                    spool.remove();
                    false
                }
            };
            if kept {
                emit_status(app);
            }
        }
        Err(e) => {
            spool.remove();
            if e != encode::EncodeError::Cancelled {
                eprintln!("[freezr] GIF encoding failed: {e:?}");
                let state = app.state::<RecordState>();
                let mut inner = state.lock();
                if inner.generation == generation {
                    inner.encode_cancel = None;
                    inner.status.phase = Phase::Failed;
                    inner.status.message = Some(e.to_string());
                }
                drop(inner);
                emit_status(app);
            }
        }
    }
}

/// Recording could not start or broke: tell the user in the result window.
fn fail(app: &AppHandle, generation: u64, message: &str) {
    end_recording_windows(app);
    let changed = {
        let state = app.state::<RecordState>();
        let mut inner = state.lock();
        if inner.generation != generation {
            return;
        }
        inner.control = None;
        inner.status.phase = Phase::Failed;
        inner.status.message = Some(message.to_string());
        true
    };
    if changed {
        open_result_window(app);
        emit_status(app);
    }
}

/// Back to idle (no files left).
fn reset(app: &AppHandle, generation: u64) {
    let state = app.state::<RecordState>();
    let mut inner = state.lock();
    if inner.generation == generation {
        inner.status = RecordStatus::idle();
        inner.control = None;
        inner.encode_cancel = None;
        if let Some(spool) = inner.spool.take() {
            spool.remove();
        }
    }
}

/// Stop button or record hotkey: end the recording and encode it.
pub fn stop(app: &AppHandle) {
    if let Some(c) = app.state::<RecordState>().lock().control.as_ref() {
        c.store(recorder::STOP, Ordering::SeqCst);
    }
}

/// Discard: stop without encoding, stop an encode, or drop the result.
/// Every temp file of the recording is deleted.
pub fn cancel(app: &AppHandle) {
    let (generation, phase) = {
        let state = app.state::<RecordState>();
        let inner = state.lock();
        if let Some(c) = inner.control.as_ref() {
            c.store(recorder::CANCEL, Ordering::SeqCst);
        }
        if let Some(c) = inner.encode_cancel.as_ref() {
            c.store(true, Ordering::SeqCst);
        }
        (inner.generation, inner.status.phase)
    };
    // While recording, the worker cleans up itself.
    if matches!(phase, Phase::Encoding | Phase::Ready | Phase::Failed) {
        reset(app, generation);
        close_result_window(app);
    }
}

/// The result window was closed with its close button: same as Discard.
pub fn result_closed(app: &AppHandle) {
    let generation = {
        let state = app.state::<RecordState>();
        let inner = state.lock();
        if let Some(c) = inner.encode_cancel.as_ref() {
            c.store(true, Ordering::SeqCst);
        }
        if !matches!(
            inner.status.phase,
            Phase::Encoding | Phase::Ready | Phase::Failed
        ) {
            return;
        }
        inner.generation
    };
    reset(app, generation);
}

/// Path of the finished GIF, the display it was recorded on, and its version.
fn ready_gif(app: &AppHandle) -> Result<(PathBuf, Option<DisplayInfo>, u64), String> {
    let state = app.state::<RecordState>();
    let inner = state.lock();
    match (inner.status.phase, inner.spool.as_ref()) {
        (Phase::Ready, Some(spool)) => {
            Ok((spool.gif_path(), inner.display.clone(), inner.generation))
        }
        _ => Err("There is no finished recording to save.".into()),
    }
}

/// Save the GIF. `path` is the chosen file (Save as…) or `None` for the save
/// folder with the default name. Returns the written path. The result window
/// closes and the temp files are deleted.
pub fn save(app: &AppHandle, folder: &Path, path: Option<PathBuf>) -> Result<PathBuf, String> {
    let (gif, display, generation) = ready_gif(app)?;
    let bytes = std::fs::read(&gif).map_err(|e| {
        eprintln!("[freezr] reading the recording: {e}");
        "Freezr could not read the recording. Try again.".to_string()
    })?;
    let dest = match path {
        Some(p) if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("gif")) => p,
        Some(p) => p.with_extension("gif"),
        None => {
            std::fs::create_dir_all(folder)
                .map_err(|e| crate::output::io_error(&e, folder).to_string())?;
            let stem = file_stem(chrono::Local::now().naive_local());
            crate::output::unique_path(folder, &stem, "gif")
        }
    };
    crate::output::write_atomic(&dest, &bytes).map_err(|e| e.to_string())?;
    crate::history::record(
        app,
        crate::history::Capture::Gif { bytes },
        Some(dest.clone()),
    );
    finish(app, generation, display.as_ref(), "Saved", Some(&dest));
    Ok(dest)
}

/// Put the GIF on the clipboard as a file. The file is kept in the app cache
/// (`copied/`, only the latest one) so pasting works after the window closes.
pub fn copy_file(app: &AppHandle) -> Result<(), String> {
    let (gif, display, generation) = ready_gif(app)?;
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("copied");
    crate::output::clean_dir(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| crate::output::io_error(&e, &dir).to_string())?;
    let dest = dir.join(format!(
        "{}.gif",
        file_stem(chrono::Local::now().naive_local())
    ));
    let bytes = std::fs::read(&gif).map_err(|e| e.to_string())?;
    crate::output::write_atomic(&dest, &bytes).map_err(|e| e.to_string())?;
    arboard::Clipboard::new()
        .and_then(|mut c| c.set().file_list(&[&dest]))
        .map_err(|e| {
            eprintln!("[freezr] clipboard file: {e}");
            "Freezr could not put the file on the clipboard. Try again.".to_string()
        })?;
    crate::history::record(app, crate::history::Capture::Gif { bytes }, None);
    finish(app, generation, display.as_ref(), "GIF file copied", None);
    Ok(())
}

fn finish(
    app: &AppHandle,
    generation: u64,
    display: Option<&DisplayInfo>,
    message: &str,
    reveal: Option<&Path>,
) {
    reset(app, generation);
    close_result_window(app);
    let all = crate::overlay::known_displays(app);
    crate::toast::show(
        app,
        display,
        &all,
        crate::toast::ToastPayload {
            message: message.to_string(),
            reveal_path: reveal.map(|p| p.to_string_lossy().into_owned()),
        },
    );
}

// ---------------------------------------------------------------------------
// Windows

fn show_mode_windows(app: &AppHandle, display: &DisplayInfo, region: &Region) {
    let all = crate::overlay::known_displays(app);
    let region_rect = crate::scroll::region_logical(display, region);
    let border = crate::scroll::border_rect(&display.logical, &region_rect);
    let control = control_rect(&display.logical, &region_rect, CONTROL_SIZE);
    match crate::scroll::helper_window(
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
        Err(e) => eprintln!("[freezr] could not create the recording border: {e}"),
    }
    match crate::scroll::helper_window(app, CONTROL_WINDOW, CONTROL_TITLE, CONTROL_SIZE) {
        Ok(w) => {
            crate::toast::place_rect(&w, display, &all, control);
            crate::toast::platform::show(&w);
            emit_status(app);
        }
        Err(e) => eprintln!("[freezr] could not create the recording control: {e}"),
    }
}

fn end_recording_windows(app: &AppHandle) {
    for label in [BORDER_WINDOW, CONTROL_WINDOW] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.hide();
        }
    }
}

fn open_result_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(RESULT_WINDOW) {
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let display = app.state::<RecordState>().lock().display.clone();
    let (width, height) = (560.0, 520.0);
    let mut builder =
        WebviewWindowBuilder::new(app, RESULT_WINDOW, WebviewUrl::App("index.html".into()))
            .title("Recording — Freezr")
            .inner_size(width, height)
            .min_inner_size(420.0, 360.0)
            .focused(true)
            .visible(true);
    builder = match display {
        Some(d) => builder.position(
            d.logical.x + (d.logical.width - width) / 2.0,
            d.logical.y + (d.logical.height - height) / 2.0,
        ),
        None => builder.center(),
    };
    match builder.build() {
        Ok(window) => {
            #[cfg(target_os = "macos")]
            let _ = app.show();
            let _ = window.show();
            let _ = window.set_focus();
        }
        Err(e) => {
            eprintln!("[freezr] could not open the recording window: {e}");
            cancel(app);
        }
    }
}

/// Bring the result window to the front (record hotkey while a result waits).
pub fn focus_result(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(RESULT_WINDOW) {
        #[cfg(target_os = "macos")]
        let _ = app.show();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn close_result_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(RESULT_WINDOW) {
        let _ = w.destroy();
    }
    crate::overlay::platform::return_focus(app);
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

    #[test]
    fn file_name_follows_the_pattern() {
        let t = chrono::NaiveDate::from_ymd_opt(2026, 11, 17)
            .unwrap()
            .and_hms_opt(9, 5, 3)
            .unwrap();
        assert_eq!(file_stem(t), "rec_2026-11-17_09-05-03");
    }

    #[test]
    fn settings_are_clamped_to_their_ranges() {
        let s = RecordingSettings {
            fps: 100,
            max_seconds: 1,
            max_width: 99_999,
        };
        assert_eq!(limits(&s, None), (30, 5, 3840));
        assert_eq!(limits(&RecordingSettings::default(), None), (12, 60, 2560));
        assert_eq!(
            limits(&RecordingSettings::default(), Some(2)),
            (5, 60, 2560)
        );
    }

    #[test]
    fn standard_size_also_shrinks_gifs() {
        // Retina region 1600 px wide: 800 with standard size, else 1280.
        assert_eq!(gif_width(1600, 2.0, 1280, true), 800);
        assert_eq!(gif_width(1600, 2.0, 1280, false), 1280);
        // The maximum width still wins when it is smaller.
        assert_eq!(gif_width(3000, 2.0, 1280, true), 1280);
        // Standard displays are not affected.
        assert_eq!(gif_width(1000, 1.0, 1280, true), 1000);
    }

    #[test]
    fn control_goes_below_then_above_then_inside() {
        let display = rect(0.0, 0.0, 1440.0, 900.0);
        let size = (232.0, 44.0);
        let c = control_rect(&display, &rect(100.0, 100.0, 600.0, 400.0), size);
        assert_eq!((c.x, c.y), (468.0, 510.0));
        let c = control_rect(&display, &rect(100.0, 300.0, 600.0, 580.0), size);
        assert_eq!((c.x, c.y), (468.0, 246.0));
        // Full screen: inside the bottom-right corner.
        let c = control_rect(&display, &display, size);
        assert_eq!((c.x, c.y), (1198.0, 846.0));
        // A narrow region at the left edge keeps the control on screen.
        let c = control_rect(&display, &rect(0.0, 100.0, 50.0, 50.0), size);
        assert_eq!((c.x, c.y), (10.0, 160.0));
    }

    #[test]
    fn status_json_matches_the_frontend() {
        let status = RecordStatus {
            phase: Phase::Ready,
            result: Some(ResultMeta {
                version: 1,
                width: 2,
                height: 3,
                bytes: 4,
                duration_ms: 5,
                frames: 6,
            }),
            ..RecordStatus::idle()
        };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["phase"], "ready");
        for key in ["elapsedMs", "maxMs", "done", "total", "message"] {
            assert!(json.get(key).is_some(), "{key}");
        }
        assert_eq!(json["result"]["durationMs"], 5);
    }
}

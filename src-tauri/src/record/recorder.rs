//! Recorder core (step 08.3): samples the newest frame of a region stream at
//! a fixed frame rate, keeps only frames that changed, and spools them to PNG
//! files in a temp folder so memory stays bounded.
//!
//! Time is counted in ticks of `1 / fps` seconds since the start. A frame
//! lasts until the next stored frame; unchanged frames only extend it.

use std::fs;
use std::io::{self, BufWriter};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};

use image::ImageEncoder;
use image::codecs::png::{CompressionType, FilterType, PngEncoder};

use crate::capture::{CaptureError, LatestFrame};

/// Where frames come from (the live region stream, or a fake in tests).
pub trait FrameSource {
    /// Newest frame, tightly packed RGBA of the region size.
    fn latest(&self) -> Option<Arc<Vec<u8>>>;
    /// Set when the stream stopped by itself.
    fn error(&self) -> Option<CaptureError>;
}

impl FrameSource for LatestFrame {
    fn latest(&self) -> Option<Arc<Vec<u8>>> {
        self.get()
    }
    fn error(&self) -> Option<CaptureError> {
        LatestFrame::error(self)
    }
}

/// A temp folder holding the frames (and later the encoded GIF) of one recording.
#[derive(Debug)]
pub struct Spool {
    dir: PathBuf,
}

impl Spool {
    /// Create a new, empty folder `rec-<n>` inside `parent`.
    pub fn create(parent: &Path) -> io::Result<Self> {
        fs::create_dir_all(parent)?;
        let base = std::process::id();
        for n in 0..1000u32 {
            let dir = parent.join(format!("rec-{base}-{n}"));
            match fs::create_dir(&dir) {
                Ok(()) => return Ok(Self { dir }),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e),
            }
        }
        Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "no free recording folder",
        ))
    }

    #[cfg(test)]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn frame_path(&self, index: usize) -> PathBuf {
        self.dir.join(format!("frame-{index:06}.png"))
    }

    /// Path of the encoded GIF inside the spool.
    pub fn gif_path(&self) -> PathBuf {
        self.dir.join("recording.gif")
    }

    /// Delete the folder and everything in it.
    pub fn remove(&self) {
        if let Err(e) = fs::remove_dir_all(&self.dir)
            && e.kind() != io::ErrorKind::NotFound
        {
            eprintln!("[freezr] could not remove {}: {e}", self.dir.display());
        }
    }
}

/// What happened to an offered frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Offer {
    /// A new frame was written.
    Stored,
    /// Same pixels as the last stored frame: it simply lasts longer.
    Unchanged,
    /// Not the region size (ignored).
    WrongSize,
}

/// Why the recording ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StopReason {
    /// Stop button or hotkey.
    Stopped,
    /// The maximum length was reached.
    MaxLength,
    /// Discarded by the user: nothing is encoded.
    Cancelled,
    /// The stream or the disk failed.
    Failed(String),
}

/// One stored frame and how long it is shown, in 1/100 s (GIF delay unit).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpooledFrame {
    pub path: PathBuf,
    pub delay_cs: u16,
}

/// A finished recording, ready for the encoder.
#[derive(Debug, Clone)]
pub struct Recording {
    pub width: u32,
    pub height: u32,
    pub frames: Vec<SpooledFrame>,
    pub duration_ms: u64,
}

pub struct Recorder {
    spool: Spool,
    width: u32,
    height: u32,
    fps: u32,
    max_ticks: u64,
    /// Stored frames with the tick they start at.
    frames: Vec<(PathBuf, u64)>,
    last: Option<Arc<Vec<u8>>>,
}

/// Tick → time in 1/100 s, rounded, so delays add up to the real length.
fn centis(tick: u64, fps: u32) -> u64 {
    (tick * 100 + u64::from(fps) / 2) / u64::from(fps)
}

impl Recorder {
    pub fn new(spool: Spool, width: u32, height: u32, fps: u32, max_seconds: u32) -> Self {
        let fps = fps.max(1);
        Self {
            spool,
            width,
            height,
            fps,
            max_ticks: u64::from(max_seconds.max(1)) * u64::from(fps),
            frames: Vec::new(),
            last: None,
        }
    }

    pub fn fps(&self) -> u32 {
        self.fps
    }

    pub fn max_ticks(&self) -> u64 {
        self.max_ticks
    }

    #[cfg(test)]
    pub fn spool(&self) -> &Spool {
        &self.spool
    }

    /// Number of frames written so far.
    pub fn stored(&self) -> usize {
        self.frames.len()
    }

    /// Offer the frame visible at `tick`.
    pub fn offer(&mut self, tick: u64, frame: &Arc<Vec<u8>>) -> io::Result<Offer> {
        if frame.len() != self.width as usize * self.height as usize * 4 {
            return Ok(Offer::WrongSize);
        }
        if let Some(last) = &self.last
            && (Arc::ptr_eq(last, frame) || last.as_slice() == frame.as_slice())
        {
            return Ok(Offer::Unchanged);
        }
        // A frame never starts before the previous one (a late wake-up).
        let tick = self.frames.last().map_or(tick, |(_, t)| tick.max(*t + 1));
        let path = self.spool.frame_path(self.frames.len());
        write_png(&path, self.width, self.height, frame)?;
        self.frames.push((path, tick));
        self.last = Some(frame.clone());
        Ok(Offer::Stored)
    }

    /// End at `end_tick` (exclusive) and compute every frame's delay.
    pub fn finish(self, end_tick: u64) -> (Spool, Recording) {
        let fps = self.fps;
        let last_start = self.frames.last().map_or(0, |(_, t)| *t);
        let end = end_tick
            .max(last_start + 1)
            .min(self.max_ticks.max(last_start + 1));
        let starts: Vec<u64> = self.frames.iter().map(|(_, t)| *t).collect();
        let first = starts.first().copied().unwrap_or(0);
        let frames = self
            .frames
            .into_iter()
            .enumerate()
            .map(|(i, (path, start))| {
                let next = starts.get(i + 1).copied().unwrap_or(end);
                let delay = centis(next, fps) - centis(start, fps);
                SpooledFrame {
                    path,
                    delay_cs: delay.clamp(1, u64::from(u16::MAX)) as u16,
                }
            })
            .collect();
        let duration_ms = (end - first) * 1000 / u64::from(fps);
        (
            self.spool,
            Recording {
                width: self.width,
                height: self.height,
                frames,
                duration_ms,
            },
        )
    }
}

/// Fast PNG (frames are temporary; speed matters more than size).
fn write_png(path: &Path, width: u32, height: u32, rgba: &[u8]) -> io::Result<()> {
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    let encoder =
        PngEncoder::new_with_quality(BufWriter::new(file), CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(rgba, width, height, image::ExtendedColorType::Rgba8)
        .map_err(io::Error::other)
}

/// Control values for [`run`], set from other threads.
pub const RUN: u8 = 0;
pub const STOP: u8 = 1;
pub const CANCEL: u8 = 2;

/// Sample `source` until stopped, cancelled, failed or full. `on_second`
/// is called about once a second with the elapsed time (for the timer).
pub fn run(
    source: &dyn FrameSource,
    recorder: &mut Recorder,
    control: &AtomicU8,
    mut on_second: impl FnMut(Duration),
) -> (StopReason, u64) {
    let fps = f64::from(recorder.fps());
    let started = Instant::now();
    let mut reported = 0u64;
    loop {
        let elapsed = started.elapsed();
        let tick = (elapsed.as_secs_f64() * fps) as u64;
        match control.load(Ordering::SeqCst) {
            STOP => return (StopReason::Stopped, tick + 1),
            CANCEL => return (StopReason::Cancelled, tick + 1),
            _ => {}
        }
        if let Some(e) = source.error() {
            return (StopReason::Failed(format!("{e:?}")), tick + 1);
        }
        if tick >= recorder.max_ticks() {
            return (StopReason::MaxLength, recorder.max_ticks());
        }
        if let Some(frame) = source.latest()
            && let Err(e) = recorder.offer(tick, &frame)
        {
            return (StopReason::Failed(format!("spool: {e}")), tick + 1);
        }
        if elapsed.as_secs() > reported {
            reported = elapsed.as_secs();
            on_second(elapsed);
        }
        let next = Duration::from_secs_f64((tick + 1) as f64 / fps);
        if let Some(wait) = next.checked_sub(started.elapsed()) {
            std::thread::sleep(wait);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::Mutex;

    pub fn temp_parent(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("freezr-rec-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    pub fn solid(w: u32, h: u32, v: u8) -> Arc<Vec<u8>> {
        Arc::new([v, v, v, 255].repeat((w * h) as usize))
    }

    #[test]
    fn unchanged_frames_are_skipped_and_extend_the_previous_one() {
        let parent = temp_parent("skip");
        let spool = Spool::create(&parent).unwrap();
        let mut rec = Recorder::new(spool, 4, 2, 10, 60);
        let a = solid(4, 2, 10);
        let b = solid(4, 2, 200);
        assert_eq!(rec.offer(0, &a).unwrap(), Offer::Stored);
        assert_eq!(rec.offer(1, &a).unwrap(), Offer::Unchanged);
        // Same pixels in a new buffer are still unchanged.
        assert_eq!(rec.offer(2, &solid(4, 2, 10)).unwrap(), Offer::Unchanged);
        assert_eq!(rec.offer(3, &b).unwrap(), Offer::Stored);
        assert_eq!(rec.offer(4, &solid(3, 2, 0)).unwrap(), Offer::WrongSize);
        assert_eq!(rec.stored(), 2);
        let (spool, recording) = rec.finish(5);
        // 10 fps: frame A shows ticks 0–2 (30 cs), B ticks 3–4 (20 cs).
        let delays: Vec<u16> = recording.frames.iter().map(|f| f.delay_cs).collect();
        assert_eq!(delays, [30, 20]);
        assert_eq!(recording.duration_ms, 500);
        assert_eq!(fs::read_dir(spool.dir()).unwrap().count(), 2);
        spool.remove();
        assert!(!spool.dir().exists());
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn delays_add_up_to_the_real_length_at_odd_frame_rates() {
        let parent = temp_parent("odd");
        let mut rec = Recorder::new(Spool::create(&parent).unwrap(), 1, 1, 12, 60);
        for tick in 0..12 {
            rec.offer(tick, &solid(1, 1, tick as u8)).unwrap();
        }
        let (spool, recording) = rec.finish(12);
        let total: u32 = recording.frames.iter().map(|f| u32::from(f.delay_cs)).sum();
        assert_eq!(total, 100, "12 frames at 12 fps last one second");
        assert!(
            recording
                .frames
                .iter()
                .all(|f| (8..=9).contains(&f.delay_cs))
        );
        spool.remove();
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn spooled_frames_are_valid_pngs() {
        let parent = temp_parent("png");
        let mut rec = Recorder::new(Spool::create(&parent).unwrap(), 3, 2, 10, 60);
        let frame: Arc<Vec<u8>> = Arc::new((0..24).collect());
        rec.offer(0, &frame).unwrap();
        let (spool, recording) = rec.finish(1);
        let img = image::open(&recording.frames[0].path).unwrap().to_rgba8();
        assert_eq!(img.dimensions(), (3, 2));
        assert_eq!(img.as_raw(), frame.as_ref());
        spool.remove();
        let _ = fs::remove_dir_all(parent);
    }

    /// Fake frame source: a new colour every call, or a fixed error.
    struct Changing {
        calls: Mutex<u8>,
        error: Option<CaptureError>,
    }

    impl FrameSource for Changing {
        fn latest(&self) -> Option<Arc<Vec<u8>>> {
            let mut n = self.calls.lock().unwrap();
            *n = n.wrapping_add(1);
            Some(solid(2, 2, *n))
        }
        fn error(&self) -> Option<CaptureError> {
            self.error.clone()
        }
    }

    #[test]
    fn stops_by_itself_at_the_maximum_length() {
        let parent = temp_parent("max");
        let mut rec = Recorder::new(Spool::create(&parent).unwrap(), 2, 2, 20, 1);
        let source = Changing {
            calls: Mutex::new(0),
            error: None,
        };
        let control = AtomicU8::new(RUN);
        let t = Instant::now();
        let (reason, end) = run(&source, &mut rec, &control, |_| {});
        assert_eq!(reason, StopReason::MaxLength);
        assert_eq!(end, 20);
        assert!(
            t.elapsed() >= Duration::from_millis(950),
            "{:?}",
            t.elapsed()
        );
        assert!(rec.stored() >= 10, "stored {}", rec.stored());
        let (spool, recording) = rec.finish(end);
        let total: u32 = recording.frames.iter().map(|f| u32::from(f.delay_cs)).sum();
        assert!((95..=100).contains(&total), "total {total}");
        spool.remove();
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn stop_cancel_and_stream_errors_end_the_loop() {
        let parent = temp_parent("stop");
        for (control, error, expected) in [
            (STOP, None, StopReason::Stopped),
            (CANCEL, None, StopReason::Cancelled),
            (
                RUN,
                Some(CaptureError::DisplayGone(1)),
                StopReason::Failed("DisplayGone(1)".into()),
            ),
        ] {
            let mut rec = Recorder::new(Spool::create(&parent).unwrap(), 2, 2, 20, 60);
            let source = Changing {
                calls: Mutex::new(0),
                error,
            };
            let control = AtomicU8::new(control);
            let (reason, _) = run(&source, &mut rec, &control, |_| {});
            assert_eq!(reason, expected);
            rec.spool().remove();
        }
        let _ = fs::remove_dir_all(parent);
    }
}

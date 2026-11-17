//! GIF encoder (step 08.4): `gif` + `color_quant` (NeuQuant) only. `gifski`
//! and `imagequant` are not allowed (GPL / AGPL).
//!
//! Frames are scaled down to the maximum width, and each frame after the
//! first stores only the rectangle that changed since the previous one
//! (with its own palette), which keeps UI recordings small.

use std::fs;
use std::io::{self, BufWriter};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use gif::{DisposalMethod, Encoder, Frame, Repeat};
use image::RgbaImage;
use image::imageops::FilterType;

use super::recorder::Recording;

/// NeuQuant sampling: 1 = learns from every pixel (best), 30 = fastest.
/// The first frame is the base that later frames keep, so it gets the best
/// palette; later frames only cover what changed.
const FIRST_SPEED: i32 = 1;
const QUANT_SPEED: i32 = 3;
/// Palette index that means "keep the pixel of the previous frame".
const KEEP: u8 = 255;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Encoded {
    pub width: u32,
    pub height: u32,
    /// GIF frames written (unchanged frames after scaling are merged).
    pub frames: usize,
    pub bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EncodeError {
    Empty,
    Cancelled,
    Failed(String),
}

impl std::fmt::Display for EncodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EncodeError::Empty => write!(f, "Nothing was recorded. Try again."),
            EncodeError::Cancelled => write!(f, "The recording was discarded."),
            EncodeError::Failed(_) => write!(
                f,
                "Freezr could not create the GIF. Check that the disk has free space and try again."
            ),
        }
    }
}

fn failed(e: impl std::fmt::Display) -> EncodeError {
    EncodeError::Failed(e.to_string())
}

/// Output size: at most `max_width` wide, aspect ratio kept, never enlarged.
/// GIF sizes are limited to 65535.
pub fn target_size(width: u32, height: u32, max_width: u32) -> (u32, u32) {
    let max_width = max_width.clamp(1, u32::from(u16::MAX));
    if width <= max_width {
        return (width, height.min(u32::from(u16::MAX)));
    }
    let h = (u64::from(height) * u64::from(max_width) + u64::from(width) / 2) / u64::from(width);
    (max_width, (h as u32).clamp(1, u32::from(u16::MAX)))
}

/// Bounding box `(x, y, w, h)` of the pixels that differ, or `None`.
pub fn changed_rect(a: &RgbaImage, b: &RgbaImage) -> Option<(u32, u32, u32, u32)> {
    let w = a.width() as usize;
    let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0, 0);
    for (y, (ra, rb)) in a
        .as_raw()
        .chunks_exact(w * 4)
        .zip(b.as_raw().chunks_exact(w * 4))
        .enumerate()
    {
        if ra == rb {
            continue;
        }
        let first = ra
            .as_chunks::<4>()
            .0
            .iter()
            .zip(rb.as_chunks::<4>().0)
            .position(|(p, q)| p != q)
            .unwrap_or(0);
        let last = ra
            .as_chunks::<4>()
            .0
            .iter()
            .zip(rb.as_chunks::<4>().0)
            .rposition(|(p, q)| p != q)
            .unwrap_or(0);
        x0 = x0.min(first);
        x1 = x1.max(last);
        y0 = y0.min(y);
        y1 = y;
    }
    (x0 != usize::MAX).then(|| {
        (
            x0 as u32,
            y0 as u32,
            (x1 - x0 + 1) as u32,
            (y1 - y0 + 1) as u32,
        )
    })
}

/// Copy `rect` out of `img`. With `prev`, pixels equal to the previous frame
/// get alpha 0 ("keep": shown from the previous frame, lossless and cheap).
fn crop_changes(
    img: &RgbaImage,
    prev: Option<&RgbaImage>,
    (x, y, w, h): (u32, u32, u32, u32),
) -> Vec<u8> {
    let stride = img.width() as usize * 4;
    let mut out = Vec::with_capacity(w as usize * h as usize * 4);
    for row in y as usize..(y + h) as usize {
        let start = row * stride + x as usize * 4;
        let cur = &img.as_raw()[start..start + w as usize * 4];
        match prev {
            None => out.extend_from_slice(cur),
            Some(prev) => {
                let old = &prev.as_raw()[start..start + w as usize * 4];
                for (c, o) in cur.as_chunks::<4>().0.iter().zip(old.as_chunks::<4>().0) {
                    if c == o {
                        out.extend_from_slice(&[0, 0, 0, 0]);
                    } else {
                        out.extend_from_slice(&[c[0], c[1], c[2], 255]);
                    }
                }
            }
        }
    }
    out
}

/// Turn RGBA (alpha 0 = keep) into an indexed GIF frame. Up to 255 distinct
/// colours are kept exactly; more are reduced with NeuQuant, which learns from
/// the changed pixels only. Index 255 is "keep" (transparent).
pub fn quantize(width: u16, height: u16, rgba: &[u8], speed: i32) -> Frame<'static> {
    let pixels = rgba.as_chunks::<4>().0;
    let keeps = pixels.iter().any(|p| p[3] == 0);

    // Exact palette when the changed pixels use few colours (common for UI).
    let mut exact: std::collections::HashMap<[u8; 3], u8> = std::collections::HashMap::new();
    let mut fits = true;
    for p in pixels.iter().filter(|p| p[3] != 0) {
        let key = [p[0], p[1], p[2]];
        if !exact.contains_key(&key) {
            if exact.len() == usize::from(KEEP) {
                fits = false;
                break;
            }
            exact.insert(key, exact.len() as u8);
        }
    }

    let (mut palette, buffer): (Vec<u8>, Vec<u8>) = if fits {
        let mut palette = vec![0u8; exact.len() * 3];
        for (c, i) in &exact {
            let i = usize::from(*i) * 3;
            palette[i..i + 3].copy_from_slice(c);
        }
        let buffer = pixels
            .iter()
            .map(|p| {
                if p[3] == 0 {
                    KEEP
                } else {
                    exact[&[p[0], p[1], p[2]]]
                }
            })
            .collect();
        (palette, buffer)
    } else {
        let changed: Vec<u8> = pixels
            .iter()
            .filter(|p| p[3] != 0)
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect();
        let nq = color_quant::NeuQuant::new(speed, usize::from(KEEP), &changed);
        let buffer = pixels
            .iter()
            .map(|p| {
                if p[3] == 0 {
                    KEEP
                } else {
                    nq.index_of(p) as u8
                }
            })
            .collect();
        (nq.color_map_rgb(), buffer)
    };
    // Room for the "keep" index (its colour is never shown).
    palette.resize(256 * 3, 0);
    Frame {
        width,
        height,
        buffer: std::borrow::Cow::Owned(buffer),
        palette: Some(palette),
        transparent: keeps.then_some(KEEP),
        ..Frame::default()
    }
}

/// A changed rectangle waiting to be quantized.
struct Job {
    rect: (u32, u32, u32, u32),
    pixels: Vec<u8>,
}

/// Map `items` on up to `threads` threads, keeping the order.
fn par_map<T: Send, R: Send>(items: Vec<T>, threads: usize, f: impl Fn(T) -> R + Sync) -> Vec<R> {
    let per = items.len().div_ceil(threads.max(1)).max(1);
    let mut chunks: Vec<Vec<T>> = Vec::new();
    let mut items = items.into_iter().peekable();
    while items.peek().is_some() {
        chunks.push(items.by_ref().take(per).collect());
    }
    let f = &f;
    std::thread::scope(|scope| {
        let handles: Vec<_> = chunks
            .into_iter()
            .map(|chunk| scope.spawn(move || chunk.into_iter().map(f).collect::<Vec<R>>()))
            .collect();
        handles
            .into_iter()
            .flat_map(|h| h.join().expect("encoder thread panicked"))
            .collect()
    })
}

/// Encode `recording` into a new file at `out`. `progress(done, total)` is
/// called after every frame; setting `cancel` stops early (the file is removed).
pub fn encode_gif(
    recording: &Recording,
    max_width: u32,
    out: &Path,
    cancel: &AtomicBool,
    mut progress: impl FnMut(usize, usize),
) -> Result<Encoded, EncodeError> {
    let result = encode_inner(recording, max_width, out, cancel, &mut progress);
    if result.is_err() {
        let _ = fs::remove_file(out);
    }
    result
}

fn encode_inner(
    recording: &Recording,
    max_width: u32,
    out: &Path,
    cancel: &AtomicBool,
    progress: &mut impl FnMut(usize, usize),
) -> Result<Encoded, EncodeError> {
    if recording.frames.is_empty() {
        return Err(EncodeError::Empty);
    }
    let (w, h) = target_size(recording.width, recording.height, max_width);
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(out)
        .map_err(failed)?;
    let mut encoder =
        Encoder::new(BufWriter::new(file), w as u16, h as u16, &[]).map_err(failed)?;
    encoder.set_repeat(Repeat::Infinite).map_err(failed)?;

    let total = recording.frames.len();
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get());
    let mut previous: Option<RgbaImage> = None;
    // Written one frame late, so merged frames can add to its delay.
    let mut pending: Option<Frame<'static>> = None;
    let mut written = 0usize;
    let mut done = 0usize;
    // Batches: load + scale in parallel, find the changed rectangle in order
    // (it needs the previous frame), quantize in parallel, write in order.
    for batch in recording.frames.chunks(threads * 2) {
        if cancel.load(Ordering::SeqCst) {
            return Err(EncodeError::Cancelled);
        }
        let images = par_map(batch.iter().collect(), threads, |spooled| {
            let img = image::open(&spooled.path).map_err(failed)?.to_rgba8();
            Ok(if img.dimensions() == (w, h) {
                img
            } else {
                image::imageops::resize(&img, w, h, FilterType::CatmullRom)
            })
        });
        // Per frame: `Some(job)` to encode, or `None` = unchanged (adds its delay).
        let mut jobs: Vec<(u16, Option<Job>)> = Vec::with_capacity(batch.len());
        for (spooled, img) in batch.iter().zip(images) {
            let img = img?;
            let rect = match &previous {
                None => Some((0, 0, w, h)),
                Some(prev) => changed_rect(prev, &img),
            };
            let job = rect.map(|rect| Job {
                rect,
                pixels: crop_changes(&img, previous.as_ref(), rect),
            });
            if job.is_some() {
                previous = Some(img);
            }
            jobs.push((spooled.delay_cs, job));
        }
        let delays: Vec<u16> = jobs.iter().map(|(d, _)| *d).collect();
        let first_batch = done == 0;
        let jobs: Vec<(bool, Option<Job>)> = jobs
            .into_iter()
            .enumerate()
            .map(|(i, (_, j))| (first_batch && i == 0, j))
            .collect();
        let frames = par_map(jobs, threads, |(first, job)| {
            job.map(
                |Job {
                     rect: (x, y, rw, rh),
                     pixels,
                 }| {
                    let speed = if first { FIRST_SPEED } else { QUANT_SPEED };
                    let mut frame = quantize(rw as u16, rh as u16, &pixels, speed);
                    frame.left = x as u16;
                    frame.top = y as u16;
                    frame.dispose = DisposalMethod::Keep;
                    frame
                },
            )
        });
        for (delay, frame) in delays.into_iter().zip(frames) {
            match frame {
                Some(mut frame) => {
                    if let Some(p) = pending.take() {
                        encoder.write_frame(&p).map_err(failed)?;
                        written += 1;
                    }
                    frame.delay = delay;
                    pending = Some(frame);
                }
                None => {
                    if let Some(p) = pending.as_mut() {
                        p.delay = p.delay.saturating_add(delay);
                    }
                }
            }
            done += 1;
            progress(done, total);
        }
    }
    if let Some(p) = pending.take() {
        encoder.write_frame(&p).map_err(failed)?;
        written += 1;
    }
    let mut writer = encoder.into_inner().map_err(failed)?;
    io::Write::flush(&mut writer).map_err(failed)?;
    drop(writer);
    let bytes = fs::metadata(out).map_err(failed)?.len();
    Ok(Encoded {
        width: w,
        height: h,
        frames: written,
        bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::record::recorder::tests::{solid, temp_parent};
    use crate::record::recorder::{Recorder, Spool};
    use std::sync::Arc;

    fn record(
        parent: &Path,
        w: u32,
        h: u32,
        frames: &[(u64, Arc<Vec<u8>>)],
        end: u64,
    ) -> (Spool, Recording) {
        let mut rec = Recorder::new(Spool::create(parent).unwrap(), w, h, 10, 60);
        for (tick, f) in frames {
            rec.offer(*tick, f).unwrap();
        }
        rec.finish(end)
    }

    /// (delay, left, top, width, height) of one GIF frame.
    type FrameInfo = (u16, u16, u16, u16, u16);

    /// Decode a GIF: size and [`FrameInfo`] per frame.
    fn decode(path: &Path) -> ((u16, u16), Vec<FrameInfo>) {
        let mut options = gif::DecodeOptions::new();
        options.set_color_output(gif::ColorOutput::RGBA);
        let mut decoder = options.read_info(fs::File::open(path).unwrap()).unwrap();
        let size = (decoder.width(), decoder.height());
        let mut frames = Vec::new();
        while let Some(f) = decoder.read_next_frame().unwrap() {
            frames.push((f.delay, f.left, f.top, f.width, f.height));
        }
        (size, frames)
    }

    #[test]
    fn writes_a_valid_gif_with_size_frames_and_delays() {
        let parent = temp_parent("gif");
        // Frame 2 changes only a 2x1 block at (1, 2).
        let a = solid(6, 4, 20);
        let mut b = a.as_ref().clone();
        for x in 1..3 {
            let i = (2 * 6 + x) * 4;
            b[i..i + 3].copy_from_slice(&[250, 0, 0]);
        }
        let c = solid(6, 4, 120);
        let (spool, rec) = record(&parent, 6, 4, &[(0, a), (3, Arc::new(b)), (4, c)], 6);
        let out = spool.gif_path();
        let mut calls = Vec::new();
        let encoded = encode_gif(&rec, 1280, &out, &AtomicBool::new(false), |d, t| {
            calls.push((d, t))
        })
        .unwrap();
        assert_eq!((encoded.width, encoded.height, encoded.frames), (6, 4, 3));
        assert_eq!(encoded.bytes, fs::metadata(&out).unwrap().len());
        assert_eq!(calls, [(1, 3), (2, 3), (3, 3)]);
        let (size, frames) = decode(&out);
        assert_eq!(size, (6, 4));
        assert_eq!(
            frames,
            [(30, 0, 0, 6, 4), (10, 1, 2, 2, 1), (20, 0, 0, 6, 4)],
            "delay, left, top, width, height"
        );
        spool.remove();
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn scales_down_to_the_maximum_width() {
        let parent = temp_parent("scale");
        let (spool, rec) = record(
            &parent,
            40,
            30,
            &[(0, solid(40, 30, 1)), (2, solid(40, 30, 99))],
            4,
        );
        let out = spool.gif_path();
        let encoded = encode_gif(&rec, 20, &out, &AtomicBool::new(false), |_, _| {}).unwrap();
        assert_eq!((encoded.width, encoded.height), (20, 15));
        assert_eq!(decode(&out).0, (20, 15));
        spool.remove();
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn empty_or_cancelled_encodes_leave_no_file() {
        let parent = temp_parent("empty");
        let (spool, rec) = record(&parent, 4, 4, &[], 5);
        let out = spool.gif_path();
        let cancel = AtomicBool::new(false);
        assert_eq!(
            encode_gif(&rec, 100, &out, &cancel, |_, _| {}),
            Err(EncodeError::Empty)
        );
        let (spool2, rec2) = record(&parent, 4, 4, &[(0, solid(4, 4, 3))], 5);
        let out2 = spool2.gif_path();
        cancel.store(true, Ordering::SeqCst);
        assert_eq!(
            encode_gif(&rec2, 100, &out2, &cancel, |_, _| {}),
            Err(EncodeError::Cancelled)
        );
        assert!(!out2.exists());
        spool.remove();
        spool2.remove();
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn few_colours_are_kept_exactly_and_unchanged_pixels_are_transparent() {
        // 3 pixels: red, "keep", blue.
        let rgba = [255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 255];
        let f = quantize(3, 1, &rgba, 3);
        assert_eq!(f.transparent, Some(KEEP));
        assert_eq!(f.buffer[1], KEEP);
        let pal = f.palette.as_ref().unwrap();
        let color = |i: u8| &pal[usize::from(i) * 3..usize::from(i) * 3 + 3];
        assert_eq!(color(f.buffer[0]), [255, 0, 0]);
        assert_eq!(color(f.buffer[2]), [0, 0, 255]);
        // Without "keep" pixels there is no transparency.
        assert_eq!(quantize(1, 1, &[1, 2, 3, 255], 3).transparent, None);
    }

    #[test]
    fn many_colours_never_use_the_keep_index() {
        // 4096 distinct colours, no keep pixels.
        let rgba: Vec<u8> = (0..4096u32)
            .flat_map(|i| {
                [
                    (i % 16 * 16) as u8,
                    (i / 16 % 16 * 16) as u8,
                    (i / 256 * 16) as u8,
                    255,
                ]
            })
            .collect();
        let f = quantize(64, 64, &rgba, 3);
        assert_eq!(f.transparent, None);
        assert!(f.buffer.iter().all(|&i| i != KEEP));
        assert_eq!(f.palette.as_ref().unwrap().len(), 256 * 3);
    }

    #[test]
    fn target_size_keeps_the_aspect_ratio() {
        assert_eq!(target_size(800, 600, 1280), (800, 600));
        assert_eq!(target_size(2560, 1600, 1280), (1280, 800));
        assert_eq!(target_size(3000, 1, 1000), (1000, 1));
        assert_eq!(target_size(100_000, 10, 100_000), (65535, 7));
    }

    #[test]
    fn changed_rect_finds_the_bounding_box() {
        let a = RgbaImage::from_pixel(5, 5, image::Rgba([0, 0, 0, 255]));
        let mut b = a.clone();
        assert_eq!(changed_rect(&a, &b), None);
        b.put_pixel(1, 3, image::Rgba([9, 0, 0, 255]));
        b.put_pixel(3, 1, image::Rgba([9, 0, 0, 255]));
        assert_eq!(changed_rect(&a, &b), Some((1, 1, 3, 3)));
    }
}

#[cfg(test)]
mod bench {
    use super::*;
    use crate::record::recorder::tests::temp_parent;
    use crate::record::recorder::{Recorder, Spool};
    use std::sync::Arc;
    use std::time::Instant;

    /// A "UI" frame: text-like rows on a light background, a moving cursor and
    /// a blinking caret far from it (`full` = everything shifts every frame).
    fn frame(w: u32, h: u32, i: u32, full: bool) -> Vec<u8> {
        let mut px = vec![0u8; (w * h * 4) as usize];
        let shift = if full { i * 7 } else { 0 };
        for y in 0..h {
            for x in 0..w {
                let k = ((y * w + x) * 4) as usize;
                let sy = y + shift;
                let ink = sy % 24 < 14 && (x * 31 + sy * 17).is_multiple_of(3) && x % 300 < 260;
                let tint = (x * 255 / w) as u8;
                let mut c = if ink {
                    [30, 30, 40]
                } else {
                    [245 - tint / 8, 246, 250 - tint / 10]
                };
                if x / 120 == 3 && sy % 200 < 60 {
                    c = [40 + tint / 3, 110, 220];
                }
                let (cx, cy) = (200 + i * 23, 300 + i * 9);
                if x >= cx && x < cx + 24 && y >= cy && y < cy + 36 && (x - cx) <= (y - cy) {
                    c = [0, 0, 0];
                }
                if x >= w - 300 && x < w - 296 && y >= h - 200 && y < h - 160 && i % 6 < 3 {
                    c = [0, 0, 0];
                }
                px[k..k + 4].copy_from_slice(&[c[0], c[1], c[2], 255]);
            }
        }
        px
    }

    /// Composite every GIF frame and compare with the scaled sources (PSNR, dB).
    fn psnr(path: &Path, sources: &[RgbaImage]) -> f64 {
        let mut options = gif::DecodeOptions::new();
        options.set_color_output(gif::ColorOutput::RGBA);
        let mut decoder = options.read_info(fs::File::open(path).unwrap()).unwrap();
        let (w, h) = (u32::from(decoder.width()), u32::from(decoder.height()));
        let mut canvas = vec![0u8; (w * h * 4) as usize];
        let (mut err, mut n) = (0f64, 0f64);
        let mut src = sources.iter();
        while let Some(f) = decoder.read_next_frame().unwrap() {
            for yy in 0..u32::from(f.height) {
                for xx in 0..u32::from(f.width) {
                    let s = ((yy * u32::from(f.width) + xx) * 4) as usize;
                    if f.buffer[s + 3] == 0 {
                        continue;
                    }
                    let d = (((yy + u32::from(f.top)) * w + xx + u32::from(f.left)) * 4) as usize;
                    canvas[d..d + 4].copy_from_slice(&f.buffer[s..s + 4]);
                }
            }
            let s = src.next().unwrap();
            for (a, b) in canvas.iter().zip(s.as_raw()) {
                let e = f64::from(*a) - f64::from(*b);
                err += e * e;
                n += 1.0;
            }
        }
        10.0 * (255.0f64 * 255.0 / (err / n)).log10()
    }

    /// Timing, size and quality: `cargo test bench_encode -- --ignored --nocapture`.
    #[test]
    #[ignore = "timing"]
    fn bench_encode() {
        let (w, h, n) = (1600u32, 1000u32, 24u32);
        for full in [false, true] {
            let parent = temp_parent(if full { "bench-full" } else { "bench-ui" });
            let mut rec = Recorder::new(Spool::create(&parent).unwrap(), w, h, 12, 60);
            let mut sources = Vec::new();
            for i in 0..n {
                let px = frame(w, h, i, full);
                let img = RgbaImage::from_raw(w, h, px.clone()).unwrap();
                sources.push(image::imageops::resize(
                    &img,
                    1280,
                    800,
                    FilterType::CatmullRom,
                ));
                rec.offer(u64::from(i), &Arc::new(px)).unwrap();
            }
            let (spool, recording) = rec.finish(u64::from(n));
            let out = spool.gif_path();
            let t = Instant::now();
            let enc =
                encode_gif(&recording, 1280, &out, &AtomicBool::new(false), |_, _| {}).unwrap();
            let ms = t.elapsed().as_millis() / u128::from(n);
            println!(
                "{}: {} frames {}x{}: {} KB, {} ms/frame, PSNR {:.1} dB",
                if full { "full motion" } else { "UI + cursor" },
                n,
                enc.width,
                enc.height,
                enc.bytes / 1024,
                ms,
                psnr(&out, &sources)
            );
            spool.remove();
            let _ = fs::remove_dir_all(parent);
        }
    }
}

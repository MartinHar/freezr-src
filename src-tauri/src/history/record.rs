//! Turn a finished capture into history files and a row (SPEC F11).
//!
//! Runs on a background thread after copy / save succeeded: encodes the
//! flattened image (PNG) or copies the GIF bytes into `files/`, writes a
//! ~320 px wide JPEG thumbnail into `thumbs/`, then inserts the row.

use std::io::Cursor;
use std::path::Path;

use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType, ImageEncoder};

use super::store::{FILES_DIR, Kind, NewItem, StoreError, THUMBS_DIR};
#[cfg(test)]
use super::store::{HistoryItem, Store};
use crate::output::{self, RgbaImage};
use crate::settings::ImageFormat;

/// Thumbnail width in pixels (cards are about 160 CSS px wide on Retina).
pub const THUMB_WIDTH: u32 = 320;
/// Tall captures (scrolling) keep only the top part: at most 2 × the width.
const THUMB_MAX_ASPECT: u32 = 2;
const THUMB_QUALITY: u8 = 80;

/// What was copied or saved.
pub enum Capture {
    /// A flattened screenshot (`Kind::Image`) or scrolling capture (`Kind::Scroll`).
    Image { image: RgbaImage, kind: Kind },
    /// The encoded GIF file.
    Gif { bytes: Vec<u8> },
}

/// Logical screen size from a GIF header, or `None` if it is not a GIF.
pub fn gif_size(bytes: &[u8]) -> Option<(u32, u32)> {
    if bytes.len() < 10 || !(bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return None;
    }
    let w = u16::from_le_bytes([bytes[6], bytes[7]]);
    let h = u16::from_le_bytes([bytes[8], bytes[9]]);
    (w > 0 && h > 0).then_some((u32::from(w), u32::from(h)))
}

/// The first frame of a GIF as RGBA at the full logical screen size.
fn gif_first_frame(bytes: &[u8]) -> Result<RgbaImage, String> {
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::RGBA);
    let mut decoder = options
        .read_info(Cursor::new(bytes))
        .map_err(|e| e.to_string())?;
    let (w, h) = (u32::from(decoder.width()), u32::from(decoder.height()));
    let mut canvas = vec![255u8; w as usize * h as usize * 4];
    if let Some(frame) = decoder.read_next_frame().map_err(|e| e.to_string())? {
        let (fx, fy) = (u32::from(frame.left), u32::from(frame.top));
        let (fw, fh) = (u32::from(frame.width), u32::from(frame.height));
        for row in 0..fh.min(h.saturating_sub(fy)) {
            let cols = fw.min(w.saturating_sub(fx)) as usize;
            let src = (row * fw) as usize * 4;
            let dst = (((fy + row) * w) + fx) as usize * 4;
            canvas[dst..dst + cols * 4].copy_from_slice(&frame.buffer[src..src + cols * 4]);
        }
    }
    RgbaImage::new(w, h, canvas).map_err(|e| e.to_string())
}

/// JPEG thumbnail: at most [`THUMB_WIDTH`] wide (never upscaled), at most
/// twice as tall as wide (the top of tall captures), transparency on white.
pub fn thumbnail(image: &RgbaImage) -> Result<(Vec<u8>, u32, u32), String> {
    // Rows are tightly packed, so the top part is a prefix of the data.
    let crop_h = image.height.min(image.width * THUMB_MAX_ASPECT);
    let top_len = image.width as usize * crop_h as usize * 4;
    let top = image::ImageBuffer::<image::Rgba<u8>, Vec<u8>>::from_raw(
        image.width,
        crop_h,
        image.data[..top_len].to_vec(),
    )
    .ok_or("bad image buffer")?;
    let tw = image.width.min(THUMB_WIDTH);
    let th = ((u64::from(crop_h) * u64::from(tw)) / u64::from(image.width)).max(1) as u32;
    let small = if (tw, th) == (image.width, crop_h) {
        top
    } else {
        image::imageops::thumbnail(&top, tw, th)
    };
    let rgb: Vec<u8> = small
        .pixels()
        .flat_map(|p| {
            let [r, g, b, a] = p.0;
            let over_white =
                |c: u8| ((u16::from(c) * u16::from(a) + 255 * (255 - u16::from(a))) / 255) as u8;
            [over_white(r), over_white(g), over_white(b)]
        })
        .collect();
    let mut out = Cursor::new(Vec::new());
    JpegEncoder::new_with_quality(&mut out, THUMB_QUALITY)
        .write_image(&rgb, tw, th, ExtendedColorType::Rgb8)
        .map_err(|e| e.to_string())?;
    Ok((out.into_inner(), tw, th))
}

/// Write the capture's files into the history folder and describe the row.
/// Nothing is left behind if a step fails.
pub fn write_files(
    dir: &Path,
    capture: &Capture,
    saved_path: Option<&Path>,
    now_ms: i64,
) -> Result<NewItem, StoreError> {
    let err = |what: &str, e: String| {
        StoreError(format!(
            "The capture could not be added to History (could not {what}). Try again. ({e})"
        ))
    };
    let (kind, width, height, bytes, ext, first) = match capture {
        Capture::Image { image, kind } => {
            let bytes = output::encode(image, ImageFormat::Png, 0)
                .map_err(|e| err("encode the image", e.to_string()))?;
            (*kind, image.width, image.height, bytes, "png", None)
        }
        Capture::Gif { bytes } => {
            let (w, h) = gif_size(bytes).ok_or_else(|| err("read the GIF", "not a GIF".into()))?;
            let first = gif_first_frame(bytes).map_err(|e| err("read the GIF", e))?;
            (Kind::Gif, w, h, bytes.clone(), "gif", Some(first))
        }
    };
    let source = match (capture, &first) {
        (Capture::Image { image, .. }, _) => image,
        (_, Some(frame)) => frame,
        _ => unreachable!("a GIF always has its first frame here"),
    };
    let (thumb, _, _) = thumbnail(source).map_err(|e| err("make the thumbnail", e))?;

    let files = dir.join(FILES_DIR);
    let thumbs = dir.join(THUMBS_DIR);
    std::fs::create_dir_all(&files)?;
    std::fs::create_dir_all(&thumbs)?;
    let stem = format!("capture_{now_ms}");
    let file_path = output::unique_path(&files, &stem, ext);
    let file_name = file_path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let thumb_stem = file_path
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let thumb_path = output::unique_path(&thumbs, &thumb_stem, "jpg");
    let thumb_name = thumb_path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();

    output::write_atomic(&file_path, &bytes).map_err(|e| err("write the file", e.to_string()))?;
    if let Err(e) = output::write_atomic(&thumb_path, &thumb) {
        let _ = std::fs::remove_file(&file_path);
        return Err(err("write the thumbnail", e.to_string()));
    }
    Ok(NewItem {
        created_at: now_ms,
        kind,
        width,
        height,
        file_size: bytes.len() as u64,
        history_path: format!("{FILES_DIR}/{file_name}"),
        saved_path: saved_path.map(|p| p.to_string_lossy().into_owned()),
        thumb_path: format!("{THUMBS_DIR}/{thumb_name}"),
    })
}

/// Add a capture to history: write its files into `dir`, then `insert` the
/// row (on failure the files are removed again). When history is off
/// (`enabled == false`) nothing is written and `None` is returned.
pub fn add_with<T>(
    enabled: bool,
    dir: &Path,
    capture: &Capture,
    saved_path: Option<&Path>,
    now_ms: i64,
    insert: impl FnOnce(&NewItem) -> Result<T, StoreError>,
) -> Result<Option<T>, StoreError> {
    if !enabled {
        return Ok(None);
    }
    let new = write_files(dir, capture, saved_path, now_ms)?;
    insert(&new).map(Some).inspect_err(|_| {
        for rel in [&new.history_path, &new.thumb_path] {
            if super::store::is_safe_relative(rel) {
                let _ = std::fs::remove_file(dir.join(rel));
            }
        }
    })
}

/// [`add_with`] straight into `store`.
#[cfg(test)]
pub fn add(
    store: &Store,
    enabled: bool,
    capture: &Capture,
    saved_path: Option<&Path>,
    now_ms: i64,
) -> Result<Option<HistoryItem>, StoreError> {
    add_with(enabled, store.dir(), capture, saved_path, now_ms, |n| {
        store.insert(n)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::store::tests::temp_folder;
    use crate::history::store::{DB_FILE, ListQuery};

    fn image(w: u32, h: u32) -> RgbaImage {
        let data = (0..w * h)
            .flat_map(|i| [(i % 251) as u8, (i * 7 % 256) as u8, 40, 255])
            .collect();
        RgbaImage::new(w, h, data).unwrap()
    }

    fn jpeg_size(bytes: &[u8]) -> (u32, u32) {
        let img = image::load_from_memory_with_format(bytes, image::ImageFormat::Jpeg).unwrap();
        (img.width(), img.height())
    }

    /// A 2-frame 40×30 GIF; the first frame is red.
    fn gif_bytes() -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut enc = gif::Encoder::new(&mut out, 40, 30, &[255, 0, 0, 0, 0, 255]).unwrap();
            for color in [0u8, 1] {
                let frame = gif::Frame {
                    width: 40,
                    height: 30,
                    buffer: std::borrow::Cow::Owned(vec![color; 40 * 30]),
                    ..Default::default()
                };
                enc.write_frame(&frame).unwrap();
            }
        }
        out
    }

    #[test]
    fn thumbnail_is_320_wide_and_never_upscaled() {
        let (bytes, w, h) = thumbnail(&image(1280, 720)).unwrap();
        assert_eq!((w, h), (320, 180));
        assert_eq!(jpeg_size(&bytes), (320, 180));
        let (_, w, h) = thumbnail(&image(100, 50)).unwrap();
        assert_eq!((w, h), (100, 50));
    }

    #[test]
    fn tall_captures_keep_the_top_part() {
        let (_, w, h) = thumbnail(&image(800, 20_000)).unwrap();
        assert_eq!((w, h), (320, 640));
        let (_, w, h) = thumbnail(&image(10, 5_000)).unwrap();
        assert_eq!((w, h), (10, 20));
    }

    #[test]
    fn reads_the_gif_size_and_first_frame() {
        let bytes = gif_bytes();
        assert_eq!(gif_size(&bytes), Some((40, 30)));
        assert_eq!(gif_size(b"not a gif at all"), None);
        let first = gif_first_frame(&bytes).unwrap();
        assert_eq!((first.width, first.height), (40, 30));
        assert_eq!(&first.data[0..4], &[255, 0, 0, 255]);
    }

    #[test]
    fn adds_an_image_with_file_thumbnail_and_row() {
        let dir = temp_folder("record-image");
        let store = Store::open(&dir).unwrap();
        let saved = Path::new("/Users/x/Pictures/Freezr/snap.png");
        let item = add(
            &store,
            true,
            &Capture::Image {
                image: image(640, 480),
                kind: Kind::Scroll,
            },
            Some(saved),
            1_000,
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            (item.kind, item.width, item.height),
            (Kind::Scroll, 640, 480)
        );
        assert_eq!(
            item.saved_path.as_deref(),
            Some("/Users/x/Pictures/Freezr/snap.png")
        );
        let file = std::fs::read(dir.join(&item.history_path)).unwrap();
        assert_eq!(file.len() as u64, item.file_size);
        let png = image::load_from_memory_with_format(&file, image::ImageFormat::Png).unwrap();
        assert_eq!((png.width(), png.height()), (640, 480));
        assert_eq!(png.to_rgba8().into_raw(), image(640, 480).data);
        assert_eq!(
            jpeg_size(&std::fs::read(dir.join(&item.thumb_path)).unwrap()),
            (320, 240)
        );
        // Two captures in the same millisecond get different files.
        let again = add(
            &store,
            true,
            &Capture::Image {
                image: image(10, 10),
                kind: Kind::Image,
            },
            None,
            1_000,
        )
        .unwrap()
        .unwrap();
        assert_ne!(again.history_path, item.history_path);
        assert_ne!(again.thumb_path, item.thumb_path);
    }

    #[test]
    fn adds_a_gif_unchanged() {
        let dir = temp_folder("record-gif");
        let store = Store::open(&dir).unwrap();
        let bytes = gif_bytes();
        let item = add(
            &store,
            true,
            &Capture::Gif {
                bytes: bytes.clone(),
            },
            None,
            5,
        )
        .unwrap()
        .unwrap();
        assert_eq!((item.kind, item.width, item.height), (Kind::Gif, 40, 30));
        assert!(item.history_path.ends_with(".gif"));
        assert_eq!(std::fs::read(dir.join(&item.history_path)).unwrap(), bytes);
        assert_eq!(
            jpeg_size(&std::fs::read(dir.join(&item.thumb_path)).unwrap()),
            (40, 30)
        );
    }

    #[test]
    fn history_off_writes_nothing() {
        let dir = temp_folder("record-off");
        let store = Store::open(&dir).unwrap();
        let before: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        let result = add(
            &store,
            false,
            &Capture::Image {
                image: image(64, 64),
                kind: Kind::Image,
            },
            None,
            1,
        )
        .unwrap();
        assert!(result.is_none());
        assert!(
            add(&store, false, &Capture::Gif { bytes: gif_bytes() }, None, 2)
                .unwrap()
                .is_none()
        );
        assert_eq!(std::fs::read_dir(dir.join(FILES_DIR)).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(dir.join(THUMBS_DIR)).unwrap().count(), 0);
        let page = store
            .list(&ListQuery {
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(page.total, 0);
        assert!(before.iter().any(|n| n == DB_FILE));
    }

    #[test]
    fn a_bad_gif_fails_without_leaving_files() {
        let dir = temp_folder("record-bad");
        let store = Store::open(&dir).unwrap();
        assert!(
            add(
                &store,
                true,
                &Capture::Gif {
                    bytes: b"GIF89a broken".to_vec()
                },
                None,
                1
            )
            .is_err()
        );
        assert_eq!(std::fs::read_dir(dir.join(FILES_DIR)).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(dir.join(THUMBS_DIR)).unwrap().count(), 0);
    }
}

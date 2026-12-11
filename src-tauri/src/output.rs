//! Save and copy the flattened capture (SPEC F10).
//!
//! The overlay flattens the selection and its annotations into raw RGBA and
//! sends the bytes as a binary IPC body. This module encodes them (PNG or
//! JPG), picks a free file name, writes the file atomically, and puts images
//! on the clipboard. Everything except the clipboard is plain file I/O, so it
//! is unit-tested against a temp folder.

use std::fmt;
use std::io::{self, Cursor, Write};
use std::path::{Path, PathBuf};

use chrono::NaiveDateTime;
use image::ExtendedColorType;
use image::ImageEncoder;
use image::codecs::jpeg::JpegEncoder;

use crate::settings::ImageFormat;

/// Default folder name inside the user's Pictures folder.
pub const FOLDER_NAME: &str = "Freezr";

/// Raw RGBA pixels, rows tightly packed.
#[derive(Debug, Clone)]
pub struct RgbaImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RgbaImage {
    pub fn new(width: u32, height: u32, data: Vec<u8>) -> Result<Self, OutputError> {
        let expected = width as usize * height as usize * 4;
        if width == 0 || height == 0 || data.len() != expected {
            return Err(OutputError::BadImage(format!(
                "{width}×{height} image with {} bytes (expected {expected})",
                data.len()
            )));
        }
        Ok(Self {
            width,
            height,
            data,
        })
    }

    /// Scale to standard size for a display with `scale` device pixels per
    /// point (Retina: half width and height). Unchanged when `scale <= 1`.
    pub fn into_standard_size(self, scale: f64) -> Self {
        if scale.is_nan() || scale <= 1.0 {
            return self;
        }
        let w = ((f64::from(self.width) / scale).round() as u32).max(1);
        let h = ((f64::from(self.height) / scale).round() as u32).max(1);
        if (w, h) == (self.width, self.height) {
            return self;
        }
        let Some(buffer) =
            image::ImageBuffer::<image::Rgba<u8>, _>::from_raw(self.width, self.height, self.data)
        else {
            unreachable!("RgbaImage always has width * height * 4 bytes");
        };
        let small = image::imageops::resize(&buffer, w, h, image::imageops::FilterType::CatmullRom);
        Self {
            width: w,
            height: h,
            data: small.into_raw(),
        }
    }

    fn is_opaque(&self) -> bool {
        self.data.as_chunks::<4>().0.iter().all(|p| p[3] == 255)
    }

    fn to_rgb(&self) -> Vec<u8> {
        self.data
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect()
    }
}

/// Why a save or copy failed. `Display` is the message shown to the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OutputError {
    /// The folder (or file) cannot be written: permissions, read-only volume.
    NotWritable(String),
    DiskFull(String),
    Clipboard(String),
    /// The overlay sent something that is not a valid image (a bug).
    BadImage(String),
    Other(String),
}

impl fmt::Display for OutputError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotWritable(folder) => write!(
                f,
                "Freezr can't save to {folder}. Choose another folder in Settings → Saving."
            ),
            Self::DiskFull(folder) => write!(
                f,
                "There is not enough disk space to save to {folder}. Free some space or choose another folder."
            ),
            Self::Clipboard(_) => write!(
                f,
                "Freezr could not copy the image to the clipboard. Try again, or save it instead."
            ),
            Self::BadImage(detail) => write!(
                f,
                "The image could not be prepared ({detail}). Take the capture again."
            ),
            Self::Other(detail) => write!(
                f,
                "Freezr could not save the screenshot. Try again, or choose another folder in Settings → Saving. ({detail})"
            ),
        }
    }
}

impl std::error::Error for OutputError {}

/// Map an I/O error while writing into `folder` to a human message.
pub fn io_error(err: &io::Error, folder: &Path) -> OutputError {
    let shown = display_path(folder, home_dir().as_deref());
    // ENOSPC (Unix); ERROR_HANDLE_DISK_FULL / ERROR_DISK_FULL (Windows).
    let disk_full = matches!(
        err.kind(),
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded
    ) || matches!(err.raw_os_error(), Some(code) if (cfg!(unix) && code == 28)
            || (cfg!(windows) && (code == 39 || code == 112)));
    if disk_full {
        return OutputError::DiskFull(shown);
    }
    match err.kind() {
        io::ErrorKind::PermissionDenied
        | io::ErrorKind::ReadOnlyFilesystem
        | io::ErrorKind::NotADirectory
        | io::ErrorKind::IsADirectory => OutputError::NotWritable(shown),
        _ => OutputError::Other(format!("{shown}: {err}")),
    }
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from)
}

/// `~/Pictures/Freezr` instead of `/Users/me/Pictures/Freezr` (macOS / Linux).
pub fn display_path(path: &Path, home: Option<&Path>) -> String {
    if cfg!(not(windows))
        && let Some(home) = home
        && let Ok(rest) = path.strip_prefix(home)
    {
        return if rest.as_os_str().is_empty() {
            "~".into()
        } else {
            format!("~/{}", rest.display())
        };
    }
    path.display().to_string()
}

impl ImageFormat {
    pub fn extension(self) -> &'static str {
        match self {
            ImageFormat::Png => "png",
            ImageFormat::Jpg => "jpg",
        }
    }

    /// Format from a file name chosen in "Save as…" (PNG unless .jpg / .jpeg).
    pub fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "png" => Some(ImageFormat::Png),
            "jpg" | "jpeg" => Some(ImageFormat::Jpg),
            _ => None,
        }
    }
}

/// `snap_YYYY-MM-DD_HH-mm-ss` (SPEC F10), without extension.
pub fn file_stem(time: NaiveDateTime) -> String {
    time.format("snap_%Y-%m-%d_%H-%M-%S").to_string()
}

/// `<dir>/<stem>.<ext>`, or `<stem>_2.<ext>`, `_3`, … if that name is taken.
pub fn unique_path(dir: &Path, stem: &str, ext: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.{ext}"));
    if !first.exists() {
        return first;
    }
    (2u32..)
        .map(|n| dir.join(format!("{stem}_{n}.{ext}")))
        .find(|p| !p.exists())
        .expect("a free name exists")
}

/// Encode as PNG (fast compression; opaque images as RGB; marked as sRGB)
/// or JPG (no colour marker: viewers treat untagged JPG as sRGB).
/// The pixels are sRGB on every platform (macOS converts at capture).
pub fn encode(
    image: &RgbaImage,
    format: ImageFormat,
    jpg_quality: u8,
) -> Result<Vec<u8>, OutputError> {
    let mut out = Cursor::new(Vec::new());
    let (w, h) = (image.width, image.height);
    let result = match format {
        ImageFormat::Png => return encode_png(image),
        ImageFormat::Jpg => JpegEncoder::new_with_quality(&mut out, jpg_quality.clamp(1, 100))
            .write_image(&image.to_rgb(), w, h, ExtendedColorType::Rgb8),
    };
    result.map_err(|e| OutputError::Other(format!("could not encode the image: {e}")))?;
    Ok(out.into_inner())
}

/// PNG with an `sRGB` chunk (plus the matching `gAMA` / `cHRM`), so colour-
/// managed viewers show the colours as captured instead of guessing.
fn encode_png(image: &RgbaImage) -> Result<Vec<u8>, OutputError> {
    let fail =
        |e: png::EncodingError| OutputError::Other(format!("could not encode the image: {e}"));
    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, image.width, image.height);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    encoder.set_filter(png::Filter::Adaptive);
    encoder.set_source_srgb(png::SrgbRenderingIntent::Perceptual);
    let opaque = image.is_opaque();
    encoder.set_color(if opaque {
        png::ColorType::Rgb
    } else {
        png::ColorType::Rgba
    });
    let mut writer = encoder.write_header().map_err(fail)?;
    if opaque {
        writer.write_image_data(&image.to_rgb()).map_err(fail)?;
    } else {
        writer.write_image_data(&image.data).map_err(fail)?;
    }
    writer.finish().map_err(fail)?;
    Ok(out)
}

/// Write `bytes` to `dest` atomically: a temporary `.part` file next to it,
/// then a rename. The `.part` file is removed if anything fails, so a failed
/// save never leaves a broken image behind.
pub fn write_atomic(dest: &Path, bytes: &[u8]) -> Result<(), OutputError> {
    let folder = dest.parent().unwrap_or(Path::new("."));
    let mut part_name = dest.file_name().unwrap_or_default().to_os_string();
    part_name.push(".part");
    let part = folder.join(part_name);
    let result = (|| {
        let mut file = create_new(&part)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&part, dest)
    })();
    result.map_err(|e| {
        let _ = std::fs::remove_file(&part);
        io_error(&e, folder)
    })
}

/// Create `path` only if nothing is there. `create_new` (O_EXCL) never follows
/// a symbolic link. A leftover `.part` (crash) or a planted link is unlinked
/// (the link itself, not its target) and the create is tried once more.
fn create_new(path: &Path) -> io::Result<std::fs::File> {
    let open = || {
        std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
    };
    match open() {
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
            std::fs::remove_file(path)?;
            open()
        }
        other => other,
    }
}

/// Save into `dir` (created if missing) with the timestamp name. Returns the path.
pub fn save_in_folder(
    dir: &Path,
    now: NaiveDateTime,
    image: &RgbaImage,
    format: ImageFormat,
    jpg_quality: u8,
) -> Result<PathBuf, OutputError> {
    std::fs::create_dir_all(dir).map_err(|e| io_error(&e, dir))?;
    if !dir.is_dir() {
        return Err(OutputError::NotWritable(display_path(
            dir,
            home_dir().as_deref(),
        )));
    }
    let bytes = encode(image, format, jpg_quality)?;
    let path = unique_path(dir, &file_stem(now), format.extension());
    write_atomic(&path, &bytes)?;
    Ok(path)
}

/// Save to a path chosen in "Save as…". The extension picks the format; with
/// no known extension the default format's extension is added.
pub fn save_as(
    path: &Path,
    image: &RgbaImage,
    default_format: ImageFormat,
    jpg_quality: u8,
) -> Result<PathBuf, OutputError> {
    let (path, format) = match ImageFormat::from_path(path) {
        Some(format) => (path.to_path_buf(), format),
        None => {
            let mut name = path.as_os_str().to_os_string();
            name.push(".");
            name.push(default_format.extension());
            (PathBuf::from(name), default_format)
        }
    };
    let bytes = encode(image, format, jpg_quality)?;
    write_atomic(&path, &bytes)?;
    Ok(path)
}

/// Put the image on the system clipboard in the format chosen in Settings.
///
/// macOS: the encoded PNG / JPG goes on the pasteboard as `public.png` /
/// `public.jpeg` (arboard would write TIFF, which apps then paste as `.tiff`).
/// Windows: arboard writes a bitmap plus a PNG; the clipboard has no JPG type
/// that apps read, so the format setting does not apply there.
pub fn copy_image(
    image: &RgbaImage,
    format: ImageFormat,
    jpg_quality: u8,
) -> Result<(), OutputError> {
    clipboard::set_image(image, format, jpg_quality)
}

/// Pasteboard type (UTI) for a format.
#[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
pub fn pasteboard_type(format: ImageFormat) -> &'static str {
    match format {
        ImageFormat::Png => "public.png",
        ImageFormat::Jpg => "public.jpeg",
    }
}

#[cfg(target_os = "macos")]
mod clipboard {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::{NSData, NSString};

    use super::{ImageFormat, OutputError, RgbaImage, encode, pasteboard_type};

    pub fn set_image(
        image: &RgbaImage,
        format: ImageFormat,
        jpg_quality: u8,
    ) -> Result<(), OutputError> {
        let bytes = encode(image, format, jpg_quality)?;
        let class = AnyClass::get(c"NSPasteboard")
            .ok_or_else(|| OutputError::Clipboard("NSPasteboard not available".into()))?;
        let data = NSData::with_bytes(&bytes);
        let kind = NSString::from_str(pasteboard_type(format));
        // SAFETY: standard NSPasteboard calls with live, retained objects.
        let ok: Bool = unsafe {
            let board: *mut AnyObject = msg_send![class, generalPasteboard];
            if board.is_null() {
                return Err(OutputError::Clipboard("no general pasteboard".into()));
            }
            let _: isize = msg_send![board, clearContents];
            msg_send![board, setData: &*data, forType: &*kind]
        };
        if ok.as_bool() {
            Ok(())
        } else {
            Err(OutputError::Clipboard(
                "setData:forType: returned NO".into(),
            ))
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod clipboard {
    use super::{ImageFormat, OutputError, RgbaImage};

    pub fn set_image(
        image: &RgbaImage,
        _format: ImageFormat,
        _jpg_quality: u8,
    ) -> Result<(), OutputError> {
        let data = arboard::ImageData {
            width: image.width as usize,
            height: image.height as usize,
            bytes: std::borrow::Cow::Borrowed(&image.data),
        };
        arboard::Clipboard::new()
            .and_then(|mut c| c.set_image(data))
            .map_err(|e| OutputError::Clipboard(e.to_string()))
    }
}

/// The app's own temp folder (for later steps: stitching, GIF frames), inside
/// the per-user app cache folder (not the shared system temp folder).
/// Emptied at start-up so nothing piles up after a crash.
pub fn temp_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join("tmp")
}

/// The latest copied recording, which the clipboard points at.
pub fn copied_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join("copied")
}

/// The file of the last drag out of History.
pub fn drag_dir(cache_dir: &Path) -> PathBuf {
    temp_dir(cache_dir).join("drag")
}

/// Delete the copies of captures kept outside the history folder (the last
/// copied recording and the last dragged file), so "Clear history" leaves no
/// capture behind. Frames of a running recording are not touched.
pub fn clean_copies(cache_dir: &Path) {
    clean_dir(&copied_dir(cache_dir));
    clean_dir(&drag_dir(cache_dir));
}

/// Delete everything in `dir` (the folder itself stays). Never follows
/// symbolic links: a link is removed, not what it points to; a `dir` that is
/// itself a link is left alone. Errors are ignored: a file that is still in
/// use is removed next time.
pub fn clean_dir(dir: &Path) {
    let Ok(meta) = std::fs::symlink_metadata(dir) else {
        return;
    };
    if !meta.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        // `DirEntry::file_type` does not follow links.
        let _ = match entry.file_type() {
            Ok(t) if t.is_dir() => std::fs::remove_dir_all(&path),
            Ok(_) => std::fs::remove_file(&path),
            Err(_) => continue,
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    #[test]
    fn clean_copies_removes_copied_and_dragged_files_only() {
        let cache = temp_folder("clean-copies");
        let frames = temp_dir(&cache).join("rec_1");
        for dir in [&copied_dir(&cache), &drag_dir(&cache), &frames] {
            std::fs::create_dir_all(dir).unwrap();
            std::fs::write(dir.join("a.gif"), b"x").unwrap();
        }
        clean_copies(&cache);
        assert!(!copied_dir(&cache).join("a.gif").exists());
        assert!(!drag_dir(&cache).join("a.gif").exists());
        assert!(frames.join("a.gif").exists(), "a running recording stays");
    }

    fn time() -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 3, 7)
            .unwrap()
            .and_hms_opt(9, 5, 2)
            .unwrap()
    }

    /// A unique, empty folder for one test.
    fn temp_folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join("freezr-tests")
            .join(format!("{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn image(w: u32, h: u32) -> RgbaImage {
        let data = (0..w * h)
            .flat_map(|i| {
                [
                    (i % 251) as u8,
                    (i * 7 % 256) as u8,
                    (i * 13 % 256) as u8,
                    255,
                ]
            })
            .collect();
        RgbaImage::new(w, h, data).unwrap()
    }

    #[test]
    fn standard_size_divides_by_the_display_scale() {
        let img = image(400, 300);
        let half = img.clone().into_standard_size(2.0);
        assert_eq!((half.width, half.height), (200, 150));
        assert_eq!(half.data.len(), 200 * 150 * 4);
        let windows = img.clone().into_standard_size(1.25);
        assert_eq!((windows.width, windows.height), (320, 240));
        // Standard displays and odd input stay as they are.
        let same = img.clone().into_standard_size(1.0);
        assert_eq!((same.width, same.height), (400, 300));
        assert_eq!(same.data, img.data);
        let tiny = RgbaImage::new(1, 1, vec![9; 4])
            .unwrap()
            .into_standard_size(2.0);
        assert_eq!((tiny.width, tiny.height), (1, 1));
        // A solid colour stays that colour.
        let solid = RgbaImage::new(4, 4, [10, 20, 30, 255].repeat(16)).unwrap();
        let small = solid.into_standard_size(2.0);
        assert!(
            small
                .data
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| *p == [10, 20, 30, 255])
        );
    }

    #[test]
    fn clipboard_uses_the_format_from_settings() {
        assert_eq!(pasteboard_type(ImageFormat::Png), "public.png");
        assert_eq!(pasteboard_type(ImageFormat::Jpg), "public.jpeg");
    }

    #[test]
    fn file_name_follows_the_pattern() {
        assert_eq!(file_stem(time()), "snap_2026-03-07_09-05-02");
    }

    #[test]
    fn clashing_names_get_a_number() {
        let dir = temp_folder("clash");
        assert_eq!(unique_path(&dir, "snap", "png"), dir.join("snap.png"));
        std::fs::write(dir.join("snap.png"), b"x").unwrap();
        assert_eq!(unique_path(&dir, "snap", "png"), dir.join("snap_2.png"));
        std::fs::write(dir.join("snap_2.png"), b"x").unwrap();
        assert_eq!(unique_path(&dir, "snap", "png"), dir.join("snap_3.png"));
        // Another extension does not clash.
        assert_eq!(unique_path(&dir, "snap", "jpg"), dir.join("snap.jpg"));
    }

    #[test]
    fn saves_a_png_with_the_exact_pixels() {
        let dir = temp_folder("png").join("new-sub-folder");
        let img = image(37, 21);
        let path = save_in_folder(&dir, time(), &img, ImageFormat::Png, 90).unwrap();
        assert_eq!(path, dir.join("snap_2026-03-07_09-05-02.png"));
        let decoded = image::open(&path).unwrap().to_rgba8();
        assert_eq!(decoded.dimensions(), (37, 21));
        assert_eq!(
            decoded.into_raw(),
            img.data,
            "PNG is lossless and pixel-identical"
        );

        // Same second again: `_2`.
        let second = save_in_folder(&dir, time(), &img, ImageFormat::Png, 90).unwrap();
        assert_eq!(second, dir.join("snap_2026-03-07_09-05-02_2.png"));
        // No `.part` files left behind.
        let names: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert!(names.iter().all(|n| !n.ends_with(".part")), "{names:?}");
    }

    #[test]
    fn png_is_marked_as_srgb() {
        for img in [image(8, 5), {
            let mut see_through = image(8, 5);
            see_through.data[3] = 0;
            see_through
        }] {
            let bytes = encode(&img, ImageFormat::Png, 90).unwrap();
            let decoder = png::Decoder::new(Cursor::new(&bytes));
            let reader = decoder.read_info().unwrap();
            assert_eq!(
                reader.info().srgb,
                Some(png::SrgbRenderingIntent::Perceptual),
                "sRGB chunk present"
            );
            // The sRGB chunk must come before the pixel data to count.
            let srgb = bytes.windows(4).position(|w| w == b"sRGB").unwrap();
            let idat = bytes.windows(4).position(|w| w == b"IDAT").unwrap();
            assert!(srgb < idat);
            // Pixels are untouched by the marker.
            let decoded = image::load_from_memory(&bytes).unwrap().to_rgba8();
            assert_eq!(decoded.into_raw(), img.data);
        }
    }

    #[test]
    fn keeps_transparency_when_there_is_some() {
        let dir = temp_folder("alpha");
        let mut img = image(4, 4);
        img.data[3] = 0;
        let path = save_in_folder(&dir, time(), &img, ImageFormat::Png, 90).unwrap();
        assert_eq!(image::open(&path).unwrap().to_rgba8().into_raw(), img.data);
    }

    #[test]
    fn saves_a_jpg() {
        let dir = temp_folder("jpg");
        let path = save_in_folder(&dir, time(), &image(40, 30), ImageFormat::Jpg, 80).unwrap();
        assert_eq!(path.extension().unwrap(), "jpg");
        let decoded = image::open(&path).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (40, 30));
    }

    #[test]
    fn save_as_uses_the_extension_or_adds_the_default() {
        let dir = temp_folder("save-as");
        let img = image(8, 8);
        let p = save_as(&dir.join("bug.JPEG"), &img, ImageFormat::Png, 90).unwrap();
        assert_eq!(p, dir.join("bug.JPEG"));
        assert_eq!(
            image::ImageFormat::from_path(&p).unwrap(),
            image::ImageFormat::Jpeg
        );
        assert_eq!(
            image::guess_format(&std::fs::read(&p).unwrap()).unwrap(),
            image::ImageFormat::Jpeg
        );
        let p = save_as(&dir.join("bug"), &img, ImageFormat::Png, 90).unwrap();
        assert_eq!(p, dir.join("bug.png"));
        assert!(p.exists());
    }

    #[test]
    fn rejects_a_wrong_byte_count() {
        assert!(matches!(
            RgbaImage::new(2, 2, vec![0; 15]),
            Err(OutputError::BadImage(_))
        ));
        assert!(RgbaImage::new(0, 2, vec![]).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn read_only_folder_gives_a_human_error_and_leaves_nothing() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_folder("read-only");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
        let err = save_in_folder(&dir, time(), &image(4, 4), ImageFormat::Png, 90).unwrap_err();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(matches!(err, OutputError::NotWritable(_)), "{err:?}");
        assert!(err.to_string().contains("Settings → Saving"), "{err}");
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    }

    #[test]
    fn a_file_in_place_of_the_folder_is_not_writable() {
        let dir = temp_folder("file-not-folder");
        let file = dir.join("taken");
        std::fs::write(&file, b"x").unwrap();
        let err = save_in_folder(&file, time(), &image(2, 2), ImageFormat::Png, 90).unwrap_err();
        assert!(
            matches!(err, OutputError::NotWritable(_) | OutputError::Other(_)),
            "{err:?}"
        );
    }

    #[test]
    fn io_errors_map_to_human_messages() {
        let folder = Path::new("/Volumes/Stick/caps");
        let full = io_error(&io::Error::from(io::ErrorKind::StorageFull), folder);
        assert!(matches!(full, OutputError::DiskFull(_)));
        assert!(full.to_string().contains("not enough disk space"));
        #[cfg(unix)]
        assert!(matches!(
            io_error(&io::Error::from_raw_os_error(28), folder),
            OutputError::DiskFull(_)
        ));
        assert!(matches!(
            io_error(&io::Error::from(io::ErrorKind::PermissionDenied), folder),
            OutputError::NotWritable(_)
        ));
        let other = io_error(&io::Error::other("boom"), folder);
        assert!(other.to_string().contains("boom"));
        assert!(
            OutputError::Clipboard("x".into())
                .to_string()
                .contains("clipboard")
        );
    }

    #[test]
    fn home_is_shown_as_tilde() {
        let home = Path::new("/Users/me");
        if cfg!(windows) {
            return;
        }
        assert_eq!(
            display_path(Path::new("/Users/me/Pictures/Freezr"), Some(home)),
            "~/Pictures/Freezr"
        );
        assert_eq!(display_path(Path::new("/tmp/x"), Some(home)), "/tmp/x");
    }

    #[test]
    fn clean_dir_empties_the_folder() {
        let dir = temp_folder("clean");
        std::fs::write(dir.join("a.part"), b"x").unwrap();
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub/b"), b"x").unwrap();
        clean_dir(&dir);
        assert!(dir.exists());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        clean_dir(&dir.join("missing")); // no panic
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_the_part_path_is_not_followed() {
        let dir = temp_folder("part-link");
        let victim = temp_folder("part-link-victim").join("important.txt");
        std::fs::write(&victim, b"keep me").unwrap();
        let dest = dir.join("shot.png");
        std::os::unix::fs::symlink(&victim, dir.join("shot.png.part")).unwrap();
        write_atomic(&dest, b"image").unwrap();
        assert_eq!(
            std::fs::read(&victim).unwrap(),
            b"keep me",
            "link target untouched"
        );
        assert_eq!(std::fs::read(&dest).unwrap(), b"image");
        assert!(!dir.join("shot.png.part").exists());
    }

    #[cfg(unix)]
    #[test]
    fn clean_dir_never_follows_links() {
        let dir = temp_folder("clean-links");
        let outside = temp_folder("clean-links-outside");
        std::fs::write(outside.join("keep"), b"x").unwrap();
        std::os::unix::fs::symlink(&outside, dir.join("link")).unwrap();
        clean_dir(&dir);
        assert!(!dir.join("link").exists(), "the link itself is removed");
        assert!(outside.join("keep").exists(), "its target is untouched");

        // A temp folder that is itself a link is not cleaned at all.
        let link_dir = temp_folder("clean-links-root").join("tmp");
        std::os::unix::fs::symlink(&outside, &link_dir).unwrap();
        clean_dir(&link_dir);
        assert!(outside.join("keep").exists());
    }
}

#[cfg(all(test, target_os = "macos"))]
mod clipboard_manual {
    /// Writes the real clipboard; run by hand: `cargo test clipboard_manual -- --ignored`.
    #[test]
    #[ignore]
    fn jpg_goes_on_the_clipboard() {
        let img = super::RgbaImage::new(4, 4, vec![200; 64]).unwrap();
        super::copy_image(&img, crate::settings::ImageFormat::Jpg, 90).unwrap();
    }
}

//! Capture history (SPEC F11): SQLite store, thumbnails, retention.
//!
//! [`record`] is called after a copy or save succeeded. It returns at once;
//! the files, thumbnail and row are written on a background thread, so the
//! overlay closes without waiting. A history failure is only logged: the
//! capture itself already succeeded.

pub mod record;
pub mod search;
pub mod store;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::AppState;
use crate::capture::store::ProtocolResponse;
use crate::output::{self, RgbaImage};
use crate::settings::{HistoryRetention, ImageFormat};
use chrono::TimeZone;
pub use record::Capture;
pub use store::{HistoryItem, Kind, Store};

/// Folder name inside the app-data folder.
pub const FOLDER: &str = "history";
/// Event for the History tab and the tray menu.
pub const CHANGED_EVENT: &str = "history-changed";
/// Retention runs at start-up and then this often.
const PRUNE_EVERY: Duration = Duration::from_secs(24 * 60 * 60);

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Changed {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added: Option<i64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub removed: Vec<i64>,
}

/// Managed state. `store` is `None` when the database could not be opened
/// (history then shows as empty; captures still work).
pub struct HistoryState {
    store: Mutex<Option<Store>>,
    dir: Option<PathBuf>,
}

impl HistoryState {
    pub fn open(app: &AppHandle) -> Self {
        let dir = app.path().app_data_dir().ok().map(|d| d.join(FOLDER));
        let store = dir.as_ref().and_then(|d| match Store::open(d) {
            Ok(s) => Some(s),
            Err(e) => {
                eprintln!("[freezr] history is not available: {e}");
                None
            }
        });
        Self {
            store: Mutex::new(store),
            dir,
        }
    }

    /// Run `f` with the store. Errors are human messages for the frontend.
    pub fn with<T>(&self, f: impl FnOnce(&Store) -> store::Result<T>) -> Result<T, String> {
        let guard = self.store.lock().map_err(|e| e.to_string())?;
        let store = guard
            .as_ref()
            .ok_or("History is not available. Restart Freezr and try again.")?;
        f(store).map_err(|e| e.to_string())
    }
}

/// Prefix of history URLs: `freezr://localhost/history/<files|thumbs>/<name>`.
pub const URL_PREFIX: &str = "/history/";

/// Serve a history file or thumbnail from `dir`. Only `files/` and `thumbs/`
/// are reachable (never the database), and only plain names inside them.
pub fn respond(dir: Option<&Path>, path: &str) -> ProtocolResponse {
    let not_found = || ProtocolResponse {
        status: 404,
        content_type: "text/plain",
        body: b"not found".to_vec(),
    };
    let Some(rel) = path.strip_prefix(URL_PREFIX) else {
        return not_found();
    };
    let mut parts = rel.split('/');
    let (Some(folder), Some(name), None) = (parts.next(), parts.next(), parts.next()) else {
        return not_found();
    };
    if !matches!(folder, store::FILES_DIR | store::THUMBS_DIR) || !store::is_safe_relative(name) {
        return not_found();
    }
    let content_type = match Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        _ => return not_found(),
    };
    let Some(dir) = dir else {
        return not_found();
    };
    match std::fs::read(dir.join(folder).join(name)) {
        Ok(body) => ProtocolResponse {
            status: 200,
            content_type,
            body,
        },
        Err(_) => not_found(),
    }
}

impl HistoryState {
    pub fn respond(&self, path: &str) -> ProtocolResponse {
        respond(self.dir.as_deref(), path)
    }
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn history_settings(app: &AppHandle) -> (bool, HistoryRetention) {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().expect("settings lock");
    (settings.history.enabled, settings.history.retention)
}

/// Tell the History tab and rebuild the tray's recent list.
pub fn emit_changed(app: &AppHandle, changed: Changed) {
    let _ = app.emit(CHANGED_EVENT, changed);
    crate::tray::refresh(app);
}

/// Add a copied or saved capture to history in the background. Does nothing
/// when Settings → History → "Don't keep history" is on.
pub fn record(app: &AppHandle, capture: Capture, saved_path: Option<PathBuf>) {
    let (enabled, retention) = history_settings(app);
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<HistoryState>();
        let Some(dir) = state.dir.clone() else {
            return;
        };
        let now = now_ms();
        // The files are encoded outside the lock so the History tab stays
        // responsive; only the insert holds it.
        let result = record::add_with(enabled, &dir, &capture, saved_path.as_deref(), now, |new| {
            state
                .with(|s| {
                    let item = s.insert(new)?;
                    let removed = s.prune(retention, now)?;
                    Ok((item, removed))
                })
                .map_err(store::StoreError)
        });
        match result {
            Ok(Some((item, removed))) => emit_changed(
                &app,
                Changed {
                    added: Some(item.id),
                    removed,
                },
            ),
            Ok(None) => {}
            Err(e) => eprintln!("[freezr] {e}"),
        }
    });
}

// ---------------------------------------------------------------------------
// Actions on items (History tab, tray menu)

fn item(app: &AppHandle, id: i64) -> Result<(HistoryItem, PathBuf), String> {
    let state = app.state::<HistoryState>();
    state.with(|s| {
        let item = s
            .get(id)?
            .ok_or_else(|| store::StoreError("This capture is no longer in history.".into()))?;
        let path = s.resolve(&item.history_path).ok_or_else(|| {
            store::StoreError("The file of this capture is missing. Delete it from History.".into())
        })?;
        Ok((item, path))
    })
}

fn missing_file(e: std::io::Error) -> String {
    eprintln!("[freezr] history file: {e}");
    "The file of this capture is missing. Delete it from history.".into()
}

/// Decode a stored PNG / JPG into raw RGBA.
fn load_image(path: &Path) -> Result<RgbaImage, String> {
    let bytes = std::fs::read(path).map_err(missing_file)?;
    let decoded = image::load_from_memory(&bytes).map_err(|e| {
        eprintln!("[freezr] decoding a history image: {e}");
        "This capture could not be read. Delete it from History.".to_string()
    })?;
    let rgba = decoded.to_rgba8();
    RgbaImage::new(rgba.width(), rgba.height(), rgba.into_raw()).map_err(|e| e.to_string())
}

/// Copy an item to the clipboard: images as image data (Settings → Saving
/// format), GIFs as a file (an image copy would lose the animation).
pub fn copy(app: &AppHandle, id: i64) -> Result<(), String> {
    let (item, path) = item(app, id)?;
    if item.kind == Kind::Gif {
        if !path.is_file() {
            return Err(missing_file(std::io::ErrorKind::NotFound.into()));
        }
        return arboard::Clipboard::new()
            .and_then(|mut c| c.set().file_list(&[&path]))
            .map_err(|e| {
                eprintln!("[freezr] clipboard file: {e}");
                "Freezr could not put the file on the clipboard. Try again.".to_string()
            });
    }
    let image = load_image(&path)?;
    let (format, quality) = {
        let state = app.state::<AppState>();
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        (settings.saving.format, settings.saving.jpg_quality)
    };
    output::copy_image(&image, format, quality).map_err(|e| e.to_string())
}

/// Default file name for "Save as…": `snap_<date>_<time>` of the capture.
pub fn suggested_name(item: &HistoryItem) -> String {
    let time = chrono::Local
        .timestamp_millis_opt(item.created_at)
        .single()
        .map(|t| t.naive_local())
        .unwrap_or_default();
    let ext = Path::new(&item.history_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png");
    format!("{}.{ext}", output::file_stem(time))
}

/// Save one item to `dest`. Images take the format from the extension
/// (PNG / JPG, re-encoded if needed); GIFs are always copied as `.gif`.
pub fn save_item_to(app: &AppHandle, id: i64, dest: &Path) -> Result<PathBuf, String> {
    let (item, path) = item(app, id)?;
    let written = if item.kind == Kind::Gif {
        let dest = if dest
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("gif"))
        {
            dest.to_path_buf()
        } else {
            dest.with_extension("gif")
        };
        let bytes = std::fs::read(&path).map_err(missing_file)?;
        output::write_atomic(&dest, &bytes).map_err(|e| e.to_string())?;
        dest
    } else if ImageFormat::from_path(dest) == Some(ImageFormat::Png)
        && ImageFormat::from_path(&path) == Some(ImageFormat::Png)
    {
        let bytes = std::fs::read(&path).map_err(missing_file)?;
        output::write_atomic(dest, &bytes).map_err(|e| e.to_string())?;
        dest.to_path_buf()
    } else {
        let quality = {
            let state = app.state::<AppState>();
            let settings = state.settings.lock().map_err(|e| e.to_string())?;
            settings.saving.jpg_quality
        };
        output::save_as(dest, &load_image(&path)?, ImageFormat::Png, quality)
            .map_err(|e| e.to_string())?
    };
    let text = written.to_string_lossy().into_owned();
    let _ = app
        .state::<HistoryState>()
        .with(|s| s.set_saved_path(id, &text));
    Ok(written)
}

/// Copy several items into `folder` with their default names (never
/// overwriting). Returns how many were written.
pub fn save_items_to_folder(app: &AppHandle, ids: &[i64], folder: &Path) -> Result<usize, String> {
    let mut written = 0;
    for &id in ids {
        let (item, _) = item(app, id)?;
        let name = suggested_name(&item);
        let p = Path::new(&name);
        let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("snap");
        let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("png");
        save_item_to(app, id, &output::unique_path(folder, stem, ext))?;
        written += 1;
    }
    Ok(written)
}

/// The stored image of an item for "Open in editor" (not for GIFs).
pub fn load_for_editor(app: &AppHandle, id: i64) -> Result<(Kind, RgbaImage), String> {
    let (item, path) = item(app, id)?;
    if item.kind == Kind::Gif {
        return Err("Recordings cannot be edited. Copy or save them instead.".into());
    }
    Ok((item.kind, load_image(&path)?))
}

/// The stored image of an item, for text recognition (not for recordings).
pub fn load_for_text(app: &AppHandle, id: i64) -> Result<RgbaImage, String> {
    let (item, path) = item(app, id)?;
    if item.kind == Kind::Gif {
        return Err("Text can't be copied from a recording. Use a screenshot instead.".into());
    }
    load_image(&path)
}

/// Files for a native drag of one item: a link (or copy) of the stored file
/// with its friendly name (`snap_…png`) in the app's temp folder, and the
/// thumbnail as the drag image. The temp folder is emptied on the next drag
/// and at start-up.
pub fn drag_files(app: &AppHandle, id: i64) -> Result<(PathBuf, PathBuf), String> {
    let (item, path) = item(app, id)?;
    let thumb = app
        .state::<HistoryState>()
        .with(|s| Ok(s.resolve(&item.thumb_path)))?
        .unwrap_or_else(|| path.clone());
    let cache = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let dir = output::temp_dir(&cache).join("drag");
    output::clean_dir(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(suggested_name(&item));
    if std::fs::hard_link(&path, &dest).is_err() {
        std::fs::copy(&path, &dest).map_err(missing_file)?;
    }
    Ok((dest, thumb))
}

/// The file "Show in Finder / Explorer" points at: the saved copy if it still
/// exists, else the history file.
pub fn reveal_target(app: &AppHandle, id: i64) -> Result<PathBuf, String> {
    let (item, path) = item(app, id)?;
    Ok(item
        .saved_path
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .unwrap_or(path))
}

/// Apply the retention policy now (it was changed in Settings).
pub fn prune_now(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let (_, retention) = history_settings(&app);
        match app
            .state::<HistoryState>()
            .with(|s| s.prune(retention, now_ms()))
        {
            Ok(removed) if !removed.is_empty() => emit_changed(
                &app,
                Changed {
                    added: None,
                    removed,
                },
            ),
            Ok(_) => {}
            Err(e) => eprintln!("[freezr] {e}"),
        }
    });
}

/// Dev builds only: `FREEZR_SEED_HISTORY=1000` adds that many fake captures
/// at start-up (spread over the last 25 days), to measure the History tab.
#[cfg(debug_assertions)]
fn seed_from_env(app: &AppHandle) {
    let Some(n) = std::env::var("FREEZR_SEED_HISTORY")
        .ok()
        .and_then(|v| v.parse::<i64>().ok())
    else {
        return;
    };
    let state = app.state::<HistoryState>();
    let Some(dir) = state.dir.clone() else {
        return;
    };
    let started = std::time::Instant::now();
    let now = now_ms();
    let step = (25 * 24 * 60 * 60 * 1000) / n.max(1);
    for i in 0..n {
        let (w, h) = (640 + (i % 5) as u32 * 160, 400 + (i % 3) as u32 * 120);
        let shade = (i * 37 % 200) as u8;
        let data: Vec<u8> = (0..w * h)
            .flat_map(|p| {
                [
                    shade,
                    ((p % w) * 255 / w) as u8,
                    ((p / w) * 255 / h) as u8,
                    255,
                ]
            })
            .collect();
        let image = RgbaImage::new(w, h, data).expect("valid size");
        let kind = if i % 9 == 0 {
            Kind::Scroll
        } else {
            Kind::Image
        };
        let created = now - i * step;
        let result = record::write_files(&dir, &Capture::Image { image, kind }, None, created)
            .and_then(|new| state.with(|s| s.insert(&new)).map_err(store::StoreError));
        if let Err(e) = result {
            eprintln!("[freezr] seeding history: {e}");
            return;
        }
    }
    eprintln!(
        "[freezr] seeded {n} history items in {} ms",
        started.elapsed().as_millis()
    );
    emit_changed(app, Changed::default());
}

/// Start-up: remove items left soft-deleted (their Undo toast is gone), apply
/// the retention policy, then again once a day.
pub fn start_maintenance(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        #[cfg(debug_assertions)]
        seed_from_env(&app);
        let state = app.state::<HistoryState>();
        if let Err(e) = state.with(|s| s.purge(None)) {
            eprintln!("[freezr] {e}");
        }
        loop {
            let (_, retention) = history_settings(&app);
            match state.with(|s| s.prune(retention, now_ms())) {
                Ok(removed) if !removed.is_empty() => emit_changed(
                    &app,
                    Changed {
                        added: None,
                        removed,
                    },
                ),
                Ok(_) => {}
                Err(e) => eprintln!("[freezr] {e}"),
            }
            std::thread::sleep(PRUNE_EVERY);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::store::tests::temp_folder;

    #[test]
    fn serves_files_and_thumbnails_only() {
        let dir = temp_folder("protocol");
        let store = Store::open(&dir).unwrap();
        std::fs::write(dir.join("files/a.png"), b"png").unwrap();
        std::fs::write(dir.join("files/b.gif"), b"gif").unwrap();
        std::fs::write(dir.join("thumbs/a.jpg"), b"jpg").unwrap();
        std::fs::write(dir.join("secret.png"), b"no").unwrap();
        drop(store);
        let get = |p: &str| respond(Some(&dir), p);
        let ok = get("/history/files/a.png");
        assert_eq!(
            (ok.status, ok.content_type, ok.body.as_slice()),
            (200, "image/png", &b"png"[..])
        );
        assert_eq!(get("/history/files/b.gif").content_type, "image/gif");
        assert_eq!(get("/history/thumbs/a.jpg").content_type, "image/jpeg");
        for bad in [
            "/history/history.sqlite3",
            "/history/files/../secret.png",
            "/history/files/../history.sqlite3",
            "/history/secret.png",
            "/history/files/missing.png",
            "/history/files/sub/a.png",
            "/history/other/a.png",
            "/history/files/",
            "/frame/1",
        ] {
            assert_eq!(get(bad).status, 404, "{bad}");
        }
        assert_eq!(respond(None, "/history/files/a.png").status, 404);
    }
}

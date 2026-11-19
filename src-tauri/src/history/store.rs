//! SQLite store for the capture history (SPEC F11).
//!
//! Layout of the history folder (`<app_data>/history/`):
//!
//! ```text
//! history.sqlite3     metadata, one row per capture
//! files/<name>        the flattened capture (PNG, JPG or GIF)
//! thumbs/<name>.jpg   about 320 px wide JPEG thumbnail
//! ```
//!
//! `history_path` and `thumb_path` are stored relative to the history folder,
//! so the folder can be moved and the protocol handler only ever serves files
//! inside it.
//!
//! Deleting is two-phase: [`Store::soft_delete`] hides rows at once (the
//! History tab offers Undo), [`Store::purge`] later removes the rows and their
//! files. Rows still soft-deleted at start-up are purged then.

use std::path::{Component, Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, Row, functions::FunctionFlags, params};
use serde::{Deserialize, Serialize};

use super::search;
use crate::settings::HistoryRetention;

pub const DB_FILE: &str = "history.sqlite3";
pub const FILES_DIR: &str = "files";
pub const THUMBS_DIR: &str = "thumbs";

const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// Schema migrations. Index `i` brings the database from version `i` to `i + 1`
/// (`PRAGMA user_version`). Never edit a migration that has shipped; add one.
const MIGRATIONS: &[&str] = &["
    CREATE TABLE items (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        created_at   INTEGER NOT NULL,           -- Unix time, milliseconds
        kind         TEXT    NOT NULL CHECK (kind IN ('image', 'scroll', 'gif')),
        width        INTEGER NOT NULL,
        height       INTEGER NOT NULL,
        file_size    INTEGER NOT NULL,
        history_path TEXT    NOT NULL,           -- relative to the history folder
        saved_path   TEXT,                       -- where the user saved it, if they did
        thumb_path   TEXT    NOT NULL,           -- relative to the history folder
        deleted_at   INTEGER                     -- set while an Undo is possible
    );
    CREATE INDEX items_created ON items (created_at DESC, id DESC);
"];

pub const SCHEMA_VERSION: i64 = MIGRATIONS.len() as i64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Image,
    Scroll,
    Gif,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Image => "image",
            Kind::Scroll => "scroll",
            Kind::Gif => "gif",
        }
    }

    fn parse(s: &str) -> Kind {
        match s {
            "scroll" => Kind::Scroll,
            "gif" => Kind::Gif,
            _ => Kind::Image,
        }
    }
}

/// One history entry as the frontend sees it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub id: i64,
    /// Unix time in milliseconds.
    pub created_at: i64,
    pub kind: Kind,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
    /// Relative to the history folder.
    pub history_path: String,
    pub saved_path: Option<String>,
    /// Relative to the history folder.
    pub thumb_path: String,
}

/// A capture to add. Its files must already be in the history folder.
#[derive(Debug, Clone)]
pub struct NewItem {
    pub created_at: i64,
    pub kind: Kind,
    pub width: u32,
    pub height: u32,
    pub file_size: u64,
    pub history_path: String,
    pub saved_path: Option<String>,
    pub thumb_path: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ListQuery {
    /// `None` lists every kind (the "All" chip).
    pub kind: Option<Kind>,
    /// Date / time words (see [`search`]); empty or `None` matches everything.
    pub query: Option<String>,
    pub offset: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ListPage {
    pub items: Vec<HistoryItem>,
    pub total: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Usage {
    pub bytes: u64,
    pub count: u32,
}

#[derive(Debug)]
pub struct StoreError(pub String);

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> Self {
        StoreError(format!(
            "Freezr could not read History. Restart Freezr and try again. ({e})"
        ))
    }
}

impl From<std::io::Error> for StoreError {
    fn from(e: std::io::Error) -> Self {
        StoreError(format!(
            "Freezr could not use the History folder. Check that the disk has free space and try again. ({e})"
        ))
    }
}

pub type Result<T> = std::result::Result<T, StoreError>;

pub struct Store {
    conn: Connection,
    dir: PathBuf,
}

const COLUMNS: &str =
    "id, created_at, kind, width, height, file_size, history_path, saved_path, thumb_path";

fn item_from_row(row: &Row<'_>) -> rusqlite::Result<HistoryItem> {
    Ok(HistoryItem {
        id: row.get(0)?,
        created_at: row.get(1)?,
        kind: Kind::parse(&row.get::<_, String>(2)?),
        width: row.get(3)?,
        height: row.get(4)?,
        file_size: row.get::<_, i64>(5)?.max(0) as u64,
        history_path: row.get(6)?,
        saved_path: row.get(7)?,
        thumb_path: row.get(8)?,
    })
}

/// A path relative to the history folder that stays inside it: no `..`, no
/// root, no drive prefix. Rows are written only by the app, but the protocol
/// handler serves these paths, so never trust them blindly.
pub fn is_safe_relative(path: &str) -> bool {
    let p = Path::new(path);
    !path.is_empty() && p.components().all(|c| matches!(c, Component::Normal(_)))
}

impl Store {
    /// Open (or create) the store in `dir`, creating the folders and bringing
    /// the schema up to date.
    pub fn open(dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(dir.join(FILES_DIR))?;
        std::fs::create_dir_all(dir.join(THUMBS_DIR))?;
        let conn = Connection::open(dir.join(DB_FILE))?;
        Self::with_connection(conn, dir)
    }

    fn with_connection(conn: Connection, dir: &Path) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.busy_timeout(std::time::Duration::from_secs(2))?;
        conn.create_scalar_function(
            "date_match",
            2,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            |ctx| {
                let created: i64 = ctx.get(0)?;
                let query: String = ctx.get(1)?;
                Ok(search::matches(&search::local_search_text(created), &query))
            },
        )?;
        let mut store = Store {
            conn,
            dir: dir.to_path_buf(),
        };
        store.migrate()?;
        Ok(store)
    }

    #[cfg(test)]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn schema_version(&self) -> Result<i64> {
        Ok(self
            .conn
            .pragma_query_value(None, "user_version", |r| r.get(0))?)
    }

    fn migrate(&mut self) -> Result<()> {
        let current = self.schema_version()?;
        if current > SCHEMA_VERSION {
            return Err(StoreError(format!(
                "History was saved by a newer version of Freezr (version {current}). Update Freezr to open it."
            )));
        }
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(current as usize) {
            let tx = self.conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
            tx.commit()?;
        }
        Ok(())
    }

    /// Absolute path of a stored relative path, or `None` if it would leave
    /// the history folder.
    pub fn resolve(&self, relative: &str) -> Option<PathBuf> {
        is_safe_relative(relative).then(|| self.dir.join(relative))
    }

    pub fn insert(&self, item: &NewItem) -> Result<HistoryItem> {
        self.conn.execute(
            "INSERT INTO items (created_at, kind, width, height, file_size,
                                history_path, saved_path, thumb_path)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                item.created_at,
                item.kind.as_str(),
                item.width,
                item.height,
                item.file_size as i64,
                item.history_path,
                item.saved_path,
                item.thumb_path,
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        self.get_any(id)?.ok_or_else(|| {
            StoreError("The capture could not be added to History. Try again.".into())
        })
    }

    /// A visible (not soft-deleted) item.
    pub fn get(&self, id: i64) -> Result<Option<HistoryItem>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {COLUMNS} FROM items WHERE id = ?1 AND deleted_at IS NULL"),
                [id],
                item_from_row,
            )
            .optional()?)
    }

    fn get_any(&self, id: i64) -> Result<Option<HistoryItem>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {COLUMNS} FROM items WHERE id = ?1"),
                [id],
                item_from_row,
            )
            .optional()?)
    }

    /// One page of visible items, newest first, and how many match in total.
    pub fn list(&self, q: &ListQuery) -> Result<ListPage> {
        let kind = q.kind.map(Kind::as_str);
        let query = q.query.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let filter = "deleted_at IS NULL
            AND (?1 IS NULL OR kind = ?1)
            AND (?2 IS NULL OR date_match(created_at, ?2))";
        let total: u32 = self.conn.query_row(
            &format!("SELECT COUNT(*) FROM items WHERE {filter}"),
            params![kind, query],
            |r| r.get(0),
        )?;
        let mut stmt = self.conn.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM items WHERE {filter}
             ORDER BY created_at DESC, id DESC LIMIT ?3 OFFSET ?4"
        ))?;
        let items = stmt
            .query_map(params![kind, query, q.limit, q.offset], item_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(ListPage { items, total })
    }

    /// The `n` newest visible items (tray menu).
    pub fn recent(&self, n: u32) -> Result<Vec<HistoryItem>> {
        Ok(self
            .list(&ListQuery {
                limit: n,
                ..Default::default()
            })?
            .items)
    }

    /// Remember where the user saved an item ("Show in Finder" prefers it).
    pub fn set_saved_path(&self, id: i64, path: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE items SET saved_path = ?2 WHERE id = ?1",
            params![id, path],
        )?;
        Ok(())
    }

    /// Hide items at once; [`Store::undo_delete`] brings them back until
    /// [`Store::purge`] runs. Returns the ids that were hidden.
    pub fn soft_delete(&self, ids: &[i64], now_ms: i64) -> Result<Vec<i64>> {
        let mut done = Vec::new();
        for &id in ids {
            let n = self.conn.execute(
                "UPDATE items SET deleted_at = ?2 WHERE id = ?1 AND deleted_at IS NULL",
                params![id, now_ms],
            )?;
            if n > 0 {
                done.push(id);
            }
        }
        Ok(done)
    }

    /// Returns the ids that were restored.
    pub fn undo_delete(&self, ids: &[i64]) -> Result<Vec<i64>> {
        let mut done = Vec::new();
        for &id in ids {
            let n = self.conn.execute(
                "UPDATE items SET deleted_at = NULL WHERE id = ?1 AND deleted_at IS NOT NULL",
                [id],
            )?;
            if n > 0 {
                done.push(id);
            }
        }
        Ok(done)
    }

    /// Permanently remove soft-deleted items (rows and files). `None` purges
    /// every soft-deleted item (start-up). Visible items are never touched.
    pub fn purge(&self, ids: Option<&[i64]>) -> Result<Vec<i64>> {
        let rows: Vec<HistoryItem> = match ids {
            None => self.select_where("deleted_at IS NOT NULL", [])?,
            Some(ids) => {
                let mut rows = Vec::new();
                for &id in ids {
                    rows.extend(self.select_where("deleted_at IS NOT NULL AND id = ?1", [id])?);
                }
                rows
            }
        };
        self.remove(&rows)
    }

    /// Apply the retention policy: remove visible items that are too old or
    /// beyond the newest 100. Returns the removed ids.
    pub fn prune(&self, policy: HistoryRetention, now_ms: i64) -> Result<Vec<i64>> {
        let rows = match policy {
            HistoryRetention::Forever => Vec::new(),
            HistoryRetention::Days7 => {
                self.select_where("created_at < ?1", [now_ms - 7 * DAY_MS])?
            }
            HistoryRetention::Days30 => {
                self.select_where("created_at < ?1", [now_ms - 30 * DAY_MS])?
            }
            HistoryRetention::Last100 => self.select_where(
                "deleted_at IS NULL AND id NOT IN (
                     SELECT id FROM items WHERE deleted_at IS NULL
                     ORDER BY created_at DESC, id DESC LIMIT ?1)",
                [100],
            )?,
        };
        self.remove(&rows)
    }

    /// Remove every item, visible or not, and every file in the history folders.
    pub fn clear(&self) -> Result<()> {
        self.conn.execute("DELETE FROM items", [])?;
        crate::output::clean_dir(&self.dir.join(FILES_DIR));
        crate::output::clean_dir(&self.dir.join(THUMBS_DIR));
        Ok(())
    }

    /// Disk space of the history folder (database, files and thumbnails) and
    /// the number of visible items.
    pub fn usage(&self) -> Result<Usage> {
        let count: u32 = self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE deleted_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let mut bytes = dir_size(&self.dir);
        bytes += dir_size(&self.dir.join(FILES_DIR));
        bytes += dir_size(&self.dir.join(THUMBS_DIR));
        Ok(Usage { bytes, count })
    }

    fn select_where<P: rusqlite::Params>(&self, filter: &str, p: P) -> Result<Vec<HistoryItem>> {
        let mut stmt = self
            .conn
            .prepare(&format!("SELECT {COLUMNS} FROM items WHERE {filter}"))?;
        let rows = stmt
            .query_map(p, item_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Delete rows, then their files. A file that cannot be removed now (for
    /// example still open) is left; it no longer appears anywhere.
    fn remove(&self, rows: &[HistoryItem]) -> Result<Vec<i64>> {
        let mut removed = Vec::with_capacity(rows.len());
        for item in rows {
            self.conn
                .execute("DELETE FROM items WHERE id = ?1", [item.id])?;
            removed.push(item.id);
            for rel in [&item.history_path, &item.thumb_path] {
                if let Some(path) = self.resolve(rel) {
                    let _ = std::fs::remove_file(path);
                }
            }
        }
        Ok(removed)
    }
}

/// Total size of the regular files directly in `dir` (links are not followed).
fn dir_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .filter_map(|e| {
            let t = e.file_type().ok()?;
            if t.is_file() {
                e.metadata().ok().map(|m| m.len())
            } else {
                None
            }
        })
        .sum()
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use chrono::TimeZone;

    /// A unique, empty folder for one test.
    pub fn temp_folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join("freezr-tests")
            .join(format!("history-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const NOW: i64 = 1_800_000_000_000;

    /// Insert an item created `age_ms` before [`NOW`], with real (tiny) files.
    fn add(store: &Store, age_ms: i64, kind: Kind) -> HistoryItem {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let file = format!("{FILES_DIR}/item-{n}-{age_ms}.png");
        let thumb = format!("{THUMBS_DIR}/item-{n}-{age_ms}.jpg");
        std::fs::write(store.dir().join(&file), b"file-bytes").unwrap();
        std::fs::write(store.dir().join(&thumb), b"thumb").unwrap();
        store
            .insert(&NewItem {
                created_at: NOW - age_ms,
                kind,
                width: 800,
                height: 600,
                file_size: 10,
                history_path: file,
                saved_path: None,
                thumb_path: thumb,
            })
            .unwrap()
    }

    fn all(store: &Store) -> Vec<i64> {
        store
            .list(&ListQuery {
                limit: 10_000,
                ..Default::default()
            })
            .unwrap()
            .items
            .iter()
            .map(|i| i.id)
            .collect()
    }

    #[test]
    fn migrates_an_empty_database() {
        let dir = temp_folder("migrate");
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
        assert!(dir.join(DB_FILE).is_file());
        assert!(dir.join(FILES_DIR).is_dir());
        assert!(dir.join(THUMBS_DIR).is_dir());
        assert_eq!(store.usage().unwrap().count, 0);
        drop(store);
        // Opening again keeps the data and runs no migration twice.
        let store = Store::open(&dir).unwrap();
        add(&store, 0, Kind::Image);
        drop(store);
        let store = Store::open(&dir).unwrap();
        assert_eq!(store.usage().unwrap().count, 1);
        assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
    }

    #[test]
    fn refuses_a_database_from_a_newer_version() {
        let dir = temp_folder("newer");
        let conn = Connection::open(dir.join(DB_FILE)).unwrap();
        conn.pragma_update(None, "user_version", SCHEMA_VERSION + 1)
            .unwrap();
        drop(conn);
        assert!(Store::open(&dir).is_err());
    }

    #[test]
    fn inserts_and_lists_newest_first_with_pages() {
        let store = Store::open(&temp_folder("paginate")).unwrap();
        let ids: Vec<i64> = (0..25)
            .map(|i| add(&store, i * 1000, Kind::Image).id)
            .collect();
        let first = store
            .list(&ListQuery {
                offset: 0,
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(first.total, 25);
        assert_eq!(first.items.len(), 10);
        // ids[0] is the newest (age 0).
        assert_eq!(first.items[0].id, ids[0]);
        assert_eq!(first.items[9].id, ids[9]);
        let last = store
            .list(&ListQuery {
                offset: 20,
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(last.total, 25);
        assert_eq!(last.items.len(), 5);
        assert_eq!(last.items[4].id, ids[24]);
        let item = store.get(ids[3]).unwrap().unwrap();
        assert_eq!(
            (item.width, item.height, item.kind),
            (800, 600, Kind::Image)
        );
        assert_eq!(store.recent(5).unwrap().len(), 5);
        assert_eq!(store.recent(5).unwrap()[0].id, ids[0]);
    }

    #[test]
    fn same_time_items_are_ordered_by_id() {
        let store = Store::open(&temp_folder("same-time")).unwrap();
        let a = add(&store, 0, Kind::Image).id;
        let b = add(&store, 0, Kind::Image).id;
        assert_eq!(all(&store), vec![b, a]);
    }

    #[test]
    fn filters_by_kind() {
        let store = Store::open(&temp_folder("kind")).unwrap();
        let img = add(&store, 3, Kind::Image).id;
        let gif = add(&store, 2, Kind::Gif).id;
        let scroll = add(&store, 1, Kind::Scroll).id;
        let by = |kind| {
            store
                .list(&ListQuery {
                    kind: Some(kind),
                    limit: 10,
                    ..Default::default()
                })
                .unwrap()
        };
        assert_eq!(
            by(Kind::Image)
                .items
                .iter()
                .map(|i| i.id)
                .collect::<Vec<_>>(),
            vec![img]
        );
        assert_eq!(by(Kind::Gif).items[0].id, gif);
        assert_eq!(by(Kind::Scroll).items[0].id, scroll);
        assert_eq!(by(Kind::Scroll).total, 1);
        assert_eq!(all(&store), vec![scroll, gif, img]);
    }

    #[test]
    fn searches_by_local_date_and_time() {
        let store = Store::open(&temp_folder("search")).unwrap();
        let recent = add(&store, 0, Kind::Image);
        let old = add(&store, 40 * DAY_MS, Kind::Gif);
        let local = |ms: i64| chrono::Local.timestamp_millis_opt(ms).unwrap();
        let q = |text: String, kind: Option<Kind>| {
            store
                .list(&ListQuery {
                    kind,
                    query: Some(text),
                    limit: 10,
                    ..Default::default()
                })
                .unwrap()
        };
        let recent_day = local(recent.created_at).format("%Y-%m-%d").to_string();
        let page = q(recent_day.clone(), None);
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].id, recent.id);
        let old_text = local(old.created_at).format("%d %b %H:%M").to_string();
        assert_eq!(q(old_text.clone(), None).items[0].id, old.id);
        // Kind and search combine.
        assert_eq!(q(old_text, Some(Kind::Image)).total, 0);
        assert_eq!(q("no such date".into(), None).total, 0);
        assert_eq!(q("   ".into(), None).total, 2);
    }

    #[test]
    fn soft_delete_hides_and_undo_restores() {
        let dir = temp_folder("soft-delete");
        let store = Store::open(&dir).unwrap();
        let a = add(&store, 2, Kind::Image);
        let b = add(&store, 1, Kind::Image);
        assert_eq!(store.soft_delete(&[a.id, 999], NOW).unwrap(), vec![a.id]);
        assert_eq!(all(&store), vec![b.id]);
        assert!(store.get(a.id).unwrap().is_none());
        assert_eq!(store.usage().unwrap().count, 1);
        // Files stay until purge.
        assert!(dir.join(&a.history_path).is_file());
        // Deleting twice does nothing more.
        assert!(store.soft_delete(&[a.id], NOW).unwrap().is_empty());
        assert_eq!(store.undo_delete(&[a.id, b.id]).unwrap(), vec![a.id]);
        assert_eq!(all(&store), vec![b.id, a.id]);
    }

    #[test]
    fn purge_removes_only_soft_deleted_rows_and_their_files() {
        let dir = temp_folder("purge");
        let store = Store::open(&dir).unwrap();
        let a = add(&store, 3, Kind::Image);
        let b = add(&store, 2, Kind::Image);
        let c = add(&store, 1, Kind::Image);
        store.soft_delete(&[a.id, b.id], NOW).unwrap();
        // Purging a visible item does nothing.
        assert!(store.purge(Some(&[c.id])).unwrap().is_empty());
        assert_eq!(store.purge(Some(&[a.id])).unwrap(), vec![a.id]);
        assert!(!dir.join(&a.history_path).exists());
        assert!(!dir.join(&a.thumb_path).exists());
        assert!(dir.join(&b.history_path).exists());
        // Undo after purge cannot bring it back.
        assert!(store.undo_delete(&[a.id]).unwrap().is_empty());
        // Start-up purge: everything still soft-deleted.
        assert_eq!(store.purge(None).unwrap(), vec![b.id]);
        assert!(!dir.join(&b.history_path).exists());
        assert_eq!(all(&store), vec![c.id]);
        assert!(dir.join(&c.history_path).exists());
    }

    #[test]
    fn retention_7_and_30_days() {
        for (policy, days) in [(HistoryRetention::Days7, 7), (HistoryRetention::Days30, 30)] {
            let dir = temp_folder(&format!("retention-{days}"));
            let store = Store::open(&dir).unwrap();
            let fresh = add(&store, 0, Kind::Image);
            let edge = add(&store, days * DAY_MS, Kind::Image);
            let old = add(&store, days * DAY_MS + 1, Kind::Gif);
            let older = add(&store, 400 * DAY_MS, Kind::Scroll);
            let removed = store.prune(policy, NOW).unwrap();
            assert_eq!(removed.len(), 2, "{policy:?}");
            assert!(removed.contains(&old.id) && removed.contains(&older.id));
            assert_eq!(all(&store), vec![fresh.id, edge.id], "{policy:?}");
            assert!(!dir.join(&old.history_path).exists());
            assert!(!dir.join(&older.thumb_path).exists());
        }
    }

    #[test]
    fn retention_last_100() {
        let store = Store::open(&temp_folder("retention-100")).unwrap();
        let ids: Vec<i64> = (0..105).map(|i| add(&store, i, Kind::Image).id).collect();
        // A soft-deleted item does not count towards the 100.
        store.soft_delete(&[ids[0]], NOW).unwrap();
        let removed = store.prune(HistoryRetention::Last100, NOW).unwrap();
        assert_eq!(removed, ids[101..].to_vec());
        let kept = all(&store);
        assert_eq!(kept.len(), 100);
        assert_eq!(kept, ids[1..101].to_vec());
        // Undo still works for the soft-deleted one.
        assert_eq!(store.undo_delete(&[ids[0]]).unwrap(), vec![ids[0]]);
    }

    #[test]
    fn retention_forever_keeps_everything() {
        let store = Store::open(&temp_folder("retention-forever")).unwrap();
        for i in 0..3 {
            add(&store, i * 1000 * DAY_MS, Kind::Image);
        }
        assert!(
            store
                .prune(HistoryRetention::Forever, NOW)
                .unwrap()
                .is_empty()
        );
        assert_eq!(all(&store).len(), 3);
    }

    #[test]
    fn usage_and_clear() {
        let dir = temp_folder("usage");
        let store = Store::open(&dir).unwrap();
        let empty = store.usage().unwrap();
        add(&store, 0, Kind::Image);
        add(&store, 1, Kind::Gif);
        let used = store.usage().unwrap();
        assert_eq!(used.count, 2);
        // Two files of 10 bytes and two thumbnails of 5 bytes on top of the database.
        assert!(used.bytes >= empty.bytes + 30, "{used:?} vs {empty:?}");
        store.clear().unwrap();
        assert_eq!(store.usage().unwrap().count, 0);
        assert_eq!(std::fs::read_dir(dir.join(FILES_DIR)).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(dir.join(THUMBS_DIR)).unwrap().count(), 0);
        assert!(all(&store).is_empty());
    }

    #[test]
    fn stored_paths_never_leave_the_history_folder() {
        let store = Store::open(&temp_folder("paths")).unwrap();
        assert!(store.resolve("files/a.png").is_some());
        for bad in [
            "",
            "..",
            "../x",
            "files/../../x",
            "/etc/passwd",
            "./files/a",
        ] {
            assert!(store.resolve(bad).is_none(), "{bad:?}");
        }
    }
}

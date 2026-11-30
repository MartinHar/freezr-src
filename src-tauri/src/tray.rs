//! Tray (Windows) / menu bar (macOS) icon and its menu.
//!
//! The menu lists the 5 most recent captures (SPEC F11) with a small
//! thumbnail; clicking one copies it. It is rebuilt whenever history changes.
//! Hovering one shows a larger preview next to the menu (`tray_preview`).
//! Deleting one: macOS shows "Delete …" in place of each row while ⌥ Option
//! is held (native alternate items, marked in `tray_preview`); Windows has a
//! "Delete a recent capture" submenu.

use chrono::{DateTime, Datelike, TimeZone};
use tauri::image::Image;
#[cfg(not(target_os = "macos"))]
use tauri::menu::Submenu;
use tauri::menu::{IconMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager};

use crate::history::{HistoryItem, HistoryState, Kind};
use crate::tray_preview::{self, PreviewItem};
use crate::{MainTab, show_main_window};

const TRAY_ID: &str = "main";
const NEW_CAPTURE: &str = "new_capture";
const SHOW_HISTORY: &str = "show_history";
const SETTINGS: &str = "settings";
const QUIT: &str = "quit";
/// Menu id prefix of a recent capture: `recent:<history id>`.
const RECENT_PREFIX: &str = "recent:";
/// Menu id prefix of "delete this recent capture": `delete:<history id>`.
const DELETE_PREFIX: &str = "delete:";
pub(crate) const RECENT_COUNT: u32 = 5;
/// Menu icons are drawn 18 pt high; 36 px keeps them sharp on Retina.
const ICON_HEIGHT: u32 = 36;

/// Label of a recent capture: `14:32 · 1280 × 720`, with the day when it is
/// not today (`Yesterday 09:05`, `12 Nov 18:40`) and a GIF / Scroll tag.
pub fn recent_label<Tz: TimeZone>(item: &HistoryItem, now: &DateTime<Tz>) -> String
where
    Tz::Offset: std::fmt::Display,
{
    let tz = now.timezone();
    let Some(t) = tz.timestamp_millis_opt(item.created_at).single() else {
        return format!("{} × {}", item.width, item.height);
    };
    let day = t.date_naive();
    let today = now.date_naive();
    let when = if day == today {
        t.format("%H:%M").to_string()
    } else if today.pred_opt() == Some(day) {
        format!("Yesterday {}", t.format("%H:%M"))
    } else if day.year() == today.year() {
        format!("{} {}", t.format("%-d %b"), t.format("%H:%M"))
    } else {
        format!("{} {}", t.format("%-d %b %Y"), t.format("%H:%M"))
    };
    let tag = match item.kind {
        Kind::Image => "",
        Kind::Gif => " · GIF",
        Kind::Scroll => " · Scroll",
    };
    format!("{when} · {} × {}{tag}", item.width, item.height)
}

/// The history id of a "delete recent capture" menu id.
pub fn delete_id(menu_id: &str) -> Option<i64> {
    menu_id.strip_prefix(DELETE_PREFIX)?.parse().ok()
}

/// The history id of a "recent capture" menu id.
pub fn recent_id(menu_id: &str) -> Option<i64> {
    menu_id.strip_prefix(RECENT_PREFIX)?.parse().ok()
}

/// Small RGBA menu icon from a stored JPEG thumbnail.
fn menu_icon(app: &AppHandle, item: &HistoryItem) -> Option<Image<'static>> {
    let path = app
        .state::<HistoryState>()
        .with(|s| Ok(s.resolve(&item.thumb_path)))
        .ok()??;
    let thumb = image::open(path).ok()?;
    let h = ICON_HEIGHT;
    // Wide images only; very tall thumbnails become a square crop.
    let w = ((thumb.width() * h) / thumb.height().max(1)).clamp(h, h * 2);
    let small = thumb
        .resize_to_fill(w, h, image::imageops::FilterType::Triangle)
        .to_rgba8();
    Some(Image::new_owned(small.into_raw(), w, h))
}

/// Full-size file of a recent capture, for the hover preview.
fn preview_item(app: &AppHandle, item: &HistoryItem) -> Option<PreviewItem> {
    let path = app
        .state::<HistoryState>()
        .with(|s| Ok(s.resolve(&item.history_path)))
        .ok()??;
    Some(PreviewItem {
        path,
        width: item.width,
        height: item.height,
    })
}

/// The menu, and its rows by position for the hover preview.
fn build_menu(app: &AppHandle) -> tauri::Result<(Menu<tauri::Wry>, Vec<Option<PreviewItem>>)> {
    // The positions of the macOS ⌥ alternates are stored in `tray_preview`.
    let menu = Menu::new(app)?;
    // "Capture an area" and the separator come first.
    let mut previews = vec![None, None];
    #[cfg(target_os = "macos")]
    tray_preview::set_alternates(Vec::new());
    menu.append(&MenuItem::with_id(
        app,
        NEW_CAPTURE,
        "Capture an area",
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    let recent = app
        .state::<HistoryState>()
        .with(|s| s.recent(RECENT_COUNT))
        .unwrap_or_default();
    if recent.is_empty() {
        menu.append(&MenuItem::with_id(
            app,
            "no_recent",
            "No recent captures",
            false,
            None::<&str>,
        )?)?;
    } else {
        let now = chrono::Local::now();
        #[cfg(target_os = "macos")]
        let mut alternates = Vec::new();
        for item in &recent {
            let label = recent_label(item, &now);
            let icon = menu_icon(app, item);
            let preview = preview_item(app, item);
            menu.append(&IconMenuItem::with_id(
                app,
                format!("{RECENT_PREFIX}{}", item.id),
                &label,
                true,
                icon.clone(),
                None::<&str>,
            )?)?;
            previews.push(preview.clone());
            // macOS: right after its row; shown instead of it while ⌥ is held.
            #[cfg(target_os = "macos")]
            {
                alternates.push(previews.len());
                menu.append(&IconMenuItem::with_id(
                    app,
                    format!("{DELETE_PREFIX}{}", item.id),
                    delete_label(&label),
                    true,
                    icon,
                    None::<&str>,
                )?)?;
                previews.push(preview);
            }
        }
        #[cfg(target_os = "macos")]
        tray_preview::set_alternates(alternates);
        #[cfg(not(target_os = "macos"))]
        {
            let delete = Submenu::new(app, "Delete a recent capture", true)?;
            for item in &recent {
                delete.append(&MenuItem::with_id(
                    app,
                    format!("{DELETE_PREFIX}{}", item.id),
                    recent_label(item, &now),
                    true,
                    None::<&str>,
                )?)?;
            }
            menu.append(&delete)?;
            previews.push(None);
        }
    }
    menu.append(&MenuItem::with_id(
        app,
        SHOW_HISTORY,
        "Show all history…",
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        SETTINGS,
        "Settings…",
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        QUIT,
        "Quit Freezr",
        true,
        None::<&str>,
    )?)?;
    Ok((menu, previews))
}

/// Rebuild the menu (history changed).
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    match build_menu(app) {
        Ok((menu, previews)) => {
            let _ = tray.set_menu(Some(menu));
            tray_preview::set_items(previews);
        }
        Err(e) => eprintln!("[freezr] tray menu: {e}"),
    }
}

/// Title of the "delete" row of a recent capture (the ⌥ Option rows exist on macOS only).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn delete_label(recent_label: &str) -> String {
    format!("Delete {recent_label}")
}

/// Click on a recent capture: copy it and confirm with a toast.
fn copy_recent(app: &AppHandle, id: i64) {
    let app = app.clone();
    std::thread::spawn(move || {
        let message = match crate::history::copy(&app, id) {
            Ok(()) => "Copied to clipboard".to_string(),
            Err(e) => e,
        };
        toast(&app, message);
    });
}

/// ⌥-click (macOS) or the Delete submenu (Windows): remove a recent capture
/// from history at once, file included, and confirm with a toast.
fn delete_recent(app: &AppHandle, id: i64) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<HistoryState>();
        let message = match state.with(|s| s.soft_delete(&[id], crate::history::now_ms())) {
            Ok(removed) => {
                let _ = state.with(|s| s.purge(Some(&removed)));
                crate::history::emit_changed(
                    &app,
                    crate::history::Changed {
                        added: None,
                        removed,
                    },
                );
                "Deleted from history".to_string()
            }
            Err(e) => e,
        };
        toast(&app, message);
    });
}

/// Confirmation toast on the display under the mouse pointer.
fn toast(app: &AppHandle, message: String) {
    let all = crate::overlay::known_displays(app);
    let display = crate::overlay::platform::display_under_cursor(&all)
        .and_then(|id| all.iter().find(|d| d.id == id).cloned());
    crate::toast::show(
        app,
        display.as_ref(),
        &all,
        crate::toast::ToastPayload {
            message,
            reveal_path: None,
        },
    );
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let (menu, previews) = build_menu(app)?;
    tray_preview::set_items(previews);
    tray_preview::install(app);
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Freezr")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            NEW_CAPTURE => crate::overlay::trigger_capture(app),
            SHOW_HISTORY => show_main_window(app, MainTab::History),
            SETTINGS => show_main_window(app, MainTab::Settings),
            QUIT => app.exit(0),
            other => {
                if let Some(id) = recent_id(other) {
                    copy_recent(app, id);
                } else if let Some(id) = delete_id(other) {
                    delete_recent(app, id);
                }
            }
        });

    // macOS: one-colour template image, tinted by the system for light/dark menu bars.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .icon(tauri::include_image!("icons/tray-template.png"))
            .icon_as_template(true);
    }
    // Windows: the full-colour app icon (template images are a macOS concept).
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn item(created_at: i64, kind: Kind) -> HistoryItem {
        HistoryItem {
            id: 7,
            created_at,
            kind,
            width: 1280,
            height: 720,
            file_size: 1,
            history_path: "files/a.png".into(),
            saved_path: None,
            thumb_path: "thumbs/a.jpg".into(),
        }
    }

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<FixedOffset> {
        FixedOffset::east_opt(4 * 3600)
            .unwrap()
            .with_ymd_and_hms(y, mo, d, h, mi, 0)
            .unwrap()
    }

    #[test]
    fn labels_show_day_time_size_and_kind() {
        let now = at(2026, 11, 17, 0, 10);
        let ms = |t: DateTime<FixedOffset>| t.timestamp_millis();
        assert_eq!(
            recent_label(&item(ms(at(2026, 11, 17, 0, 5)), Kind::Image), &now),
            "00:05 · 1280 × 720"
        );
        // Five minutes before midnight is yesterday.
        assert_eq!(
            recent_label(&item(ms(at(2026, 11, 16, 23, 55)), Kind::Gif), &now),
            "Yesterday 23:55 · 1280 × 720 · GIF"
        );
        assert_eq!(
            recent_label(&item(ms(at(2026, 11, 2, 9, 0)), Kind::Scroll), &now),
            "2 Nov 09:00 · 1280 × 720 · Scroll"
        );
        assert_eq!(
            recent_label(&item(ms(at(2025, 12, 31, 18, 40)), Kind::Image), &now),
            "31 Dec 2025 18:40 · 1280 × 720"
        );
    }

    #[test]
    fn recent_menu_ids_round_trip() {
        assert_eq!(recent_id("recent:42"), Some(42));
        assert_eq!(recent_id("recent:x"), None);
        assert_eq!(recent_id("settings"), None);
        assert_eq!(recent_id("delete:42"), None);
        assert_eq!(delete_id("delete:42"), Some(42));
        assert_eq!(delete_id("recent:42"), None);
        assert_eq!(
            delete_label("20:25 · 4586 × 2103"),
            "Delete 20:25 · 4586 × 2103"
        );
    }
}

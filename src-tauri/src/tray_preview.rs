//! Tray menu: a larger preview of a recent capture while its row is highlighted.
//!
//! The tray menu is a native menu (muda), which reports clicks only. On macOS
//! the app listens for "menu began tracking", recognises the tray menu, and
//! becomes its delegate to learn which row is highlighted. The preview is a
//! small borderless panel next to the menu. It also keeps the small
//! thumbnails in the menu visible on macOS 27, which hides menu images unless
//! each item asks for them.
//!
//! Windows: not implemented (no hover preview). The Win32 menu reports the
//! highlighted row only to tray-icon's private window (see PROGRESS.md).

// The layout helpers are used by the macOS code only.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::path::PathBuf;
use std::sync::Mutex;

/// A recent capture that can be previewed.
#[derive(Clone, Debug, PartialEq)]
pub struct PreviewItem {
    /// Full-size history file.
    pub path: PathBuf,
    /// Size in pixels.
    pub width: u32,
    pub height: u32,
}

/// Largest image in the preview, in points.
pub const MAX_WIDTH: f64 = 360.0;
pub const MAX_HEIGHT: f64 = 260.0;
/// Smallest side, so tiny captures are still visible.
pub const MIN_SIDE: f64 = 24.0;
/// Border around the image, in points.
pub const PADDING: f64 = 6.0;
/// Space between the menu and the preview.
pub const GAP: f64 = 6.0;

/// Rectangle in screen points, origin bottom-left (AppKit coordinates).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Menu rows by position: `Some` for a recent capture.
static ITEMS: Mutex<Vec<Option<PreviewItem>>> = Mutex::new(Vec::new());

/// The menu was rebuilt: its rows, by position.
pub fn set_items(items: Vec<Option<PreviewItem>>) {
    if let Ok(mut current) = ITEMS.lock() {
        *current = items;
    }
}

/// Positions of the "Delete …" rows: macOS alternates of the row above them,
/// shown in its place while ⌥ Option is held.
static ALTERNATES: Mutex<Vec<usize>> = Mutex::new(Vec::new());

/// The menu was rebuilt: positions of its ⌥ alternate rows.
pub fn set_alternates(positions: Vec<usize>) {
    if let Ok(mut current) = ALTERNATES.lock() {
        *current = positions;
    }
}

fn alternates() -> Vec<usize> {
    ALTERNATES.lock().map(|a| a.clone()).unwrap_or_default()
}

fn item_at(index: usize) -> Option<PreviewItem> {
    ITEMS.lock().ok()?.get(index).cloned().flatten()
}

/// Image size in points: the capture at its natural size (pixels / screen
/// scale), shrunk to fit [`MAX_WIDTH`] × [`MAX_HEIGHT`], never enlarged.
pub fn image_size(width: u32, height: u32, scale: f64) -> (f64, f64) {
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let w = f64::from(width.max(1)) / scale;
    let h = f64::from(height.max(1)) / scale;
    let fit = (MAX_WIDTH / w).min(MAX_HEIGHT / h).min(1.0);
    ((w * fit).max(MIN_SIDE), (h * fit).max(MIN_SIDE))
}

/// Where the preview goes: left of the menu (right when there is no room),
/// centred on `anchor_y` (the highlighted row), inside `screen`.
pub fn place(menu: Rect, anchor_y: f64, w: f64, h: f64, screen: Rect) -> Rect {
    let mut x = menu.x - GAP - w;
    if x < screen.x {
        x = menu.x + menu.w + GAP;
    }
    let x = x.min(screen.x + screen.w - w).max(screen.x);
    let y = (anchor_y - h / 2.0)
        .min(screen.y + screen.h - h)
        .max(screen.y);
    Rect { x, y, w, h }
}

pub use platform::install;

#[cfg(target_os = "macos")]
mod platform {
    use super::{PADDING, Rect, alternates, image_size, item_at, place};
    use std::cell::RefCell;
    use std::ffi::c_void;
    use std::path::PathBuf;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool, NSObject, NSObjectProtocol};
    use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
    use tauri::AppHandle;

    /// First and last titles of the tray menu (see `tray.rs`).
    const FIRST_TITLE: &str = "Capture an area";
    const LAST_TITLE: &str = "Quit Freezr";
    /// kCGPopUpMenuWindowLevel: menus; the preview sits one above.
    const MENU_LEVEL: i64 = 101;
    // NSWindowCollectionBehavior flags.
    const CAN_JOIN_ALL_SPACES: usize = 1 << 0;
    const TRANSIENT: usize = 1 << 3;
    const IGNORES_CYCLE: usize = 1 << 6;
    const FULL_SCREEN_AUXILIARY: usize = 1 << 8;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative_to: u32) -> *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(cf: *const c_void);
    }

    define_class!(
        /// Observes menu tracking and is the tray menu's delegate.
        #[unsafe(super(NSObject))]
        #[name = "FreezrTrayPreview"]
        #[thread_kind = MainThreadOnly]
        struct Watcher;

        unsafe impl NSObjectProtocol for Watcher {}

        impl Watcher {
            #[unsafe(method(menuDidBeginTracking:))]
            fn did_begin_tracking(&self, note: &AnyObject) {
                adopt_menu(self, note);
            }

            #[unsafe(method(menuDidEndTracking:))]
            fn did_end_tracking(&self, _note: &AnyObject) {
                hide();
            }

            #[unsafe(method(menu:willHighlightItem:))]
            fn will_highlight(&self, menu: &AnyObject, item: Option<&AnyObject>) {
                highlight(menu, item);
            }

            #[unsafe(method(menuNeedsUpdate:))]
            fn needs_update(&self, menu: &AnyObject) {
                let menu = menu as *const AnyObject as *mut AnyObject;
                mark_alternates(menu);
                show_item_images(menu);
            }

            #[unsafe(method(menuDidClose:))]
            fn did_close(&self, _menu: &AnyObject) {
                hide();
            }
        }
    );

    struct Panel {
        window: Retained<AnyObject>,
        image_view: Retained<AnyObject>,
    }

    thread_local! {
        static WATCHER: RefCell<Option<Retained<Watcher>>> = const { RefCell::new(None) };
        static PANEL: RefCell<Option<Panel>> = const { RefCell::new(None) };
        /// Loaded images of the recent captures, so hovering again is instant.
        static IMAGES: RefCell<Vec<(PathBuf, Retained<AnyObject>)>> = const { RefCell::new(Vec::new()) };
    }

    fn class(name: &std::ffi::CStr) -> &'static AnyClass {
        AnyClass::get(name).expect("AppKit class")
    }

    /// Start watching menus (once, at start-up).
    pub fn install(app: &AppHandle) {
        let _ = app.run_on_main_thread(|| {
            let Some(mtm) = MainThreadMarker::new() else {
                return;
            };
            let watcher: Retained<Watcher> = {
                let this = Watcher::alloc(mtm).set_ivars(());
                unsafe { msg_send![super(this), init] }
            };
            // SAFETY: main thread; the observer is kept alive in WATCHER.
            unsafe {
                let center: *mut AnyObject =
                    msg_send![class(c"NSNotificationCenter"), defaultCenter];
                for (selector, name) in [
                    (
                        sel!(menuDidBeginTracking:),
                        "NSMenuDidBeginTrackingNotification",
                    ),
                    (
                        sel!(menuDidEndTracking:),
                        "NSMenuDidEndTrackingNotification",
                    ),
                ] {
                    let name = NSString::from_str(name);
                    let _: () = msg_send![
                        center,
                        addObserver: &*watcher,
                        selector: selector,
                        name: &*name,
                        object: std::ptr::null::<AnyObject>()
                    ];
                }
            }
            WATCHER.with(|w| *w.borrow_mut() = Some(watcher));
        });
    }

    fn title(menu: *mut AnyObject, index: isize) -> Option<String> {
        // SAFETY: `menu` is a live NSMenu; index checked by the caller.
        unsafe {
            let item: *mut AnyObject = msg_send![menu, itemAtIndex: index];
            if item.is_null() {
                return None;
            }
            let title: *mut NSString = msg_send![item, title];
            title.as_ref().map(|t| t.to_string())
        }
    }

    /// The tray menu started tracking: become its delegate.
    fn adopt_menu(watcher: &Watcher, note: &AnyObject) {
        // SAFETY: main thread; `note` is an NSNotification.
        unsafe {
            let menu: *mut AnyObject = msg_send![note, object];
            if menu.is_null() {
                return;
            }
            let is_menu: Bool = msg_send![menu, isKindOfClass: class(c"NSMenu")];
            if !is_menu.as_bool() {
                return;
            }
            let count: isize = msg_send![menu, numberOfItems];
            if count < 2
                || title(menu, 0).as_deref() != Some(FIRST_TITLE)
                || title(menu, count - 1).as_deref() != Some(LAST_TITLE)
            {
                return;
            }
            mark_alternates(menu);
            show_item_images(menu);
            let _: () = msg_send![menu, setDelegate: watcher];
        }
    }

    /// Make each "Delete …" row the ⌥ Option alternate of the row above it:
    /// AppKit shows one of the two, by the modifier keys held. Both have no
    /// key equivalent, so they differ by modifier mask only.
    fn mark_alternates(menu: *mut AnyObject) {
        const OPTION: usize = 1 << 19; // NSEventModifierFlagOption
        // SAFETY: main thread; `menu` is a live NSMenu; indexes are checked.
        unsafe {
            let count: isize = msg_send![menu, numberOfItems];
            for index in alternates() {
                let Ok(i) = isize::try_from(index) else {
                    continue;
                };
                if i < 1 || i >= count {
                    continue;
                }
                let primary: *mut AnyObject = msg_send![menu, itemAtIndex: i - 1];
                let alternate: *mut AnyObject = msg_send![menu, itemAtIndex: i];
                if primary.is_null() || alternate.is_null() {
                    continue;
                }
                let done: Bool = msg_send![alternate, isAlternate];
                if done.as_bool() {
                    continue;
                }
                let _: () = msg_send![primary, setKeyEquivalentModifierMask: 0usize];
                let _: () = msg_send![alternate, setKeyEquivalentModifierMask: OPTION];
                let _: () = msg_send![alternate, setAlternate: true];
            }
        }
    }

    /// macOS 27 hides menu item images unless the item asks for them
    /// (`preferredImageVisibility = .visible`), so the recent-capture
    /// thumbnails disappeared. Older macOS has no such property.
    fn show_item_images(menu: *mut AnyObject) {
        // SAFETY: main thread; `menu` is a live NSMenu.
        unsafe {
            let probe: *mut AnyObject = msg_send![class(c"NSMenuItem"), alloc];
            let probe: Option<Retained<AnyObject>> = Retained::from_raw(msg_send![probe, init]);
            let supported = probe.is_some_and(|p| {
                let ok: Bool =
                    msg_send![&*p, respondsToSelector: sel!(setPreferredImageVisibility:)];
                ok.as_bool()
            });
            if !supported {
                return;
            }
            let count: isize = msg_send![menu, numberOfItems];
            for i in 0..count {
                let item: *mut AnyObject = msg_send![menu, itemAtIndex: i];
                if item.is_null() {
                    continue;
                }
                let image: *mut AnyObject = msg_send![item, image];
                if !image.is_null() {
                    // NSMenuItemImageVisibilityVisible.
                    let _: () = msg_send![item, setPreferredImageVisibility: 1isize];
                }
            }
        }
    }

    fn highlight(menu: &AnyObject, item: Option<&AnyObject>) {
        let Some(item) = item else {
            hide();
            return;
        };
        // SAFETY: main thread; `item` belongs to `menu`.
        let index: isize = unsafe { msg_send![menu, indexOfItem: item] };
        match usize::try_from(index).ok().and_then(item_at) {
            Some(preview) => show(menu, &preview),
            None => hide(),
        }
    }

    fn load_image(path: &PathBuf) -> Option<Retained<AnyObject>> {
        if let Some(image) = IMAGES.with(|c| {
            c.borrow()
                .iter()
                .find(|(p, _)| p == path)
                .map(|(_, i)| i.clone())
        }) {
            return Some(image);
        }
        let ns_path = NSString::from_str(path.to_str()?);
        // SAFETY: main thread; NSImage reads PNG, JPEG and GIF files.
        let image: Option<Retained<AnyObject>> = unsafe {
            let alloc: *mut AnyObject = msg_send![class(c"NSImage"), alloc];
            Retained::from_raw(msg_send![alloc, initWithContentsOfFile: &*ns_path])
        };
        let image = image?;
        IMAGES.with(|c| {
            let mut c = c.borrow_mut();
            // Only the menu's recent captures are kept.
            if c.len() >= crate::tray::RECENT_COUNT as usize {
                c.remove(0);
            }
            c.push((path.clone(), image.clone()));
        });
        Some(image)
    }

    fn ns_rect(r: Rect) -> NSRect {
        NSRect::new(NSPoint::new(r.x, r.y), NSSize::new(r.w, r.h))
    }

    fn rect(r: NSRect) -> Rect {
        Rect {
            x: r.origin.x,
            y: r.origin.y,
            w: r.size.width,
            h: r.size.height,
        }
    }

    /// Screens as (frame, visible frame, backing scale).
    fn screens() -> Vec<(Rect, Rect, f64)> {
        // SAFETY: main thread; NSScreen.screens is an NSArray of NSScreen.
        unsafe {
            let list: *mut AnyObject = msg_send![class(c"NSScreen"), screens];
            if list.is_null() {
                return Vec::new();
            }
            let count: usize = msg_send![list, count];
            (0..count)
                .map(|i| {
                    let s: *mut AnyObject = msg_send![list, objectAtIndex: i];
                    let frame: NSRect = msg_send![s, frame];
                    let visible: NSRect = msg_send![s, visibleFrame];
                    let scale: f64 = msg_send![s, backingScaleFactor];
                    (rect(frame), rect(visible), scale)
                })
                .collect()
        }
    }

    fn number(dict: *mut AnyObject, key: &str) -> Option<f64> {
        let key = NSString::from_str(key);
        // SAFETY: `dict` is an NSDictionary; values are NSNumber.
        unsafe {
            let value: *mut AnyObject = msg_send![dict, objectForKey: &*key];
            if value.is_null() {
                return None;
            }
            Some(msg_send![value, doubleValue])
        }
    }

    /// Frame of the open menu window, from the window list (menus are not
    /// NSWindows the app can ask for).
    fn menu_frame(menu: &AnyObject, main_height: f64) -> Option<Rect> {
        // SAFETY: main thread; the window list is a CFArray of CFDictionary,
        // toll-free bridged to NSArray / NSDictionary, released below.
        unsafe {
            let size: NSSize = msg_send![menu, size];
            // kCGWindowListOptionOnScreenOnly, kCGNullWindowID.
            let list = CGWindowListCopyWindowInfo(1, 0);
            if list.is_null() {
                return None;
            }
            let array = list as *mut AnyObject;
            let count: usize = msg_send![array, count];
            let pid = f64::from(std::process::id());
            let mut best: Option<(f64, Rect)> = None;
            for i in 0..count {
                let info: *mut AnyObject = msg_send![array, objectAtIndex: i];
                if number(info, "kCGWindowOwnerPID") != Some(pid)
                    || number(info, "kCGWindowLayer") != Some(MENU_LEVEL as f64)
                {
                    continue;
                }
                let bounds_key = NSString::from_str("kCGWindowBounds");
                let bounds: *mut AnyObject = msg_send![info, objectForKey: &*bounds_key];
                if bounds.is_null() {
                    continue;
                }
                let (Some(x), Some(y), Some(w), Some(h)) = (
                    number(bounds, "X"),
                    number(bounds, "Y"),
                    number(bounds, "Width"),
                    number(bounds, "Height"),
                ) else {
                    continue;
                };
                // Window list: origin top-left of the main screen, y down.
                let r = Rect {
                    x,
                    y: main_height - (y + h),
                    w,
                    h,
                };
                let miss = (w - size.width).abs();
                if best.is_none_or(|(m, _)| miss < m) {
                    best = Some((miss, r));
                }
            }
            CFRelease(list);
            best.map(|(_, r)| r)
        }
    }

    fn panel() -> Option<(Retained<AnyObject>, Retained<AnyObject>)> {
        PANEL.with(|p| {
            let mut p = p.borrow_mut();
            if p.is_none() {
                *p = create_panel();
            }
            p.as_ref().map(|p| (p.window.clone(), p.image_view.clone()))
        })
    }

    fn create_panel() -> Option<Panel> {
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(200.0, 150.0));
        // SAFETY: main thread; plain AppKit objects owned by PANEL.
        unsafe {
            // Borderless (0) + non-activating panel (1 << 7).
            let alloc: *mut AnyObject = msg_send![class(c"NSPanel"), alloc];
            let window: Retained<AnyObject> = Retained::from_raw(msg_send![
                alloc,
                initWithContentRect: frame,
                styleMask: 1usize << 7,
                backing: 2usize,
                defer: false
            ])?;
            let _: () = msg_send![&*window, setReleasedWhenClosed: false];
            let _: () = msg_send![&*window, setHidesOnDeactivate: false];
            let _: () = msg_send![&*window, setLevel: (MENU_LEVEL + 1) as isize];
            let _: () = msg_send![
                &*window,
                setCollectionBehavior: CAN_JOIN_ALL_SPACES
                    | TRANSIENT
                    | IGNORES_CYCLE
                    | FULL_SCREEN_AUXILIARY
            ];
            let _: () = msg_send![&*window, setIgnoresMouseEvents: true];
            let _: () = msg_send![&*window, setOpaque: false];
            let clear: *mut AnyObject = msg_send![class(c"NSColor"), clearColor];
            let _: () = msg_send![&*window, setBackgroundColor: clear];
            let _: () = msg_send![&*window, setHasShadow: true];

            // Menu material, rounded like the menu.
            let alloc: *mut AnyObject = msg_send![class(c"NSVisualEffectView"), alloc];
            let content: Retained<AnyObject> =
                Retained::from_raw(msg_send![alloc, initWithFrame: frame])?;
            let _: () = msg_send![&*content, setMaterial: 5isize]; // .menu
            let _: () = msg_send![&*content, setBlendingMode: 0isize]; // behind window
            let _: () = msg_send![&*content, setState: 1isize]; // active
            let _: () = msg_send![&*content, setWantsLayer: true];
            let layer: *mut AnyObject = msg_send![&*content, layer];
            if !layer.is_null() {
                let _: () = msg_send![layer, setCornerRadius: 10.0f64];
                let _: () = msg_send![layer, setMasksToBounds: true];
            }
            let _: () = msg_send![&*window, setContentView: &*content];

            let inner = NSRect::new(
                NSPoint::new(PADDING, PADDING),
                NSSize::new(
                    frame.size.width - 2.0 * PADDING,
                    frame.size.height - 2.0 * PADDING,
                ),
            );
            let alloc: *mut AnyObject = msg_send![class(c"NSImageView"), alloc];
            let image_view: Retained<AnyObject> =
                Retained::from_raw(msg_send![alloc, initWithFrame: inner])?;
            // NSImageScaleProportionallyUpOrDown; GIFs play.
            let _: () = msg_send![&*image_view, setImageScaling: 3usize];
            let _: () = msg_send![&*image_view, setAnimates: true];
            // Width + height sizable: follows the panel.
            let _: () = msg_send![&*image_view, setAutoresizingMask: 2usize | 16usize];
            let _: () = msg_send![&*image_view, setWantsLayer: true];
            let layer: *mut AnyObject = msg_send![&*image_view, layer];
            if !layer.is_null() {
                let _: () = msg_send![layer, setCornerRadius: 5.0f64];
                let _: () = msg_send![layer, setMasksToBounds: true];
            }
            let _: () = msg_send![&*content, addSubview: &*image_view];
            Some(Panel { window, image_view })
        }
    }

    fn show(menu: &AnyObject, item: &super::PreviewItem) {
        let Some(image) = load_image(&item.path) else {
            hide();
            return;
        };
        let screens = screens();
        let Some(&(main, _, _)) = screens.first() else {
            return;
        };
        // SAFETY: main thread.
        let mouse: NSPoint = unsafe { msg_send![class(c"NSEvent"), mouseLocation] };
        let menu_rect = menu_frame(menu, main.h).unwrap_or_else(|| {
            // Not found: assume the menu hangs below the cursor.
            // SAFETY: main thread; `menu` is an NSMenu.
            let size: NSSize = unsafe { msg_send![menu, size] };
            Rect {
                x: mouse.x - size.width / 2.0,
                y: mouse.y - size.height,
                w: size.width,
                h: size.height,
            }
        });
        let centre = (
            menu_rect.x + menu_rect.w / 2.0,
            menu_rect.y + menu_rect.h / 2.0,
        );
        let (_, visible, scale) = screens
            .iter()
            .copied()
            .find(|(f, _, _)| {
                centre.0 >= f.x && centre.0 < f.x + f.w && centre.1 >= f.y && centre.1 < f.y + f.h
            })
            .unwrap_or(screens[0]);

        let (iw, ih) = image_size(item.width, item.height, scale);
        let (w, h) = (iw + 2.0 * PADDING, ih + 2.0 * PADDING);
        let mouse_in_menu = mouse.y >= menu_rect.y
            && mouse.y <= menu_rect.y + menu_rect.h
            && mouse.x >= menu_rect.x
            && mouse.x <= menu_rect.x + menu_rect.w;
        // Keyboard highlight: top-aligned with the menu.
        let anchor_y = if mouse_in_menu {
            mouse.y
        } else {
            menu_rect.y + menu_rect.h - h / 2.0
        };
        let frame = place(menu_rect, anchor_y, w, h, visible);

        let Some((window, image_view)) = panel() else {
            return;
        };
        // SAFETY: main thread; objects owned by PANEL / IMAGES.
        unsafe {
            let _: () = msg_send![&*image_view, setImage: &*image];
            let _: () = msg_send![&*window, setFrame: ns_rect(frame), display: true];
            let _: () = msg_send![&*window, invalidateShadow];
            let _: () = msg_send![&*window, orderFrontRegardless];
        }
    }

    fn hide() {
        PANEL.with(|p| {
            if let Some(p) = p.borrow().as_ref() {
                // SAFETY: main thread; window owned by PANEL.
                unsafe {
                    let _: () = msg_send![&*p.window, orderOut: std::ptr::null::<AnyObject>()];
                }
            }
        });
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    /// No hover preview outside macOS (see the module docs).
    pub fn install(_app: &tauri::AppHandle) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect {
        x: 0.0,
        y: 0.0,
        w: 1728.0,
        h: 1080.0,
    };

    #[test]
    fn image_size_uses_points_and_never_enlarges() {
        // Small Retina capture: natural size in points.
        assert_eq!(image_size(400, 300, 2.0), (200.0, 150.0));
        // Wide capture: limited by the width.
        assert_eq!(image_size(4544, 2134, 2.0).0, MAX_WIDTH);
        // Tall scrolling capture: limited by the height.
        let (w, h) = image_size(1200, 12000, 2.0);
        assert_eq!(h, MAX_HEIGHT);
        assert!((w - 26.0).abs() < 0.01);
        // Tiny capture still visible; zero size and scale do not divide by zero.
        assert_eq!(image_size(10, 10, 1.0), (MIN_SIDE, MIN_SIDE));
        assert_eq!(image_size(0, 0, 0.0), (MIN_SIDE, MIN_SIDE));
    }

    #[test]
    fn preview_goes_left_of_the_menu_centred_on_the_row() {
        let menu = Rect {
            x: 1100.0,
            y: 700.0,
            w: 300.0,
            h: 350.0,
        };
        let r = place(menu, 900.0, 200.0, 100.0, SCREEN);
        assert_eq!(
            r,
            Rect {
                x: 1100.0 - GAP - 200.0,
                y: 850.0,
                w: 200.0,
                h: 100.0
            }
        );
    }

    #[test]
    fn preview_flips_right_and_stays_on_screen() {
        // Menu at the left edge: no room on the left.
        let menu = Rect {
            x: 10.0,
            y: 700.0,
            w: 300.0,
            h: 350.0,
        };
        let r = place(menu, 1070.0, 200.0, 100.0, SCREEN);
        assert_eq!(r.x, 310.0 + GAP);
        // Row near the top of the screen: pushed down to fit.
        assert_eq!(r.y, SCREEN.h - 100.0);
        // Near the bottom: pushed up.
        assert_eq!(place(menu, 5.0, 200.0, 100.0, SCREEN).y, 0.0);
    }
}

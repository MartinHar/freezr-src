//! Global hotkeys: actions, combo parsing / validation, and OS registration.
//!
//! Combos use Tauri accelerator syntax (`CmdOrCtrl+Shift+X`). The pure part
//! ([`normalize_combo`], [`find_conflict`]) is unit-tested; [`Hotkeys`] wraps
//! `tauri-plugin-global-shortcut`, which works on macOS and Windows alike, so no
//! per-platform code is needed here.

use std::collections::HashMap;
use std::fmt;
use std::str::FromStr;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{
    Code, GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState,
};

use crate::settings::Shortcuts;

/// Something a global hotkey can trigger.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HotkeyAction {
    CaptureRegion,
    CaptureScrolling,
    Record,
    CaptureText,
    CaptureWindow,
    OpenHistory,
}

impl HotkeyAction {
    pub const ALL: [HotkeyAction; 6] = [
        HotkeyAction::CaptureRegion,
        HotkeyAction::CaptureScrolling,
        HotkeyAction::Record,
        HotkeyAction::CaptureText,
        HotkeyAction::CaptureWindow,
        HotkeyAction::OpenHistory,
    ];

    /// Name shown to the user (Settings rows, error messages).
    pub fn label(self) -> &'static str {
        match self {
            HotkeyAction::CaptureRegion => "Capture region",
            HotkeyAction::CaptureScrolling => "Scrolling capture",
            HotkeyAction::Record => "Record GIF",
            HotkeyAction::CaptureText => "Copy text",
            HotkeyAction::CaptureWindow => "Capture window",
            HotkeyAction::OpenHistory => "Open history",
        }
    }
}

impl Shortcuts {
    pub fn get(&self, action: HotkeyAction) -> &str {
        match action {
            HotkeyAction::CaptureRegion => &self.capture_region,
            HotkeyAction::CaptureScrolling => &self.capture_scrolling,
            HotkeyAction::Record => &self.record,
            HotkeyAction::CaptureText => &self.capture_text,
            HotkeyAction::CaptureWindow => &self.capture_window,
            HotkeyAction::OpenHistory => &self.open_history,
        }
    }

    pub fn set(&mut self, action: HotkeyAction, combo: String) {
        let slot = match action {
            HotkeyAction::CaptureRegion => &mut self.capture_region,
            HotkeyAction::CaptureScrolling => &mut self.capture_scrolling,
            HotkeyAction::Record => &mut self.record,
            HotkeyAction::CaptureText => &mut self.capture_text,
            HotkeyAction::CaptureWindow => &mut self.capture_window,
            HotkeyAction::OpenHistory => &mut self.open_history,
        };
        *slot = combo;
    }
}

/// Why a combo cannot be used. `Display` gives the message shown in Settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ComboError {
    Empty,
    ModifierOnly,
    NeedsModifier,
    DuplicateModifier(String),
    TooManyKeys,
    UnsupportedKey(String),
    UsedBy(HotkeyAction),
    RefusedByOs,
}

impl fmt::Display for ComboError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ComboError::Empty => write!(f, "Press a key combination."),
            ComboError::ModifierOnly => {
                write!(f, "Add a letter, number or function key to the modifiers.")
            }
            ComboError::NeedsModifier => write!(
                f,
                "Use at least one of Cmd, Ctrl or Option/Alt, so the shortcut does not block normal typing."
            ),
            ComboError::DuplicateModifier(m) => write!(f, "{m} appears twice in the shortcut."),
            ComboError::TooManyKeys => write!(f, "Use only one key besides the modifiers."),
            ComboError::UnsupportedKey(k) => {
                write!(f, "The key \"{k}\" can't be used in a shortcut.")
            }
            ComboError::UsedBy(action) => {
                write!(
                    f,
                    "This shortcut is already used for \"{}\".",
                    action.label()
                )
            }
            ComboError::RefusedByOs => write!(
                f,
                "This shortcut is already used by the system or another app. Try a different one."
            ),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Modifier {
    CmdOrCtrl,
    Ctrl,
    Alt,
    Shift,
    Cmd,
}

impl Modifier {
    fn parse(token: &str) -> Option<Self> {
        Some(match token.to_ascii_lowercase().as_str() {
            "cmdorctrl" | "cmdorcontrol" | "commandorctrl" | "commandorcontrol" => {
                Modifier::CmdOrCtrl
            }
            "ctrl" | "control" => Modifier::Ctrl,
            "alt" | "option" => Modifier::Alt,
            "shift" => Modifier::Shift,
            "cmd" | "command" | "super" | "meta" => Modifier::Cmd,
            _ => return None,
        })
    }

    fn canonical(self) -> &'static str {
        match self {
            Modifier::CmdOrCtrl => "CmdOrCtrl",
            Modifier::Ctrl => "Ctrl",
            Modifier::Alt => "Alt",
            Modifier::Shift => "Shift",
            Modifier::Cmd => "Cmd",
        }
    }
}

/// Letters, digits and F-keys upper-case (`x` → `X`, `f5` → `F5`); named keys
/// keep their spelling with a capital first letter (`space` → `Space`).
fn canonical_key(token: &str) -> String {
    let upper = token.to_ascii_uppercase();
    if token.chars().count() == 1 || is_function_key(&upper) {
        return upper;
    }
    let mut chars = token.chars();
    let first = chars.next().map(|c| c.to_ascii_uppercase());
    first.into_iter().chain(chars).collect()
}

fn is_function_key(key: &str) -> bool {
    key.strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=24).contains(&n))
}

/// Validate a combo and return it in canonical form
/// (modifiers in a fixed order, key upper-case): `"shift+cmdorctrl+x"` → `"CmdOrCtrl+Shift+X"`.
pub fn normalize_combo(combo: &str) -> Result<String, ComboError> {
    let tokens: Vec<&str> = combo.split('+').map(str::trim).collect();
    if combo.trim().is_empty() {
        return Err(ComboError::Empty);
    }
    // "Ctrl++" or "+X": an empty token. Treat as an unusable key.
    if tokens.iter().any(|t| t.is_empty()) {
        return Err(ComboError::UnsupportedKey(combo.trim().to_string()));
    }

    let mut modifiers: Vec<Modifier> = Vec::new();
    let mut key: Option<String> = None;
    for token in tokens {
        if let Some(m) = Modifier::parse(token) {
            if modifiers.contains(&m) {
                return Err(ComboError::DuplicateModifier(m.canonical().to_string()));
            }
            modifiers.push(m);
        } else if key.is_some() {
            return Err(ComboError::TooManyKeys);
        } else {
            key = Some(canonical_key(token));
        }
    }

    let key = key.ok_or(ComboError::ModifierOnly)?;
    let has_strong_modifier = modifiers.iter().any(|m| *m != Modifier::Shift);
    if !has_strong_modifier && !is_function_key(&key) {
        return Err(ComboError::NeedsModifier);
    }

    modifiers.sort();
    let mut parts: Vec<&str> = modifiers.iter().map(|m| m.canonical()).collect();
    parts.push(&key);
    let normalized = parts.join("+");

    // Final check with the same parser the OS registration uses.
    Shortcut::from_str(&normalized).map_err(|_| ComboError::UnsupportedKey(key.clone()))?;
    Ok(normalized)
}

/// Parse a combo into the platform shortcut (`CmdOrCtrl` resolved to Cmd on
/// macOS and Ctrl elsewhere), for comparing combos and registering them.
pub fn parse_combo(combo: &str) -> Result<Shortcut, ComboError> {
    let normalized = normalize_combo(combo)?;
    Shortcut::from_str(&normalized).map_err(|_| ComboError::UnsupportedKey(normalized))
}

/// Return the other action that already uses `combo`, if any. Combos are
/// compared after parsing, so `Cmd+Shift+X` and `CmdOrCtrl+Shift+X` clash on macOS.
pub fn find_conflict(
    shortcuts: &Shortcuts,
    action: HotkeyAction,
    combo: &str,
) -> Option<HotkeyAction> {
    let wanted = parse_combo(combo).ok()?;
    HotkeyAction::ALL
        .into_iter()
        .filter(|other| *other != action)
        .find(|other| parse_combo(shortcuts.get(*other)).is_ok_and(|s| s == wanted))
}

/// One row of the Settings → Shortcuts list.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub action: HotkeyAction,
    pub label: &'static str,
    pub combo: String,
    pub default_combo: String,
    /// Set when the stored combo could not be registered (shown under the field).
    pub error: Option<String>,
}

/// Plain keys that work globally only while scrolling capture is on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollKey {
    Step,
    Undo,
    Finish,
    Cancel,
}

impl ScrollKey {
    const ALL: [(ScrollKey, Code); 4] = [
        (ScrollKey::Step, Code::Space),
        (ScrollKey::Undo, Code::Backspace),
        (ScrollKey::Finish, Code::Enter),
        (ScrollKey::Cancel, Code::Escape),
    ];
}

#[derive(Default)]
struct Inner {
    /// Shortcuts currently registered with the OS, by action.
    active: HashMap<HotkeyAction, Shortcut>,
    /// Actions whose stored combo could not be registered, with the reason.
    errors: HashMap<HotkeyAction, String>,
    /// While a shortcut field is recording, every hotkey is unregistered.
    paused: bool,
    /// Registered scroll-mode keys.
    scroll_keys: Vec<(ScrollKey, Shortcut)>,
}

/// Tauri-managed state that keeps OS registrations in sync with settings.
///
/// Threading: every method must run on the main thread (the shortcut handler
/// does, and the commands that call these are sync, which Tauri runs on the
/// main thread). The plugin dispatches OS calls to the main thread and blocks,
/// so calling these from another thread while holding the lock could deadlock.
#[derive(Default)]
pub struct Hotkeys {
    inner: Mutex<Inner>,
}

impl Hotkeys {
    /// Plugin handler: runs on every global shortcut press / release.
    pub fn on_shortcut(app: &AppHandle, shortcut: &Shortcut, event: ShortcutEvent) {
        if event.state != ShortcutState::Pressed {
            return;
        }
        let hotkeys = app.state::<Hotkeys>();
        let (action, scroll_key) = {
            let inner = hotkeys.inner.lock().expect("hotkeys lock");
            let scroll_key = inner
                .scroll_keys
                .iter()
                .find(|(_, s)| s.id() == shortcut.id())
                .map(|(k, _)| *k);
            if inner.paused && scroll_key.is_none() {
                return;
            }
            let action = inner
                .active
                .iter()
                .find(|(_, s)| s.id() == shortcut.id())
                .map(|(a, _)| *a);
            (action, scroll_key)
        };
        if let Some(key) = scroll_key {
            match key {
                ScrollKey::Step => crate::scroll::step(app),
                ScrollKey::Undo => crate::scroll::undo(app),
                ScrollKey::Finish => crate::scroll::finish(app),
                ScrollKey::Cancel => crate::scroll::cancel(app),
            }
            return;
        }
        let Some(action) = action else { return };

        eprintln!("[freezr] hotkey triggered: {action:?}");
        let _ = app.emit("hotkey-triggered", HotkeyTriggered { action });
        match action {
            HotkeyAction::OpenHistory => crate::show_main_window(app, crate::MainTab::History),
            HotkeyAction::CaptureRegion => crate::overlay::trigger_capture(app),
            HotkeyAction::CaptureWindow => {
                if crate::overlay::is_open(app) {
                    // The overlay switches to picking a window.
                    let _ = app.emit("window-hotkey", ());
                } else {
                    crate::overlay::trigger_window_capture(app);
                }
            }
            HotkeyAction::CaptureText => {
                if crate::overlay::is_open(app) {
                    // The overlay selects text in its current area, or (nothing
                    // selected) on the whole screen.
                    let _ = app.emit("text-hotkey", ());
                } else {
                    crate::overlay::trigger_text_capture(app);
                }
            }
            HotkeyAction::CaptureScrolling => {
                if crate::scroll::is_active(app) {
                    crate::scroll::step(app);
                } else if crate::overlay::is_open(app) {
                    // The overlay with a selection starts scroll mode with it.
                    let _ = app.emit("scroll-hotkey", ());
                } else {
                    crate::overlay::trigger_scrolling_capture(app);
                }
            }
            HotkeyAction::Record => {
                if crate::record::is_recording(app) {
                    crate::record::stop(app);
                } else if crate::record::is_active(app) {
                    crate::record::focus_result(app);
                } else if crate::scroll::is_active(app) {
                    // Scroll mode owns the screen; ignore.
                } else if crate::overlay::is_open(app) {
                    // The overlay records its current selection.
                    let _ = app.emit("record-hotkey", ());
                } else {
                    crate::overlay::trigger_recording_capture(app);
                }
            }
        }
    }

    /// Register (or remove) Space / Backspace / Enter / Esc as global keys
    /// for scroll mode. Returns true when all of them are registered.
    pub fn set_scroll_keys(&self, app: &AppHandle, on: bool) -> bool {
        let mut inner = self.inner.lock().expect("hotkeys lock");
        for (_, s) in inner.scroll_keys.drain(..) {
            let _ = app.global_shortcut().unregister(s);
        }
        if !on {
            return true;
        }
        let mut all = true;
        for (key, code) in ScrollKey::ALL {
            let shortcut = Shortcut::new(None, code);
            match app.global_shortcut().register(shortcut) {
                Ok(()) => inner.scroll_keys.push((key, shortcut)),
                Err(e) => {
                    eprintln!("[freezr] could not register scroll key {key:?}: {e}");
                    all = false;
                }
            }
        }
        all
    }

    /// Register every stored combo (app start). Failures are kept and shown in
    /// Settings; the app keeps running.
    pub fn register_all(&self, app: &AppHandle, shortcuts: &Shortcuts) {
        let mut inner = self.inner.lock().expect("hotkeys lock");
        for action in HotkeyAction::ALL {
            let combo = shortcuts.get(action);
            let result = find_conflict(shortcuts, action, combo)
                .map_or(Ok(()), |other| Err(ComboError::UsedBy(other)))
                .and_then(|()| parse_combo(combo))
                .and_then(|s| os_register(app, s).map(|()| s));
            match result {
                Ok(s) => {
                    inner.active.insert(action, s);
                    inner.errors.remove(&action);
                }
                Err(e) => {
                    eprintln!("[freezr] could not register {action:?} ({combo}): {e}");
                    inner.errors.insert(action, e.to_string());
                }
            }
        }
    }

    /// Change the combo of one action. On success returns the canonical combo
    /// (the caller persists it). On failure the previous combo stays active.
    /// Always ends with hotkeys resumed.
    pub fn change(
        &self,
        app: &AppHandle,
        shortcuts: &Shortcuts,
        action: HotkeyAction,
        combo: &str,
    ) -> Result<String, ComboError> {
        let mut inner = self.inner.lock().expect("hotkeys lock");
        // Resume first, so an invalid combo does not leave hotkeys paused.
        resume_locked(app, &mut inner);

        let normalized = normalize_combo(combo)?;
        if let Some(other) = find_conflict(shortcuts, action, &normalized) {
            return Err(ComboError::UsedBy(other));
        }
        let new_shortcut = parse_combo(&normalized)?;

        let old = inner.active.remove(&action);
        if let Some(old) = old {
            let _ = app.global_shortcut().unregister(old);
        }
        match os_register(app, new_shortcut) {
            Ok(()) => {
                inner.active.insert(action, new_shortcut);
                inner.errors.remove(&action);
                Ok(normalized)
            }
            Err(e) => {
                if let Some(old) = old
                    && os_register(app, old).is_ok()
                {
                    inner.active.insert(action, old);
                }
                Err(e)
            }
        }
    }

    /// Pause (unregister all) or resume (register again) global hotkeys.
    pub fn set_paused(&self, app: &AppHandle, paused: bool) {
        let mut inner = self.inner.lock().expect("hotkeys lock");
        if paused && !inner.paused {
            for s in inner.active.values() {
                let _ = app.global_shortcut().unregister(*s);
            }
            inner.paused = true;
        } else if !paused {
            resume_locked(app, &mut inner);
        }
    }

    pub fn status(&self, shortcuts: &Shortcuts) -> Vec<HotkeyStatus> {
        let inner = self.inner.lock().expect("hotkeys lock");
        let defaults = Shortcuts::default();
        HotkeyAction::ALL
            .into_iter()
            .map(|action| HotkeyStatus {
                action,
                label: action.label(),
                combo: shortcuts.get(action).to_string(),
                default_combo: defaults.get(action).to_string(),
                error: inner.errors.get(&action).cloned(),
            })
            .collect()
    }
}

fn resume_locked(app: &AppHandle, inner: &mut Inner) {
    if !inner.paused {
        return;
    }
    inner.paused = false;
    let mut failed = Vec::new();
    for (action, s) in &inner.active {
        if os_register(app, *s).is_err() {
            failed.push(*action);
        }
    }
    for action in failed {
        inner.active.remove(&action);
        inner
            .errors
            .insert(action, ComboError::RefusedByOs.to_string());
    }
}

fn os_register(app: &AppHandle, shortcut: Shortcut) -> Result<(), ComboError> {
    app.global_shortcut().register(shortcut).map_err(|e| {
        eprintln!("[freezr] OS refused shortcut {shortcut:?}: {e}");
        ComboError::RefusedByOs
    })
}

#[derive(Debug, Clone, Serialize)]
struct HotkeyTriggered {
    action: HotkeyAction,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_valid_combos() {
        assert_eq!(
            normalize_combo("CmdOrCtrl+Shift+X").unwrap(),
            "CmdOrCtrl+Shift+X"
        );
        assert_eq!(
            normalize_combo("shift+cmdorctrl+x").unwrap(),
            "CmdOrCtrl+Shift+X"
        );
        assert_eq!(normalize_combo("Option+Shift+h").unwrap(), "Alt+Shift+H");
        assert_eq!(normalize_combo("Super+Ctrl+1").unwrap(), "Ctrl+Cmd+1");
        assert_eq!(normalize_combo(" Alt + F5 ").unwrap(), "Alt+F5");
        assert_eq!(normalize_combo("Ctrl+Alt+Space").unwrap(), "Ctrl+Alt+Space");
    }

    #[test]
    fn function_keys_need_no_modifier() {
        assert_eq!(normalize_combo("F13").unwrap(), "F13");
        assert_eq!(normalize_combo("f13").unwrap(), "F13");
        assert_eq!(normalize_combo("Shift+F2").unwrap(), "Shift+F2");
    }

    #[test]
    fn rejects_empty() {
        assert_eq!(normalize_combo(""), Err(ComboError::Empty));
        assert_eq!(normalize_combo("   "), Err(ComboError::Empty));
    }

    #[test]
    fn rejects_modifier_only() {
        assert_eq!(normalize_combo("Ctrl+Shift"), Err(ComboError::ModifierOnly));
        assert_eq!(normalize_combo("Cmd"), Err(ComboError::ModifierOnly));
    }

    #[test]
    fn rejects_combos_that_block_typing() {
        assert_eq!(normalize_combo("X"), Err(ComboError::NeedsModifier));
        assert_eq!(normalize_combo("Shift+X"), Err(ComboError::NeedsModifier));
    }

    #[test]
    fn rejects_invalid_combos() {
        assert_eq!(
            normalize_combo("Ctrl+Ctrl+X"),
            Err(ComboError::DuplicateModifier("Ctrl".into()))
        );
        assert_eq!(normalize_combo("Ctrl+X+Y"), Err(ComboError::TooManyKeys));
        assert!(matches!(
            normalize_combo("Ctrl+Banana"),
            Err(ComboError::UnsupportedKey(_))
        ));
        assert!(matches!(
            normalize_combo("Ctrl++"),
            Err(ComboError::UnsupportedKey(_))
        ));
        assert!(matches!(
            normalize_combo("Ctrl+F25"),
            Err(ComboError::UnsupportedKey(_))
        ));
    }

    #[test]
    fn default_shortcuts_are_valid_and_distinct() {
        let defaults = Shortcuts::default();
        for action in HotkeyAction::ALL {
            let combo = defaults.get(action);
            assert_eq!(normalize_combo(combo).unwrap(), combo, "{action:?}");
            assert_eq!(find_conflict(&defaults, action, combo), None, "{action:?}");
        }
    }

    #[test]
    fn detects_duplicates_between_actions() {
        let shortcuts = Shortcuts::default();
        assert_eq!(
            find_conflict(&shortcuts, HotkeyAction::Record, "Alt+Shift+H"),
            Some(HotkeyAction::OpenHistory)
        );
        // Same combo written differently still clashes.
        assert_eq!(
            find_conflict(&shortcuts, HotkeyAction::Record, "shift+option+h"),
            Some(HotkeyAction::OpenHistory)
        );
        // An action may keep its own combo.
        assert_eq!(
            find_conflict(&shortcuts, HotkeyAction::OpenHistory, "Alt+Shift+H"),
            None
        );
        assert_eq!(
            find_conflict(&shortcuts, HotkeyAction::Record, "Ctrl+Alt+R"),
            None
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn cmd_or_ctrl_is_cmd_on_macos() {
        let shortcuts = Shortcuts::default();
        assert_eq!(
            find_conflict(&shortcuts, HotkeyAction::Record, "Cmd+Shift+X"),
            Some(HotkeyAction::CaptureRegion)
        );
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn cmd_or_ctrl_is_ctrl_elsewhere() {
        let shortcuts = Shortcuts::default();
        assert_eq!(
            find_conflict(&shortcuts, HotkeyAction::Record, "Ctrl+Shift+X"),
            Some(HotkeyAction::CaptureRegion)
        );
    }

    #[test]
    fn get_and_set_cover_every_action() {
        let mut s = Shortcuts::default();
        for (i, action) in HotkeyAction::ALL.into_iter().enumerate() {
            s.set(action, format!("Ctrl+F{}", i + 1));
        }
        for (i, action) in HotkeyAction::ALL.into_iter().enumerate() {
            assert_eq!(s.get(action), format!("Ctrl+F{}", i + 1));
        }
    }

    #[test]
    fn errors_have_human_messages() {
        assert_eq!(
            ComboError::UsedBy(HotkeyAction::OpenHistory).to_string(),
            "This shortcut is already used for \"Open history\"."
        );
        assert!(ComboError::RefusedByOs.to_string().contains("another app"));
    }

    #[test]
    fn action_serializes_as_snake_case() {
        assert_eq!(
            serde_json::to_value(HotkeyAction::CaptureScrolling).unwrap(),
            "capture_scrolling"
        );
    }
}

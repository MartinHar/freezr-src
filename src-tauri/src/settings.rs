//! User settings: typed model, defaults, partial updates and persistence.
//!
//! Settings are stored as one JSON value under the key [`SETTINGS_KEY`] in the
//! `tauri-plugin-store` file [`STORE_FILE`]. Every struct uses `#[serde(default)]`
//! so files written by older versions (missing fields) still load, and later
//! steps can add fields without a migration.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const STORE_FILE: &str = "settings.json";
pub const SETTINGS_KEY: &str = "settings";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub shortcuts: Shortcuts,
    pub saving: Saving,
    pub history: History,
    pub recording: Recording,
    pub annotation: Annotation,
    pub appearance: Appearance,
    pub advanced: Advanced,
}

/// Settings → Appearance.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Appearance {
    /// Accent colour as `#rrggbb`; `None` is Freezr's blue. The frontend
    /// derives readable variants (text, hover, focus) from it.
    pub accent: Option<String>,
}

/// True for a `#rrggbb` colour.
pub fn is_hex_color(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Last-used style of one annotation tool, in logical (CSS) pixels.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStyle {
    pub color: String,
    pub width: f64,
    pub font_size: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Annotation {
    /// By tool name (`arrow`, `text`, …). Missing tools use the frontend defaults.
    pub tools: BTreeMap<String, ToolStyle>,
    /// Whether rulers are drawn into exported images (SPEC F8).
    pub include_rulers_in_export: bool,
    /// How the overlay toolbar looks and opens (Settings → Toolbar).
    pub toolbar_style: ToolbarStyle,
}

impl Default for Annotation {
    fn default() -> Self {
        Self {
            tools: BTreeMap::new(),
            include_rulers_in_export: true,
            toolbar_style: ToolbarStyle::default(),
        }
    }
}

/// Overlay toolbar style. The scrolling-capture editor always uses the bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ToolbarStyle {
    /// Round button; the tools open in a small ring around it.
    Radial,
    /// Round button that stretches into the toolbar bar.
    Island,
    /// Round button; the tools fan out on a half ring away from the selection.
    #[default]
    Arc,
}

/// Global hotkeys in Tauri accelerator syntax (for example `CmdOrCtrl+Shift+X`).
/// Registered with the OS by [`crate::hotkeys`]; change them only through
/// the `register_hotkey` command so the OS registration stays in sync.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Shortcuts {
    pub capture_region: String,
    pub capture_scrolling: String,
    pub record: String,
    pub capture_text: String,
    pub capture_window: String,
    pub open_history: String,
}

impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            capture_region: "CmdOrCtrl+Shift+X".into(),
            capture_scrolling: "Alt+Shift+S".into(),
            record: "Alt+Shift+R".into(),
            capture_text: "Alt+Shift+T".into(),
            capture_window: "Alt+Shift+W".into(),
            open_history: "Alt+Shift+H".into(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    #[default]
    Png,
    Jpg,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Saving {
    /// `None` means the platform default (`~/Pictures/Freezr`).
    pub directory: Option<String>,
    pub format: ImageFormat,
    /// JPG quality, 1–100 (PNG ignores it).
    pub jpg_quality: u8,
    /// Also put the image on the clipboard after saving.
    pub also_copy: bool,
    /// Save and copy screenshots of high-resolution (Retina) displays at
    /// standard size: width and height divided by the display scale.
    pub standard_size: bool,
}

impl Default for Saving {
    fn default() -> Self {
        Self {
            directory: None,
            format: ImageFormat::Png,
            jpg_quality: 90,
            also_copy: false,
            standard_size: false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum HistoryRetention {
    Days7,
    #[default]
    Days30,
    Last100,
    Forever,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct History {
    pub enabled: bool,
    pub retention: HistoryRetention,
}

impl Default for History {
    fn default() -> Self {
        Self {
            enabled: true,
            retention: HistoryRetention::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Recording {
    /// Frames per second (5–30).
    pub fps: u32,
    /// Recording stops by itself after this many seconds (5–300).
    pub max_seconds: u32,
    /// Wider recordings are scaled down to this width in pixels (320–3840).
    pub max_width: u32,
}

impl Default for Recording {
    fn default() -> Self {
        Self {
            fps: 12,
            max_seconds: 60,
            max_width: 2560,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Advanced {
    /// macOS only: show the app in the Dock. Off by default (menu bar app).
    pub show_dock_icon: bool,
    pub debug_latency_overlay: bool,
}

impl Settings {
    /// Load settings from a stored JSON value. Missing or unreadable data falls
    /// back to defaults so a damaged file never stops the app from starting.
    pub fn from_stored(value: Option<Value>) -> Self {
        value
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or_default()
    }

    /// Apply a partial update (JSON merge patch, RFC 7386) and validate the
    /// result by deserializing it. On error the current settings are unchanged.
    pub fn merged(&self, patch: &Value) -> Result<Self, String> {
        let mut current = serde_json::to_value(self).map_err(|e| e.to_string())?;
        merge_patch(&mut current, patch);
        let next: Self =
            serde_json::from_value(current).map_err(|e| format!("Invalid settings: {e}"))?;
        if let Some(accent) = &next.appearance.accent
            && !is_hex_color(accent)
        {
            return Err(format!("Invalid accent colour: {accent}"));
        }
        Ok(next)
    }
}

fn merge_patch(target: &mut Value, patch: &Value) {
    match patch {
        Value::Object(patch_map) => {
            if !target.is_object() {
                *target = Value::Object(Default::default());
            }
            let target_map = target.as_object_mut().expect("is object");
            for (key, patch_value) in patch_map {
                if patch_value.is_null() {
                    target_map.remove(key);
                } else {
                    merge_patch(
                        target_map.entry(key.clone()).or_insert(Value::Null),
                        patch_value,
                    );
                }
            }
        }
        other => *target = other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accent_colour_is_validated_and_can_be_reset() {
        let s = Settings::default();
        assert_eq!(s.appearance.accent, None);
        let pink = s
            .merged(&json!({ "appearance": { "accent": "#FF2D55" } }))
            .unwrap();
        assert_eq!(pink.appearance.accent.as_deref(), Some("#FF2D55"));
        for bad in ["red", "#ff2d5", "#gg0000", "ff2d55a", ""] {
            assert!(
                s.merged(&json!({ "appearance": { "accent": bad } }))
                    .is_err(),
                "{bad}"
            );
        }
        let reset = pink
            .merged(&json!({ "appearance": { "accent": null } }))
            .unwrap();
        assert_eq!(reset.appearance.accent, None);
    }

    #[test]
    fn round_trip_through_json() {
        let mut s = Settings::default();
        s.saving.directory = Some("/tmp/caps".into());
        s.saving.format = ImageFormat::Jpg;
        s.history.retention = HistoryRetention::Last100;
        s.advanced.show_dock_icon = true;

        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(Settings::from_stored(Some(json)), s);
    }

    #[test]
    fn uses_camel_case_keys() {
        let json = serde_json::to_value(Settings::default()).unwrap();
        assert_eq!(json["shortcuts"]["captureRegion"], "CmdOrCtrl+Shift+X");
        assert_eq!(json["history"]["retention"], "days30");
        assert_eq!(json["advanced"]["showDockIcon"], false);
        assert_eq!(json["saving"]["jpgQuality"], 90);
        assert_eq!(json["saving"]["alsoCopy"], false);
    }

    #[test]
    fn missing_fields_use_defaults() {
        let s = Settings::from_stored(Some(json!({ "recording": { "fps": 10 } })));
        assert_eq!(s.recording.fps, 10);
        assert_eq!(s.shortcuts, Shortcuts::default());
        assert!(s.history.enabled);
    }

    #[test]
    fn damaged_or_missing_store_falls_back_to_defaults() {
        assert_eq!(Settings::from_stored(None), Settings::default());
        assert_eq!(
            Settings::from_stored(Some(json!("not an object"))),
            Settings::default()
        );
    }

    #[test]
    fn partial_update_changes_only_given_fields() {
        let s = Settings::default()
            .merged(&json!({ "history": { "enabled": false } }))
            .unwrap();
        assert!(!s.history.enabled);
        assert_eq!(s.history.retention, HistoryRetention::Days30);
        assert_eq!(s.shortcuts, Shortcuts::default());
    }

    #[test]
    fn partial_update_null_resets_optional_field() {
        let s = Settings::default()
            .merged(&json!({ "saving": { "directory": "/x" } }))
            .unwrap()
            .merged(&json!({ "saving": { "directory": null } }))
            .unwrap();
        assert_eq!(s.saving.directory, None);
    }

    #[test]
    fn tool_styles_merge_per_tool() {
        let s = Settings::default()
            .merged(&json!({ "annotation": { "tools": {
                "arrow": { "color": "#ff0000", "width": 4.0, "fontSize": 20.0 }
            } } }))
            .unwrap()
            .merged(&json!({ "annotation": { "tools": {
                "text": { "color": "#0000ff", "width": 2.0, "fontSize": 28.0 }
            } } }))
            .unwrap();
        assert_eq!(s.annotation.tools.len(), 2);
        assert_eq!(s.annotation.tools["arrow"].color, "#ff0000");
        assert_eq!(s.annotation.tools["text"].font_size, 28.0);
        assert!(s.annotation.include_rulers_in_export);
    }

    #[test]
    fn invalid_update_is_rejected() {
        let err = Settings::default()
            .merged(&json!({ "recording": { "fps": "fast" } }))
            .unwrap_err();
        assert!(err.starts_with("Invalid settings"));
    }

    #[test]
    fn toolbar_style_defaults_to_arc_and_accepts_the_three_styles() {
        assert_eq!(
            Settings::default().annotation.toolbar_style,
            ToolbarStyle::Arc
        );
        // Files written before the setting existed get the default.
        let old = Settings::from_stored(Some(json!({ "annotation": { "tools": {} } })));
        assert_eq!(old.annotation.toolbar_style, ToolbarStyle::Arc);
        for (name, style) in [
            ("radial", ToolbarStyle::Radial),
            ("island", ToolbarStyle::Island),
            ("arc", ToolbarStyle::Arc),
        ] {
            let s = Settings::default()
                .merged(&json!({ "annotation": { "toolbarStyle": name } }))
                .unwrap();
            assert_eq!(s.annotation.toolbar_style, style);
            assert_eq!(
                serde_json::to_value(&s).unwrap()["annotation"]["toolbarStyle"],
                name
            );
        }
        assert!(
            Settings::default()
                .merged(&json!({ "annotation": { "toolbarStyle": "round" } }))
                .is_err()
        );
    }
}

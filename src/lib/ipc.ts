// Typed wrappers around Tauri IPC. All frontend code talks to Rust through this
// file only, so tests can replace it with `vi.mock("../lib/ipc")`.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type ImageFormat = "png" | "jpg";
export type HistoryRetention = "days7" | "days30" | "last100" | "forever";

export interface Settings {
  shortcuts: {
    captureRegion: string;
    captureScrolling: string;
    record: string;
    openHistory: string;
  };
  saving: {
    /** `null` means the platform default folder. */
    directory: string | null;
    format: ImageFormat;
  };
  history: {
    enabled: boolean;
    retention: HistoryRetention;
  };
  recording: {
    fps: number;
  };
  advanced: {
    showDockIcon: boolean;
    debugLatencyOverlay: boolean;
  };
}

/**
 * Recursive partial, used for `setSettings`. `null` resets a nullable field.
 * Shortcuts are changed with `registerHotkey` instead.
 */
export type SettingsPatch = {
  [K in Exclude<keyof Settings, "shortcuts">]?: Partial<Settings[K]>;
};

export type HotkeyAction = "capture_region" | "capture_scrolling" | "record" | "open_history";

/** One row of Settings → Shortcuts. */
export interface HotkeyStatus {
  action: HotkeyAction;
  label: string;
  combo: string;
  defaultCombo: string;
  /** Set when the stored combo could not be registered at start-up. */
  error: string | null;
}

export type MainTab = "history" | "settings";

export function getSettings(): Promise<Settings> {
  return invoke<Settings>("get_settings");
}

/** Apply a partial update. Resolves with the full new settings. */
export function setSettings(patch: SettingsPatch): Promise<Settings> {
  return invoke<Settings>("set_settings", { patch });
}

/** Rust asks the main window to switch tab (tray menu, hotkeys). */
export function onNavigate(handler: (tab: MainTab) => void): Promise<UnlistenFn> {
  return listen<MainTab>("navigate", (event) => handler(event.payload));
}

export function getHotkeys(): Promise<HotkeyStatus[]> {
  return invoke<HotkeyStatus[]>("get_hotkeys");
}

/**
 * Register a new combo for an action and save it. Also resumes paused hotkeys.
 * Rejects with a human-readable message (invalid, already used, refused by the OS).
 */
export function registerHotkey(action: HotkeyAction, combo: string): Promise<HotkeyStatus[]> {
  return invoke<HotkeyStatus[]>("register_hotkey", { action, combo });
}

/** Pause global hotkeys while a shortcut field records a new combo. */
export function pauseHotkeys(paused: boolean): Promise<void> {
  return invoke<void>("pause_hotkeys", { paused });
}

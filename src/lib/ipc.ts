// Typed wrappers around Tauri IPC. All frontend code talks to Rust through this
// file only, so tests can replace it with `vi.mock("../lib/ipc")`.
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

export type ImageFormat = "png" | "jpg";
export type HistoryRetention = "days7" | "days30" | "last100" | "forever";
/** Overlay toolbar style (Settings → Toolbar). */
export type ToolbarStyle = "radial" | "island" | "arc";

export interface Settings {
  shortcuts: {
    captureRegion: string;
    captureScrolling: string;
    record: string;
    captureText: string;
    captureWindow: string;
    openHistory: string;
  };
  saving: {
    /** `null` means the platform default folder. */
    directory: string | null;
    format: ImageFormat;
    /** 1–100, JPG only. */
    jpgQuality: number;
    /** Also copy to the clipboard after saving. */
    alsoCopy: boolean;
    /** Save / copy screenshots of Retina (high-DPI) displays at standard size. */
    standardSize: boolean;
  };
  history: {
    enabled: boolean;
    retention: HistoryRetention;
  };
  recording: {
    /** Frames per second, 5–30. */
    fps: number;
    /** Stops by itself after this many seconds, 5–300. */
    maxSeconds: number;
    /** Wider recordings are scaled down to this width, 320–3840 px. */
    maxWidth: number;
  };
  annotation: {
    /** Last-used style per tool, in logical pixels. */
    tools: Partial<Record<string, ToolStyle>>;
    includeRulersInExport: boolean;
    toolbarStyle: ToolbarStyle;
  };
  appearance: {
    /** `#rrggbb`; `null` is Freezr's default blue. */
    accent: string | null;
  };
  advanced: {
    showDockIcon: boolean;
    debugLatencyOverlay: boolean;
  };
}

export interface ToolStyle {
  color: string;
  width: number;
  fontSize: number;
}

/**
 * Recursive partial, used for `setSettings`. `null` resets a nullable field.
 * Shortcuts are changed with `registerHotkey` instead.
 */
export type SettingsPatch = {
  [K in Exclude<keyof Settings, "shortcuts">]?: Partial<Settings[K]>;
};

export type HotkeyAction =
  | "capture_region"
  | "capture_scrolling"
  | "record"
  | "capture_text"
  | "capture_window"
  | "open_history";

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
/** Settings → Appearance changed the accent colour (all windows). */
export function onAccentChanged(handler: (accent: string | null) => void): Promise<UnlistenFn> {
  return listen<string | null>("accent-changed", (event) => handler(event.payload));
}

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

// ---------------------------------------------------------------------------
// Capture (step 03)

/** Sent with `capture-ready`; the pixels come from `frameUrl`. */
export interface FrameMeta {
  session: number;
  displayId: number;
  /** Frame size in device pixels. */
  width: number;
  height: number;
  scaleFactor: number;
  /** Settings → Advanced → "Show capture latency". */
  showLatency: boolean;
  /**
   * macOS: the frame is already on screen as a native image below this
   * transparent webview, so the overlay must not fetch or draw it.
   */
  drawnNatively: boolean;
  /**
   * Started with the scrolling-capture hotkey: confirming the selection
   * enters scroll mode instead of the editor.
   */
  scrolling: boolean;
  /** Started with the record hotkey: confirming the selection records it. */
  recording: boolean;
  /** Started with the "Copy text" hotkey: the text on the screen can be selected. */
  text: boolean;
  /** Started with the "Capture window" hotkey: a click picks a window. */
  window: boolean;
}

/**
 * URL of the raw RGBA bytes of a frozen frame. Custom protocols are
 * `freezr://localhost/…` on macOS and `http://freezr.localhost/…` on Windows.
 */
export function frameUrl(
  displayId: number,
  session: number,
  userAgent: string = navigator.userAgent,
): string {
  const base = /Windows/i.test(userAgent) ? "http://freezr.localhost" : "freezr://localhost";
  return `${base}/frame/${displayId}?v=${session}`;
}

export function startCapture(): Promise<void> {
  return invoke<void>("start_capture");
}

export function cancelCapture(): Promise<void> {
  return invoke<void>("cancel_capture");
}

export function getFrozenFrame(displayId: number): Promise<FrameMeta | null> {
  return invoke<FrameMeta | null>("get_frozen_frame", { displayId });
}

/** App windows on one display at freeze time (SPEC F13), device pixels, front to back. */
export interface WindowRects {
  session: number;
  displayId: number;
  rects: { x: number; y: number; width: number; height: number }[];
}

/** Window rectangles for an overlay that loaded after `window-rects` was sent. */
export function getWindowRects(displayId: number): Promise<WindowRects | null> {
  return invoke<WindowRects | null>("get_window_rects", { displayId });
}

/** The overlay drew its frame; Rust shows the window. */
export function overlayReady(displayId: number, session: number): Promise<void> {
  return invoke<void>("overlay_ready", { displayId, session });
}

/** How long the overlay spent on its frame (logged by Rust). */
export interface OverlayTimings {
  /** capture-ready received → bytes downloaded. */
  fetchMs: number;
  /** putImageData. */
  drawMs: number;
}

/** First visible paint. Resolves with hotkey → paint latency in ms. */
export function overlayPainted(
  displayId: number,
  session: number,
  timings: OverlayTimings,
): Promise<number | null> {
  return invoke<number | null>("overlay_painted", { displayId, session, timings });
}

/** The overlay could not show its frame: Rust cancels and shows the error. */
export function overlayFailed(message: string): Promise<void> {
  return invoke<void>("overlay_failed", { message });
}

/** The app version (shared by package.json, Cargo.toml and tauri.conf.json). */
export function appVersion(): Promise<string> {
  return getVersion();
}

/** Open the GitHub Releases page in the browser (a fixed address, set in Rust). */
export function openReleasesPage(): Promise<void> {
  return invoke<void>("open_releases_page");
}

export function openScreenRecordingSettings(): Promise<void> {
  return invoke<void>("open_screen_recording_settings");
}

/** Welcome window: Screen Recording permission ("notNeeded" on Windows). */
export type ScreenPermission = "granted" | "denied" | "notNeeded";

export function screenPermission(): Promise<ScreenPermission> {
  return invoke<ScreenPermission>("screen_permission");
}

/** Shows the macOS prompt the first time; returns the state right after. */
export function requestScreenPermission(): Promise<ScreenPermission> {
  return invoke<ScreenPermission>("request_screen_permission");
}

/** Closes the calling window (welcome and permission windows only). */
export function closeWindow(): Promise<void> {
  return invoke<void>("close_window");
}

export function restartApp(): Promise<void> {
  return invoke<void>("restart_app");
}

/** Events sent to this window only (overlays get per-display events). */
export function onWindowEvent<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  return getCurrentWebviewWindow().listen<T>(event, (e) => handler(e.payload));
}

/** Capture failed (shown as a banner in the main window). */
export function onCaptureError(handler: (message: string) => void): Promise<UnlistenFn> {
  return listen<string>("capture-error", (event) => handler(event.payload));
}

/** A selection drag started on this display; Rust tells the other overlays. */
export function claimSelection(displayId: number): Promise<void> {
  return invoke<void>("claim_selection", { displayId });
}

/** Copy text to the clipboard (colour picker). */
export function copyText(text: string): Promise<void> {
  return invoke<void>("copy_text", { text });
}

// ---------------------------------------------------------------------------
// Output (step 06). The flattened image travels as a raw binary body (RGBA),
// never as base64 JSON; size and display go in headers.

/** Tightly packed RGBA pixels. */
export interface RawImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

function imageRequest(image: RawImage, displayId: number, extra: Record<string, string> = {}) {
  const bytes = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  const headers = {
    "x-width": String(image.width),
    "x-height": String(image.height),
    "x-display": String(displayId),
    ...extra,
  };
  return { bytes, headers };
}

/** Copy to the clipboard. On success Rust closes the overlay and shows a toast. */
export function copyImage(image: RawImage, displayId: number): Promise<void> {
  const { bytes, headers } = imageRequest(image, displayId);
  return invoke<void>("copy_image", bytes, { headers });
}

/**
 * Recognise the text in the image and copy it (SPEC F12). On success Rust
 * closes the overlay and shows "Text copied"; with no text it rejects with a
 * message and the overlay stays open.
 */
export function copyImageText(image: RawImage, displayId: number): Promise<void> {
  const { bytes, headers } = imageRequest(image, displayId);
  return invoke<void>("copy_image_text", bytes, { headers });
}

/** A recognised word and its box, in device pixels of the frame. */
export interface OcrWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The words on a frozen screen, by row in reading order (empty: no text). */
export function recognizeWords(image: RawImage, displayId: number): Promise<OcrWord[][]> {
  const { bytes, headers } = imageRequest(image, displayId);
  return invoke<OcrWord[][]>("recognize_words", bytes, { headers });
}

/**
 * The words on the whole frozen display, read in Rust from the captured frame
 * (started when the screen froze). `null` when Rust does not hold the frame:
 * send the pixels with {@link recognizeWords} instead.
 */
export function recognizeScreenWords(displayId: number): Promise<OcrWord[][] | null> {
  return invoke<OcrWord[][] | null>("recognize_screen_words", { displayId });
}

/**
 * Copy text selected on the frozen screen. `image` is the area around it,
 * recorded in History. On success Rust closes the overlay ("Text copied").
 */
export function copySelectedText(text: string, image: RawImage, displayId: number): Promise<void> {
  const { bytes, headers } = imageRequest(image, displayId, {
    "x-text": encodeURIComponent(text),
  });
  return invoke<void>("copy_selected_text", bytes, { headers });
}

/**
 * Save to the configured folder, or ask for a path first (`saveAs`).
 * Resolves with the saved path, or `null` when the dialog was cancelled.
 * On success Rust closes the overlay and shows a toast with "Show".
 */
export function saveImage(
  image: RawImage,
  displayId: number,
  saveAs = false,
): Promise<string | null> {
  const { bytes, headers } = imageRequest(image, displayId, saveAs ? { "x-save-as": "1" } : {});
  return invoke<string | null>("save_image", bytes, { headers });
}

/** Folder used when Settings → Saving has none set (`~/Pictures/Freezr`). */
export function defaultSaveFolder(): Promise<string> {
  return invoke<string>("default_save_folder");
}

/** Reveal a saved file in Finder / Explorer (toast "Show"). */
export function revealFile(path: string): Promise<void> {
  return invoke<void>("reveal_file", { path });
}

export interface ToastPayload {
  message: string;
  revealPath: string | null;
}

/** Native folder picker (Settings → Saving). `null` when cancelled. */
export async function pickFolder(defaultPath?: string): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const chosen = await open({
    directory: true,
    multiple: false,
    defaultPath,
    title: "Save screenshots to",
  });
  return typeof chosen === "string" ? chosen : null;
}

// ---------------------------------------------------------------------------
// Scrolling capture (step 07)

/** A region of one display's frame, in device pixels. */
export interface ScrollRegion {
  displayId: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScrollPreview {
  version: number;
  width: number;
  height: number;
}

/** Sent to the scroll panel with `scroll-status`. */
export interface ScrollStatus {
  /** Frames in the result (0 until the first frame is taken). */
  steps: number;
  /** Stitched size so far, device pixels. */
  width: number;
  height: number;
  maxHeight: number;
  /** A capture or stitch is running. */
  busy: boolean;
  message: string | null;
  error: boolean;
  preview: ScrollPreview | null;
  /** Space / Backspace / Enter / Esc work globally (else: use the buttons). */
  keysOk: boolean;
  scaleFactor: number;
}

/** The finished image; pixels at `scrollUrl("result", version)`. */
export interface StitchedMeta {
  version: number;
  displayId: number;
  width: number;
  height: number;
  scaleFactor: number;
}

/** Raw RGBA of the panel preview or of the finished image. */
export function scrollUrl(
  kind: "preview" | "result",
  version: number,
  userAgent: string = navigator.userAgent,
): string {
  const base = /Windows/i.test(userAgent) ? "http://freezr.localhost" : "freezr://localhost";
  return `${base}/scroll/${kind}?v=${version}`;
}

/** Leave the overlay and enter scroll mode. Rejects with a human message. */
export function startScrollingCapture(region: ScrollRegion): Promise<void> {
  return invoke<void>("start_scrolling_capture", { region });
}

export function captureScrollStep(): Promise<void> {
  return invoke<void>("capture_scroll_step");
}

export function undoScrollStep(): Promise<void> {
  return invoke<void>("undo_scroll_step");
}

export function finishScrollingCapture(): Promise<void> {
  return invoke<void>("finish_scrolling_capture");
}

export function cancelScrollingCapture(): Promise<void> {
  return invoke<void>("cancel_scrolling_capture");
}

export function getScrollStatus(): Promise<ScrollStatus | null> {
  return invoke<ScrollStatus | null>("get_scroll_status");
}

export function getStitchedImage(): Promise<StitchedMeta | null> {
  return invoke<StitchedMeta | null>("get_stitched_image");
}

/** The editor drew the image: Rust frees its copy. */
export function releaseStitchedImage(version: number): Promise<void> {
  return invoke<void>("release_stitched_image", { version });
}

/** Close the scrolling capture editor without saving. */
export function closeScrollEditor(): Promise<void> {
  return invoke<void>("close_scroll_editor");
}

/** The scrolling-capture hotkey was pressed while the overlay is open. */
export function onScrollHotkey(handler: () => void): Promise<UnlistenFn> {
  return listen<null>("scroll-hotkey", () => handler());
}

// ---------------------------------------------------------------------------
// GIF recording (step 08)

export type RecordPhase = "idle" | "starting" | "recording" | "encoding" | "ready" | "failed";

/** The encoded GIF; the file is at `recordingUrl(version)`. */
export interface RecordResult {
  version: number;
  width: number;
  height: number;
  /** File size in bytes. */
  bytes: number;
  durationMs: number;
  frames: number;
}

/** Sent with `recording-status` to the control and result windows. */
export interface RecordStatus {
  phase: RecordPhase;
  /** Recording time so far (updated about once a second). */
  elapsedMs: number;
  maxMs: number;
  /** Encoding progress. */
  done: number;
  total: number;
  result: RecordResult | null;
  /** Notice (maximum length reached) or error text. */
  message: string | null;
}

/** Sent with `recording-progress` while encoding. */
export interface RecordProgress {
  done: number;
  total: number;
}

/** URL of the encoded GIF. */
export function recordingUrl(version: number, userAgent: string = navigator.userAgent): string {
  const base = /Windows/i.test(userAgent) ? "http://freezr.localhost" : "freezr://localhost";
  return `${base}/rec/result.gif?v=${version}`;
}

/** Leave the overlay and record `region`. Rejects with a human message. */
export function startRecording(region: ScrollRegion, options?: { fps?: number }): Promise<void> {
  return invoke<void>("start_recording", { region, options: options ?? null });
}

/** Stop and encode. */
export function stopRecording(): Promise<void> {
  return invoke<void>("stop_recording");
}

/** Discard: stop without saving, or drop the finished GIF. Temp files are deleted. */
export function cancelRecording(): Promise<void> {
  return invoke<void>("cancel_recording");
}

export function getRecordingStatus(): Promise<RecordStatus> {
  return invoke<RecordStatus>("get_recording_status");
}

/** Save to the save folder, or ask for a path first. `null` when the dialog was cancelled. */
export function saveRecording(saveAs: boolean): Promise<string | null> {
  return invoke<string | null>("save_recording", { saveAs });
}

/** Put the GIF file on the clipboard. */
export function copyRecordingFile(): Promise<void> {
  return invoke<void>("copy_recording_file");
}

/** The record hotkey was pressed while the overlay is open. */
export function onRecordHotkey(handler: () => void): Promise<UnlistenFn> {
  return listen<null>("record-hotkey", () => handler());
}

/** The "Copy text" hotkey while an overlay is open: copy the selection's text. */
export function onTextHotkey(handler: () => void): Promise<UnlistenFn> {
  return listen<null>("text-hotkey", () => handler());
}

/** The "Capture window" hotkey while an overlay is open: pick a window. */
export function onWindowHotkey(handler: () => void): Promise<UnlistenFn> {
  return listen<null>("window-hotkey", () => handler());
}

// ---------------------------------------------------------------------------
// History (step 09)

export type HistoryKind = "image" | "scroll" | "gif";

export interface HistoryItem {
  id: number;
  /** Unix time in milliseconds. */
  createdAt: number;
  kind: HistoryKind;
  width: number;
  height: number;
  fileSize: number;
  /** Relative to the history folder; load it with `historyUrl`. */
  historyPath: string;
  /** Where the user saved it, if they did. */
  savedPath: string | null;
  /** Relative to the history folder; load it with `historyUrl`. */
  thumbPath: string;
}

export interface HistoryQuery {
  /** `null` lists every kind ("All"). */
  kind: HistoryKind | null;
  /** Date / time words; empty matches everything. */
  query: string;
  offset: number;
  limit: number;
}

export interface HistoryPage {
  items: HistoryItem[];
  total: number;
}

export interface HistoryUsage {
  bytes: number;
  count: number;
}

/** Sent with `history-changed`. */
export interface HistoryChanged {
  added?: number;
  removed?: number[];
}

/** URL of a history file or thumbnail (served by Rust, never base64). */
export function historyUrl(relativePath: string, userAgent: string = navigator.userAgent): string {
  const base = /Windows/i.test(userAgent) ? "http://freezr.localhost" : "freezr://localhost";
  const path = relativePath.split("/").map(encodeURIComponent).join("/");
  return `${base}/history/${path}`;
}

export function historyList(query: HistoryQuery): Promise<HistoryPage> {
  return invoke<HistoryPage>("history_list", { query });
}

export function historyUsage(): Promise<HistoryUsage> {
  return invoke<HistoryUsage>("history_usage");
}

/** Hide items at once. Resolves with the ids that were hidden. */
export function historyDelete(ids: number[]): Promise<number[]> {
  return invoke<number[]>("history_delete", { ids });
}

export function historyUndoDelete(ids: number[]): Promise<number[]> {
  return invoke<number[]>("history_undo_delete", { ids });
}

/** The Undo time is over: remove the files. */
export function historyPurge(ids: number[]): Promise<void> {
  return invoke<void>("history_purge", { ids });
}

export function historyClear(): Promise<void> {
  return invoke<void>("history_clear");
}

/** Images go on the clipboard as image data, GIFs as a file. */
export function historyCopy(id: number): Promise<void> {
  return invoke<void>("history_copy", { id });
}

/** Copy the text in a stored capture (SPEC F12). */
export function historyCopyText(id: number): Promise<void> {
  return invoke<void>("history_copy_text", { id });
}

/** One item: file dialog; several: folder dialog. Resolves with the number saved (0 = cancelled). */
export function historySaveAs(ids: number[]): Promise<number> {
  return invoke<number>("history_save_as", { ids });
}

export function historyReveal(id: number): Promise<void> {
  return invoke<void>("history_reveal", { id });
}

/** Open the image in the editor window as a new capture. */
export function historyOpenInEditor(id: number): Promise<void> {
  return invoke<void>("history_open_in_editor", { id });
}

/** Start a native file drag of the item (call on mouse drag). */
export function historyStartDrag(id: number): Promise<void> {
  return invoke<void>("history_start_drag", { id });
}

export function onHistoryChanged(handler: (change: HistoryChanged) => void): Promise<UnlistenFn> {
  return listen<HistoryChanged>("history-changed", (event) => handler(event.payload));
}

// Stand-in for src/lib/ipc.ts in the browser harness (no Tauri). It serves a
// generated fixture frame, sends `capture-ready` like Rust does, and records
// every call in `window.__ipc` so Playwright can assert on them.
import type {
  FrameMeta,
  OverlayTimings,
  RawImage,
  Settings,
  SettingsPatch,
} from "../../src/lib/ipc";

export type { FrameMeta, OverlayTimings };

type Handler = (payload: unknown) => void;

interface IpcLog {
  calls: { name: string; args: unknown[] }[];
  emit: (event: string, payload: unknown) => void;
  /** Last image sent to copyImage / saveImage (for pixel checks). */
  lastImage: RawImage | null;
  /** Make the next call of a command fail with this message. */
  failNext: Record<string, string>;
}

declare global {
  interface Window {
    __ipc: IpcLog;
  }
}

const handlers = new Map<string, Handler>();
const scale = window.devicePixelRatio || 1;
const width = Math.round(window.innerWidth * scale);
const height = Math.round(window.innerHeight * scale);
const SESSION = 1;

/** Fixture: four coloured quadrants and a 1-device-pixel grid every 50 px. */
function fixture(): string {
  const bytes = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const grid = x % 50 === 0 || y % 50 === 0;
      const left = x < width / 2;
      const top = y < height / 2;
      bytes[i] = grid ? 255 : left ? 220 : 40;
      bytes[i + 1] = grid ? 255 : top ? 200 : 60;
      bytes[i + 2] = grid ? 255 : left === top ? 60 : 220;
      bytes[i + 3] = 255;
    }
  }
  return URL.createObjectURL(new Blob([bytes]));
}
const FRAME_URL = fixture();

window.__ipc = {
  calls: [],
  emit: (event, payload) => handlers.get(event)?.(payload),
  lastImage: null,
  failNext: {},
};

function record(name: string, ...args: unknown[]) {
  window.__ipc.calls.push({ name, args });
}

export const META: FrameMeta = {
  session: SESSION,
  displayId: 1,
  width,
  height,
  scaleFactor: scale,
  showLatency: false,
  drawnNatively: false,
  scrolling: false,
  recording: false,
};

export function frameUrl(): string {
  return FRAME_URL;
}

export async function getFrozenFrame(): Promise<FrameMeta | null> {
  record("getFrozenFrame");
  return null;
}

export async function onWindowEvent<T>(event: string, handler: (payload: T) => void) {
  handlers.set(event, handler as Handler);
  if (event === "capture-ready") setTimeout(() => handler(META as T), 0);
  // Like Tauri, unlisten removes only this listener (StrictMode mounts twice).
  return () => {
    if (handlers.get(event) === handler) handlers.delete(event);
  };
}

export async function overlayReady(...args: unknown[]) {
  record("overlayReady", ...args);
}

export async function overlayPainted(...args: unknown[]): Promise<number | null> {
  record("overlayPainted", ...args);
  return 1;
}

export async function overlayFailed(...args: unknown[]) {
  record("overlayFailed", ...args);
}

export async function cancelCapture() {
  record("cancelCapture");
}

export async function claimSelection(...args: unknown[]) {
  record("claimSelection", ...args);
}

const settings: Settings = {
  shortcuts: {
    captureRegion: "CmdOrCtrl+Shift+X",
    captureScrolling: "Alt+Shift+S",
    record: "Alt+Shift+R",
    openHistory: "Alt+Shift+H",
  },
  saving: { directory: null, format: "png", jpgQuality: 90, alsoCopy: false, standardSize: false },
  history: { enabled: true, retention: "days30" },
  recording: { fps: 12, maxSeconds: 60, maxWidth: 1280 },
  annotation: { tools: {}, includeRulersInExport: true },
  advanced: { showDockIcon: false, debugLatencyOverlay: false },
};

export async function getSettings(): Promise<Settings> {
  record("getSettings");
  return structuredClone(settings);
}

export async function setSettings(patch: SettingsPatch): Promise<Settings> {
  record("setSettings", patch);
  return structuredClone(settings);
}

export async function copyText(text: string) {
  record("copyText", text);
}

/** Like Rust: record the image, fail if asked, else close the overlay. */
async function output(name: string, image: RawImage, ...args: unknown[]) {
  window.__ipc.lastImage = image;
  record(name, { width: image.width, height: image.height, bytes: image.data.length }, ...args);
  const failure = window.__ipc.failNext[name];
  if (failure) {
    delete window.__ipc.failNext[name];
    throw failure;
  }
  handlers.get("capture-cancelled")?.(null);
}

export async function copyImage(image: RawImage, displayId: number) {
  await output("copyImage", image, displayId);
}

export async function saveImage(image: RawImage, displayId: number, saveAs = false) {
  await output("saveImage", image, displayId, saveAs);
  return "/Users/test/Pictures/Freezr/snap_2026-01-01_00-00-00.png";
}

export async function startScrollingCapture(region: unknown) {
  record("startScrollingCapture", region);
}

export async function onScrollHotkey(handler: () => void) {
  const h: Handler = () => handler();
  handlers.set("scroll-hotkey", h);
  return () => {
    if (handlers.get("scroll-hotkey") === h) handlers.delete("scroll-hotkey");
  };
}

// --- Scrolling capture editor (`/?view=scroll-editor`) ---------------------

/** Tall stitched fixture: 800 x 3000 CSS pixels at the page's device scale. */
export const TALL = { width: Math.round(800 * scale), height: Math.round(3000 * scale) };

/** Fixture colour of the tall image: a band colour every 100 device rows. */
export function tallColor(x: number, y: number): [number, number, number] {
  const band = Math.floor(y / 100);
  return [(band * 37) % 256, (band * 91 + x) % 256 >= 128 ? 200 : 120, 90];
}

function tallFixture(): string {
  const bytes = new Uint8ClampedArray(TALL.width * TALL.height * 4);
  for (let y = 0; y < TALL.height; y++) {
    for (let x = 0; x < TALL.width; x++) {
      const i = (y * TALL.width + x) * 4;
      const [r, g, b] = tallColor(x, y);
      bytes[i] = r;
      bytes[i + 1] = g;
      bytes[i + 2] = b;
      bytes[i + 3] = 255;
    }
  }
  return URL.createObjectURL(new Blob([bytes]));
}
let tallUrl: string | null = null;

export function scrollUrl(): string {
  tallUrl ??= tallFixture();
  return tallUrl;
}

export async function getStitchedImage() {
  record("getStitchedImage");
  return { version: 1, displayId: 1, width: TALL.width, height: TALL.height, scaleFactor: scale };
}

export async function releaseStitchedImage(version: number) {
  record("releaseStitchedImage", version);
}

export async function closeScrollEditor() {
  record("closeScrollEditor");
}

// --- Scroll panel (`/?view=scroll-panel`) ------------------------------------

export async function getScrollStatus() {
  record("getScrollStatus");
  return {
    steps: 3,
    width: 3290,
    height: 4210,
    maxHeight: 15197,
    busy: false,
    message: "No overlap found. Scroll back a little and press Space again.",
    error: true,
    preview: null,
    keysOk: true,
    scaleFactor: 2,
  };
}

export async function captureScrollStep() {
  record("captureScrollStep");
}

export async function undoScrollStep() {
  record("undoScrollStep");
}

export async function finishScrollingCapture() {
  record("finishScrollingCapture");
}

export async function cancelScrollingCapture() {
  record("cancelScrollingCapture");
}

// --- GIF recording (step 08; `/?view=rec-control`, `/?view=rec-result`) ------

export async function startRecording(region: unknown, options?: unknown) {
  record("startRecording", region, options ?? null);
}

export async function onRecordHotkey(handler: () => void) {
  const h: Handler = () => handler();
  handlers.set("record-hotkey", h);
  return () => {
    if (handlers.get("record-hotkey") === h) handlers.delete("record-hotkey");
  };
}

/** A 1 x 1 GIF, so the preview <img> loads in the plain browser. */
export function recordingUrl(): string {
  return "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
}

export async function getRecordingStatus() {
  record("getRecordingStatus");
  const view = new URLSearchParams(location.search).get("view");
  if (view === "rec-result") {
    return {
      phase: "ready",
      elapsedMs: 10_200,
      maxMs: 60_000,
      done: 37,
      total: 37,
      message: "Recording stopped at the 60 s limit.",
      result: {
        version: 1,
        width: 800,
        height: 600,
        bytes: 1_468_006,
        durationMs: 10_200,
        frames: 37,
      },
    };
  }
  return {
    phase: "recording",
    elapsedMs: 59_000,
    maxMs: 300_000,
    done: 0,
    total: 0,
    message: null,
    result: null,
  };
}

export async function stopRecording() {
  record("stopRecording");
}

export async function cancelRecording() {
  record("cancelRecording");
}

export async function saveRecording(saveAs: boolean) {
  record("saveRecording", saveAs);
  return "/Users/test/Pictures/Freezr/rec_2026-01-01_00-00-00.gif";
}

export async function copyRecordingFile() {
  record("copyRecordingFile");
}

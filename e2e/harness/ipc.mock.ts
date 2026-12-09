// Stand-in for src/lib/ipc.ts in the browser harness (no Tauri). It serves a
// generated fixture frame, sends `capture-ready` like Rust does, and records
// every call in `window.__ipc` so Playwright can assert on them.
import type {
  FrameMeta,
  HistoryItem,
  HistoryQuery,
  MainTab,
  OverlayTimings,
  RawImage,
  Settings,
  ToolbarStyle,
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
let FRAME_URL = fixture();

/**
 * `?frame=<url>`: use a picture as the frozen frame instead of the fixture
 * (README screenshot, e2e/readme-shot.spec.ts). It is scaled to the window.
 * `capture-ready` waits until it is loaded.
 */
async function pictureFrame(url: string): Promise<string> {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0, width, height);
  return URL.createObjectURL(new Blob([ctx.getImageData(0, 0, width, height).data]));
}
const pictureUrl = new URLSearchParams(location.search).get("frame");
const frameLoaded: Promise<void> = pictureUrl
  ? pictureFrame(pictureUrl).then((url) => void (FRAME_URL = url))
  : Promise.resolve();

window.__ipc = {
  calls: [],
  emit: (event, payload) => {
    if (event === "text-hotkey") for (const h of [...textHotkeyHandlers]) h();
    else handlers.get(event)?.(payload);
  },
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
  text: false,
  window: false,
};

export function frameUrl(): string {
  return FRAME_URL;
}

/**
 * `?windows=1`: two app windows at freeze time (device pixels, front first):
 * a small one in front of a large one. Without it there are none.
 */
export const FIXTURE_WINDOWS = [
  { x: 400, y: 300, width: 800, height: 600 },
  { x: 200, y: 200, width: 1600, height: 1000 },
];

/** README screenshots: boxes measured on the demo page (set with an init script). */
const demo = window as unknown as {
  __demoWords?: { text: string; x: number; y: number; width: number; height: number }[][];
  __demoWindows?: { x: number; y: number; width: number; height: number }[];
};

export async function getWindowRects(displayId: number) {
  record("getWindowRects", displayId);
  if (demo.__demoWindows) return { session: SESSION, displayId, rects: demo.__demoWindows };
  if (new URLSearchParams(location.search).get("windows") !== "1") return null;
  return { session: SESSION, displayId, rects: FIXTURE_WINDOWS };
}

export async function getFrozenFrame(): Promise<FrameMeta | null> {
  record("getFrozenFrame");
  return null;
}

export async function onWindowEvent<T>(event: string, handler: (payload: T) => void) {
  handlers.set(event, handler as Handler);
  if (event === "capture-ready") void frameLoaded.then(() => handler(META as T));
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
    captureText: "Alt+Shift+T",
    captureWindow: "Alt+Shift+W",
    record: "Alt+Shift+R",
    openHistory: "Alt+Shift+H",
  },
  saving: { directory: null, format: "png", jpgQuality: 90, alsoCopy: false, standardSize: false },
  history: {
    enabled: new URLSearchParams(location.search).get("fixture") !== "off",
    retention: "days30",
  },
  recording: { fps: 12, maxSeconds: 60, maxWidth: 1280 },
  annotation: {
    tools: {},
    includeRulersInExport: true,
    // `?toolbar=arc|radial` picks a toolbar style; the bar (island) by default.
    toolbarStyle:
      (new URLSearchParams(location.search).get("toolbar") as ToolbarStyle | null) ?? "island",
  },
  appearance: { accent: null },
  advanced: { showDockIcon: false, debugLatencyOverlay: false },
};

export async function getSettings(): Promise<Settings> {
  record("getSettings");
  return structuredClone(settings);
}

export async function setSettings(patch: SettingsPatch): Promise<Settings> {
  record("setSettings", patch);
  if (patch.history) Object.assign(settings.history, patch.history);
  if (patch.annotation) Object.assign(settings.annotation, patch.annotation);
  if (patch.appearance && patch.appearance.accent !== settings.appearance.accent) {
    // Like Rust: every window hears about a new accent colour.
    settings.appearance.accent = patch.appearance.accent ?? null;
    handlers.get("accent-changed")?.(settings.appearance.accent);
  }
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

export async function copyImageText(image: RawImage, displayId: number) {
  await output("copyImageText", image, displayId);
}

/**
 * Words on the screen for "Copy text" mode (device pixels, scale 2):
 * row 1 "Hello world" at CSS y 100–130, row 2 "Second line here" at CSS y 160–190.
 * `?words=none`: no text.
 */
export const FIXTURE_WORDS = [
  [
    { text: "Hello", x: 200, y: 200, width: 180, height: 60 },
    { text: "world", x: 400, y: 200, width: 200, height: 60 },
  ],
  [
    { text: "Second", x: 200, y: 320, width: 240, height: 60 },
    { text: "line", x: 460, y: 320, width: 140, height: 60 },
    { text: "here", x: 620, y: 320, width: 150, height: 60 },
  ],
];

/** `?words=table`: two columns side by side, each line its own entry (as Rust sends them). */
export const TABLE_WORDS = [
  [{ text: "Click", x: 200, y: 200, width: 160, height: 50 }],
  [{ text: "Expected", x: 1000, y: 200, width: 260, height: 50 }],
  [{ text: "once", x: 200, y: 300, width: 140, height: 50 }],
  [{ text: "outlined", x: 1000, y: 300, width: 240, height: 50 }],
  [{ text: "Copy", x: 200, y: 400, width: 140, height: 50 }],
  [{ text: "toolbar", x: 1000, y: 400, width: 220, height: 50 }],
];

export async function recognizeWords(image: RawImage, displayId: number) {
  record("recognizeWords", { width: image.width, height: image.height }, displayId);
  const words = new URLSearchParams(location.search).get("words");
  return words === "none" ? [] : words === "table" ? TABLE_WORDS : FIXTURE_WORDS;
}

/** Whole-screen words read in Rust; `?screenwords=none`: Rust has no frame. */
export async function recognizeScreenWords(displayId: number) {
  record("recognizeScreenWords", displayId);
  if (demo.__demoWords) return demo.__demoWords;
  const params = new URLSearchParams(location.search);
  if (params.get("screenwords") === "none") return null;
  const words = params.get("words");
  return words === "none" ? [] : words === "table" ? TABLE_WORDS : FIXTURE_WORDS;
}

export async function copySelectedText(text: string, image: RawImage, displayId: number) {
  await output("copySelectedText", image, displayId, text);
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

export async function onWindowHotkey(handler: () => void) {
  const h: Handler = () => handler();
  handlers.set("window-hotkey", h);
  return () => {
    if (handlers.get("window-hotkey") === h) handlers.delete("window-hotkey");
  };
}

/** Several components listen (selection layer and editor), like Tauri's `listen`. */
const textHotkeyHandlers = new Set<() => void>();

export async function onTextHotkey(handler: () => void) {
  textHotkeyHandlers.add(handler);
  return () => void textHotkeyHandlers.delete(handler);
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

// --- Main window: History and Settings (step 09; `/?view=history`) -----------
// `&fixture=empty` starts with no items, `&fixture=off` with history turned off.
// Item times are relative to `Date.now()` (tests fix the clock at noon).

const HOTKEYS = [
  ["capture_region", "Capture region", "CmdOrCtrl+Shift+X"],
  ["capture_scrolling", "Scrolling capture", "Alt+Shift+S"],
  ["record", "Record GIF", "Alt+Shift+R"],
  ["capture_text", "Copy text", "Alt+Shift+T"],
  ["capture_window", "Capture window", "Alt+Shift+W"],
  ["open_history", "Open history", "Alt+Shift+H"],
].map(([action, label, combo]) => ({ action, label, combo, defaultCombo: combo, error: null }));

export async function getHotkeys() {
  record("getHotkeys");
  return HOTKEYS;
}

export async function registerHotkey(...args: unknown[]) {
  record("registerHotkey", ...args);
  return [];
}

export async function pauseHotkeys(...args: unknown[]) {
  record("pauseHotkeys", ...args);
}

export async function defaultSaveFolder() {
  return "/Users/test/Pictures/Freezr";
}

export async function pickFolder() {
  return null;
}

export async function onNavigate(handler: (tab: MainTab) => void) {
  const h: Handler = (p) => handler(p as MainTab);
  handlers.set("navigate", h);
  return () => {};
}

export async function onAccentChanged(handler: (accent: string | null) => void) {
  const h: Handler = (p) => handler(p as string | null);
  handlers.set("accent-changed", h);
  return () => {};
}

export async function onCaptureError(handler: (message: string) => void) {
  const h: Handler = (p) => handler(p as string);
  handlers.set("capture-error", h);
  return () => {};
}

const COLORS = ["#d94f3d", "#3d7dd9", "#3db36b", "#d9a43d", "#8e3dd9", "#3dc4d9", "#d93d9b"];
const HOUR = 3_600_000;

/** id, hours before now, kind, size. Noon "now": 3 today, 2 yesterday, 2 on day -3. */
const FIXTURE: [number, number, HistoryItem["kind"], number, number][] = [
  [7, 1, "image", 1280, 720],
  [6, 2.75, "gif", 800, 600],
  [5, 3, "image", 640, 480],
  [4, 14, "scroll", 1200, 4000],
  [3, 26, "image", 1920, 1080],
  [2, 72, "image", 1440, 900],
  [1, 75, "gif", 400, 300],
];

interface MockItem extends HistoryItem {
  deleted: boolean;
}

const fixtureName = new URLSearchParams(location.search).get("fixture");
const history: MockItem[] =
  fixtureName === "empty"
    ? []
    : FIXTURE.map(([id, hours, kind, w, h]) => ({
        id,
        createdAt: Date.now() - hours * HOUR,
        kind,
        width: w,
        height: h,
        fileSize: w * h,
        historyPath: `files/${id}.${kind === "gif" ? "gif" : "png"}`,
        savedPath: null,
        thumbPath: `thumbs/${id}.jpg`,
        deleted: false,
      }));

const images = new Map<string, string>();
function imageFor(id: number, w: number, h: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = COLORS[id % COLORS.length];
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  ctx.font = `${Math.round(h / 3)}px sans-serif`;
  ctx.fillText(String(id), w / 3, (h * 2) / 3);
  return canvas.toDataURL("image/png");
}

export function historyUrl(path: string): string {
  let url = images.get(path);
  if (!url) {
    const id = Number(path.match(/(\d+)\./)?.[1] ?? 0);
    const item = history.find((i) => i.id === id);
    const thumb = path.startsWith("thumbs/");
    const w = thumb ? 320 : Math.min(item?.width ?? 320, 1600);
    const h = Math.round((w * (item?.height ?? 200)) / (item?.width ?? 320));
    url = imageFor(id, w, Math.min(h, thumb ? 640 : 4000));
    images.set(path, url);
  }
  return url;
}

/** Same idea as Rust's search text: date and time words of the local time. */
function searchText(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  const month = d.toLocaleString("en-GB", { month: "short" });
  return `${d.getDate()} ${month} ${d.getFullYear()} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`.toLowerCase();
}

function visible(): MockItem[] {
  return history.filter((i) => !i.deleted).sort((a, b) => b.createdAt - a.createdAt);
}

function strip(i: MockItem): HistoryItem {
  const item: Partial<MockItem> = { ...i };
  delete item.deleted;
  return item as HistoryItem;
}

export async function historyList(q: HistoryQuery) {
  record("historyList", q);
  const words = q.query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = visible().filter(
    (i) =>
      (q.kind === null || i.kind === q.kind) &&
      words.every((w) => searchText(i.createdAt).includes(w)),
  );
  return { items: all.slice(q.offset, q.offset + q.limit).map(strip), total: all.length };
}

export async function historyUsage() {
  record("historyUsage");
  const items = visible();
  return { bytes: items.reduce((n, i) => n + i.fileSize, 0), count: items.length };
}

function changed(payload: unknown) {
  setTimeout(() => handlers.get("history-changed")?.(payload), 0);
}

export async function onHistoryChanged(handler: (payload: unknown) => void) {
  // Main window: HistoryTab and HistorySettings both listen.
  const key = `history-changed`;
  const previous = handlers.get(key);
  const h: Handler = (p) => {
    previous?.(p);
    handler(p);
  };
  handlers.set(key, h);
  return () => {};
}

export async function historyDelete(ids: number[]) {
  record("historyDelete", ids);
  const done = history.filter((i) => ids.includes(i.id) && !i.deleted);
  for (const i of done) i.deleted = true;
  changed({ removed: done.map((i) => i.id) });
  return done.map((i) => i.id);
}

export async function historyUndoDelete(ids: number[]) {
  record("historyUndoDelete", ids);
  const done = history.filter((i) => ids.includes(i.id) && i.deleted);
  for (const i of done) i.deleted = false;
  changed({});
  return done.map((i) => i.id);
}

export async function historyPurge(ids: number[]) {
  record("historyPurge", ids);
  for (const id of ids) {
    const at = history.findIndex((i) => i.id === id && i.deleted);
    if (at >= 0) history.splice(at, 1);
  }
}

export async function historyClear() {
  record("historyClear");
  history.splice(0, history.length);
  changed({});
}

async function historyCall(name: string, ...args: unknown[]) {
  record(name, ...args);
  const failure = window.__ipc.failNext[name];
  if (failure) {
    delete window.__ipc.failNext[name];
    throw failure;
  }
}

export async function historyCopyText(id: number) {
  await historyCall("historyCopyText", id);
}

export async function historyCopy(id: number) {
  await historyCall("historyCopy", id);
}

export async function historySaveAs(ids: number[]) {
  await historyCall("historySaveAs", ids);
  return ids.length;
}

export async function historyReveal(id: number) {
  await historyCall("historyReveal", id);
}

export async function historyOpenInEditor(id: number) {
  await historyCall("historyOpenInEditor", id);
}

export async function historyStartDrag(id: number) {
  await historyCall("historyStartDrag", id);
}

export async function appVersion(): Promise<string> {
  record("appVersion");
  return "0.1.0";
}

export async function openReleasesPage() {
  record("openReleasesPage");
}

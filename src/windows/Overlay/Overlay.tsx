import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { detectPlatform, formatShortcut } from "../../lib/shortcut";
import { ShortcutSheet } from "../../components/ShortcutSheet";
import { OverlayContext, type OverlayServices } from "./context";
import { SelectionLayer } from "./SelectionLayer";
import type { Rect } from "../../editor/types";
import {
  cancelCapture,
  claimSelection,
  getSettings,
  setSettings,
  startScrollingCapture,
  startRecording,
  type Settings,
  type ToolStyle,
  frameUrl,
  getFrozenFrame,
  getWindowRects,
  onWindowEvent,
  overlayFailed,
  overlayPainted,
  overlayReady,
  type FrameMeta,
  type OverlayTimings,
  type WindowRects,
} from "../../lib/ipc";

interface Props {
  displayId: number;
}

/** Fetch the raw RGBA frame and draw it 1:1 in device pixels. */
async function drawFrame(canvas: HTMLCanvasElement, meta: FrameMeta): Promise<OverlayTimings> {
  const t0 = performance.now();
  const response = await fetch(frameUrl(meta.displayId, meta.session));
  if (!response.ok) throw new Error(`frame request failed with status ${response.status}`);
  const bytes = new Uint8ClampedArray(await response.arrayBuffer());
  if (bytes.length !== meta.width * meta.height * 4) {
    throw new Error(`frame has ${bytes.length} bytes, expected ${meta.width * meta.height * 4}`);
  }
  const t1 = performance.now();
  canvas.width = meta.width;
  canvas.height = meta.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2D canvas context");
  ctx.putImageData(new ImageData(bytes, meta.width, meta.height), 0, 0);
  return { fetchMs: t1 - t0, drawMs: performance.now() - t1 };
}

function nextPaint(): Promise<void> {
  // Two frames: the first runs before the paint, the second after it.
  return new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

/**
 * Fullscreen frozen frame for one display. Esc cancels.
 *
 * macOS: Rust shows the frame natively below this transparent webview.
 * Windows: the webview fetches and draws it; Rust shows the window only after
 * `overlayReady`, so an old or empty frame never flashes.
 */
export function Overlay({ displayId }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // macOS: hidden copy of the frame for the loupe (the visible image is native).
  const pixelsRef = useRef<HTMLCanvasElement | null>(null);
  const session = useRef<number | null>(null);
  const [meta, setMeta] = useState<FrameMeta | null>(null);
  const [pixelSource, setPixelSource] = useState<CanvasImageSource | null>(null);
  const [latency, setLatency] = useState<number | null>(null);
  const [clearToken, setClearToken] = useState(0);
  const [windowRects, setWindowRects] = useState<WindowRects | null>(null);
  const [annotation, setAnnotation] = useState<Settings["annotation"] | null>(null);
  const [scrollCombo, setScrollCombo] = useState<string | null>(null);
  const [recordCombo, setRecordCombo] = useState<string | null>(null);
  const [hotkeys, setHotkeys] = useState<Settings["shortcuts"] | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // 3-2-1 before recording starts; Esc cancels it.
  const [countdown, setCountdown] = useState<{ selection: Rect; left: number } | null>(null);
  const [toastMessage, setToastMessage] = useState<{
    text: string;
    kind: "info" | "error";
  } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingStyles = useRef<Record<string, ToolStyle>>({});

  const toast = useCallback((message: string, kind: "info" | "error" = "info") => {
    setToastMessage({ text: message, kind });
    clearTimeout(toastTimer.current);
    // Errors need time to read (and the overlay stays open, SPEC step 06.6).
    toastTimer.current = setTimeout(() => setToastMessage(null), kind === "error" ? 6000 : 2000);
  }, []);

  const services: OverlayServices = useMemo(
    () => ({
      annotation,
      toast,
      isMac: detectPlatform() === "mac",
      displayId,
      scrollShortcut: scrollCombo ? formatShortcut(scrollCombo, detectPlatform()) : undefined,
      recordShortcut: recordCombo ? formatShortcut(recordCombo, detectPlatform()) : undefined,
      windowShortcut: hotkeys?.captureWindow
        ? formatShortcut(hotkeys.captureWindow, detectPlatform())
        : undefined,
      textShortcut: hotkeys?.captureText
        ? formatShortcut(hotkeys.captureText, detectPlatform())
        : undefined,
      startRecord: (selection) => setCountdown((c) => c ?? { selection, left: COUNTDOWN }),
      startScroll: (selection) => {
        startScrollingCapture({
          displayId,
          x: Math.round(selection.x),
          y: Math.round(selection.y),
          width: Math.round(selection.width),
          height: Math.round(selection.height),
        }).catch((err) => toast(String(err), "error"));
      },
      saveToolStyle: (tool, style) => {
        // Debounced: a slider drag or scroll would otherwise write the file many times.
        pendingStyles.current[tool] = style;
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => {
          const tools = pendingStyles.current;
          pendingStyles.current = {};
          setSettings({ annotation: { tools } }).catch((err) =>
            console.error("Could not save the tool style", err),
          );
        }, 400);
      },
      setIncludeRulers: (value) => {
        setSettings({ annotation: { includeRulersInExport: value } }).catch((err) =>
          console.error("Could not save the ruler setting", err),
        );
      },
    }),
    [annotation, toast, displayId, scrollCombo, recordCombo, hotkeys],
  );

  useEffect(() => {
    async function show(next: FrameMeta) {
      const canvas = canvasRef.current;
      if (!canvas || session.current === next.session) return;
      session.current = next.session;
      setLatency(null);
      setPixelSource(null);
      // Remembered tool styles for this capture (cheap; not on the hot path).
      getSettings()
        .then((s) => {
          setAnnotation(s.annotation);
          setScrollCombo(s.shortcuts.captureScrolling);
          setRecordCombo(s.shortcuts.record);
          setHotkeys(s.shortcuts);
        })
        .catch((err) => console.error("Could not load settings", err));
      try {
        let timings: OverlayTimings = { fetchMs: 0, drawMs: 0 };
        if (!next.drawnNatively) {
          timings = await drawFrame(canvas, next);
          if (session.current !== next.session) return; // cancelled meanwhile
          setPixelSource(canvas);
          await overlayReady(displayId, next.session);
        }
        setMeta(next);
        // The window list may have arrived before this overlay listened.
        getWindowRects(displayId)
          .then((w) => {
            if (w && w.session === next.session) setWindowRects(w);
          })
          .catch(() => {});
        await nextPaint();
        const ms = await overlayPainted(displayId, next.session, timings);
        if (next.showLatency && ms !== null && session.current === next.session) setLatency(ms);
      } catch (err) {
        console.error("Overlay could not show the frame", err);
        session.current = null;
        overlayFailed(String(err)).catch(() => {});
      }
    }

    /** macOS: fetch the RGBA copy for the loupe once Rust has made it. */
    async function loadPixels(forSession: number, current: FrameMeta | null) {
      if (!current || !current.drawnNatively || current.session !== forSession) return;
      const canvas = pixelsRef.current ?? document.createElement("canvas");
      pixelsRef.current = canvas;
      try {
        await drawFrame(canvas, current);
        if (session.current === forSession) setPixelSource(canvas);
      } catch (err) {
        // The loupe still shows coordinates without pixels.
        console.error("Could not load frame pixels for the loupe", err);
      }
    }

    function clear() {
      session.current = null;
      setCountdown(null);
      setToastMessage(null);
      setMeta(null);
      setWindowRects(null);
      setLatency(null);
      setPixelSource(null);
      // Shrinking the canvases frees their memory and blanks them for next time.
      for (const canvas of [canvasRef.current, pixelsRef.current]) {
        if (canvas) {
          canvas.width = 1;
          canvas.height = 1;
        }
      }
    }

    let latestMeta: FrameMeta | null = null;
    const unlisteners = [
      onWindowEvent<FrameMeta>("capture-ready", (m) => {
        latestMeta = m;
        void show(m);
      }),
      onWindowEvent<number>("frame-pixels-ready", (s) => void loadPixels(s, latestMeta)),
      onWindowEvent<null>("capture-cancelled", () => {
        latestMeta = null;
        clear();
      }),
      onWindowEvent<number>("selection-claimed", () => setClearToken((t) => t + 1)),
      onWindowEvent<WindowRects>("window-rects", setWindowRects),
    ];
    // This window may have loaded after `capture-ready` was sent.
    getFrozenFrame(displayId)
      .then((m) => {
        if (!m) return;
        latestMeta = m;
        void show(m).then(() => loadPixels(m.session, m));
      })
      .catch((err) => console.error("Could not get the frozen frame", err));

    return () => {
      for (const p of unlisteners) p.then((fn) => fn()).catch(() => {});
    };
  }, [displayId]);

  // Before a frame arrives there is no selection layer; Esc still cancels.
  useEffect(() => {
    if (meta) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [meta]);

  // Countdown: one step a second, then record. Esc goes back to the selection.
  useEffect(() => {
    if (!countdown) return;
    const timer = setTimeout(() => {
      if (countdown.left > 1) {
        setCountdown({ ...countdown, left: countdown.left - 1 });
        return;
      }
      // After "1": record.
      const s = countdown.selection;
      setCountdown(null);
      startRecording({
        displayId,
        x: Math.round(s.x),
        y: Math.round(s.y),
        width: Math.round(s.width),
        height: Math.round(s.height),
      }).catch((err) => toast(String(err), "error"));
    }, 1000);
    function onKeyDown(event: KeyboardEvent) {
      // Before the selection layer sees it (it would also back out one level).
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") setCountdown(null);
    }
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
  }, [countdown, displayId, toast]);

  // `?` opens the shortcuts cheat sheet (not while typing a text annotation).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (event.key !== "?" || target?.closest?.("textarea, input")) return;
      event.preventDefault();
      setSheetOpen(true);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function cancel() {
    cancelCapture().catch((err) => console.error("Could not cancel capture", err));
  }

  return (
    <OverlayContext.Provider value={services}>
      <div className="overlay">
        <canvas ref={canvasRef} className="overlay-frame" aria-label="Frozen screen" />
        {meta && (
          <SelectionLayer
            key={meta.session}
            frame={{ width: meta.width, height: meta.height }}
            scale={meta.scaleFactor}
            pixelSource={pixelSource}
            onCancel={cancel}
            onClaim={() => {
              claimSelection(displayId).catch(() => {});
            }}
            clearToken={clearToken}
            scrollIntent={meta.scrolling}
            recordIntent={meta.recording}
            textIntent={meta.text}
            windowIntent={meta.window}
            windows={windowRects?.session === meta.session ? windowRects.rects : undefined}
          />
        )}
        {countdown && countdown.left > 0 && (
          <Countdown
            selection={countdown.selection}
            scale={meta?.scaleFactor ?? 1}
            left={countdown.left}
          />
        )}
        {sheetOpen && (
          <ShortcutSheet tone="dark" hotkeys={hotkeys} onClose={() => setSheetOpen(false)} />
        )}
        {latency !== null && (
          <div className="latency-badge" role="status">
            Capture latency: {Math.round(latency)} ms
          </div>
        )}
        {toastMessage && (
          <div
            className={toastMessage.kind === "error" ? "toast toast-error" : "toast"}
            role={toastMessage.kind === "error" ? "alert" : "status"}
            aria-live={toastMessage.kind === "error" ? "assertive" : "polite"}
          >
            {toastMessage.text}
          </div>
        )}
      </div>
    </OverlayContext.Provider>
  );
}

/** Seconds of the countdown before recording starts. */
const COUNTDOWN = 3;

/** Big 3-2-1 over the selection; blocks the pointer meanwhile. */
function Countdown({ selection, scale, left }: { selection: Rect; scale: number; left: number }) {
  const css = {
    left: selection.x / scale,
    top: selection.y / scale,
    width: selection.width / scale,
    height: selection.height / scale,
  };
  return (
    <div className="countdown-layer" data-testid="countdown">
      <div className="countdown-box" style={css}>
        <span className="countdown-number" role="status" aria-live="assertive">
          {left}
        </span>
        <span className="countdown-hint">Recording starts… Esc to cancel</span>
      </div>
    </div>
  );
}

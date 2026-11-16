import { useEffect, useRef, useState } from "react";
import { SelectionLayer } from "./SelectionLayer";
import {
  cancelCapture,
  claimSelection,
  frameUrl,
  getFrozenFrame,
  onWindowEvent,
  overlayFailed,
  overlayPainted,
  overlayReady,
  type FrameMeta,
  type OverlayTimings,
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

  useEffect(() => {
    async function show(next: FrameMeta) {
      const canvas = canvasRef.current;
      if (!canvas || session.current === next.session) return;
      session.current = next.session;
      setLatency(null);
      setPixelSource(null);
      try {
        let timings: OverlayTimings = { fetchMs: 0, drawMs: 0 };
        if (!next.drawnNatively) {
          timings = await drawFrame(canvas, next);
          if (session.current !== next.session) return; // cancelled meanwhile
          setPixelSource(canvas);
          await overlayReady(displayId, next.session);
        }
        setMeta(next);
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
      setMeta(null);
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

  function cancel() {
    cancelCapture().catch((err) => console.error("Could not cancel capture", err));
  }

  return (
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
        />
      )}
      {latency !== null && (
        <div className="latency-badge" role="status">
          Capture latency: {Math.round(latency)} ms
        </div>
      )}
    </div>
  );
}

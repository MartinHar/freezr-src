import { useEffect, useRef, useState } from "react";
import {
  cancelCapture,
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
  const session = useRef<number | null>(null);
  const [latency, setLatency] = useState<number | null>(null);

  useEffect(() => {
    async function show(meta: FrameMeta) {
      const canvas = canvasRef.current;
      if (!canvas || session.current === meta.session) return;
      session.current = meta.session;
      setLatency(null);
      try {
        let timings: OverlayTimings = { fetchMs: 0, drawMs: 0 };
        if (!meta.drawnNatively) {
          timings = await drawFrame(canvas, meta);
          if (session.current !== meta.session) return; // cancelled meanwhile
          await overlayReady(displayId, meta.session);
        }
        await nextPaint();
        const ms = await overlayPainted(displayId, meta.session, timings);
        if (meta.showLatency && ms !== null && session.current === meta.session) setLatency(ms);
      } catch (err) {
        console.error("Overlay could not show the frame", err);
        session.current = null;
        overlayFailed(String(err)).catch(() => {});
      }
    }

    function clear() {
      session.current = null;
      setLatency(null);
      const canvas = canvasRef.current;
      // Shrinking the canvas frees its memory and blanks it for next time.
      if (canvas) {
        canvas.width = 1;
        canvas.height = 1;
      }
    }

    const unlisteners = [
      onWindowEvent<FrameMeta>("capture-ready", (meta) => void show(meta)),
      onWindowEvent<null>("capture-cancelled", clear),
    ];
    // This window may have loaded after `capture-ready` was sent.
    getFrozenFrame(displayId)
      .then((meta) => meta && show(meta))
      .catch((err) => console.error("Could not get the frozen frame", err));

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        cancelCapture().catch((err) => console.error("Could not cancel capture", err));
      }
    }
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      for (const p of unlisteners) p.then((fn) => fn()).catch(() => {});
    };
  }, [displayId]);

  return (
    <div className="overlay">
      <canvas ref={canvasRef} className="overlay-frame" aria-label="Frozen screen" />
      {latency !== null && (
        <div className="latency-badge" role="status">
          Capture latency: {Math.round(latency)} ms
        </div>
      )}
    </div>
  );
}

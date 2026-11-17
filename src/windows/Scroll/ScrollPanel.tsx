import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  cancelScrollingCapture,
  captureScrollStep,
  finishScrollingCapture,
  getScrollStatus,
  onWindowEvent,
  scrollUrl,
  undoScrollStep,
  type ScrollStatus,
} from "../../lib/ipc";
import { detectPlatform } from "../../lib/shortcut";

/** Fetch the preview RGBA and draw it into `canvas`. */
async function drawPreview(canvas: HTMLCanvasElement, status: ScrollStatus): Promise<void> {
  const preview = status.preview;
  if (!preview) return;
  const response = await fetch(scrollUrl("preview", preview.version));
  if (!response.ok) throw new Error(`preview request failed with status ${response.status}`);
  const bytes = new Uint8ClampedArray(await response.arrayBuffer());
  if (bytes.length !== preview.width * preview.height * 4) throw new Error("bad preview size");
  canvas.width = preview.width;
  canvas.height = preview.height;
  canvas.getContext("2d")?.putImageData(new ImageData(bytes, preview.width, preview.height), 0, 0);
}

function KeyRow({
  keyLabel,
  label,
  primary,
  disabled,
  onClick,
}: {
  keyLabel: string;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  onClick: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      className={primary ? "sp-key sp-key-primary" : "sp-key"}
      disabled={disabled}
      onClick={onClick}
      aria-keyshortcuts={keyLabel}
    >
      <kbd>{keyLabel}</kbd>
      <span className="sp-key-label">{label}</span>
    </button>
  );
}

/**
 * Floating panel of scrolling capture: step count, a live preview of the
 * stitched result, messages, and the keys (also clickable).
 */
export function ScrollPanel() {
  const [status, setStatus] = useState<ScrollStatus | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isMac = detectPlatform() === "mac";

  useEffect(() => {
    const unlisten = onWindowEvent<ScrollStatus>("scroll-status", setStatus);
    getScrollStatus()
      .then((s) => s && setStatus((current) => current ?? s))
      .catch((err) => console.error("Could not get the scroll status", err));
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const version = status?.preview?.version;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !status?.preview) return;
    drawPreview(canvas, status).catch((err) => console.error("Could not draw the preview", err));
    // Redraw only when a new preview exists.
  }, [version]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (err: unknown) => console.error("Scrolling capture command failed", err);
  const busy = status?.busy ?? true;
  const steps = status?.steps ?? 0;
  const nearLimit = status ? status.height >= status.maxHeight * 0.9 : false;

  return (
    <div className="scroll-panel" data-testid="scroll-panel">
      <header className="sp-header">
        <span className="sp-title">Scrolling capture</span>
        <span className="sp-steps" aria-live="polite">
          {steps === 0 ? "Starting…" : steps === 1 ? "1 step" : `${steps} steps`}
        </span>
      </header>
      <div className="sp-size">
        {steps > 0 && status ? `${status.width} × ${status.height}` : " "}
        {nearLimit && " · near the limit"}
      </div>
      <div className="sp-preview" aria-label="Preview of the stitched image">
        <canvas ref={canvasRef} className="sp-preview-canvas" hidden={!status?.preview} />
        {busy && <div className="sp-busy">Capturing…</div>}
      </div>
      <p
        className={status?.error ? "sp-message sp-error" : "sp-message"}
        role={status?.error ? "alert" : "status"}
      >
        {status?.message ??
          (steps > 0 ? "Scroll down a little in the app, then press Space." : " ")}
      </p>
      {status && !status.keysOk && (
        <p className="sp-message sp-error" role="alert">
          The keys could not be set up. Use the buttons below.
        </p>
      )}
      <div className="sp-keys">
        <KeyRow
          keyLabel="Space"
          label="Next step"
          disabled={busy}
          onClick={() => captureScrollStep().catch(fail)}
        />
        <KeyRow
          keyLabel={isMac ? "⌫" : "Backspace"}
          label="Undo step"
          disabled={busy || steps < 2}
          onClick={() => undoScrollStep().catch(fail)}
        />
        <KeyRow
          keyLabel={isMac ? "↩" : "Enter"}
          label="Finish"
          primary
          disabled={steps === 0}
          onClick={() => finishScrollingCapture().catch(fail)}
        />
        <KeyRow
          keyLabel="Esc"
          label="Cancel"
          onClick={() => cancelScrollingCapture().catch(fail)}
        />
      </div>
    </div>
  );
}

/** Thin click-through frame around the region being captured. */
export function ScrollBorder() {
  return <div className="scroll-border" aria-hidden="true" />;
}

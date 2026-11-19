import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelRecording,
  copyRecordingFile,
  getRecordingStatus,
  onWindowEvent,
  recordingUrl,
  saveRecording,
  type RecordProgress,
  type RecordStatus,
} from "../../lib/ipc";
import { detectPlatform } from "../../lib/shortcut";
import { formatBytes, formatSeconds } from "./format";

type Action = "save" | "saveAs" | "copy";

/**
 * Result of a recording: progress while the GIF is created, then a looping
 * preview with Save, Save as…, Copy file and Discard.
 */
export function RecordResult() {
  const [status, setStatus] = useState<RecordStatus | null>(null);
  const [progress, setProgress] = useState<RecordProgress | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isMac = detectPlatform() === "mac";
  const mod = isMac ? "⌘" : "Ctrl+";
  const shift = isMac ? "⇧" : "Shift+";

  useEffect(() => {
    const unlisteners = [
      onWindowEvent<RecordStatus>("recording-status", setStatus),
      onWindowEvent<RecordProgress>("recording-progress", setProgress),
    ];
    getRecordingStatus()
      .then((s) => setStatus((current) => current ?? s))
      .catch((err) => console.error("Could not get the recording status", err));
    return () => {
      for (const p of unlisteners) p.then((fn) => fn()).catch(() => {});
    };
  }, []);

  const result = status?.phase === "ready" ? status.result : null;
  const busyRef = useRef(false);

  const run = useCallback(async (action: Action) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(action);
    setError(null);
    try {
      if (action === "copy") await copyRecordingFile();
      else await saveRecording(action === "saveAs");
      // On success Rust closes this window.
    } catch (err) {
      setError(String(err));
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const discard = useCallback(() => {
    cancelRecording().catch((err) => setError(String(err)));
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      // Same as the editor: either modifier works.
      const command = (event.metaKey || event.ctrlKey) && !event.altKey;
      if (event.key === "Escape") {
        event.preventDefault();
        discard();
      } else if (result && command && key === "s") {
        event.preventDefault();
        void run(event.shiftKey ? "saveAs" : "save");
      } else if (result && command && key === "c") {
        event.preventDefault();
        void run("copy");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [result, run, discard]);

  const phase = status?.phase ?? "encoding";
  const done = progress?.done ?? status?.done ?? 0;
  const total = progress?.total ?? status?.total ?? 0;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;

  return (
    <main className="rec-result" data-testid="rec-result">
      {status?.message && phase !== "failed" && (
        <p className="rr-notice" role="status">
          {status.message}
        </p>
      )}

      {phase === "failed" ? (
        <div className="rr-center">
          <p className="field-error" role="alert">
            {status?.message ?? "The recording failed. Close this window and record again."}
          </p>
          <button type="button" className="button-secondary" onClick={discard}>
            Close
          </button>
        </div>
      ) : result ? (
        <>
          <div className="rr-preview">
            <img
              src={recordingUrl(result.version)}
              alt="Recorded GIF (looping preview)"
              width={result.width}
              height={result.height}
            />
          </div>
          <p className="rr-info" data-testid="rr-info">
            {result.width} × {result.height} · {formatSeconds(result.durationMs)} ·{" "}
            <strong>{formatBytes(result.bytes)}</strong>
          </p>
          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}
          <div className="rr-actions">
            <button
              type="button"
              className="button-secondary"
              onClick={discard}
              data-tooltip="Delete the recording · Esc"
            >
              Discard
            </button>
            <span className="rr-spacer" />
            <button
              type="button"
              className="button-secondary"
              disabled={busy !== null}
              onClick={() => void run("copy")}
              data-tooltip={`Copy the GIF file · ${mod}C`}
            >
              {busy === "copy" ? "Copying…" : "Copy file"}
            </button>
            <button
              type="button"
              className="button-secondary"
              disabled={busy !== null}
              onClick={() => void run("saveAs")}
              data-tooltip={`${shift}${mod}S`}
            >
              Save as…
            </button>
            <button
              type="button"
              className="button-primary"
              disabled={busy !== null}
              onClick={() => void run("save")}
              data-tooltip={`${mod}S`}
            >
              {busy === "save" ? "Saving…" : "Save"}
            </button>
          </div>
        </>
      ) : (
        <div className="rr-center">
          <p className="rr-progress-label" id="rr-progress-label">
            Creating GIF… {percent}%
          </p>
          <progress
            className="rr-progress"
            max={100}
            value={percent}
            aria-labelledby="rr-progress-label"
          />
          <button type="button" className="button-secondary" onClick={discard}>
            Discard
          </button>
        </div>
      )}
    </main>
  );
}

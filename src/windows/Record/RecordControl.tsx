import { useCallback, useEffect, useState } from "react";
import { Square, X } from "lucide-react";
import {
  cancelRecording,
  getRecordingStatus,
  getSettings,
  onWindowEvent,
  stopRecording,
  type RecordStatus,
} from "../../lib/ipc";
import { detectPlatform, formatShortcut } from "../../lib/shortcut";
import { formatClock } from "./format";

/** Timer value: the last status from Rust plus the time since it arrived. */
function useElapsed(status: RecordStatus | null, received: number): number {
  const [now, setNow] = useState(() => performance.now());
  const running = status?.phase === "recording";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  if (!status) return 0;
  const extra = running ? Math.max(0, now - received) : 0;
  return Math.min(status.elapsedMs + extra, status.maxMs || Infinity);
}

/**
 * Small floating control while recording: red dot, timer, Stop and Discard.
 * Excluded from the recording.
 */
export function RecordControl() {
  const [{ status, at }, setEntry] = useState<{ status: RecordStatus | null; at: number }>({
    status: null,
    at: 0,
  });
  const setStatus = useCallback(
    (next: RecordStatus) => setEntry({ status: next, at: performance.now() }),
    [],
  );
  const elapsed = useElapsed(status, at);
  // The record hotkey also stops the recording; show it in the tooltip.
  const [stopKey, setStopKey] = useState<string | null>(null);
  useEffect(() => {
    getSettings()
      .then((s) => setStopKey(formatShortcut(s.shortcuts.record, detectPlatform())))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const unlisten = onWindowEvent<RecordStatus>("recording-status", setStatus);
    getRecordingStatus()
      .then((s) => setEntry((e) => (e.status ? e : { status: s, at: performance.now() })))
      .catch((err) => console.error("Could not get the recording status", err));
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [setStatus]);

  const fail = (err: unknown) => console.error("Recording command failed", err);
  const recording = status?.phase === "recording";

  return (
    <div className="rec-control" data-testid="rec-control">
      <span className={recording ? "rc-dot rc-dot-live" : "rc-dot"} aria-hidden="true" />
      <span className="rc-time" role="timer" aria-live="off">
        {recording || status?.phase === "encoding" ? (
          <>
            {formatClock(elapsed)}
            {status && status.maxMs > 0 && (
              <span className="rc-max"> / {formatClock(status.maxMs)}</span>
            )}
          </>
        ) : (
          "Starting…"
        )}
      </span>
      <button
        type="button"
        className="rc-button rc-stop"
        onClick={() => stopRecording().catch(fail)}
        disabled={!recording}
        data-tooltip={stopKey ? `Stop and create the GIF · ${stopKey}` : "Stop and create the GIF"}
      >
        <Square size={12} fill="currentColor" aria-hidden="true" />
        Stop
      </button>
      <button
        type="button"
        className="rc-button rc-discard"
        aria-label="Discard recording"
        data-tooltip="Discard recording"
        onClick={() => cancelRecording().catch(fail)}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

/** Thin click-through frame around the region being recorded. */
export function RecordBorder() {
  return <div className="scroll-border rec-border" aria-hidden="true" />;
}

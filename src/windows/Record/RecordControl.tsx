import { useEffect, useState } from "react";
import { Square, X } from "lucide-react";
import {
  cancelRecording,
  getRecordingStatus,
  onWindowEvent,
  stopRecording,
  type RecordStatus,
} from "../../lib/ipc";
import { formatClock } from "./format";

/** Timer value: the last status from Rust plus the time since it arrived. */
function useElapsed(status: RecordStatus | null): number {
  const [received, setReceived] = useState(() => performance.now());
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    setReceived(performance.now());
    setNow(performance.now());
  }, [status]);
  const running = status?.phase === "recording";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(timer);
  }, [running]);
  if (!status) return 0;
  const extra = running ? now - received : 0;
  return Math.min(status.elapsedMs + extra, status.maxMs || Infinity);
}

/**
 * Small floating control while recording: red dot, timer, Stop and Discard.
 * Excluded from the recording.
 */
export function RecordControl() {
  const [status, setStatus] = useState<RecordStatus | null>(null);
  const elapsed = useElapsed(status);

  useEffect(() => {
    const unlisten = onWindowEvent<RecordStatus>("recording-status", setStatus);
    getRecordingStatus()
      .then((s) => setStatus((current) => current ?? s))
      .catch((err) => console.error("Could not get the recording status", err));
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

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
        data-tooltip="Stop and create the GIF"
      >
        <Square size={12} fill="currentColor" aria-hidden="true" />
        Stop
      </button>
      <button
        type="button"
        className="rc-button rc-discard"
        aria-label="Discard recording"
        data-tooltip="Discard"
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

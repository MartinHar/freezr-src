import { useCallback, useState } from "react";
import { closeWindow, openScreenRecordingSettings, restartApp } from "../../lib/ipc";
import { useEscapeToClose } from "../../lib/useEscapeToClose";

/** macOS: explains why Screen Recording permission is needed and how to grant it. */
export function PermissionWindow() {
  const [error, setError] = useState<string | null>(null);

  const close = useCallback(() => {
    closeWindow().catch((err) => setError(String(err)));
  }, []);
  useEscapeToClose(close);

  function openSettings() {
    setError(null);
    openScreenRecordingSettings().catch((err) => setError(String(err)));
  }

  return (
    <main className="permission">
      <h1>Allow screen recording</h1>
      <p>
        Freezr needs Screen Recording permission to capture your screen. Your screenshots stay on
        this Mac.
      </p>
      <ol>
        <li>Open System Settings.</li>
        <li>
          Turn on <strong>Freezr</strong> under Screen Recording.
        </li>
        <li>If macOS asks, quit and reopen Freezr, or click Restart Freezr below.</li>
      </ol>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="permission-actions">
        <button
          type="button"
          className="button-secondary"
          onClick={() => restartApp().catch((err) => setError(String(err)))}
        >
          Restart Freezr
        </button>
        <button type="button" className="button-primary" onClick={openSettings} autoFocus>
          Open System Settings
        </button>
      </div>
    </main>
  );
}

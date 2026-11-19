import { useCallback, useEffect, useState } from "react";
import { Check } from "lucide-react";
import {
  closeWindow,
  getHotkeys,
  openScreenRecordingSettings,
  registerHotkey,
  requestScreenPermission,
  restartApp,
  screenPermission,
  type HotkeyStatus,
  type ScreenPermission,
} from "../../lib/ipc";
import { useEscapeToClose } from "../../lib/useEscapeToClose";
import { ShortcutRecorder } from "../Main/ShortcutRecorder";

/**
 * First launch only (step 10.5): what Freezr does in one sentence, the capture
 * shortcut with "Change", and the Screen Recording step (macOS). Nothing else.
 */
export function WelcomeWindow() {
  const [capture, setCapture] = useState<HotkeyStatus | null>(null);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const [permission, setPermission] = useState<ScreenPermission | null>(null);
  const [openedSettings, setOpenedSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getHotkeys()
      .then((rows) => setCapture(rows.find((r) => r.action === "capture_region") ?? null))
      .catch((err) => setShortcutError(String(err)));
  }, []);

  // Check again when the user comes back from System Settings.
  const refresh = useCallback(() => {
    screenPermission()
      .then(setPermission)
      .catch(() => setPermission("denied"));
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  async function changeShortcut(combo: string) {
    try {
      const rows = await registerHotkey("capture_region", combo);
      setCapture(rows.find((r) => r.action === "capture_region") ?? null);
      setShortcutError(null);
    } catch (err) {
      setShortcutError(String(err));
    }
  }

  async function allow() {
    setError(null);
    try {
      const state = await requestScreenPermission();
      setPermission(state);
      if (state === "granted") return;
      await openScreenRecordingSettings();
      setOpenedSettings(true);
    } catch (err) {
      setError(String(err));
    }
  }

  const done = useCallback(() => {
    closeWindow().catch((err) => setError(String(err)));
  }, []);
  useEscapeToClose(done);

  return (
    <main className="welcome">
      <h1>Welcome to Freezr</h1>
      <p className="welcome-lead">
        Freezr freezes your screen so you can select an area, mark it up and copy or save it.
      </p>

      <section className="card welcome-card" aria-label="Setup">
        <div className="srow">
          <div className="srow-text">
            <span className="srow-label" id="welcome-shortcut-label">
              Capture an area
            </span>
            <span className="srow-hint">Click the shortcut to change it.</span>
            {shortcutError && (
              <span className="field-error" id="welcome-shortcut-error" role="alert">
                {shortcutError}
              </span>
            )}
          </div>
          <div className="srow-control">
            {capture && (
              <ShortcutRecorder
                label="Capture an area shortcut"
                combo={capture.combo}
                onRecord={changeShortcut}
                describedBy={shortcutError ? "welcome-shortcut-error" : undefined}
              />
            )}
          </div>
        </div>

        {permission && permission !== "notNeeded" && (
          <div className="srow">
            <div className="srow-text">
              <span className="srow-label">Screen Recording</span>
              {permission === "granted" ? (
                <span className="srow-hint welcome-ok" role="status">
                  <Check size={14} aria-hidden="true" /> Allowed
                </span>
              ) : (
                <span className="srow-hint" role="status">
                  {openedSettings
                    ? "Turn on Freezr in System Settings, then restart Freezr."
                    : "Freezr needs this permission to capture your screen."}
                </span>
              )}
            </div>
            {permission === "denied" && (
              <div className="srow-control">
                {openedSettings ? (
                  <button
                    type="button"
                    className="button-secondary"
                    onClick={() => restartApp().catch((err) => setError(String(err)))}
                  >
                    Restart Freezr
                  </button>
                ) : (
                  <button type="button" className="button-primary" onClick={() => void allow()}>
                    Allow screen recording
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      <div className="welcome-actions">
        <button
          type="button"
          className={permission === "denied" ? "button-secondary" : "button-primary"}
          onClick={done}
        >
          Start using Freezr
        </button>
      </div>
    </main>
  );
}

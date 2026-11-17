import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { revealFile, type ToastPayload } from "../../lib/ipc";

/**
 * Content of the small always-on-top toast window, shown by Rust after a save
 * or copy closed the overlay: "Copied to clipboard", "Saved to … [Show]".
 */
export function ToastWindow() {
  const [toast, setToast] = useState<ToastPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const unlisten = listen<ToastPayload>("toast", (e) => {
      setError(null);
      setToast(e.payload);
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  if (!toast) return null;
  const path = toast.revealPath;
  return (
    <div className="toast-window">
      <div className="toast-pill" role="status" aria-live="polite">
        <span className="toast-text">{error ?? toast.message}</span>
        {path && !error && (
          <button
            type="button"
            className="toast-action"
            onClick={() => revealFile(path).catch((err) => setError(String(err)))}
          >
            Show
          </button>
        )}
      </div>
    </div>
  );
}

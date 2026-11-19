import { useEffect } from "react";

/**
 * Esc closes a simple window (welcome, permission): there is nothing else to
 * back out of. Ignored while another handler already used the key (for
 * example the shortcut field cancelling a recording).
 */
export function useEscapeToClose(close: () => void) {
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close]);
}

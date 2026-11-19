import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import type { Settings } from "../lib/ipc";
import { detectPlatform } from "../lib/shortcut";
import { shortcutSheet } from "../lib/shortcutSheet";

interface Props {
  hotkeys?: Settings["shortcuts"] | null;
  /** `dark` for the overlay (always dark); `auto` follows the system theme. */
  tone?: "auto" | "dark";
  onClose: () => void;
}

/**
 * Keyboard shortcuts cheat sheet (SPEC §4a rule 2). Esc, `?` or a click
 * outside closes it; it sees keys before anything else in the window.
 */
export function ShortcutSheet({ hotkeys, tone = "auto", onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const sections = shortcutSheet(detectPlatform(), hotkeys);

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" || e.key === "?") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      } else if (e.key !== "Tab") {
        // The sheet is modal: other shortcuts wait until it is closed.
        e.stopImmediatePropagation();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      before?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  return (
    <div
      className={tone === "dark" ? "sheet-backdrop sheet-dark" : "sheet-backdrop"}
      onMouseDown={onClose}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        ref={ref}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2 id="sheet-title">Keyboard shortcuts</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            data-tooltip="Close · Esc"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="sheet-body">
          {sections.map((section) => (
            <section key={section.title} className="sheet-section" aria-label={section.title}>
              <h3>{section.title}</h3>
              <dl>
                {section.entries.map((e) => (
                  <div key={`${e.keys}-${e.action}`} className="sheet-row">
                    <dt>
                      <kbd>{e.keys}</kbd>
                    </dt>
                    <dd>{e.action}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { pauseHotkeys } from "../../lib/ipc";
import {
  comboFromKeyEvent,
  detectPlatform,
  formatShortcut,
  type Platform,
} from "../../lib/shortcut";

interface Props {
  /** Accessible name, for example "Capture region shortcut". */
  label: string;
  combo: string;
  /** Called with the new combo. Rejects with a human message if it can't be used. */
  onRecord: (combo: string) => Promise<void>;
  /** Id of the element that describes the field (error message). */
  describedBy?: string;
  platform?: Platform;
}

/**
 * "Record shortcut" field: click it, press a combo, it is applied right away.
 * Esc, a click elsewhere, or switching apps cancels and keeps the old combo.
 * Global hotkeys are paused while recording so the current combo does not fire.
 *
 * Keys are read from the window, not the button: WebKit (macOS) does not focus
 * a button when it is clicked, so key events would never reach it.
 */
export function ShortcutRecorder({
  label,
  combo,
  onRecord,
  describedBy,
  platform = detectPlatform(),
}: Props) {
  const [recording, setRecording] = useState(false);
  const [preview, setPreview] = useState("");
  const buttonRef = useRef<HTMLButtonElement>(null);
  const onRecordRef = useRef(onRecord);
  useEffect(() => {
    onRecordRef.current = onRecord;
  });

  function start() {
    if (recording) return;
    setPreview("");
    setRecording(true);
    buttonRef.current?.focus();
    pauseHotkeys(true).catch((err) => console.error("Could not pause hotkeys", err));
  }

  useEffect(() => {
    if (!recording) return;
    let done = false;

    function finish() {
      done = true;
      setRecording(false);
      setPreview("");
    }

    function cancel() {
      if (done) return;
      finish();
      pauseHotkeys(false).catch((err) => console.error("Could not resume hotkeys", err));
    }

    function onKeyDown(event: KeyboardEvent) {
      // While recording, every key belongs to the recorder (Tab, Space, Enter too).
      event.preventDefault();
      event.stopPropagation();
      if (done || event.repeat) return;

      const result = comboFromKeyEvent(event, platform);
      if (result.kind === "cancel") {
        cancel();
      } else if (result.kind === "pending") {
        setPreview(result.preview);
      } else {
        finish();
        // registerHotkey resumes hotkeys, whether the combo is accepted or not.
        void onRecordRef.current(result.combo);
      }
    }

    function onKeyUp(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (done) return;
      // Releasing a modifier updates the preview.
      const result = comboFromKeyEvent(event, platform);
      if (result.kind === "pending") setPreview(result.preview);
    }

    function onPointerDown(event: PointerEvent) {
      if (!buttonRef.current?.contains(event.target as Node)) cancel();
    }

    // Capture phase, so nothing else on the page sees the keys first.
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", cancel);
    };
  }, [recording, platform]);

  const text = recording ? preview || "Press a shortcut…" : formatShortcut(combo, platform);

  return (
    <button
      ref={buttonRef}
      type="button"
      className="shortcut-field"
      data-recording={recording || undefined}
      aria-label={
        recording
          ? `${label}: recording, press a shortcut or Escape to cancel`
          : `${label}: ${text}`
      }
      aria-describedby={describedBy}
      title={recording ? "Press Esc to cancel" : "Click to change"}
      onClick={start}
    >
      {text}
    </button>
  );
}

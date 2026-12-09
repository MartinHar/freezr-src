import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Copy } from "lucide-react";
import { copySelectedText, recognizeWords } from "../../lib/ipc";
import { flatten, type PixelCanvas } from "../../editor/flatten";
import { toCss, toDevice, type Size } from "../../overlay/selection";
import {
  flattenRows,
  rowRange,
  selectedText,
  selectionBounds,
  wordIndexAt,
  type FlatWord,
} from "../../overlay/textSelect";
import { useOverlay } from "./context";

interface Props {
  /** Frame size in device pixels. */
  frame: Size;
  /** Device pixels per CSS pixel. */
  scale: number;
  /** The frame pixels, or null while they load (macOS). */
  pixelSource: CanvasImageSource | null;
}

type Status = "reading" | "ready" | "failed";

/** Padding (device pixels) around the selected words in the History image. */
const HISTORY_PAD = 16;

/**
 * "Copy text" mode (SPEC F12): the text on the frozen screen is recognised,
 * then selected with the pointer like Live Text. Drag across words, ⌘A for
 * all, ⌘C / Enter / Copy to copy, Esc (the selection layer) to cancel.
 */
export function TextSelectLayer({ frame, scale, pixelSource }: Props) {
  const services = useOverlay();
  const [status, setStatus] = useState<Status>("reading");
  const [words, setWords] = useState<FlatWord[]>([]);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  // Read the whole screen once the pixels are there.
  useEffect(() => {
    const source = pixelSource as unknown as PixelCanvas | null;
    if (started.current || !source || typeof source.getContext !== "function") return;
    started.current = true;
    Promise.resolve()
      .then(() =>
        recognizeWords(
          flatten(source, { x: 0, y: 0, ...frame }, [], { scale, includeRulers: false }),
          services.displayId,
        ),
      )
      .then((rows) => {
        setWords(flattenRows(rows));
        setStatus("ready");
      })
      .catch((err) => {
        setStatus("failed");
        services.toast(err instanceof Error ? err.message : String(err), "error");
      });
  }, [pixelSource, frame, scale, services]);

  async function copy() {
    if (!range || busy) return;
    const source = pixelSource as unknown as PixelCanvas | null;
    if (!source) return;
    const text = selectedText(words, range[0], range[1]);
    const area = selectionBounds(words, range[0], range[1], HISTORY_PAD, frame);
    setBusy(true);
    try {
      const image = flatten(source, area, [], { scale, includeRulers: false });
      await copySelectedText(text, image, services.displayId);
      // On success Rust closes the overlay and shows "Text copied".
    } catch (err) {
      services.toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  }
  const copyRef = useRef(copy);
  useEffect(() => {
    copyRef.current = copy;
  });

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (document.querySelector('[aria-modal="true"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && key === "a") {
        e.preventDefault();
        if (words.length) setRange([0, words.length - 1]);
      } else if ((mod && key === "c") || e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat) void copyRef.current();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [words]);

  function indexAt(event: PointerEvent) {
    return wordIndexAt(words, toDevice({ x: event.clientX, y: event.clientY }, scale));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.button !== 0 || status !== "ready") return;
    if ((event.target as Element).closest?.(".text-copy")) return;
    const i = indexAt(event);
    if (i === null) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    setRange(event.shiftKey && range ? [range[0], i] : [i, i]);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    const i = indexAt(event);
    if (i !== null) setRange((r) => (r ? [r[0], i] : [i, i]));
  }

  function onDoubleClick(event: React.MouseEvent<HTMLDivElement>) {
    const i = wordIndexAt(words, toDevice({ x: event.clientX, y: event.clientY }, scale));
    if (i !== null) setRange(rowRange(words, i));
  }

  const [from, to] = range ? [Math.min(...range), Math.max(...range)] : [-1, -1];
  // The Copy button sits under the end of the selection.
  const button = useMemo(() => {
    if (!range || dragging) return null;
    const last = toCss(words[to], scale);
    return { left: last.x + last.width - 72, top: last.y + last.height + 8 };
  }, [range, dragging, words, to, scale]);

  const hint =
    status === "reading"
      ? "Reading the text on this screen…"
      : status === "failed"
        ? "Text recognition failed · Esc cancel"
        : words.length === 0
          ? "No text found on this screen · Esc cancel"
          : `Drag over the text to select it · ${services.isMac ? "⌘A" : "Ctrl+A"} all · ${services.isMac ? "⌘C" : "Ctrl+C"} copy · Esc cancel`;

  return (
    <div
      className="text-select"
      data-testid="text-select"
      data-status={status}
      data-words={words.length}
      style={{ cursor: status === "ready" && words.length ? "text" : "default" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onDoubleClick={onDoubleClick}
    >
      <div className="scroll-hint" role="status" data-testid="text-hint">
        {hint}
      </div>
      {words.map((w, i) => {
        const css = toCss(w, scale);
        const selected = i >= from && i <= to;
        return (
          <span
            key={i}
            className={selected ? "ocr-word ocr-word-selected" : "ocr-word"}
            data-testid={selected ? "ocr-word-selected" : undefined}
            style={{ left: css.x, top: css.y, width: css.width, height: css.height }}
          />
        );
      })}
      {button && (
        <button
          type="button"
          className="tb-button tb-primary text-copy"
          data-testid="text-copy"
          data-tooltip={`Copy text · ${services.isMac ? "⌘C" : "Ctrl+C"}`}
          aria-label="Copy selected text"
          disabled={busy}
          style={{ left: Math.max(8, button.left), top: button.top }}
          onClick={() => void copy()}
        >
          <Copy size={16} aria-hidden="true" />
          <span>Copy</span>
        </button>
      )}
    </div>
  );
}

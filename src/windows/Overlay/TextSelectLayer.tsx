import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Copy } from "lucide-react";
import { copySelectedText, recognizeScreenWords, recognizeWords } from "../../lib/ipc";
import { flatten, type PixelCanvas } from "../../editor/flatten";
import { toCss, toDevice, type Rect, type Size } from "../../overlay/selection";
import type { Annotation } from "../../editor/types";
import {
  flattenRows,
  rowRange,
  selectedIndices,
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
  /**
   * Only read this area (device pixels), with these annotations drawn in so
   * redacted / blurred text is never read. Default: the whole screen.
   */
  area?: Rect;
  objects?: Annotation[];
  /** Esc goes back (to the editor) instead of cancelling the capture. */
  onClose?: () => void;
}

type Status = "reading" | "ready" | "failed";

/** Padding (device pixels) around the selected words in the History image. */
const HISTORY_PAD = 16;
const NO_OBJECTS: Annotation[] = [];
/** Size of the Copy button (CSS pixels), for placing it. */
const BUTTON = { width: 88, height: 36 };

/**
 * "Copy text" mode (SPEC F12): the text on the frozen screen is recognised,
 * then selected with the pointer like Live Text. Drag across words, ⌘A for
 * all, ⌘C / Enter / Copy to copy, Esc (the selection layer) to cancel.
 */
export function TextSelectLayer({
  frame,
  scale,
  pixelSource,
  area,
  objects = NO_OBJECTS,
  onClose,
}: Props) {
  const services = useOverlay();
  const [status, setStatus] = useState<Status>("reading");
  const [words, setWords] = useState<FlatWord[]>([]);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  // The area to read: the selection, or the whole screen.
  const region = useMemo(
    () =>
      area
        ? {
            x: Math.round(area.x),
            y: Math.round(area.y),
            width: Math.round(area.width),
            height: Math.round(area.height),
          }
        : { x: 0, y: 0, ...frame },
    [area, frame],
  );
  const objectsRef = useRef(objects);

  // Read the text once the pixels are there.
  useEffect(() => {
    const source = pixelSource as unknown as PixelCanvas | null;
    if (started.current || !source || typeof source.getContext !== "function") return;
    started.current = true;
    const sendPixels = () =>
      recognizeWords(
        flatten(source, region, objectsRef.current, { scale, includeRulers: false }),
        services.displayId,
      );
    // The whole screen: Rust already reads it from the captured frame.
    (area ? sendPixels() : recognizeScreenWords(services.displayId).then((r) => r ?? sendPixels()))
      .then((rows) => {
        // Word boxes come relative to the area; move them onto the frame.
        const shifted = rows.map((row) =>
          row.map((w) => ({ ...w, x: w.x + region.x, y: w.y + region.y })),
        );
        setWords(flattenRows(shifted));
        setStatus("ready");
      })
      .catch((err) => {
        setStatus("failed");
        services.toast(err instanceof Error ? err.message : String(err), "error");
      });
  }, [pixelSource, region, scale, services, area]);

  async function copy() {
    if (!range || busy) return;
    const source = pixelSource as unknown as PixelCanvas | null;
    if (!source) return;
    const text = selectedText(words, range[0], range[1]);
    // History keeps the selected area as drawn, or (whole screen) the words.
    const saved = area ? region : selectionBounds(words, range[0], range[1], HISTORY_PAD, frame);
    setBusy(true);
    try {
      const image = flatten(source, saved, area ? objectsRef.current : [], {
        scale,
        includeRulers: false,
      });
      await copySelectedText(text, image, services.displayId);
      // On success Rust closes the overlay and shows "Text copied".
    } catch (err) {
      services.toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  }
  const copyRef = useRef(copy);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    copyRef.current = copy;
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (document.querySelector('[aria-modal="true"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (e.key === "Escape" && onCloseRef.current) {
        // Back to the editor; the capture stays open.
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (mod || e.key === "Enter") e.stopImmediatePropagation();
      if (mod && key === "a") {
        e.preventDefault();
        if (words.length) setRange([0, words.length - 1]);
      } else if ((mod && key === "c") || e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat) void copyRef.current();
      }
    }
    // Capture phase: before the selection layer (Esc would cancel the capture).
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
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

  const picked = useMemo(
    () => new Set(range ? selectedIndices(words, range[0], range[1]) : []),
    [words, range],
  );
  const to = range ? Math.max(...range) : -1;
  // The Copy button sits under the end of the selection.
  const button = useMemo(() => {
    if (!range || dragging) return null;
    const last = toCss(words[to], scale);
    // Beside the last word, so it covers no text of the next line; below it
    // when there is no room on the right.
    const right = last.x + last.width + 8;
    if (right + BUTTON.width + 8 <= window.innerWidth)
      return { left: right, top: Math.max(8, last.y + last.height / 2 - BUTTON.height / 2) };
    return { left: last.x + last.width - BUTTON.width, top: last.y + last.height + 8 };
  }, [range, dragging, words, to, scale]);

  const where = area ? "in this area" : "on this screen";
  const esc = onClose ? "Esc back" : "Esc cancel";
  const hint =
    status === "reading"
      ? `Reading the text ${where}…`
      : status === "failed"
        ? `Text recognition failed · ${esc}`
        : words.length === 0
          ? `No text found ${where} · ${esc}`
          : `Drag over the text to select it · ${services.isMac ? "⌘A" : "Ctrl+A"} all · ${services.isMac ? "⌘C" : "Ctrl+C"} copy · ${esc}`;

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
        const selected = picked.has(i);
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

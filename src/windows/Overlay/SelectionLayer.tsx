import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { emptyDoc, type Doc } from "../../editor/history";
import { copyImageText, onRecordHotkey, onScrollHotkey, onTextHotkey } from "../../lib/ipc";
import { flatten, type PixelCanvas } from "../../editor/flatten";
import { useOverlay, type OverlayServices } from "./context";
import { placeLabel } from "../../overlay/placement";
import {
  HANDLES,
  createFromDrag,
  cursorFor,
  finalize,
  hitTest,
  isDrag,
  move,
  resize,
  selectAll,
  toCss,
  toDevice,
  windowAt,
  type Handle,
  type Point,
  type Rect,
  type Size,
} from "../../overlay/selection";
import { Editor } from "./Editor";
import { Loupe } from "./Loupe";

/** Half size of a handle's hit area, in CSS pixels. */
const HANDLE_HIT = 8;
const LABEL_HEIGHT = 22;
const EDGES = ["n", "e", "s", "w"] as const;
const NO_WINDOWS: Rect[] = [];

type Drag =
  | { kind: "create"; start: Point; moved: boolean }
  | { kind: "move"; start: Point; original: Rect }
  | { kind: "resize"; handle: Handle; original: Rect };

export type Phase = "selecting" | "editing";

interface Props {
  /** Frame size in device pixels. */
  frame: Size;
  /** Device pixels per CSS pixel. */
  scale: number;
  /** The frame pixels for the loupe, or null while not loaded. */
  pixelSource: CanvasImageSource | null;
  /** Esc with nothing left to back out of. */
  onCancel: () => void;
  /** A new selection drag started on this display. */
  onClaim: () => void;
  /** Changes when another display claimed the selection: clear ours. */
  clearToken: number;
  onPhaseChange?: (phase: Phase, selection: Rect | null) => void;
  /** Started with the scrolling-capture hotkey: confirming starts scroll mode. */
  scrollIntent?: boolean;
  /** Started with the record hotkey: confirming starts recording. */
  recordIntent?: boolean;
  /** Started with the "Copy text" hotkey: the selection's text is copied on mouse-up. */
  textIntent?: boolean;
  /**
   * App windows on this display at freeze time (device pixels, front to
   * back). With no selection, hovering highlights one and a click selects it.
   */
  windows?: Rect[];
}

/** What confirming the selection (Enter / double-click) does. */
type Intent = "edit" | "scroll" | "record" | "text";

function labelText(r: Rect): string {
  return `${r.width} × ${r.height}`;
}

/** Enter / double-click: start scroll mode or recording, copy text, or show the toolbar. */
function confirmSelection(
  selection: Rect,
  intent: Intent,
  services: OverlayServices,
  setPhase: (phase: Phase) => void,
  readText: (selection: Rect) => void,
) {
  if (intent === "scroll" && services.startScroll) services.startScroll(selection);
  else if (intent === "record" && services.startRecord) services.startRecord(selection);
  else if (intent === "text") readText(selection);
  else setPhase("editing");
}

/**
 * Region selection on the frozen frame (SPEC F3). The model works in device
 * pixels; this component converts pointer positions in and rectangles out.
 */
export function SelectionLayer({
  frame,
  scale,
  pixelSource,
  onCancel,
  onClaim,
  clearToken,
  onPhaseChange,
  scrollIntent = false,
  recordIntent = false,
  textIntent = false,
  windows = NO_WINDOWS,
}: Props) {
  const services = useOverlay();
  const [intent, setIntent] = useState<Intent>(
    scrollIntent ? "scroll" : recordIntent ? "record" : textIntent ? "text" : "edit",
  );
  const [selection, setSelection] = useState<Rect | null>(null);
  // Annotations of this capture; kept when going back to adjust the selection.
  const [doc, setDocState] = useState<Doc>(emptyDoc);
  const setDoc = useCallback((update: (d: Doc) => Doc) => setDocState(update), []);
  const [phase, setPhase] = useState<Phase>("selecting");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null); // CSS pixels
  const [hover, setHover] = useState<Handle | "inside" | null>(null);
  /** Magnifier loupe, toggled with Z while selecting (off at every capture). */
  const [loupeOn, setLoupeOn] = useState(false);
  const [viewport, setViewport] = useState<Size>({
    width: window.innerWidth,
    height: window.innerHeight,
  });

  // "Copy text" (SPEC F12) straight from the selection, without the toolbar.
  // macOS: the pixels arrive shortly after the overlay; a selection made
  // before that is read as soon as they are there.
  const reading = useRef(false);
  const pendingText = useRef<Rect | null>(null);
  function readText(target: Rect) {
    const source = pixelSource as unknown as PixelCanvas | null;
    services.toast("Reading text…");
    if (!source || typeof (source as { getContext?: unknown }).getContext !== "function") {
      pendingText.current = target;
      return;
    }
    if (reading.current) return;
    reading.current = true;
    let image;
    try {
      image = flatten(source, target, [], { scale, includeRulers: false });
    } catch (err) {
      reading.current = false;
      services.toast(err instanceof Error ? err.message : String(err), "error");
      return;
    }
    // On success Rust closes the overlay; otherwise the message shows here.
    copyImageText(image, services.displayId)
      .catch((err) => services.toast(err instanceof Error ? err.message : String(err), "error"))
      .finally(() => {
        reading.current = false;
      });
  }
  useEffect(() => {
    const waiting = pendingText.current;
    if (!pixelSource || !waiting) return;
    pendingText.current = null;
    readText(waiting);
  });

  // Latest values for the window key handler.
  const state = useRef({ selection, phase, onCancel, intent, services, readText });
  useEffect(() => {
    state.current = { selection, phase, onCancel, intent, services, readText };
  });

  // The scrolling-capture or record hotkey while the overlay is open: use the
  // current selection, or confirm the next one into that mode.
  useEffect(() => {
    const unlistenScroll = onScrollHotkey(() => {
      const { selection, services } = state.current;
      if (selection && services.startScroll) services.startScroll(selection);
      else setIntent("scroll");
    });
    const unlistenRecord = onRecordHotkey(() => {
      const { selection, services } = state.current;
      if (selection && services.startRecord) services.startRecord(selection);
      else setIntent("record");
    });
    // While the toolbar is up the editor handles it (with the annotations).
    const unlistenText = onTextHotkey(() => {
      const { selection, phase, readText } = state.current;
      if (phase !== "selecting") return;
      if (selection) readText(selection);
      else setIntent("text");
    });
    return () => {
      for (const p of [unlistenScroll, unlistenRecord, unlistenText])
        p.then((fn) => fn()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Another display took the selection.
  const firstToken = useRef(clearToken);
  useEffect(() => {
    if (clearToken === firstToken.current) return;
    setSelection(null);
    setDocState(emptyDoc());
    setPhase("selecting");
    setDrag(null);
  }, [clearToken]);

  useEffect(() => {
    onPhaseChange?.(phase, selection);
  }, [phase, selection, onPhaseChange]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const { selection, phase, onCancel, intent, services, readText } = state.current;
      const key = event.key;
      // Martin's change: Esc always cancels the capture and returns to the
      // screen, in one press (typing a text and open popovers handle Esc first).
      if (key === "Escape") {
        event.preventDefault();
        onCancel();
        return;
      }
      const step = event.shiftKey ? 10 : 1;
      const delta: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      // Arrows nudge the selection in both phases (the editor takes them first
      // when an annotation is selected).
      if (selection && key in delta) {
        event.preventDefault();
        const [dx, dy] = delta[key];
        setSelection(move(selection, dx, dy, frame));
        return;
      }
      if (phase !== "selecting") return;

      // Martin's change: the loupe is off until Z (zoom) turns it on.
      if (
        key.toLowerCase() === "z" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.repeat
      ) {
        event.preventDefault();
        setLoupeOn((on) => !on);
        return;
      }

      if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === "a") {
        event.preventDefault();
        const all = selectAll(frame);
        setSelection(all);
        // Screenshots show the toolbar right away; scroll / record still wait for Enter.
        if (intent === "edit") setPhase("editing");
        else if (intent === "text") readText(all);
        return;
      }
      if (!selection) return;
      if (key === "Enter") {
        event.preventDefault();
        confirmSelection(selection, intent, services, setPhase, readText);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [frame]);

  function devicePoint(event: PointerEvent): Point {
    return toDevice({ x: event.clientX, y: event.clientY }, scale);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || phase !== "selecting") return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const p = devicePoint(event);
    setCursor({ x: event.clientX, y: event.clientY });
    const hit = selection ? hitTest(selection, p, HANDLE_HIT * scale) : null;
    if (hit === "inside" && selection) {
      setDrag({ kind: "move", start: p, original: selection });
    } else if (hit && hit !== "inside" && selection) {
      setDrag({ kind: "resize", handle: hit, original: selection });
    } else {
      setDrag({ kind: "create", start: p, moved: false });
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const p = devicePoint(event);
    setCursor({ x: event.clientX, y: event.clientY });
    if (!drag) {
      setHover(
        selection && phase === "selecting" ? hitTest(selection, p, HANDLE_HIT * scale) : null,
      );
      return;
    }
    if (drag.kind === "create") {
      if (!drag.moved && !isDrag(drag.start, p)) return;
      if (!drag.moved) {
        onClaim();
        setDrag({ ...drag, moved: true });
      }
      setSelection(createFromDrag(drag.start, p, frame));
    } else if (drag.kind === "move") {
      setSelection(move(drag.original, p.x - drag.start.x, p.y - drag.start.y, frame));
    } else {
      setSelection(resize(drag.original, drag.handle, p, frame));
    }
  }

  function onPointerUp() {
    // A click (no drag) with nothing selected picks the window under it (SPEC F13).
    const clicked =
      drag?.kind === "create" && !drag.moved && !selection ? windowAt(windows, drag.start) : null;
    if (clicked) onClaim();
    const chosen = clicked ?? (drag && (drag.kind !== "create" || drag.moved) ? selection : null);
    if (chosen) {
      const done = finalize(chosen, frame);
      setSelection(done);
      // The toolbar appears on mouse-up, no Enter needed; text is read at once.
      if (intent === "edit") setPhase("editing");
      else if (intent === "text") readText(done);
    }
    setDrag(null);
  }

  /** While the toolbar is up, the handles above it still resize the selection. */
  function onEditHandleDown(event: PointerEvent<HTMLSpanElement>, handle: Handle) {
    if (event.button !== 0 || !selection) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setCursor({ x: event.clientX, y: event.clientY });
    setDrag({ kind: "resize", handle, original: selection });
  }

  /** While the toolbar is up, dragging the border between the handles moves the selection. */
  function onEditEdgeDown(event: PointerEvent<HTMLSpanElement>) {
    if (event.button !== 0 || !selection) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setCursor({ x: event.clientX, y: event.clientY });
    setDrag({ kind: "move", start: devicePoint(event), original: selection });
  }

  function onDoubleClick(event: React.MouseEvent) {
    if (phase !== "selecting" || !selection) return;
    const p = toDevice({ x: event.clientX, y: event.clientY }, scale);
    if (hitTest(selection, p, 0) !== "inside") return;
    confirmSelection(selection, intent, services, setPhase, readText);
  }

  // The window under the pointer, while nothing is selected or being dragged.
  const hoverWindow =
    !selection && !drag && phase === "selecting" && cursor
      ? windowAt(windows, toDevice(cursor, scale))
      : null;
  const hoverCss = hoverWindow ? toCss(hoverWindow, scale) : null;
  const css = selection ? toCss(selection, scale) : null;
  const shownRect = selection ?? hoverWindow;
  const label = shownRect ? labelText(shownRect) : "";
  const labelSize = { width: label.length * 8 + 16, height: LABEL_HEIGHT };
  const labelCss = css ?? hoverCss;
  const labelPos = labelCss ? placeLabel(labelCss, labelSize, viewport) : null;

  const activeHit =
    drag?.kind === "move" ? "inside" : drag?.kind === "resize" ? drag.handle : hover;
  const cursorStyle =
    phase === "editing" ? "default" : cursorFor(drag?.kind === "create" ? null : activeHit);
  const pixel = cursor
    ? {
        x: Math.min(Math.floor(cursor.x * scale), frame.width - 1),
        y: Math.min(Math.floor(cursor.y * scale), frame.height - 1),
      }
    : null;

  return (
    <div
      className="selection-layer"
      data-testid="selection-layer"
      data-phase={phase}
      style={{ cursor: cursorStyle }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
    >
      {!css && <div className="dim-full" />}
      {intent === "edit" && phase === "selecting" && !css && (
        <div className="scroll-hint" data-testid="select-hint">
          {`Drag to select an area · click a window · ${services.isMac ? "⌘A" : "Ctrl+A"} whole screen · Z magnifier · Esc cancel · ? all shortcuts`}
        </div>
      )}
      {intent !== "edit" && phase === "selecting" && (
        <div className="scroll-hint" role="status" data-testid="scroll-hint">
          {intent === "scroll"
            ? "Scrolling capture: select the area to scroll, then press Enter"
            : intent === "record"
              ? "Record GIF: select the area to record, then press Enter"
              : "Copy text: select the area with the text"}
        </div>
      )}
      {hoverWindow && hoverCss && (
        <div
          className="selection-box window-hint"
          data-testid="window-hint"
          data-x={hoverWindow.x}
          data-y={hoverWindow.y}
          data-width={hoverWindow.width}
          data-height={hoverWindow.height}
          style={{
            left: hoverCss.x,
            top: hoverCss.y,
            width: hoverCss.width,
            height: hoverCss.height,
          }}
        />
      )}
      {css && (
        <div
          className="selection-box"
          data-testid="selection"
          data-x={selection?.x}
          data-y={selection?.y}
          data-width={selection?.width}
          data-height={selection?.height}
          style={{ left: css.x, top: css.y, width: css.width, height: css.height }}
        >
          {phase === "selecting" &&
            HANDLES.map((h) => <span key={h} className={`handle handle-${h}`} />)}
        </div>
      )}
      {labelPos && (
        <div
          className="selection-label"
          data-testid="selection-label"
          style={{ left: labelPos.x, top: labelPos.y, height: LABEL_HEIGHT }}
        >
          {label}
        </div>
      )}
      {loupeOn && phase === "selecting" && cursor && pixel && (
        <Loupe cursor={cursor} pixel={pixel} source={pixelSource} viewport={viewport} />
      )}
      {phase === "editing" && selection && (
        <Editor
          selection={selection}
          frame={frame}
          scale={scale}
          pixelSource={pixelSource}
          viewport={viewport}
          doc={doc}
          setDoc={setDoc}
        >
          {/* Inside the editor: above the drawing surface, below the toolbar
              and its menus (a menu over the selection's edge stays clickable). */}
          {css && (
            <div
              className="edit-handles"
              style={{ left: css.x, top: css.y, width: css.width, height: css.height }}
            >
              {EDGES.map((e) => (
                <span
                  key={e}
                  className={`edge edge-${e}`}
                  data-testid={`edit-edge-${e}`}
                  onPointerDown={onEditEdgeDown}
                />
              ))}
              {HANDLES.map((h) => (
                <span
                  key={h}
                  className={`handle handle-${h}`}
                  data-testid={`edit-handle-${h}`}
                  style={{ cursor: cursorFor(h) }}
                  onPointerDown={(e) => onEditHandleDown(e, h)}
                />
              ))}
            </div>
          )}
        </Editor>
      )}
    </div>
  );
}

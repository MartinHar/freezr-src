import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  copyImage,
  copyImageText,
  copyText,
  onTextHotkey,
  saveImage,
  type ToolStyle,
} from "../../lib/ipc";
import { flatten, type PixelCanvas } from "../../editor/flatten";
import {
  LINE_HEIGHT,
  boxFromDrag,
  constrainLine,
  handleAt,
  handlePosition,
  handlesOf,
  resizeObject,
  topmostAt,
  translate,
  bounds as boundsOf,
} from "../../editor/geometry";
import {
  addObject,
  canRedo,
  canUndo,
  redo,
  removeObject,
  stepNumbers,
  undo,
  updateObject,
  type Doc,
} from "../../editor/history";
import { FONT_FAMILY, renderAnnotations } from "../../editor/render";
import { TextSelectLayer } from "./TextSelectLayer";
import { placeByKeyboard } from "../../editor/keyboardPlace";
import { snapRuler } from "../../editor/ruler";
import {
  sizeOf,
  sizeProp,
  sizeRange,
  stepSize,
  styleOf,
  toDeviceStyle,
  toLogicalStyle,
  toolForKey,
  toolInfo,
} from "../../editor/tools";
import type {
  Annotation,
  HandleId,
  Point,
  Rect,
  Size,
  Style,
  TextObject,
  Tool,
} from "../../editor/types";
import { placeToolbar } from "../../overlay/placement";
import { cursorFor, toDevice } from "../../overlay/selection";
import { useOverlay } from "./context";
import { Loupe } from "./Loupe";
import { RingToolbar } from "./RingToolbar";
import { Toolbar, type PickedColor, type ToolbarProps } from "./Toolbar";

/** Hit slack and handle size, in CSS pixels. */
const HIT = 5;
const HANDLE = 6;
/** Smallest drag that creates a shape, in device pixels. */
const MIN_SHAPE = 3;

type Drag =
  | { kind: "draw"; start: Point }
  | { kind: "move"; start: Point; original: Annotation }
  | { kind: "resize"; handle: HandleId; original: Annotation };

interface TextEdit {
  /** Existing object being edited, or null for a new one. */
  id: string | null;
  at: Point;
  text: string;
  style: Style;
}

interface Props {
  selection: Rect;
  frame: Size;
  scale: number;
  pixelSource: CanvasImageSource | null;
  viewport: Size;
  doc: Doc;
  setDoc: (update: (doc: Doc) => Doc) => void;
  /**
   * Document mode (scrolling capture window): the editor sits inside a
   * scrolled, zoomed view; the toolbar is docked at the top of the window and
   * the plain mouse wheel scrolls, except while an annotation is selected
   * (or with Alt held), when it changes the size.
   */
  docked?: boolean;
  /** CSS zoom of the document view (document mode). */
  zoom?: number;
  /**
   * Drawn above the annotations but below the toolbar and its menus (the
   * selection's resize handles and border strips).
   */
  children?: React.ReactNode;
}

function clampTo(p: Point, r: Rect): Point {
  return {
    x: Math.min(Math.max(p.x, r.x), r.x + r.width),
    y: Math.min(Math.max(p.y, r.y), r.y + r.height),
  };
}

function inside(p: Point, r: Rect): boolean {
  return p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height;
}

function toHex(n: number): string {
  return n.toString(16).padStart(2, "0").toUpperCase();
}

function shapeIsBigEnough(o: Annotation): boolean {
  switch (o.type) {
    case "arrow":
    case "ruler":
      return Math.hypot(o.end.x - o.start.x, o.end.y - o.start.y) >= MIN_SHAPE;
    case "rect":
    case "ellipse":
    case "blur":
    case "redact":
      return o.rect.width >= MIN_SHAPE && o.rect.height >= MIN_SHAPE;
    default:
      return true;
  }
}

const HANDLE_CURSORS: Record<string, string> = {
  start: "move",
  end: "move",
};

/** Annotation editor on the confirmed selection (SPEC F5–F8). */
export function Editor({
  selection,
  frame,
  scale,
  pixelSource,
  viewport,
  doc,
  setDoc,
  docked = false,
  zoom = 1,
  children,
}: Props) {
  const services = useOverlay();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const nextId = useRef(1);

  const [tool, setTool] = useState<Tool>("arrow");
  const [localStyles, setLocalStyles] = useState<Partial<Record<string, ToolStyle>>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [live, setLive] = useState<Annotation | null>(null);
  const [textEdit, setTextEdit] = useState<TextEdit | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null); // CSS pixels, window
  const [cursorPixel, setCursorPixel] = useState<Point | null>(null); // device pixels, frame
  const [hoverCursor, setHoverCursor] = useState("crosshair");
  const [picked, setPicked] = useState<PickedColor | null>(null);
  const [toolbarSize, setToolbarSize] = useState<Size>({ width: 760, height: 44 });
  const [rulerOverride, setRulerOverride] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  // ⌥⇧T with the toolbar up: select words inside the area (annotations drawn in).
  const [textPick, setTextPick] = useState<Annotation[] | null>(null);
  const busyRef = useRef(false);

  // Saved settings (they may arrive after the editor opened) plus changes made now.
  const styles = { ...services.annotation?.tools, ...localStyles };
  const includeRulers = rulerOverride ?? services.annotation?.includeRulersInExport ?? true;
  // Settings → Toolbar. The docked toolbar (scrolling capture window) is always the bar.
  const toolbarStyle = docked ? "bar" : (services.annotation?.toolbarStyle ?? "arc");
  const ring = toolbarStyle === "radial" || toolbarStyle === "arc" ? toolbarStyle : null;
  const style = styleOf(tool, styles);
  const objects = doc.objects;
  const selected = objects.find((o) => o.id === selectedId) ?? null;
  // The toolbar shows (and changes) the selected object's style when there is one.
  const shownStyle = selected ? { ...style, ...toLogicalStyle(selected.style, scale) } : style;

  function id(): string {
    return `o${nextId.current++}`;
  }

  // --- Rendering ------------------------------------------------------------

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    if (canvas.width !== frame.width || canvas.height !== frame.height) {
      canvas.width = frame.width;
      canvas.height = frame.height;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.beginPath();
    ctx.rect(selection.x, selection.y, selection.width, selection.height);
    ctx.clip();
    const shown = objects.map((o) => (live && o.id === live.id ? live : o));
    if (draft) shown.push(draft);
    renderAnnotations(ctx, shown, {
      source: pixelSource,
      scale,
      includeRulers: true, // always visible while editing
      hiddenIds: textEdit?.id ? new Set([textEdit.id]) : undefined,
    });
    ctx.restore();

    // Selection chrome for the selected object.
    const sel = live ?? selected;
    if (sel && !textEdit) {
      const b = boundsOf(sel);
      const pad = 4 * scale;
      ctx.save();
      ctx.lineWidth = Math.max(1, scale);
      ctx.setLineDash([4 * scale, 3 * scale]);
      // Accent of the dark chrome (Settings → Appearance).
      ctx.strokeStyle =
        getComputedStyle(document.documentElement).getPropertyValue("--chrome-accent").trim() ||
        "#0a84ff";
      if (sel.type !== "arrow" && sel.type !== "ruler") {
        ctx.strokeRect(b.x - pad, b.y - pad, b.width + 2 * pad, b.height + 2 * pad);
      }
      ctx.setLineDash([]);
      const hs = HANDLE * scale;
      for (const h of handlesOf(sel)) {
        const p = handlePosition(sel, h);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(p.x - hs / 2, p.y - hs / 2, hs, hs);
        ctx.strokeRect(p.x - hs / 2, p.y - hs / 2, hs, hs);
      }
      ctx.restore();
    }
  }, [objects, draft, live, selected, textEdit, frame, selection, pixelSource, scale]);

  // Measure the toolbar so it can be placed exactly (its width depends on the tool).
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const measure = () => {
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      if (width && height)
        setToolbarSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ring]);

  // --- Styles -----------------------------------------------------------------

  function changeStyle(patch: Partial<ToolStyle>, mergeKey?: string) {
    const next = { ...style, ...patch };
    setLocalStyles((s) => ({ ...s, [tool]: next }));
    services.saveToolStyle(tool, next);
    // Restyle the selected object: only the properties that changed.
    if (selected && selected.type === tool) {
      const device = toDeviceStyle({ ...shownStyle, ...patch }, scale);
      const changed: Partial<Style> = {};
      if (patch.color !== undefined) changed.color = device.color;
      if (patch.width !== undefined) changed.width = device.width;
      if (patch.fontSize !== undefined) changed.fontSize = device.fontSize;
      const target = selected;
      setDoc((d) =>
        updateObject(d, { ...target, style: { ...target.style, ...changed } }, mergeKey),
      );
    }
    if (textEdit && patch.fontSize !== undefined && tool === "text") {
      setTextEdit({
        ...textEdit,
        style: { ...textEdit.style, fontSize: Math.round(patch.fontSize * scale) },
      });
    }
    if (textEdit && patch.color !== undefined && tool === "text") {
      setTextEdit({ ...textEdit, style: { ...textEdit.style, color: patch.color } });
    }
  }

  // Scroll changes the size (width or font size). One scroll gesture = one undo step.
  const wheel = useRef({ acc: 0, key: "", last: 0, n: 0 });
  /** Returns true when the wheel changed the size (the caller then stops scrolling). */
  function onWheel(e: Pick<WheelEvent, "deltaY" | "deltaMode" | "altKey" | "ctrlKey" | "metaKey">) {
    // Document view: Ctrl/⌘ + wheel zooms. The wheel resizes while an
    // annotation is selected (e.g. right after drawing it) or with Alt held;
    // otherwise it scrolls the (possibly tall) image.
    if (docked && (e.ctrlKey || e.metaKey || (!e.altKey && !selected))) return false;
    const range = sizeRange(tool);
    const prop = sizeProp(tool);
    if (!range || !prop) return false;
    const w = wheel.current;
    const now = performance.now();
    if (now - w.last > 700) {
      w.n += 1;
      w.key = `wheel-${w.n}`;
      w.acc = 0;
    }
    w.last = now;
    // Mouse wheels send ~100 per notch, trackpads many small deltas.
    w.acc += e.deltaMode === 1 ? e.deltaY * 25 : e.deltaY;
    const notches = Math.trunc(w.acc / 25);
    if (notches === 0) return true;
    w.acc -= notches * 25;
    const current = sizeOf(tool, shownStyle) ?? range.min;
    const next = stepSize(tool, current, -notches);
    if (next === current) return true;
    changeStyle({ [prop]: next }, w.key);
    services.toast(`${toolInfo(tool).label} size: ${next} ${range.unit}`);
    return true;
  }

  // Document view: React wheel listeners are passive, so use a native one
  // that can stop the scroll view from scrolling while the size changes.
  const wheelHandler = useRef(onWheel);
  useEffect(() => {
    wheelHandler.current = onWheel;
  });
  useEffect(() => {
    const el = rootRef.current;
    if (!docked || !el) return;
    const listener = (e: WheelEvent) => {
      if (wheelHandler.current(e)) e.preventDefault();
    };
    el.addEventListener("wheel", listener, { passive: false });
    return () => el.removeEventListener("wheel", listener);
  }, [docked]);

  function chooseTool(next: Tool) {
    commitText();
    setTool(next);
    setSelectedId(null);
    setPicked(null);
  }

  // --- Text -------------------------------------------------------------------

  // Pointer-down and blur can both finish the same edit; commit only once.
  const textEditRef = useRef<TextEdit | null>(null);
  useEffect(() => {
    textEditRef.current = textEdit;
  }, [textEdit]);

  function commitText() {
    const textEdit = textEditRef.current;
    if (!textEdit) return;
    textEditRef.current = null;
    const text = textEdit.text.replace(/\s+$/, "");
    const existing = textEdit.id ? objects.find((o) => o.id === textEdit.id) : null;
    if (!text) {
      if (existing) setDoc((d) => removeObject(d, existing.id));
    } else if (existing && existing.type === "text") {
      setDoc((d) => updateObject(d, { ...existing, text, style: textEdit.style }));
    } else {
      const obj: TextObject = {
        id: id(),
        type: "text",
        at: textEdit.at,
        text,
        style: textEdit.style,
      };
      setDoc((d) => addObject(d, obj));
    }
    setTextEdit(null);
  }

  function editText(obj: TextObject) {
    setSelectedId(null);
    setTextEdit({ id: obj.id, at: obj.at, text: obj.text, style: obj.style });
  }

  useEffect(() => {
    if (textEdit) textRef.current?.focus();
  }, [textEdit?.id, textEdit?.at.x, textEdit?.at.y]); // eslint-disable-line react-hooks/exhaustive-deps

  // --- Colour picker ------------------------------------------------------------

  function pick(p: Point) {
    const canvas = pixelSource as HTMLCanvasElement | null;
    const ctx = canvas?.getContext?.("2d");
    if (!ctx) {
      services.toast("The screen pixels are still loading. Try again in a moment.");
      return;
    }
    const [r, g, b] = ctx.getImageData(Math.floor(p.x), Math.floor(p.y), 1, 1).data;
    const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    setPicked({ hex, rgb: [r, g, b] });
    copyText(hex)
      .then(() => services.toast(`Copied ${hex}`))
      .catch((err) => services.toast(String(err)));
  }

  // --- Output (copy / save) ------------------------------------------------------

  // Latest values for window key handlers and async output.
  const keyState = useRef({ selectedId, textEdit, tool, doc, includeRulers, docked, textPick });
  useEffect(() => {
    keyState.current = { selectedId, textEdit, tool, doc, includeRulers, docked, textPick };
  });

  /** The objects to export, including text that is still being typed. */
  function exportObjects(): Annotation[] {
    const list = keyState.current.doc.objects;
    const edit = textEditRef.current;
    if (!edit) return list;
    const text = edit.text.replace(/\s+$/, "");
    if (edit.id) {
      return list.flatMap((o) =>
        o.id === edit.id && o.type === "text"
          ? text
            ? [{ ...o, text, style: edit.style }]
            : []
          : [o],
      );
    }
    if (!text) return list;
    return [...list, { id: "pending-text", type: "text", at: edit.at, text, style: edit.style }];
  }

  async function output(kind: "copy" | "copyText" | "save" | "saveAs") {
    if (busyRef.current) return;
    const source = pixelSource as unknown as PixelCanvas | null;
    if (!source || typeof (source as { getContext?: unknown }).getContext !== "function") {
      services.toast("The screen pixels are still loading. Try again in a moment.", "error");
      return;
    }
    const objects = exportObjects();
    commitText();
    busyRef.current = true;
    setBusy(true);
    try {
      const image = flatten(source, selection, objects, {
        scale,
        includeRulers: keyState.current.includeRulers,
      });
      if (kind === "copy") {
        await copyImage(image, services.displayId);
        setCopiedAt((n) => (n ?? 0) + 1);
      } else if (kind === "copyText") {
        // The flattened image: text under blur / redact is never recognised.
        services.toast("Reading text…");
        await copyImageText(image, services.displayId);
      } else await saveImage(image, services.displayId, kind === "saveAs");
      // On success Rust closes the overlay and shows the toast.
    } catch (err) {
      // The overlay stays open so the work is not lost.
      services.toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  const [copiedAt, setCopiedAt] = useState<number | undefined>(undefined);
  const outputRef = useRef(output);
  useEffect(() => {
    outputRef.current = output;
  });

  // The "Copy text" hotkey while the toolbar is up: select words in this area.
  const openTextPickRef = useRef(() => {});
  useEffect(() => {
    openTextPickRef.current = () => {
      if (keyState.current.textPick) return;
      const objects = exportObjects();
      commitText();
      setSelectedId(null);
      setTextPick(objects);
    };
  });
  useEffect(() => {
    if (docked) return;
    const unlisten = onTextHotkey(() => openTextPickRef.current());
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [docked]);

  /** Enter: add the current tool's annotation in the middle (keyboard only). */
  function placeWithKeyboard() {
    const s = toDeviceStyle(style, scale);
    const steps = doc.objects.filter((o) => o.type === "step").length;
    const placed = placeByKeyboard(tool, selection, s, id(), doc.nextSeq, steps);
    if (!placed) return;
    if (placed.kind === "text") {
      setTextEdit({ id: null, at: placed.at, text: "", style: s });
      return;
    }
    const obj = placed.object;
    setDoc((d) =>
      addObject(obj.type === "step" ? { ...d, nextSeq: Math.max(d.nextSeq, obj.seq + 1) } : d, obj),
    );
    setSelectedId(obj.id);
  }
  const placeRef = useRef(placeWithKeyboard);
  useEffect(() => {
    placeRef.current = placeWithKeyboard;
  });

  // --- Pointer ------------------------------------------------------------------

  /** Pointer position in device pixels of the frame (offset and zoom aware). */
  function devicePoint(e: PointerEvent | React.MouseEvent): Point {
    const r = rootRef.current?.getBoundingClientRect();
    const x = (e.clientX - (r?.left ?? 0)) / zoom;
    const y = (e.clientY - (r?.top ?? 0)) / zoom;
    return toDevice({ x, y }, scale);
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    // Right-click (or Control-click on a Mac) selects the drawing under the
    // pointer, whatever the tool, so even a pen stroke can be picked up and
    // then moved or resized by its handles. On empty space it deselects.
    const secondary = e.button === 2 || (e.button === 0 && e.ctrlKey && services.isMac);
    if (secondary) {
      e.stopPropagation();
      e.preventDefault();
      if (textEdit) commitText();
      const hit = topmostAt(objects, devicePoint(e), HIT * scale);
      setSelectedId(hit?.id ?? null);
      if (hit) {
        setTool(hit.type);
        setPicked(null);
      }
      return;
    }
    if (e.button !== 0) return;
    e.stopPropagation();
    const raw = devicePoint(e);
    if (textEdit) {
      commitText();
      return;
    }
    if (tool === "picker") {
      pick(clampTo(raw, { x: 0, y: 0, width: frame.width - 1, height: frame.height - 1 }));
      return;
    }
    if (selected) {
      const h = handleAt(selected, raw, (HANDLE / 2 + 2) * scale);
      if (h) {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        setDrag({ kind: "resize", handle: h, original: selected });
        return;
      }
    }
    const hit = topmostAt(objects, raw, HIT * scale);
    const freehand = tool === "pen" || tool === "highlighter";
    if (hit && (!freehand || hit.id === selectedId)) {
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setSelectedId(hit.id);
      setTool(hit.type);
      setDrag({ kind: "move", start: raw, original: hit });
      return;
    }
    setSelectedId(null);
    if (!inside(raw, selection)) return;
    const p = raw;
    const s = toDeviceStyle(style, scale);

    if (tool === "text") {
      setTextEdit({ id: null, at: p, text: "", style: s });
      return;
    }
    if (tool === "step") {
      const seq = doc.nextSeq;
      const obj: Annotation = { id: id(), type: "step", at: p, seq, style: s };
      setDoc((d) => addObject({ ...d, nextSeq: Math.max(d.nextSeq, seq + 1) }, obj));
      return;
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ kind: "draw", start: p });
    const key = id();
    switch (tool) {
      case "arrow":
      case "ruler":
        setDraft({ id: key, type: tool, start: p, end: p, style: s });
        break;
      case "pen":
      case "highlighter":
        setDraft({ id: key, type: tool, points: [p], style: s });
        break;
      default:
        setDraft({ id: key, type: tool, rect: { x: p.x, y: p.y, width: 0, height: 0 }, style: s });
    }
  }

  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const raw = devicePoint(e);
    setCursor({ x: e.clientX, y: e.clientY });
    setCursorPixel(raw);
    const p = clampTo(raw, selection);

    if (!drag) {
      if (tool === "picker") return setHoverCursor("crosshair");
      if (selected) {
        const h = handleAt(selected, raw, (HANDLE / 2 + 2) * scale);
        if (h) return setHoverCursor(HANDLE_CURSORS[h] ?? cursorFor(h as never));
      }
      const hit = topmostAt(objects, raw, HIT * scale);
      const freehand = tool === "pen" || tool === "highlighter";
      if (hit && (!freehand || hit.id === selectedId)) return setHoverCursor("move");
      return setHoverCursor(tool === "text" ? "text" : "crosshair");
    }

    if (drag.kind === "move") {
      setLive(translate(drag.original, raw.x - drag.start.x, raw.y - drag.start.y));
    } else if (drag.kind === "resize") {
      setLive(resizeObject(drag.original, drag.handle, p));
    } else if (draft) {
      const start = drag.start;
      switch (draft.type) {
        case "arrow":
          setDraft({ ...draft, end: e.shiftKey ? constrainLine(start, p) : p });
          break;
        case "ruler":
          setDraft({ ...draft, end: e.shiftKey ? constrainLine(start, p) : snapRuler(start, p) });
          break;
        case "pen":
        case "highlighter": {
          if (e.shiftKey) {
            setDraft({ ...draft, points: [start, constrainLine(start, p)] });
          } else {
            const last = draft.points[draft.points.length - 1];
            if (Math.hypot(p.x - last.x, p.y - last.y) >= 1)
              setDraft({ ...draft, points: [...draft.points, p] });
          }
          break;
        }
        case "rect":
        case "ellipse":
        case "blur":
        case "redact": {
          const r = boxFromDrag(start, p, e.shiftKey);
          // Keep a Shift-square inside the selection.
          const tl = clampTo({ x: r.x, y: r.y }, selection);
          const br = clampTo({ x: r.x + r.width, y: r.y + r.height }, selection);
          setDraft({
            ...draft,
            rect: { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y },
          });
          break;
        }
      }
    }
  }

  function onPointerUp() {
    if (drag?.kind === "draw" && draft) {
      if (shapeIsBigEnough(draft)) {
        setDoc((d) => addObject(d, draft));
        if (draft.type !== "pen" && draft.type !== "highlighter") setSelectedId(draft.id);
      }
      setDraft(null);
    } else if ((drag?.kind === "move" || drag?.kind === "resize") && live) {
      const final = live;
      setDoc((d) => updateObject(d, final));
    }
    setLive(null);
    setDrag(null);
  }

  function onDoubleClick(e: React.MouseEvent) {
    e.stopPropagation();
    const hit = topmostAt(objects, devicePoint(e), HIT * scale);
    if (hit?.type === "text") editText(hit);
  }

  // --- Keyboard -----------------------------------------------------------------

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // A modal dialog (shortcuts cheat sheet) has the keyboard.
      if (document.querySelector('[aria-modal="true"]')) return;
      // Selecting words: the text layer has the keyboard.
      if (keyState.current.textPick) return;
      const { selectedId, textEdit } = keyState.current;
      if (textEdit) {
        // Save works while typing; ⌘C stays "copy the selected text".
        if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "s") {
          e.preventDefault();
          e.stopImmediatePropagation();
          if (!e.repeat) void outputRef.current(e.shiftKey ? "saveAs" : "save");
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopImmediatePropagation();
          (document.activeElement as HTMLElement | null)?.blur();
        }
        return; // the text field handles every other key
      }
      // Scrolling-capture editor window: Esc first deselects, so it does not
      // close the window (and lose the stitched image) by accident. In the
      // overlay, Esc cancels the capture at once (Martin's change).
      if (e.key === "Escape" && selectedId && keyState.current.docked) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSelectedId(null);
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey && (key === "c" || key === "s")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.repeat) return;
        if (key === "c") void outputRef.current(e.shiftKey ? "copyText" : "copy");
        else void outputRef.current(e.shiftKey ? "saveAs" : "save");
        return;
      }
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setSelectedId(null);
        setDoc((d) => (e.shiftKey ? redo(d) : undo(d)));
        return;
      }
      if (mod && e.key.toLowerCase() === "y" && !e.shiftKey) {
        e.preventDefault();
        setDoc(redo);
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && selectedId) {
        e.preventDefault();
        setDoc((d) => removeObject(d, selectedId));
        setSelectedId(null);
        return;
      }
      // Enter on a focused button or field keeps its normal meaning.
      const focused = document.activeElement;
      const onControl =
        focused instanceof HTMLElement &&
        focused !== document.body &&
        focused.matches("button, input, select, textarea, [role='button'], [tabindex]");
      if (e.key === "Enter" && !mod && !e.altKey && !onControl) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) placeRef.current();
        return;
      }
      if (e.key.startsWith("Arrow") && selectedId) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        setDoc((d) => {
          const obj = d.objects.find((o) => o.id === selectedId);
          return obj ? updateObject(d, translate(obj, dx, dy)) : d;
        });
        return;
      }
      if (!mod && !e.altKey && e.key.length === 1) {
        const next = toolForKey(e.key);
        if (next) {
          e.preventDefault();
          setTool(next);
          setSelectedId(null);
          setPicked(null);
        }
      }
    }
    // Capture phase: runs before the selection layer's own handler.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [setDoc]);

  // --- Layout -------------------------------------------------------------------

  const cssSel = {
    x: selection.x / scale,
    y: selection.y / scale,
    width: selection.width / scale,
    height: selection.height / scale,
  };
  const tb = docked
    ? {
        x: Math.max(8, Math.round((viewport.width - toolbarSize.width) / 2)),
        y: 8,
        // Docked at the top of the window: tooltips open below the toolbar.
        side: "docked",
      }
    : placeToolbar(cssSel, toolbarSize, viewport);
  const cursorStyle =
    drag?.kind === "move" ? "move" : drag?.kind === "resize" ? hoverCursor : hoverCursor;
  const pixel = cursorPixel
    ? {
        x: Math.max(0, Math.min(Math.floor(cursorPixel.x), frame.width - 1)),
        y: Math.max(0, Math.min(Math.floor(cursorPixel.y), frame.height - 1)),
      }
    : null;
  const toolbarProps: ToolbarProps = {
    tool,
    style: shownStyle,
    isMac: services.isMac,
    canUndo: canUndo(doc),
    canRedo: canRedo(doc),
    includeRulers,
    picked,
    onTool: chooseTool,
    onStyle: changeStyle,
    onUndo: () => {
      setSelectedId(null);
      setDoc(undo);
    },
    onRedo: () => {
      setSelectedId(null);
      setDoc(redo);
    },
    onIncludeRulers: (v) => {
      setRulerOverride(v);
      services.setIncludeRulers(v);
    },
    onCopy: () => void output("copy"),
    onSave: () => void output("save"),
    onSaveAs: () => void output("saveAs"),
    onCopyText: () => void output("copyText"),
    busy,
    copiedAt,
    onScrollCapture:
      !docked && services.startScroll
        ? () => {
            commitText();
            services.startScroll?.(selection);
          }
        : undefined,
    scrollShortcut: services.scrollShortcut,
    onRecord:
      !docked && services.startRecord
        ? () => {
            commitText();
            services.startRecord?.(selection);
          }
        : undefined,
    recordShortcut: services.recordShortcut,
  };
  // In document mode the toolbar and loupe live outside the zoomed view.
  const floating = (node: React.ReactNode) => (docked ? createPortal(node, document.body) : node);
  const cssSize = docked ? { width: frame.width / scale, height: frame.height / scale } : null;

  return (
    <div
      ref={rootRef}
      className={docked ? "editor editor-doc" : "editor"}
      data-testid="editor"
      data-tool={tool}
      style={{ cursor: cursorStyle, ...cssSize }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      // Right-click selects a drawing; the browser's own menu never shows.
      onContextMenu={(e) => e.preventDefault()}
      onWheel={docked ? undefined : (e) => void onWheel(e)}
      // A mouse-down on the surface must not move focus: that would blur (and
      // end) a text field that was just placed. Inside the text field it may.
      // Sliders need the default mouse-down to be dragged.
      onMouseDown={(e) => {
        const target = e.target as Element;
        if (target === textRef.current || target.closest?.('input[type="range"]')) return;
        e.preventDefault();
      }}
    >
      <canvas
        ref={canvasRef}
        className="editor-canvas"
        style={cssSize ?? undefined}
        data-testid="annotations"
        data-count={objects.length}
        data-types={objects.map((o) => o.type).join(",")}
        data-selected={selected?.type ?? ""}
        data-selected-box={
          selected
            ? (({ x, y, width, height }) =>
                [x, y, width, height].map((v) => Math.round(v)).join(","))(boundsOf(selected))
            : ""
        }
        data-steps={objects
          .filter((o) => o.type === "step")
          .map((o) => stepNumbers(objects).get(o.id))
          .join(",")}
      />
      {textEdit && (
        <textarea
          ref={textRef}
          className="text-editor"
          aria-label="Text annotation"
          value={textEdit.text}
          spellCheck={false}
          rows={Math.max(1, textEdit.text.split("\n").length)}
          style={{
            left: textEdit.at.x / scale,
            top: textEdit.at.y / scale,
            color: textEdit.style.color,
            font: `500 ${textEdit.style.fontSize / scale}px ${FONT_FAMILY}`,
            lineHeight: LINE_HEIGHT,
            width: `${Math.max(4, ...textEdit.text.split("\n").map((l) => l.length + 2))}ch`,
          }}
          onChange={(e) => setTextEdit({ ...textEdit, text: e.target.value })}
          onBlur={commitText}
          onPointerDown={(e) => e.stopPropagation()}
        />
      )}
      {children}
      {tool === "picker" &&
        cursor &&
        pixel &&
        floating(<Loupe cursor={cursor} pixel={pixel} source={pixelSource} viewport={viewport} />)}
      {textPick && (
        <TextSelectLayer
          frame={frame}
          scale={scale}
          pixelSource={pixelSource}
          area={selection}
          objects={textPick}
          onClose={() => setTextPick(null)}
        />
      )}
      {!textPick &&
        floating(
          ring ? (
            <RingToolbar {...toolbarProps} shape={ring} selection={cssSel} viewport={viewport} />
          ) : (
            <Toolbar
              ref={toolbarRef}
              {...toolbarProps}
              island={toolbarStyle === "island"}
              left={tb.x}
              top={tb.y}
              side={tb.side}
            />
          ),
        )}
    </div>
  );
}

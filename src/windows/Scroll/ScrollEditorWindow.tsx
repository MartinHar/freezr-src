import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import { emptyDoc, type Doc } from "../../editor/history";
import {
  closeScrollEditor,
  getSettings,
  getStitchedImage,
  releaseStitchedImage,
  scrollUrl,
  setSettings,
  type Settings,
  type StitchedMeta,
  type ToolStyle,
} from "../../lib/ipc";
import { detectPlatform } from "../../lib/shortcut";
import { ShortcutSheet } from "../../components/ShortcutSheet";
import { Editor } from "../Overlay/Editor";
import { OverlayContext, type OverlayServices } from "../Overlay/context";
import { SIDE_GAP, TOP_GAP, clampZoom, contentOffset, fitZoom, stepZoom } from "./zoom";

async function loadImage(meta: StitchedMeta): Promise<HTMLCanvasElement> {
  const response = await fetch(scrollUrl("result", meta.version));
  if (!response.ok) throw new Error(`image request failed with status ${response.status}`);
  const bytes = new Uint8ClampedArray(await response.arrayBuffer());
  if (bytes.length !== meta.width * meta.height * 4) {
    throw new Error(`image has ${bytes.length} bytes, expected ${meta.width * meta.height * 4}`);
  }
  const canvas = document.createElement("canvas");
  canvas.width = meta.width;
  canvas.height = meta.height;
  canvas.className = "se-image";
  canvas.style.width = `${meta.width / meta.scaleFactor}px`;
  canvas.style.height = `${meta.height / meta.scaleFactor}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2D canvas context");
  ctx.putImageData(new ImageData(bytes, meta.width, meta.height), 0, 0);
  return canvas;
}

/**
 * The stitched scrolling capture in a scrollable, zoomable view with the
 * annotation editor on top (SPEC F4: "output opens in the annotation editor").
 * Plain wheel scrolls, ⌘/Ctrl + wheel or ⌘+ / ⌘− zoom, ⌘0 fits the width.
 */
export function ScrollEditorWindow() {
  const [meta, setMeta] = useState<StitchedMeta | null>(null);
  const [source, setSource] = useState<HTMLCanvasElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  /** Image size in CSS pixels at 100 %, for zoom maths. */
  const cssSize = useRef({ width: 1, height: 1 });
  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  const [doc, setDocState] = useState<Doc>(emptyDoc);
  const setDoc = useCallback((update: (d: Doc) => Doc) => setDocState(update), []);
  const [annotation, setAnnotation] = useState<Settings["annotation"] | null>(null);
  const [hotkeys, setHotkeys] = useState<Settings["shortcuts"] | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<{
    text: string;
    kind: "info" | "error";
  } | null>(null);
  const [viewport, setViewport] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const scrollRef = useRef<HTMLDivElement>(null);
  const imageHost = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingStyles = useRef<Record<string, ToolStyle>>({});

  const toast = useCallback((message: string, kind: "info" | "error" = "info") => {
    setToastMessage({ text: message, kind });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMessage(null), kind === "error" ? 6000 : 2000);
  }, []);

  // Load once (StrictMode runs effects twice; the Rust copy is freed after the first load).
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    getSettings()
      .then((s) => {
        setAnnotation(s.annotation);
        setHotkeys(s.shortcuts);
      })
      .catch((err) => console.error("Could not load settings", err));
    (async () => {
      const m = await getStitchedImage();
      if (!m) throw new Error("This capture is no longer available.");
      const canvas = await loadImage(m);
      await releaseStitchedImage(m.version).catch(() => {});
      const initial = fitZoom(m.width / m.scaleFactor, window.innerWidth);
      zoomRef.current = initial;
      cssSize.current = { width: m.width / m.scaleFactor, height: m.height / m.scaleFactor };
      setZoom(initial);
      setSource(canvas);
      setMeta(m);
    })().catch((err) => {
      console.error("Could not load the scrolling capture", err);
      setError(err instanceof Error ? err.message : String(err));
    });
  }, []);

  // The image canvas is the visible base and the editor's pixel source.
  useLayoutEffect(() => {
    const host = imageHost.current;
    if (host && source && meta) host.replaceChildren(source);
  }, [source, meta]);

  // Inner size of the scroll view (without scrollbars), for centring the image.
  const [view, setView] = useState({ width: window.innerWidth, height: window.innerHeight });
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setView({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [meta]);

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const services: OverlayServices = useMemo(
    () => ({
      annotation,
      toast,
      isMac: detectPlatform() === "mac",
      displayId: meta?.displayId ?? 0,
      saveToolStyle: (tool, style) => {
        pendingStyles.current[tool] = style;
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => {
          const tools = pendingStyles.current;
          pendingStyles.current = {};
          setSettings({ annotation: { tools } }).catch((err) =>
            console.error("Could not save the tool style", err),
          );
        }, 400);
      },
      setIncludeRulers: (value) => {
        setSettings({ annotation: { includeRulersInExport: value } }).catch((err) =>
          console.error("Could not save the ruler setting", err),
        );
      },
    }),
    [annotation, toast, meta],
  );

  /** Change the zoom keeping the content point under (clientX, clientY) still. */
  const zoomTo = useCallback((next: number, clientX?: number, clientY?: number) => {
    const el = scrollRef.current;
    const current = zoomRef.current;
    if (next === current) return;
    zoomRef.current = next;
    setZoom(next);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const ax = (clientX ?? r.left + r.width / 2) - r.left;
    const ay = (clientY ?? r.top + r.height / 2) - r.top;
    const size = cssSize.current;
    const offset = (z: number) =>
      contentOffset(size.width * z, size.height * z, el.clientWidth, el.clientHeight);
    const before = offset(current);
    const after = offset(next);
    const cx = (el.scrollLeft + ax - before.left) / current;
    const cy = (el.scrollTop + ay - before.top) / current;
    requestAnimationFrame(() => {
      el.scrollLeft = cx * next + after.left - ax;
      el.scrollTop = cy * next + after.top - ay;
    });
  }, []);

  const fit = useCallback(() => {
    if (meta) zoomTo(fitZoom(meta.width / meta.scaleFactor, window.innerWidth));
  }, [meta, zoomTo]);

  // ⌘/Ctrl + wheel (and trackpad pinch) zooms. Needs a non-passive listener.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    function onWheel(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.01);
      zoomTo(clampZoom(zoomRef.current * factor), e.clientX, e.clientY);
    }
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomTo, meta]);

  // Zoom keys, and Esc closes the window when the editor did not use it.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        zoomTo(stepZoom(zoomRef.current, 1));
      } else if (mod && e.key === "-") {
        e.preventDefault();
        zoomTo(stepZoom(zoomRef.current, -1));
      } else if (mod && e.key === "0") {
        e.preventDefault();
        fit();
      } else if (e.key === "?" && !(e.target as HTMLElement | null)?.closest?.("textarea, input")) {
        e.preventDefault();
        setSheetOpen(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeScrollEditor().catch((err) => console.error("Could not close", err));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [zoomTo, fit]);

  if (error) {
    return (
      <div className="se-error" role="alert">
        <p>{error}</p>
        <button
          type="button"
          className="button-primary"
          onClick={() => closeScrollEditor().catch(() => {})}
        >
          Close
        </button>
      </div>
    );
  }
  if (!meta || !source) {
    return (
      <div className="se-loading" role="status">
        Loading the scrolling capture…
      </div>
    );
  }

  const cssW = meta.width / meta.scaleFactor;
  const cssH = meta.height / meta.scaleFactor;
  const mod = detectPlatform() === "mac" ? "⌘" : "Ctrl+";
  const offset = contentOffset(cssW * zoom, cssH * zoom, view.width, view.height);

  return (
    <OverlayContext.Provider value={services}>
      <div className="se-root" data-testid="scroll-editor" data-zoom={zoom}>
        <div className="se-scroll" ref={scrollRef} data-testid="scroll-view">
          <div
            className="se-sizer"
            style={{
              width: Math.max(view.width, cssW * zoom + 2 * SIDE_GAP),
              height: Math.max(view.height, cssH * zoom + TOP_GAP + SIDE_GAP),
            }}
          >
            <div
              className="se-content"
              style={{
                left: offset.left,
                top: offset.top,
                width: cssW,
                height: cssH,
                transform: `scale(${zoom})`,
              }}
            >
              <div ref={imageHost} className="se-image-host" />
              <Editor
                selection={{ x: 0, y: 0, width: meta.width, height: meta.height }}
                frame={{ width: meta.width, height: meta.height }}
                scale={meta.scaleFactor}
                pixelSource={source}
                viewport={viewport}
                doc={doc}
                setDoc={setDoc}
                docked
                zoom={zoom}
              />
            </div>
          </div>
        </div>
        <div className="toolbar se-zoom" role="toolbar" aria-label="Zoom">
          <button
            type="button"
            className="tb-button"
            aria-label="Zoom out"
            data-tooltip={`Zoom out · ${mod}−`}
            onClick={() => zoomTo(stepZoom(zoom, -1))}
          >
            <Minus size={18} />
          </button>
          <span className="se-zoom-value tb-text" data-testid="zoom-value">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            className="tb-button"
            aria-label="Zoom in"
            data-tooltip={`Zoom in · ${mod}+`}
            onClick={() => zoomTo(stepZoom(zoom, 1))}
          >
            <Plus size={18} />
          </button>
          <button
            type="button"
            className="tb-button"
            aria-label="Fit width"
            data-tooltip={`Fit width · ${mod}0`}
            onClick={fit}
          >
            <Maximize2 size={18} />
          </button>
        </div>
        {sheetOpen && (
          <ShortcutSheet tone="dark" hotkeys={hotkeys} onClose={() => setSheetOpen(false)} />
        )}
        {toastMessage && (
          <div
            className={toastMessage.kind === "error" ? "toast toast-error" : "toast"}
            role={toastMessage.kind === "error" ? "alert" : "status"}
            aria-live={toastMessage.kind === "error" ? "assertive" : "polite"}
          >
            {toastMessage.text}
          </div>
        )}
      </div>
    </OverlayContext.Provider>
  );
}

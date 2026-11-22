// Shared state and constants of the toolbar styles (bar / island, radial, arc).
import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  Circle,
  EyeOff,
  Grid3x3,
  Hash,
  Highlighter,
  MoveUpRight,
  Pencil,
  Pipette,
  Ruler,
  Square,
  Type,
} from "lucide-react";
import type { Tool } from "../../editor/types";

export const ICONS: Record<Tool, ReactNode> = {
  arrow: <MoveUpRight size={18} />,
  rect: <Square size={18} />,
  ellipse: <Circle size={18} />,
  pen: <Pencil size={18} />,
  highlighter: <Highlighter size={18} />,
  text: <Type size={18} />,
  step: <Hash size={18} />,
  blur: <Grid3x3 size={18} />,
  redact: <EyeOff size={18} />,
  ruler: <Ruler size={18} />,
  picker: <Pipette size={18} />,
};

/** Always on the bar. The sixth slot shows one of FLEX (Blur until another is picked). */
export const FIXED: Tool[] = ["arrow", "highlighter", "text", "step", "pen"];
export const FLEX: Tool[] = ["blur", "ellipse", "rect", "redact", "ruler", "picker"];

export type Open = "color" | "size" | "more" | "save" | null;

/**
 * Which popover is open (colour, size or a menu). Esc (before the editor sees
 * the key) or a click elsewhere closes it. `gesture` changes each time one
 * opens, so slider moves of one opening merge into one undo step.
 */
export function usePopovers() {
  const [open, setOpen] = useState<Open>(null);
  const [gesture, setGesture] = useState(0);
  const toggle = useCallback((which: Exclude<Open, null>) => {
    setOpen((o) => (o === which ? null : which));
    setGesture((g) => g + 1);
  }, []);
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setOpen(null);
      }
    }
    function onDown(e: PointerEvent) {
      if (!(e.target as Element | null)?.closest?.(".tb-popover, .tb-popover-anchor"))
        setOpen(null);
    }
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
    };
  }, [open]);
  return { open, setOpen, toggle, gesture };
}

/** True for 1.2 s after each successful copy ("Copied", same button width). */
export function useCopied(copiedAt: number | undefined): boolean {
  const [copied, setCopied] = useState(false);
  const [last, setLast] = useState(copiedAt);
  if (last !== copiedAt) {
    setLast(copiedAt);
    if (copiedAt) setCopied(true);
  }
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(t);
  }, [copied, copiedAt]);
  return copied;
}

/** True when the system asks for reduced motion (no animation end will come). */
export function reducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : true;
}

/**
 * Open / closed state of a collapsible toolbar with its transition phase.
 * The phase ends after `ms` (at once with reduced motion). It opens by itself:
 * at once (`opening`, for CSS keyframes), or from `start` (drawn closed) one
 * frame after mounting, so CSS transitions have a closed state to start from.
 */
export function useCollapse(ms: number, fromClosed = false) {
  const [phase, setPhase] = useState<"start" | "opening" | "open" | "closing" | "closed">(
    fromClosed ? "start" : "opening",
  );
  const expanded = phase === "opening" || phase === "open";
  useEffect(() => {
    if (phase !== "start") return;
    const open = () => setPhase((p) => (p === "start" ? "opening" : p));
    if (typeof requestAnimationFrame !== "function") return open();
    // Two frames: the closed state must be painted before it can transition.
    let id = requestAnimationFrame(() => (id = requestAnimationFrame(open)));
    return () => cancelAnimationFrame(id);
  }, [phase]);
  useEffect(() => {
    if (phase !== "opening" && phase !== "closing") return;
    const t = setTimeout(
      () => setPhase((p) => (p === "opening" ? "open" : p === "closing" ? "closed" : p)),
      reducedMotion() ? 0 : ms,
    );
    return () => clearTimeout(t);
  }, [phase, ms]);
  const setExpanded = useCallback((next: boolean) => {
    setPhase((p) => {
      if (p === "start") return next ? "opening" : "closed";
      const now = p === "opening" || p === "open";
      if (now === next) return p;
      return next ? "opening" : "closing";
    });
  }, []);
  return { phase, expanded, setExpanded };
}

/** Island morph length (CSS `--dur-5`). */
export const MORPH_MS = 480;

/**
 * Martin's Esc rule for the overlay toolbars: while the toolbar is collapsed
 * (a tool was picked and the ring closed, or the island was folded), Esc
 * opens the tool picker again instead of cancelling the capture. With the
 * picker open, Esc reaches the selection layer, which cancels the capture.
 * An open popover (`blocked`) handles Esc itself; a text being typed is
 * handled by the editor first.
 */
export function useEscapeReopens(collapsed: boolean, blocked: boolean, reopen: () => void) {
  useEffect(() => {
    if (!collapsed || blocked) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      reopen();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [collapsed, blocked, reopen]);
}

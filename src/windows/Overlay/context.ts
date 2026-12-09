import { createContext, useContext } from "react";
import type { Settings, ToolStyle } from "../../lib/ipc";
import type { Rect, Tool } from "../../editor/types";

/** Overlay-wide services the editor needs (settings, feedback, platform). */
export interface OverlayServices {
  annotation: Settings["annotation"] | null;
  saveToolStyle: (tool: Tool, style: ToolStyle) => void;
  setIncludeRulers: (value: boolean) => void;
  /** Short, auto-dismissing feedback (SPEC §4a rule 5). Errors stay longer. */
  toast: (message: string, kind?: "info" | "error") => void;
  isMac: boolean;
  /** The display this overlay covers (sent with save / copy). */
  displayId: number;
  /** Enter scrolling capture with this selection (overlay only). */
  startScroll?: (selection: Rect) => void;
  /** Shortcut label of the scrolling-capture hotkey, for its tooltip. */
  scrollShortcut?: string;
  /** Record this selection as a GIF, after a 3-2-1 countdown (overlay only). */
  startRecord?: (selection: Rect) => void;
  /** Shortcut label of the record hotkey, for its tooltip. */
  recordShortcut?: string;
  /** Shortcut labels of the "Capture window" and "Copy text" hotkeys (hint line). */
  windowShortcut?: string;
  textShortcut?: string;
}

export const OverlayContext = createContext<OverlayServices>({
  annotation: null,
  saveToolStyle: () => {},
  setIncludeRulers: () => {},
  toast: () => {},
  isMac: true,
  displayId: 0,
});

export function useOverlay(): OverlayServices {
  return useContext(OverlayContext);
}

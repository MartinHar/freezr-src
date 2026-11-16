import { createContext, useContext } from "react";
import type { Settings, ToolStyle } from "../../lib/ipc";
import type { Tool } from "../../editor/types";

/** Overlay-wide services the editor needs (settings, feedback, platform). */
export interface OverlayServices {
  annotation: Settings["annotation"] | null;
  saveToolStyle: (tool: Tool, style: ToolStyle) => void;
  setIncludeRulers: (value: boolean) => void;
  /** Short, auto-dismissing feedback (SPEC §4a rule 5). */
  toast: (message: string) => void;
  isMac: boolean;
}

export const OverlayContext = createContext<OverlayServices>({
  annotation: null,
  saveToolStyle: () => {},
  setIncludeRulers: () => {},
  toast: () => {},
  isMac: true,
});

export function useOverlay(): OverlayServices {
  return useContext(OverlayContext);
}

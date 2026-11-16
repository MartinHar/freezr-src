// Tool catalogue: names, single-letter shortcuts (SPEC §4a rule 2), options
// and default styles. Styles here are in logical (CSS) pixels; the editor
// multiplies by the display scale when it creates objects.

import type { ToolStyle } from "../lib/ipc";
import type { Style, Tool } from "./types";

export interface ToolInfo {
  id: Tool;
  label: string;
  /** Single-letter shortcut. */
  key: string;
  /** Which options the toolbar shows for this tool. */
  options: { color: boolean; width: boolean; fontSize: boolean };
}

const opt = (color: boolean, width: boolean, fontSize: boolean) => ({ color, width, fontSize });

export const TOOLS: readonly ToolInfo[] = [
  { id: "arrow", label: "Arrow", key: "A", options: opt(true, true, false) },
  { id: "rect", label: "Rectangle", key: "R", options: opt(true, true, false) },
  { id: "ellipse", label: "Ellipse", key: "O", options: opt(true, true, false) },
  { id: "pen", label: "Pen", key: "P", options: opt(true, true, false) },
  { id: "highlighter", label: "Highlighter", key: "H", options: opt(true, true, false) },
  { id: "text", label: "Text", key: "T", options: opt(true, false, true) },
  { id: "step", label: "Numbered step", key: "N", options: opt(true, false, true) },
  { id: "blur", label: "Blur", key: "B", options: opt(false, false, false) },
  { id: "redact", label: "Redact", key: "X", options: opt(false, false, false) },
  { id: "ruler", label: "Ruler", key: "M", options: opt(true, true, false) },
  { id: "picker", label: "Color picker", key: "I", options: opt(false, false, false) },
];

export function toolInfo(tool: Tool): ToolInfo {
  return TOOLS.find((t) => t.id === tool) ?? TOOLS[0];
}

/** Tool for a pressed letter (case-insensitive), if any. */
export function toolForKey(key: string): Tool | null {
  const upper = key.toUpperCase();
  return TOOLS.find((t) => t.key === upper)?.id ?? null;
}

/** Palette: vivid row, light row, dark row, greys. 10 columns. */
export const PALETTE: readonly { name: string; value: string }[] = [
  ["Red", "#ff3b30"],
  ["Orange", "#ff9500"],
  ["Yellow", "#ffcc00"],
  ["Green", "#34c759"],
  ["Teal", "#30b0c7"],
  ["Blue", "#0a84ff"],
  ["Indigo", "#5856d6"],
  ["Purple", "#af52de"],
  ["Pink", "#ff2d55"],
  ["Brown", "#a2845e"],
  ["Light red", "#ff9a94"],
  ["Light orange", "#ffc477"],
  ["Light yellow", "#ffe680"],
  ["Light green", "#98e6ac"],
  ["Light teal", "#94dbe7"],
  ["Light blue", "#8ac2ff"],
  ["Light indigo", "#acabeb"],
  ["Light purple", "#d7a9ef"],
  ["Light pink", "#ff96aa"],
  ["Light brown", "#d1c2ae"],
  ["Dark red", "#a1150d"],
  ["Dark orange", "#a85f00"],
  ["Dark yellow", "#9e7e00"],
  ["Dark green", "#1e7a35"],
  ["Dark teal", "#1c6b79"],
  ["Dark blue", "#0050a8"],
  ["Dark indigo", "#2f2d8c"],
  ["Dark purple", "#6b2a8f"],
  ["Dark pink", "#a3102f"],
  ["Dark brown", "#5f4a31"],
  ["White", "#ffffff"],
  ["Grey 10", "#e5e5e5"],
  ["Grey 25", "#bfbfbf"],
  ["Grey 40", "#999999"],
  ["Grey 55", "#737373"],
  ["Grey 70", "#4d4d4d"],
  ["Grey 80", "#333333"],
  ["Grey 90", "#1a1a1a"],
  ["Black", "#000000"],
  ["Cool grey", "#8e8e93"],
].map(([name, value]) => ({ name, value }));

/** Which style property the size control changes for a tool. */
export function sizeProp(tool: Tool): "width" | "fontSize" | null {
  const info = toolInfo(tool).options;
  if (info.width) return "width";
  if (info.fontSize) return "fontSize";
  if (tool === "ruler") return "width";
  return null;
}

export interface SizeRange {
  min: number;
  max: number;
  /** Change per scroll notch / +- button. */
  step: number;
  unit: string;
}

/** Allowed size values for a tool, in logical pixels. */
export function sizeRange(tool: Tool): SizeRange | null {
  switch (sizeProp(tool)) {
    case "width":
      return tool === "highlighter"
        ? { min: 6, max: 64, step: 2, unit: "px" }
        : { min: 1, max: 24, step: 1, unit: "px" };
    case "fontSize":
      return tool === "step"
        ? { min: 10, max: 48, step: 2, unit: "pt" }
        : { min: 10, max: 96, step: 2, unit: "pt" };
    default:
      return null;
  }
}

/** Current size value of a style for a tool. */
export function sizeOf(tool: Tool, style: ToolStyle): number | null {
  const prop = sizeProp(tool);
  return prop ? style[prop] : null;
}

/** Size after `steps` notches up (positive) or down, clamped to the range. */
export function stepSize(tool: Tool, value: number, steps: number): number {
  const range = sizeRange(tool);
  if (!range) return value;
  const next = value + steps * range.step;
  return Math.min(range.max, Math.max(range.min, Math.round(next)));
}

/** Clamp a size (from the slider) to the tool's range. */
export function clampSize(tool: Tool, value: number): number {
  const range = sizeRange(tool);
  if (!range) return value;
  return Math.min(range.max, Math.max(range.min, Math.round(value)));
}

/** Device-pixel style back to logical, for showing a selected object's style. */
export function toLogicalStyle(style: Style, scale: number): ToolStyle {
  return {
    color: style.color,
    width: Math.max(1, Math.round(style.width / scale)),
    fontSize: Math.round(style.fontSize / scale),
  };
}

const DEFAULTS: Record<Tool, ToolStyle> = {
  arrow: { color: "#ff3b30", width: 4, fontSize: 20 },
  rect: { color: "#ff3b30", width: 4, fontSize: 20 },
  ellipse: { color: "#ff3b30", width: 4, fontSize: 20 },
  pen: { color: "#ff3b30", width: 4, fontSize: 20 },
  highlighter: { color: "#ffcc00", width: 18, fontSize: 20 },
  text: { color: "#ff3b30", width: 2, fontSize: 20 },
  step: { color: "#ff3b30", width: 2, fontSize: 16 },
  blur: { color: "#000000", width: 0, fontSize: 20 },
  redact: { color: "#000000", width: 0, fontSize: 20 },
  ruler: { color: "#ff2d55", width: 2, fontSize: 12 },
  picker: { color: "#000000", width: 0, fontSize: 20 },
};

/** Remembered style for a tool, falling back to the default. */
export function styleOf(
  tool: Tool,
  saved: Partial<Record<string, ToolStyle>> | undefined,
): ToolStyle {
  return { ...DEFAULTS[tool], ...saved?.[tool] };
}

/** Logical style → device-pixel style for new objects. */
export function toDeviceStyle(style: ToolStyle, scale: number): Style {
  return {
    color: style.color,
    width: Math.max(1, Math.round(style.width * scale)),
    fontSize: Math.round(style.fontSize * scale),
  };
}

/** Shortcut labels for tooltips, platform aware. */
export function modKey(isMac: boolean): string {
  return isMac ? "⌘" : "Ctrl+";
}

// Every shortcut of the app in one place, for the cheat sheet (opened with
// `?` in the overlay and the History tab, and from Settings → Shortcuts).
import { TOOLS } from "../editor/tools";
import type { Settings } from "./ipc";
import { formatShortcut, type Platform } from "./shortcut";

export interface SheetEntry {
  keys: string;
  action: string;
}

export interface SheetSection {
  title: string;
  entries: SheetEntry[];
}

/** Sections of the cheat sheet. `hotkeys` are the user's global shortcuts. */
export function shortcutSheet(
  platform: Platform,
  hotkeys?: Settings["shortcuts"] | null,
): SheetSection[] {
  const mac = platform === "mac";
  const mod = mac ? "⌘" : "Ctrl+";
  const shift = mac ? "⇧" : "Shift+";
  const alt = mac ? "⌥" : "Alt+";
  const del = mac ? "⌫" : "Del";
  const fmt = (combo: string) => formatShortcut(combo, platform);

  const global: SheetEntry[] = hotkeys
    ? [
        { keys: fmt(hotkeys.captureRegion), action: "Capture an area" },
        { keys: fmt(hotkeys.captureScrolling), action: "Scrolling capture" },
        { keys: fmt(hotkeys.record), action: "Record a GIF (press again to stop)" },
        { keys: fmt(hotkeys.captureText), action: "Select and copy text on the screen" },
        { keys: fmt(hotkeys.captureWindow), action: "Capture one window" },
        { keys: fmt(hotkeys.openHistory), action: "Open History" },
      ]
    : [];

  return [
    ...(global.length ? [{ title: "Anywhere", entries: global }] : []),
    {
      title: "Selecting",
      entries: [
        { keys: "Drag", action: "Select an area" },
        { keys: `${mod}A`, action: "Select the whole screen" },
        { keys: "Z", action: "Show / hide the magnifier" },
        { keys: "↑ ↓ ← →", action: `Move the selection (${shift}: 10 px)` },
        { keys: "Enter", action: "Confirm the selection (scrolling capture, GIF)" },
        { keys: "Esc", action: "Back one step / cancel" },
      ],
    },
    {
      title: "Tools",
      entries: TOOLS.map((t) => ({ keys: t.key, action: t.label })),
    },
    {
      title: "Editing",
      entries: [
        { keys: "Enter", action: "Add the tool's annotation in the middle" },
        { keys: "↑ ↓ ← →", action: "Move the selected annotation (Shift: 10 px)" },
        { keys: `${mod}Z`, action: "Undo" },
        { keys: `${shift}${mod}Z`, action: "Redo" },
        { keys: del, action: "Delete the selected annotation" },
        { keys: "Scroll", action: "Change the size" },
        {
          keys: `${alt}Scroll`,
          action: "Change the size in the editor window",
        },
        { keys: `${mod}+  ${mod}−  ${mod}0`, action: "Zoom in / out / fit (editor window)" },
      ],
    },
    {
      title: "Finishing",
      entries: [
        { keys: `${mod}C`, action: "Copy" },
        { keys: `${shift}${mod}C`, action: "Copy text" },
        { keys: `${mod}S`, action: "Save" },
        { keys: `${shift}${mod}S`, action: "Save as…" },
      ],
    },
    {
      title: "History",
      entries: [
        { keys: "↑ ↓ ← →", action: "Move between captures" },
        { keys: "Enter", action: "Open the preview" },
        { keys: `${mod}C`, action: "Copy" },
        { keys: `${shift}${mod}C`, action: "Copy text" },
        { keys: `${mod}S`, action: "Save as…" },
        { keys: "E", action: "Open in editor" },
        { keys: `${mod}R`, action: mac ? "Show in Finder" : "Show in Explorer" },
        { keys: del, action: "Delete" },
        { keys: `${shift}${del}`, action: "Delete without asking" },
        { keys: `${mod}Z`, action: "Undo delete" },
        { keys: `${mod}A`, action: "Select all" },
      ],
    },
    {
      title: "Help",
      entries: [{ keys: "?", action: "Show this list" }],
    },
  ];
}

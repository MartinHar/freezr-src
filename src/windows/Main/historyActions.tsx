// The actions on a history item, shared by the hover bar, the context menu
// and the preview, so names, icons and shortcuts are the same everywhere.
import {
  Copy,
  Download,
  FolderOpen,
  PenLine,
  ScanText,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import type { HistoryItem } from "../../lib/ipc";
import { detectPlatform } from "../../lib/shortcut";

export type ActionId = "copy" | "copyText" | "save" | "edit" | "reveal" | "delete";

export interface ActionInfo {
  id: ActionId;
  label: string;
  /** Shown in tooltips and menus, e.g. `⌘C`. */
  shortcut: string;
  icon: LucideIcon;
}

export function actionInfo(platform = detectPlatform()): Record<ActionId, ActionInfo> {
  const mac = platform === "mac";
  const mod = mac ? "⌘" : "Ctrl+";
  const shift = mac ? "⇧" : "Shift+";
  return {
    copy: { id: "copy", label: "Copy", shortcut: `${mod}C`, icon: Copy },
    copyText: { id: "copyText", label: "Copy text", shortcut: `${shift}${mod}C`, icon: ScanText },
    save: { id: "save", label: "Save as…", shortcut: `${mod}S`, icon: Download },
    edit: { id: "edit", label: "Open in editor", shortcut: "E", icon: PenLine },
    reveal: {
      id: "reveal",
      label: mac ? "Show in Finder" : "Show in Explorer",
      shortcut: mac ? "⌘R" : "Ctrl+R",
      icon: FolderOpen,
    },
    delete: { id: "delete", label: "Delete", shortcut: mac ? "⌫" : "Del", icon: Trash2 },
  };
}

/** Actions offered for one item (GIFs cannot be edited or read as text). */
export function actionsFor(item: HistoryItem): ActionId[] {
  return item.kind === "gif"
    ? ["copy", "save", "reveal", "delete"]
    : ["copy", "copyText", "save", "edit", "reveal", "delete"];
}

/** `Copy · ⌘C` (SPEC §4a rule 2). */
export function tooltip(info: ActionInfo): string {
  return `${info.label} · ${info.shortcut}`;
}

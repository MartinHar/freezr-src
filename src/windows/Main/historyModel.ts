// Pure helpers for the History tab: day grouping, labels and the virtual
// grid layout. No React, no IPC, so they are unit-tested directly.
import type { HistoryItem, HistoryKind } from "../../lib/ipc";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface DayParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
}

/**
 * Local date and time of a Unix time in ms. `timeZone` (IANA name) is for
 * tests; the app uses the computer's time zone.
 */
export function partsOf(ms: number, timeZone?: string): DayParts {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  });
  const get = (type: string) =>
    Number(f.formatToParts(new Date(ms)).find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
  };
}

/** `2026-11-17`: the local calendar day, used as the group key. */
export function dayKey(ms: number, timeZone?: string): string {
  const p = partsOf(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Calendar day before `key` (handles month and year ends). */
function previousDay(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) - 86_400_000);
  return t.toISOString().slice(0, 10);
}

/** `Today`, `Yesterday`, else `12 Nov 2026`. */
export function dayLabel(ms: number, now: number, timeZone?: string): string {
  const key = dayKey(ms, timeZone);
  const today = dayKey(now, timeZone);
  if (key === today) return "Today";
  if (key === previousDay(today)) return "Yesterday";
  const p = partsOf(ms, timeZone);
  return `${p.day} ${MONTHS[p.month - 1]} ${p.year}`;
}

/** `14:32`. */
export function timeLabel(ms: number, timeZone?: string): string {
  const p = partsOf(ms, timeZone);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

export function sizeLabel(item: Pick<HistoryItem, "width" | "height">): string {
  return `${item.width} × ${item.height}`;
}

/** Badge text, only for non-plain images. */
export function badgeLabel(kind: HistoryKind): string | null {
  return kind === "gif" ? "GIF" : kind === "scroll" ? "Scroll" : null;
}

/** `screenshot`, `recording`, `scrolling capture`. */
export function kindNoun(kind: HistoryKind): string {
  return kind === "gif" ? "recording" : kind === "scroll" ? "scrolling capture" : "screenshot";
}

/** Confirmation text: `Delete screenshot from 14:32?` or `Delete 3 captures?`. */
export function deleteQuestion(items: HistoryItem[], now: number, timeZone?: string): string {
  if (items.length !== 1) return `Delete ${items.length} captures?`;
  const item = items[0];
  const day = dayLabel(item.createdAt, now, timeZone);
  const when =
    day === "Today"
      ? timeLabel(item.createdAt, timeZone)
      : `${day === "Yesterday" ? "yesterday" : day}, ${timeLabel(item.createdAt, timeZone)}`;
  return `Delete ${kindNoun(item.kind)} from ${when}?`;
}

/** `248 MB`, `1.2 GB`, `640 KB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const text = value >= 10 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, "");
  return `${text} ${units[unit]}`;
}

export interface DayGroup {
  key: string;
  label: string;
  items: HistoryItem[];
}

/** Group items (already newest first) under day headers. */
export function groupByDay(items: HistoryItem[], now: number, timeZone?: string): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const item of items) {
    const key = dayKey(item.createdAt, timeZone);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(item.createdAt, now, timeZone), items: [item] });
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Virtual grid layout

export const CARD_MIN_WIDTH = 176;
export const GAP = 12;
export const HEADER_HEIGHT = 40;
/** Time / size line under the thumbnail. */
export const CARD_META_HEIGHT = 40;
/** Thumbnail box is 16:10. */
const THUMB_RATIO = 10 / 16;

export type GridRow =
  | { type: "header"; key: string; label: string; count: number; top: number; height: number }
  | {
      type: "cards";
      key: string;
      /** Index of the first item in the flat item list. */
      start: number;
      items: HistoryItem[];
      top: number;
      height: number;
    };

export interface GridLayout {
  columns: number;
  cardWidth: number;
  cardHeight: number;
  rows: GridRow[];
  height: number;
  /** Row index of each item (flat order). */
  rowOf: number[];
}

export function gridLayout(groups: DayGroup[], width: number): GridLayout {
  const columns = Math.max(1, Math.floor((width + GAP) / (CARD_MIN_WIDTH + GAP)));
  const cardWidth = Math.max(1, (width - GAP * (columns - 1)) / columns);
  const cardHeight = Math.round(cardWidth * THUMB_RATIO) + CARD_META_HEIGHT;
  const rows: GridRow[] = [];
  const rowOf: number[] = [];
  let top = 0;
  let index = 0;
  for (const group of groups) {
    rows.push({
      type: "header",
      key: `h-${group.key}`,
      label: group.label,
      count: group.items.length,
      top,
      height: HEADER_HEIGHT,
    });
    top += HEADER_HEIGHT;
    for (let i = 0; i < group.items.length; i += columns) {
      const items = group.items.slice(i, i + columns);
      for (let k = 0; k < items.length; k++) rowOf.push(rows.length);
      rows.push({
        type: "cards",
        key: `r-${group.key}-${i}`,
        start: index,
        items,
        top,
        height: cardHeight + GAP,
      });
      index += items.length;
      top += cardHeight + GAP;
    }
  }
  return { columns, cardWidth, cardHeight, rows, height: top, rowOf };
}

/** Rows that intersect the viewport (plus `overscan` px above and below). */
export function visibleRows(
  layout: GridLayout,
  scrollTop: number,
  viewport: number,
  overscan = 400,
): GridRow[] {
  const from = scrollTop - overscan;
  const to = scrollTop + viewport + overscan;
  return layout.rows.filter((r) => r.top + r.height > from && r.top < to);
}

/**
 * Item index after an arrow key. Up / Down move to the same column in the
 * previous / next card row (across day headers), clamped to the row length.
 */
export function moveIndex(layout: GridLayout, index: number, key: string, count: number): number {
  if (count === 0) return -1;
  if (index < 0) return 0;
  if (key === "ArrowLeft") return Math.max(0, index - 1);
  if (key === "ArrowRight") return Math.min(count - 1, index + 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key !== "ArrowUp" && key !== "ArrowDown") return index;
  const rowIndex = layout.rowOf[index];
  const row = layout.rows[rowIndex];
  if (!row || row.type !== "cards") return index;
  const column = index - row.start;
  const step = key === "ArrowUp" ? -1 : 1;
  for (let r = rowIndex + step; r >= 0 && r < layout.rows.length; r += step) {
    const next = layout.rows[r];
    if (next.type === "cards") return next.start + Math.min(column, next.items.length - 1);
  }
  return index;
}

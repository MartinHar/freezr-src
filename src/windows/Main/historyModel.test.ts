import { describe, expect, it } from "vitest";
import type { HistoryItem } from "../../lib/ipc";
import {
  dayKey,
  dayLabel,
  deleteQuestion,
  formatBytes,
  gridLayout,
  groupByDay,
  moveIndex,
  timeLabel,
  visibleRows,
} from "./historyModel";

function item(id: number, iso: string, kind: HistoryItem["kind"] = "image"): HistoryItem {
  return {
    id,
    createdAt: Date.parse(iso),
    kind,
    width: 1280,
    height: 720,
    fileSize: 1000,
    historyPath: `files/${id}.png`,
    savedPath: null,
    thumbPath: `thumbs/${id}.jpg`,
  };
}

const BERLIN = "Europe/Berlin";
const YEREVAN = "Asia/Yerevan"; // UTC+4, no DST
const NEW_YORK = "America/New_York";

describe("day labels", () => {
  it("uses Today, Yesterday, then dates", () => {
    const now = Date.parse("2026-11-17T10:00:00Z");
    expect(dayLabel(Date.parse("2026-11-17T08:00:00Z"), now, "UTC")).toBe("Today");
    expect(dayLabel(Date.parse("2026-11-16T23:59:00Z"), now, "UTC")).toBe("Yesterday");
    expect(dayLabel(Date.parse("2026-11-15T12:00:00Z"), now, "UTC")).toBe("15 Nov 2026");
    expect(dayLabel(Date.parse("2025-12-31T12:00:00Z"), now, "UTC")).toBe("31 Dec 2025");
  });

  it("splits days at local midnight, not UTC midnight", () => {
    // 22:30 UTC on the 16th is already 02:30 on the 17th in Yerevan.
    const t = Date.parse("2026-11-16T22:30:00Z");
    const now = Date.parse("2026-11-17T06:00:00Z");
    expect(dayLabel(t, now, YEREVAN)).toBe("Today");
    expect(dayLabel(t, now, "UTC")).toBe("Yesterday");
    expect(timeLabel(t, YEREVAN)).toBe("02:30");
    // And in New York it is 17:30 on the 16th; "now" is 01:00 on the 17th.
    expect(dayLabel(t, now, NEW_YORK)).toBe("Yesterday");
  });

  it("handles Yesterday across month and year ends", () => {
    const now = Date.parse("2027-01-01T09:00:00Z");
    expect(dayLabel(Date.parse("2026-12-31T20:00:00Z"), now, "UTC")).toBe("Yesterday");
    const march1 = Date.parse("2026-03-01T09:00:00Z");
    expect(dayLabel(Date.parse("2026-02-28T09:00:00Z"), march1, "UTC")).toBe("Yesterday");
  });

  it("handles a daylight saving change", () => {
    // Berlin leaves summer time on 25 Oct 2026 at 03:00 local.
    const now = Date.parse("2026-10-26T08:00:00Z");
    expect(dayLabel(Date.parse("2026-10-25T00:30:00Z"), now, BERLIN)).toBe("Yesterday");
    expect(dayKey(Date.parse("2026-10-24T22:30:00Z"), BERLIN)).toBe("2026-10-25");
  });
});

describe("groupByDay", () => {
  it("groups newest-first items under day headers across midnight", () => {
    const now = Date.parse("2026-11-17T12:00:00Z");
    const items = [
      item(5, "2026-11-17T11:00:00Z"),
      item(4, "2026-11-17T00:01:00Z"),
      item(3, "2026-11-16T23:59:00Z"),
      item(2, "2026-11-16T08:00:00Z"),
      item(1, "2026-11-12T08:00:00Z"),
    ];
    const groups = groupByDay(items, now, "UTC");
    expect(groups.map((g) => [g.label, g.items.map((i) => i.id)])).toEqual([
      ["Today", [5, 4]],
      ["Yesterday", [3, 2]],
      ["12 Nov 2026", [1]],
    ]);
    // In Yerevan (UTC+4) item 3 (03:59 on the 17th) moves to Today.
    const local = groupByDay(items, now, YEREVAN);
    expect(local.map((g) => g.items.map((i) => i.id))).toEqual([[5, 4, 3], [2], [1]]);
  });

  it("is empty for no items", () => {
    expect(groupByDay([], 0)).toEqual([]);
  });
});

describe("texts", () => {
  it("names the item in the delete question", () => {
    const now = Date.parse("2026-11-17T12:00:00Z");
    expect(deleteQuestion([item(1, "2026-11-17T14:32:00Z")], now, "UTC")).toBe(
      "Delete screenshot from 14:32?",
    );
    expect(deleteQuestion([item(1, "2026-11-16T09:05:00Z", "gif")], now, "UTC")).toBe(
      "Delete recording from yesterday, 09:05?",
    );
    expect(deleteQuestion([item(1, "2026-11-02T09:05:00Z", "scroll")], now, "UTC")).toBe(
      "Delete scrolling capture from 2 Nov 2026, 09:05?",
    );
    expect(
      deleteQuestion([item(1, "2026-11-17T10:00:00Z"), item(2, "2026-11-17T09:00:00Z")], now),
    ).toBe("Delete 2 captures?");
  });

  it("formats disk usage", () => {
    expect(formatBytes(512)).toBe("512 bytes");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(248 * 1024 * 1024)).toBe("248 MB");
    expect(formatBytes(1.25 * 1024 ** 3)).toBe("1.3 GB");
    expect(formatBytes(2 * 1024 * 1024)).toBe("2 MB");
  });
});

describe("grid layout", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const items = [
    ...Array.from({ length: 5 }, (_, i) => item(100 - i, "2026-11-17T10:00:00Z")),
    ...Array.from({ length: 2 }, (_, i) => item(50 - i, "2026-11-16T10:00:00Z")),
  ];
  const layout = gridLayout(groupByDay(items, now, "UTC"), 3 * 176 + 2 * 12);

  it("fits columns of at least the minimum card width", () => {
    expect(layout.columns).toBe(3);
    expect(gridLayout([], 100).columns).toBe(1);
    expect(gridLayout([], 1000).columns).toBe(5);
  });

  it("puts headers and card rows one after the other", () => {
    expect(layout.rows.map((r) => (r.type === "header" ? r.label : r.items.length))).toEqual([
      "Today",
      3,
      2,
      "Yesterday",
      2,
    ]);
    for (let i = 1; i < layout.rows.length; i++) {
      expect(layout.rows[i].top).toBe(layout.rows[i - 1].top + layout.rows[i - 1].height);
    }
    const last = layout.rows[layout.rows.length - 1];
    expect(layout.height).toBe(last.top + last.height);
    expect(layout.rowOf).toEqual([1, 1, 1, 2, 2, 4, 4]);
    expect(layout.rows.filter((r) => r.type === "header").map((r) => r.count)).toEqual([5, 2]);
  });

  it("renders only rows near the viewport", () => {
    const many = Array.from({ length: 1000 }, (_, i) =>
      item(i, new Date(Date.parse("2026-11-17T11:00:00Z") - i * 600_000).toISOString()),
    );
    const big = gridLayout(groupByDay(many, now, "UTC"), 900);
    const shown = visibleRows(big, 0, 600);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.length).toBeLessThan(20);
    const deep = visibleRows(big, big.height - 600, 600);
    expect(deep[deep.length - 1]).toBe(big.rows[big.rows.length - 1]);
  });

  it("moves with arrow keys across rows and day headers", () => {
    const n = items.length;
    expect(moveIndex(layout, 0, "ArrowRight", n)).toBe(1);
    expect(moveIndex(layout, 0, "ArrowLeft", n)).toBe(0);
    expect(moveIndex(layout, 1, "ArrowDown", n)).toBe(4);
    // Column 2 has no card in the short row: clamp to its last card.
    expect(moveIndex(layout, 2, "ArrowDown", n)).toBe(4);
    // Down from Today's last row crosses the Yesterday header.
    expect(moveIndex(layout, 3, "ArrowDown", n)).toBe(5);
    expect(moveIndex(layout, 6, "ArrowUp", n)).toBe(4);
    expect(moveIndex(layout, 6, "ArrowDown", n)).toBe(6);
    expect(moveIndex(layout, 3, "Home", n)).toBe(0);
    expect(moveIndex(layout, 0, "End", n)).toBe(6);
    expect(moveIndex(layout, -1, "ArrowDown", n)).toBe(0);
    expect(moveIndex(layout, 0, "ArrowDown", 0)).toBe(-1);
  });
});

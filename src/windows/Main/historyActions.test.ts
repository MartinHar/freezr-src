import { describe, expect, it } from "vitest";
import type { HistoryItem } from "../../lib/ipc";
import { actionInfo, actionsFor, tooltip } from "./historyActions";

function item(kind: HistoryItem["kind"]): HistoryItem {
  return { kind } as HistoryItem;
}

describe("history actions", () => {
  it("offers Copy text for screenshots and scrolling captures, not for GIFs", () => {
    expect(actionsFor(item("image"))).toContain("copyText");
    expect(actionsFor(item("scroll"))).toContain("copyText");
    expect(actionsFor(item("gif"))).not.toContain("copyText");
  });

  it("puts Copy text right after Copy", () => {
    const list = actionsFor(item("image"));
    expect(list.indexOf("copyText")).toBe(list.indexOf("copy") + 1);
  });

  it("shows the Copy text shortcut for each platform", () => {
    expect(tooltip(actionInfo("mac").copyText)).toBe("Copy text · ⇧⌘C");
    expect(tooltip(actionInfo("other").copyText)).toBe("Copy text · Shift+Ctrl+C");
  });
});

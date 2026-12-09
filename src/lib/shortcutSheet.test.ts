import { describe, expect, it } from "vitest";
import { TOOLS } from "../editor/tools";
import { shortcutSheet } from "./shortcutSheet";

const HOTKEYS = {
  captureRegion: "CmdOrCtrl+Shift+X",
  captureScrolling: "Alt+Shift+S",
  captureText: "Alt+Shift+T",
  captureWindow: "Alt+Shift+W",
  record: "Alt+Shift+R",
  openHistory: "Alt+Shift+H",
};

describe("shortcutSheet", () => {
  it("lists every tool with its letter", () => {
    const tools = shortcutSheet("mac").find((s) => s.title === "Tools")!;
    expect(tools.entries).toHaveLength(TOOLS.length);
    expect(tools.entries[0]).toEqual({ keys: "A", action: "Arrow" });
  });

  it("shows the user's global hotkeys when known", () => {
    const sheet = shortcutSheet("mac", HOTKEYS);
    expect(sheet[0].title).toBe("Anywhere");
    expect(sheet[0].entries[0]).toEqual({ keys: "⇧⌘X", action: "Capture an area" });
    expect(shortcutSheet("mac").some((s) => s.title === "Anywhere")).toBe(false);
  });

  it("uses Ctrl and Del on Windows", () => {
    const sheet = shortcutSheet("other", HOTKEYS);
    const finishing = sheet.find((s) => s.title === "Finishing")!;
    expect(finishing.entries.map((e) => e.keys)).toEqual([
      "Ctrl+C",
      "Shift+Ctrl+C",
      "Ctrl+S",
      "Shift+Ctrl+S",
    ]);
    const anywhere = sheet.find((s) => s.title === "Anywhere")!;
    expect(anywhere.entries.find((e) => e.action.startsWith("Select and copy text"))?.keys).toBe(
      "Alt+Shift+T",
    );
    const history = sheet.find((s) => s.title === "History")!;
    expect(history.entries.find((e) => e.action === "Delete")?.keys).toBe("Del");
    expect(history.entries.find((e) => e.action.startsWith("Show in"))?.action).toBe(
      "Show in Explorer",
    );
  });

  it("never has an empty key or action", () => {
    for (const section of shortcutSheet("mac", HOTKEYS)) {
      for (const e of section.entries) {
        expect(e.keys.trim()).not.toBe("");
        expect(e.action.trim()).not.toBe("");
      }
    }
  });
});

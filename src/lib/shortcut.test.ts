import { describe, expect, it } from "vitest";
import { detectPlatform, formatShortcut } from "./shortcut";

describe("formatShortcut", () => {
  it("uses macOS symbols in Apple's modifier order", () => {
    expect(formatShortcut("CmdOrCtrl+Shift+X", "mac")).toBe("⇧⌘X");
    expect(formatShortcut("Alt+Shift+H", "mac")).toBe("⌥⇧H");
    expect(formatShortcut("Shift+Ctrl+Alt+Cmd+k", "mac")).toBe("⌃⌥⇧⌘K");
  });

  it("uses words joined by + on Windows", () => {
    expect(formatShortcut("CmdOrCtrl+Shift+X", "other")).toBe("Ctrl+Shift+X");
    expect(formatShortcut("Alt+Shift+H", "other")).toBe("Alt+Shift+H");
  });

  it("handles a key without modifiers", () => {
    expect(formatShortcut("F1", "mac")).toBe("F1");
    expect(formatShortcut("F1", "other")).toBe("F1");
  });
});

describe("detectPlatform", () => {
  it("detects macOS from the user agent", () => {
    expect(detectPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(detectPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("other");
  });
});

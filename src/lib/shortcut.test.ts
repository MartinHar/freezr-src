import { describe, expect, it } from "vitest";
import { comboFromKeyEvent, detectPlatform, formatShortcut } from "./shortcut";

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

const noMods = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

describe("comboFromKeyEvent on macOS", () => {
  it("records Cmd+Shift+letter", () => {
    expect(
      comboFromKeyEvent(
        { ...noMods, key: "X", code: "KeyX", metaKey: true, shiftKey: true },
        "mac",
      ),
    ).toEqual({ kind: "combo", combo: "Shift+Cmd+X" });
  });

  it("uses the physical key when Option changes the character", () => {
    // ⌥⇧H types "Ó" on a US Mac layout.
    expect(
      comboFromKeyEvent({ ...noMods, key: "Ó", code: "KeyH", altKey: true, shiftKey: true }, "mac"),
    ).toEqual({ kind: "combo", combo: "Alt+Shift+H" });
  });

  it("records Control separately from Command", () => {
    expect(
      comboFromKeyEvent({ ...noMods, key: "1", code: "Digit1", ctrlKey: true }, "mac"),
    ).toEqual({ kind: "combo", combo: "Ctrl+1" });
  });

  it("shows held modifiers as a preview until a key is pressed", () => {
    expect(
      comboFromKeyEvent({ ...noMods, key: "Meta", code: "MetaLeft", metaKey: true }, "mac"),
    ).toEqual({ kind: "pending", preview: "⌘" });
    expect(
      comboFromKeyEvent(
        { ...noMods, key: "Shift", code: "ShiftLeft", metaKey: true, shiftKey: true },
        "mac",
      ),
    ).toEqual({ kind: "pending", preview: "⇧⌘" });
  });

  it("cancels on Escape without modifiers", () => {
    expect(comboFromKeyEvent({ ...noMods, key: "Escape", code: "Escape" }, "mac")).toEqual({
      kind: "cancel",
    });
  });
});

describe("comboFromKeyEvent on Windows", () => {
  it("records Ctrl+Shift+letter", () => {
    expect(
      comboFromKeyEvent(
        { ...noMods, key: "X", code: "KeyX", ctrlKey: true, shiftKey: true },
        "other",
      ),
    ).toEqual({ kind: "combo", combo: "Ctrl+Shift+X" });
  });

  it("records the Windows key as Super", () => {
    expect(
      comboFromKeyEvent(
        { ...noMods, key: "s", code: "KeyS", metaKey: true, altKey: true },
        "other",
      ),
    ).toEqual({ kind: "combo", combo: "Alt+Super+S" });
  });

  it("uses the physical key on non-US layouts", () => {
    // German QWERTZ: the key labelled Z sits where US has Y; AltGr adds Ctrl+Alt.
    expect(
      comboFromKeyEvent(
        { ...noMods, key: "z", code: "KeyY", ctrlKey: true, altKey: true },
        "other",
      ),
    ).toEqual({ kind: "combo", combo: "Ctrl+Alt+Y" });
  });

  it("previews modifiers with a trailing plus", () => {
    expect(
      comboFromKeyEvent({ ...noMods, key: "Control", code: "ControlLeft", ctrlKey: true }, "other"),
    ).toEqual({ kind: "pending", preview: "Ctrl+" });
  });

  it("maps function, arrow, number-pad and punctuation keys", () => {
    const combo = (code: string) =>
      comboFromKeyEvent({ ...noMods, key: "", code, ctrlKey: true }, "other");
    expect(combo("F12")).toEqual({ kind: "combo", combo: "Ctrl+F12" });
    expect(combo("ArrowUp")).toEqual({ kind: "combo", combo: "Ctrl+Up" });
    expect(combo("Numpad5")).toEqual({ kind: "combo", combo: "Ctrl+Num5" });
    expect(combo("Slash")).toEqual({ kind: "combo", combo: "Ctrl+Slash" });
  });

  it("ignores keys that cannot be registered", () => {
    expect(
      comboFromKeyEvent({ ...noMods, key: "Unidentified", code: "IntlRo", ctrlKey: true }, "other"),
    ).toEqual({ kind: "pending", preview: "Ctrl+" });
  });

  it("does not cancel on Ctrl+Escape", () => {
    expect(
      comboFromKeyEvent({ ...noMods, key: "Escape", code: "Escape", ctrlKey: true }, "other"),
    ).toEqual({ kind: "pending", preview: "Ctrl+" });
  });
});

describe("formatShortcut key labels", () => {
  it("shows named keys readably", () => {
    expect(formatShortcut("Ctrl+Alt+Space", "other")).toBe("Ctrl+Alt+Space");
    expect(formatShortcut("Cmd+Up", "mac")).toBe("⌘↑");
    expect(formatShortcut("Ctrl+Slash", "other")).toBe("Ctrl+/");
  });
});

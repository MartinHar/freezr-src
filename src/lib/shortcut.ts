// Turns a Tauri accelerator string ("CmdOrCtrl+Shift+X") into the label users
// expect on their platform: "⌘⇧X" on macOS, "Ctrl+Shift+X" on Windows.

export type Platform = "mac" | "other";

export function detectPlatform(userAgent: string = navigator.userAgent): Platform {
  return /Mac/i.test(userAgent) ? "mac" : "other";
}

const MAC_SYMBOLS: Record<string, string> = {
  cmdorctrl: "⌘",
  commandorcontrol: "⌘",
  cmd: "⌘",
  command: "⌘",
  super: "⌘",
  ctrl: "⌃",
  control: "⌃",
  alt: "⌥",
  option: "⌥",
  shift: "⇧",
};

// macOS lists modifiers in this order: Control, Option, Shift, Command.
const MAC_ORDER = ["⌃", "⌥", "⇧", "⌘"];

const OTHER_NAMES: Record<string, string> = {
  cmdorctrl: "Ctrl",
  commandorcontrol: "Ctrl",
  ctrl: "Ctrl",
  control: "Ctrl",
  alt: "Alt",
  option: "Alt",
  shift: "Shift",
  super: "Win",
  cmd: "Win",
  command: "Win",
};

export function formatShortcut(accelerator: string, platform: Platform): string {
  const parts = accelerator.split("+").filter(Boolean);
  const key = (parts.pop() ?? "").toUpperCase();
  const mods = parts.map((p) => p.toLowerCase());

  if (platform === "mac") {
    const symbols = mods.map((m) => MAC_SYMBOLS[m] ?? m);
    symbols.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return symbols.join("") + key;
  }
  return [...mods.map((m) => OTHER_NAMES[m] ?? m), key].join("+");
}

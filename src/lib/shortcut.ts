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
  const key = parts.pop() ?? "";
  return formatParts(parts, key, platform);
}

/** Label for modifiers held without a key yet ("⌘⇧" or "Ctrl+Shift+"). */
function formatModifiers(modifiers: string[], platform: Platform): string {
  const label = formatParts(modifiers, "", platform);
  return platform === "mac" || label === "" ? label : `${label}+`;
}

const KEY_LABELS: Record<string, string> = {
  space: "Space",
  enter: "Enter",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  home: "Home",
  end: "End",
  pageup: "Page Up",
  pagedown: "Page Down",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  printscreen: "Print Screen",
  minus: "-",
  equal: "=",
  bracketleft: "[",
  bracketright: "]",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  comma: ",",
  period: ".",
  slash: "/",
  backquote: "`",
};

function keyLabel(key: string): string {
  return KEY_LABELS[key.toLowerCase()] ?? key.toUpperCase();
}

function formatParts(modifiers: string[], rawKey: string, platform: Platform): string {
  const key = rawKey ? keyLabel(rawKey) : "";
  const mods = modifiers.map((p) => p.toLowerCase());

  if (platform === "mac") {
    const symbols = mods.map((m) => MAC_SYMBOLS[m] ?? m);
    symbols.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return symbols.join("") + key;
  }
  return [...mods.map((m) => OTHER_NAMES[m] ?? m), key].filter(Boolean).join("+");
}

// ---------------------------------------------------------------------------
// Recording: turn a keydown event into an accelerator string.

/** The parts of a KeyboardEvent the recorder needs (easy to build in tests). */
export interface KeyInput {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type RecordResult =
  /** Esc without modifiers: stop recording and keep the old combo. */
  | { kind: "cancel" }
  /** Only modifiers held so far, or a key that cannot be used. `preview` is the label to show. */
  | { kind: "pending"; preview: string }
  /** A complete combo in accelerator syntax, for example "Cmd+Shift+X". */
  | { kind: "combo"; combo: string };

const MODIFIER_CODES = new Set([
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "CapsLock",
  "Fn",
]);

const NAMED_KEYS: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  PrintScreen: "PrintScreen",
  Minus: "Minus",
  Equal: "Equal",
  BracketLeft: "BracketLeft",
  BracketRight: "BracketRight",
  Backslash: "Backslash",
  Semicolon: "Semicolon",
  Quote: "Quote",
  Comma: "Comma",
  Period: "Period",
  Slash: "Slash",
  Backquote: "Backquote",
};

/**
 * Accelerator key name for a physical key (`KeyboardEvent.code`), or null if
 * it cannot be used. `code` is layout-independent, matching how the OS
 * registers global hotkeys, so ⌥X on macOS (key "≈") still gives "X".
 */
export function keyFromCode(code: string): string | null {
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return m[1];
  m = /^Digit([0-9])$/.exec(code);
  if (m) return m[1];
  m = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (m) return code;
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return `Num${m[1]}`;
  return NAMED_KEYS[code] ?? null;
}

function modifierParts(e: KeyInput, platform: Platform): string[] {
  // Same order Rust uses when it normalizes: Ctrl, Alt, Shift, Cmd/Super.
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push(platform === "mac" ? "Cmd" : "Super");
  return parts;
}

export function comboFromKeyEvent(e: KeyInput, platform: Platform): RecordResult {
  const mods = modifierParts(e, platform);
  if (e.code === "Escape" && mods.length === 0) return { kind: "cancel" };

  const preview = formatModifiers(mods, platform);
  if (MODIFIER_CODES.has(e.code)) return { kind: "pending", preview };

  const key = keyFromCode(e.code);
  if (!key) return { kind: "pending", preview };
  return { kind: "combo", combo: [...mods, key].join("+") };
}

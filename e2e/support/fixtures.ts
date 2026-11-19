import { test as base } from "@playwright/test";
import { HistoryPage } from "./history";
import { Ipc } from "./ipc";
import { OverlayPage } from "./overlay";
import { ScrollEditorPage } from "./scroll";
import { SettingsPage } from "./settings";
import { Toolbar } from "./toolbar";

/**
 * Playwright `test` with the page objects as fixtures. Every spec imports
 * `test` and `expect` from here, never from @playwright/test.
 */
export const test = base.extend<{
  ipc: Ipc;
  overlay: OverlayPage;
  toolbar: Toolbar;
  history: HistoryPage;
  settings: SettingsPage;
  scrollEditor: ScrollEditorPage;
  /**
   * True when the browser reports a Mac user agent, as the app checks it
   * (src/lib/shortcut.ts). Follows the browser, not the OS running the tests:
   * the WebKit project is "Desktop Safari" on every OS; Edge is Windows.
   */
  mac: boolean;
  /** The app's primary modifier: Meta (⌘) on Mac, Control elsewhere. */
  mod: "Meta" | "Control";
}>({
  mac: async ({ userAgent }, provide) => provide(/Mac/i.test(userAgent ?? "")),
  mod: async ({ mac }, provide) => provide(mac ? "Meta" : "Control"),
  ipc: async ({ page }, provide) => provide(new Ipc(page)),
  overlay: async ({ page }, provide) => provide(new OverlayPage(page)),
  toolbar: async ({ page }, provide) => provide(new Toolbar(page)),
  history: async ({ page }, provide) => provide(new HistoryPage(page)),
  settings: async ({ page }, provide) => provide(new SettingsPage(page)),
  scrollEditor: async ({ page }, provide) => provide(new ScrollEditorPage(page)),
});

export { expect } from "@playwright/test";
export { FRAME, frameColor, TALL, tallColor } from "./frames";
export { REGION, SELECTION, type Point } from "./overlay";
export { NOON } from "./history";
export { SETTINGS_SECTIONS } from "./settings";
export { LEFT, TOP } from "./scroll";

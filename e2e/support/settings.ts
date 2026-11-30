import { expect, type Locator, type Page } from "@playwright/test";

export const SETTINGS_SECTIONS = [
  "Shortcuts",
  "Appearance",
  "Saving",
  "Recording",
  "History",
  "Advanced",
];

/** Main window, Settings tab. */
export class SettingsPage {
  readonly sections: Locator;
  readonly panel: Locator;

  constructor(readonly page: Page) {
    this.sections = page.getByRole("tablist", { name: "Settings sections" });
    this.panel = page.locator(".tabpanel");
  }

  /** Switch the (already open) main window to the Settings tab. */
  async open() {
    await this.page.getByRole("tab", { name: "Settings" }).click();
    await expect(this.sections).toBeVisible();
  }

  async section(name: string) {
    await this.sections.getByRole("tab", { name }).click();
    await expect(this.page.getByRole("heading", { name, level: 2 })).toBeVisible();
  }
}

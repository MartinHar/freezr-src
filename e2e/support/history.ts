import type { Locator, Page } from "@playwright/test";

/** Fixture clock: the harness has 3 items today, 2 yesterday and 2 on 14 Nov 2026. */
export const NOON = new Date("2026-11-17T12:00:00");

/** Main window, History tab (`/?view=history`). */
export class HistoryPage {
  readonly cards: Locator;
  readonly dayHeaders: Locator;
  readonly search: Locator;

  constructor(readonly page: Page) {
    this.cards = page.locator(".hcard");
    this.dayHeaders = page.locator(".day-header");
    this.search = page.getByLabel("Search by date or time");
  }

  /** Open with the clock fixed at noon. `empty` = no items, `off` = history turned off. */
  async open(fixture?: "empty" | "off") {
    await this.page.clock.install({ time: NOON });
    await this.page.goto(`/?view=history${fixture ? `&fixture=${fixture}` : ""}`);
  }

  /** The card(s) whose time label is `time` (e.g. "09:15"). */
  card(time: string): Locator {
    return this.cards.filter({ has: this.page.locator(".hcard-meta", { hasText: time }) });
  }
}

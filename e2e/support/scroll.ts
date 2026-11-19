import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Scrolling capture editor window (`/?view=scroll-editor`). At 100 % the tall
 * fixture is centred: LEFT px from the left ((1280 - 800) / 2) and TOP px from
 * the top of the scroll view (room for the docked toolbar).
 */
export const LEFT = 240;
export const TOP = 64;

export class ScrollEditorPage {
  readonly root: Locator;
  readonly scrollView: Locator;
  readonly zoomValue: Locator;

  constructor(readonly page: Page) {
    this.root = page.getByTestId("scroll-editor");
    this.scrollView = page.getByTestId("scroll-view");
    this.zoomValue = page.getByTestId("zoom-value");
  }

  async open() {
    await this.page.goto("/?view=scroll-editor");
    await expect(this.root).toBeVisible();
    await expect(this.page.getByTestId("editor")).toBeVisible();
  }

  scrollPos(): Promise<{ left: number; top: number }> {
    return this.scrollView.evaluate((el) => ({ left: el.scrollLeft, top: el.scrollTop }));
  }
}

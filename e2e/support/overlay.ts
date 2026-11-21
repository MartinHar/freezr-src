import { expect, type Locator, type Page } from "@playwright/test";
import { Toolbar } from "./toolbar";

export type Point = [number, number];

/** Default selection: CSS (100,100)–(700,500) = device (200,200), 1200 x 800. */
export const SELECTION = { from: [100, 100] as Point, to: [700, 500] as Point };
export const REGION = { displayId: 1, x: 200, y: 200, width: 1200, height: 800 };

/** The capture overlay: selection, then the editor with its toolbar. */
export class OverlayPage {
  readonly selectionLayer: Locator;
  readonly selection: Locator;
  readonly editor: Locator;
  /** The annotation canvas; its data-* attributes describe the objects on it. */
  readonly annotations: Locator;
  readonly toolbar: Toolbar;

  constructor(readonly page: Page) {
    this.selectionLayer = page.getByTestId("selection-layer");
    this.selection = page.getByTestId("selection");
    this.editor = page.getByTestId("editor");
    this.annotations = page.getByTestId("annotations");
    this.toolbar = new Toolbar(page);
  }

  /** `toolbar` picks the toolbar style (Settings → Toolbar); the bar by default. */
  async open(toolbar?: "arc" | "radial" | "island") {
    await this.page.goto(toolbar ? `/?toolbar=${toolbar}` : "/");
    await expect(this.selectionLayer).toBeVisible();
  }

  /** Press, move through the midpoint, release. */
  async drag(from: Point, to: Point) {
    const m = this.page.mouse;
    await m.move(...from);
    await m.down();
    await m.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: 4 });
    await m.move(...to, { steps: 4 });
    await m.up();
  }

  /** Open the overlay and drag the default selection; the toolbar appears on mouse-up. */
  async select(from = SELECTION.from, to = SELECTION.to) {
    await this.open();
    await this.drag(from, to);
  }

  async openEditor() {
    await this.select();
    await expect(this.editor).toBeVisible();
  }

  /** Selection in device pixels. */
  async selectionRect() {
    const s = this.selection;
    return {
      x: Number(await s.getAttribute("data-x")),
      y: Number(await s.getAttribute("data-y")),
      width: Number(await s.getAttribute("data-width")),
      height: Number(await s.getAttribute("data-height")),
    };
  }
}

import type { Locator, Page } from "@playwright/test";

/** The annotation toolbar (overlay, and the scrolling capture editor window). */
export class Toolbar {
  readonly root: Locator;

  constructor(private readonly page: Page) {
    this.root = page.getByRole("toolbar", { name: "Annotation tools" });
  }

  button(name: string | RegExp, exact = typeof name === "string"): Locator {
    return this.root.getByRole("button", { name, exact });
  }

  get copy() {
    return this.button("Copy");
  }
  get save() {
    return this.button("Save");
  }
  get undo() {
    return this.button("Undo");
  }
  get redo() {
    return this.button("Redo");
  }
  get more() {
    return this.button("More tools");
  }
  get color() {
    return this.button("Color");
  }
  get size() {
    return this.button(/^Size \d/);
  }

  /** Open the "⋯" menu and return the item whose name starts with `name`. */
  async moreItem(name: string): Promise<Locator> {
    await this.more.click();
    return this.page.getByRole("menuitem", { name: new RegExp(`^${name}`) });
  }
}

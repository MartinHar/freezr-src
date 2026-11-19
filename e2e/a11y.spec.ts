import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Step 10.8: hit areas of at least 32 × 32 px (SPEC §4a rule 9) on every
// visible control. Links inside a sentence are exempt (WCAG 2.5.8 "inline").

async function smallTargets(page: Page): Promise<string[]> {
  // Measure at rest, not during an entrance animation (scaled to 98 %).
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== "running"),
  );
  return page.evaluate(() => {
    const controls = document.querySelectorAll<HTMLElement>(
      'button, [role="tab"], [role="menuitem"], select, input:not([type="hidden"])',
    );
    const small: string[] = [];
    for (const el of controls) {
      if (el.closest(".link-button") || el.classList.contains("link-button")) continue;
      // An input inside a <label> is clicked through the whole label
      // (search field, custom colour, hidden segment inputs).
      const target = (el instanceof HTMLInputElement && el.closest("label")) || el;
      const r = target.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue; // not visible
      if (r.width < 32 || r.height < 32) {
        const name = el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName;
        small.push(`${name} (${Math.round(r.width)} × ${Math.round(r.height)})`);
      }
    }
    return small;
  });
}

test("overlay toolbar and its popovers: every target is at least 32 × 32", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(700, 500, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId("editor")).toBeVisible();
  expect(await smallTargets(page)).toEqual([]);

  const toolbar = page.getByRole("toolbar", { name: "Annotation tools" });
  await toolbar.getByRole("button", { name: "Color", exact: true }).click();
  expect(await smallTargets(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await toolbar.getByRole("button", { name: /^Size \d/ }).click();
  expect(await smallTargets(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await toolbar.getByRole("button", { name: "More tools" }).click();
  expect(await smallTargets(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await toolbar.getByRole("button", { name: "More save options" }).click();
  expect(await smallTargets(page)).toEqual([]);
});

test("History and every Settings section: every target is at least 32 × 32", async ({ page }) => {
  await page.goto("/?view=history");
  await expect(page.locator(".hcard").first()).toBeVisible();
  await page.locator(".hcard").first().hover();
  expect(await smallTargets(page)).toEqual([]);

  await page.getByRole("tab", { name: "Settings" }).click();
  const sections = page.getByRole("tablist", { name: "Settings sections" });
  for (const name of ["Shortcuts", "Saving", "Recording", "History", "Advanced"]) {
    await sections.getByRole("tab", { name }).click();
    expect(await smallTargets(page), name).toEqual([]);
  }
});

// Step 10.10: axe on History, Settings and the editor toolbar, light and dark.

async function seriousViolations(page: Page, include?: string): Promise<string[]> {
  let builder = new AxeBuilder({ page });
  if (include) builder = builder.include(include);
  const { violations } = await builder.analyze();
  return violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

for (const scheme of ["light", "dark"] as const) {
  test(`axe (${scheme}): History and every Settings section`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/?view=history");
    await expect(page.locator(".hcard").first()).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await page.getByRole("tab", { name: "Settings" }).click();
    const sections = page.getByRole("tablist", { name: "Settings sections" });
    for (const name of ["Shortcuts", "Saving", "Recording", "History", "Advanced"]) {
      await sections.getByRole("tab", { name }).click();
      expect(await seriousViolations(page), name).toEqual([]);
    }
  });
}

test("axe: editor toolbar", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByTestId("editor")).toBeVisible();
  expect(await seriousViolations(page, '[role="toolbar"]')).toEqual([]);
});

test("every toolbar button has a tooltip and an accessible name", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("selection-layer")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+a");
  const buttons = page.getByRole("toolbar", { name: "Annotation tools" }).getByRole("button");
  const count = await buttons.count();
  expect(count).toBeGreaterThan(10);
  for (let i = 0; i < count; i++) {
    const info = await buttons.nth(i).evaluate((el) => ({
      name: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim(),
      tip: el.getAttribute("data-tooltip") ?? "",
    }));
    expect(info.name, `button ${i}`).not.toBe("");
    expect(info.tip, `button ${i} (${info.name})`).not.toBe("");
  }
});

import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, SETTINGS_SECTIONS, test } from "./support/fixtures";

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

test("overlay toolbar and its popovers: every target is at least 32 × 32", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.openEditor();
  expect(await smallTargets(page)).toEqual([]);

  await toolbar.color.click();
  expect(await smallTargets(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await toolbar.size.click();
  expect(await smallTargets(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await toolbar.more.click();
  expect(await smallTargets(page)).toEqual([]);
  await page.keyboard.press("Escape");
  await toolbar.button("More save options").click();
  expect(await smallTargets(page)).toEqual([]);
});

test("History and every Settings section: every target is at least 32 × 32", async ({
  page,
  history,
  settings,
}) => {
  await history.open();
  await expect(history.cards.first()).toBeVisible();
  await history.cards.first().hover();
  expect(await smallTargets(page)).toEqual([]);

  await settings.open();
  for (const name of SETTINGS_SECTIONS) {
    await settings.section(name);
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
  test(`axe (${scheme}): History and every Settings section`, async ({
    page,
    history,
    settings,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await history.open();
    await expect(history.cards.first()).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);

    await settings.open();
    for (const name of SETTINGS_SECTIONS) {
      await settings.section(name);
      expect(await seriousViolations(page), name).toEqual([]);
    }
  });
}

test("axe: editor toolbar", async ({ page, overlay, toolbar }) => {
  await overlay.open();
  await page.keyboard.press("ControlOrMeta+a");
  await expect(overlay.editor).toBeVisible();
  // Measure the colours after the fade-in, not halfway through it.
  await expect(toolbar.root).toHaveAttribute("data-phase", "open");
  expect(await seriousViolations(page, '[role="toolbar"]')).toEqual([]);
});

test("every toolbar button has a tooltip and an accessible name", async ({
  page,
  overlay,
  toolbar,
}) => {
  await overlay.open();
  await page.keyboard.press("ControlOrMeta+a");
  const buttons = toolbar.root.getByRole("button");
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

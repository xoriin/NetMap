import { expect, test, type Page } from "@playwright/test";
import { bootToolbar as boot, expectInsideScreen, expectOneRow } from "./helpers/toolbar";

const ribbon = (page: Page) => page.locator(".topology-toolbar--ribbon");

for (const width of [1920, 1440, 1280]) {
  test(`Topology toolbar stays on one row at ${width}px with a group hidden`, async ({ page }) => {
    await boot(page, width, "/topology");
    await expect(page.locator(".topology-overlay-node").first()).toBeVisible();
    await expectOneRow(ribbon(page));
    await ribbon(page).getByRole("button", { name: /^Groups/ }).click();
    await page.locator(".toolbar-group-row").first().click();
    await expectOneRow(ribbon(page));
  });
}

test("Topology exports, toggles and extra add actions sit in menus", async ({ page }) => {
  await boot(page, 1440, "/topology");
  await expect(page.locator(".topology-overlay-node").first()).toBeVisible();
  const bar = ribbon(page);
  await expect(bar.getByText("Boxes")).toHaveCount(0);
  await bar.getByRole("button", { name: "Export" }).click();
  for (const name of ["PNG image", "SVG drawing", "PDF document"]) await expect(bar.getByRole("menuitem", { name })).toBeVisible();
  await bar.getByRole("button", { name: "Display" }).click();
  await expect(bar.getByRole("menu")).toHaveCount(0);
  for (const name of [/^Icons/, /^Text/, /^Boxes/]) await expect(bar.getByRole("checkbox", { name })).toBeChecked();
  await expect(bar.getByRole("button", { name: "Reset view" })).toBeVisible();
  await page.locator(".topology-canvas-controls").getByRole("button", { name: "Fit" }).click();
  await expect(page.locator(".toolbar-display-panel")).toHaveCount(0);
  await bar.getByRole("button", { name: "More ways to add" }).click();
  await bar.getByRole("menuitem", { name: "Add a link" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("an SVG export still downloads from the Export menu", async ({ page }) => {
  await boot(page, 1440, "/topology");
  await expect(page.locator(".topology-overlay-node").first()).toBeVisible();
  await ribbon(page).getByRole("button", { name: "Export" }).click();
  const download = page.waitForEvent("download");
  await ribbon(page).getByRole("menuitem", { name: "SVG drawing" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.svg$/);
});

test("the Display panel scrolls instead of running off a short window", async ({ page }) => {
  await boot(page, 1280, "/topology", { height: 640 });
  await expect(page.locator(".topology-overlay-node").first()).toBeVisible();
  await ribbon(page).getByRole("button", { name: "Display" }).click();
  const box = (await page.locator(".toolbar-display-panel").boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(640);
  const reset = page.locator(".toolbar-display-panel").getByRole("button", { name: "Reset view" });
  await reset.scrollIntoViewIfNeeded();
  await expect(reset).toBeInViewport({ ratio: 1 });
});

test("phones keep the plain Topology buttons", async ({ page }) => {
  await boot(page, 390, "/topology#full");
  for (const name of ["Fit", "Reset view", "Scan", "Add link", "Link mode"]) await expect(ribbon(page).getByRole("button", { name, exact: true })).toBeVisible();
});

test("the Groups and Display menus stay inside a phone screen", async ({ page }) => {
  await boot(page, 390, "/topology#full");
  for (const [name, selector] of [["Groups", ".toolbar-groups-panel"], ["Display", ".toolbar-display-panel"]]) {
    await ribbon(page).getByRole("button", { name }).click();
    await expectInsideScreen(page.locator(selector), 390);
  }
});

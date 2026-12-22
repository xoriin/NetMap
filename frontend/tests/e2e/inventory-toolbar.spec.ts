import { expect, test, type Page } from "@playwright/test";
import { bootToolbar as boot, expectInsideScreen, expectOneRow, toolbarDevices as devices } from "./helpers/toolbar";

const invHeader = (page: Page) => page.locator(".inventory-panel-header");

for (const width of [1920, 1440, 1280]) {
  test(`Inventory toolbar stays on one row at ${width}px with and without a device open`, async ({ page }) => {
    await boot(page, width, "/inventory");
    await expect(page.locator(".inventory-row").first()).toBeVisible();
    await expectOneRow(invHeader(page));
    await page.locator(".inventory-row-device").first().click();
    await expect(page.getByRole("complementary", { name: "Device overview" })).toBeVisible();
    await expectOneRow(invHeader(page));
    expect((await invHeader(page).locator(".inv-search-box").boundingBox())!.width).toBeGreaterThanOrEqual(90);
    await page.locator(".inventory-row .inventory-row-check input").first().check();
    await expectOneRow(invHeader(page));
  });
}

test("Import and Scan sit behind the arrow beside Device in Inventory", async ({ page }) => {
  await boot(page, 1440, "/inventory");
  const header = invHeader(page);
  await expect(header.getByRole("button", { name: "Add device" })).toBeVisible();
  const more = header.getByRole("button", { name: "More ways to add" });
  await more.click();
  await expect(header.getByRole("menuitem", { name: "Import from a file" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(header.getByRole("menuitem", { name: "Scan the network" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(header.getByRole("menu")).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.click();
  await header.getByRole("menuitem", { name: "Scan the network" }).click();
  await expect(page.getByRole("dialog", { name: "Discover devices" })).toBeVisible();
});

test("Inventory filters fold into one button when a device is open", async ({ page }) => {
  await boot(page, 1440, "/inventory");
  const header = invHeader(page);
  const group = header.getByRole("button", { name: "Filter by VLAN / group" });
  const filters = header.getByRole("button", { name: /^Filters/ });
  await expect(group).toBeVisible();
  await expect(filters).toBeHidden();
  await page.locator(".inventory-row-device").first().click();
  await expect(group).toBeHidden();
  await filters.click();
  await expect(group).toBeVisible();
  await group.click();
  await page.keyboard.press("Escape");
  await expect(group).toBeVisible();
  await group.click();
  await header.getByRole("option", { name: /Core/ }).click();
  await expect(header.locator(".nm-phone-filters-count")).toHaveText("1");
  await expect(header.locator(".inv-panel-count")).toHaveText("10 of 30");
  await page.locator(".inv-panel-title").click();
  await expect(group).toBeHidden();
  await header.getByRole("button", { name: "Clear filters" }).click();
  await expect(header.locator(".inv-panel-count")).toHaveText("30");
});

test("folded filters stay usable when only one device is left", async ({ page }) => {
  await boot(page, 1280, "/inventory", { list: devices.slice(0, 1) });
  await page.locator(".inventory-row-device").first().click();
  await invHeader(page).getByRole("button", { name: /^Filters/ }).click();
  const status = invHeader(page).getByRole("button", { name: "Filter by status" });
  await status.scrollIntoViewIfNeeded();
  const hit = await status.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  expect(hit).toBe(true);
});

test("ticking devices swaps the Inventory toolbar for bulk actions", async ({ page }) => {
  await boot(page, 1440, "/inventory");
  const header = invHeader(page);
  await page.locator(".inventory-row .inventory-row-check input").first().check();
  await expect(header.getByText("1 selected")).toBeVisible();
  for (const name of ["Change", "Enable", "Disable", "Delete"]) await expect(header.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(header.locator(".inv-search-box")).toHaveCount(0);

  const all = page.getByRole("checkbox", { name: "Select every device on this page" });
  expect(await all.evaluate((el: HTMLInputElement) => el.indeterminate)).toBe(true);
  await all.check();
  await expect(header.getByText("25 selected")).toBeVisible();
  await header.getByRole("button", { name: "Select all 30" }).click();
  await expect(header.getByText("30 selected")).toBeVisible();
  await expect(header.getByRole("button", { name: /^Select all/ })).toHaveCount(0);
  await header.getByRole("button", { name: "Clear selection" }).click();
  await expect(header.locator(".inv-search-box")).toBeVisible();
  await expect(all).not.toBeChecked();
});

test("Enable and Disable move into Change when the bulk bar is tight", async ({ page }) => {
  await boot(page, 1280, "/inventory");
  await page.locator(".inventory-row-device").first().click();
  await page.locator(".inventory-row .inventory-row-check input").first().check();
  const header = invHeader(page);
  await expect(header.getByRole("button", { name: "Enable", exact: true })).toHaveCount(0);
  await header.getByRole("button", { name: "Change", exact: true }).click();
  await expect(header.getByRole("button", { name: "Enable", exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "Disable", exact: true })).toBeVisible();
});

test("changing the ticked devices sends one update for each", async ({ page }) => {
  await boot(page, 1440, "/inventory");
  const patched: string[] = [];
  await page.route("**/api/v1/topology/devices/*", (route) => {
    if (route.request().method() === "GET") return route.fallback();
    const id = Number(route.request().url().split("/").at(-1));
    patched.push(`${id}:${route.request().postData()}`);
    return route.fulfill({ json: { ...devices[id - 1], status: "disabled" } });
  });
  await page.locator(".inventory-row .inventory-row-check input").nth(0).check();
  await page.locator(".inventory-row .inventory-row-check input").nth(1).check();
  await invHeader(page).getByRole("button", { name: "Disable", exact: true }).click();
  await expect.poll(() => patched.length).toBe(2);
  expect(patched.every((entry) => entry.includes("disabled"))).toBe(true);
});

test("phones keep the plain Inventory buttons", async ({ page }) => {
  await boot(page, 390, "/inventory");
  const header = invHeader(page);
  for (const name of ["Bulk", "Add device", "Import", "Scan"]) await expect(header.getByRole("button", { name, exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "More ways to add" })).toHaveCount(0);
});

test("the Bulk menu stays inside a phone screen", async ({ page }) => {
  await boot(page, 390, "/inventory");
  await invHeader(page).getByRole("button", { name: "Bulk" }).click();
  await expectInsideScreen(page.locator(".inv-bulk-menu-panel"), 390);
});

for (const width of [1440, 390]) {
  test(`an open Filters button stays readable on the light header at ${width}px`, async ({ page }) => {
    await boot(page, width, "/inventory");
    if (width > 760) await page.locator(".inventory-row-device").first().click();
    const filters = invHeader(page).getByRole("button", { name: /^Filters/ });
    await filters.click();
    await page.mouse.move(2, 2);
    const ratio = () => filters.evaluate((el) => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const band = getComputedStyle(el.closest(".inventory-panel-header")!).backgroundColor;
      const lum = (colours: string[]) => {
        ctx.clearRect(0, 0, 1, 1);
        for (const colour of colours) { ctx.fillStyle = colour; ctx.fillRect(0, 0, 1, 1); }
        const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data].map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const css = getComputedStyle(el);
      const [a, b] = [lum([band, css.backgroundColor, css.color]), lum([band, css.backgroundColor])];
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    await page.waitForTimeout(400);
    expect(await ratio()).toBeGreaterThanOrEqual(4.5);
  });
}

import { test, expect, type Locator } from "@playwright/test";
import { setupCoreMocks, setupTopologyMocks, mockDevice } from "./helpers/api-mocks";

const LONG = "This is a really long display name to see if it fits";

async function settledBox(locator: Locator) {
  let previous = await locator.boundingBox();
  for (let i = 0; i < 20; i++) {
    await locator.page().waitForTimeout(100);
    const next = await locator.boundingBox();
    if (previous && next && Math.abs(next.x - previous.x) < 0.5 && Math.abs(next.y - previous.y) < 0.5 && Math.abs(next.width - previous.width) < 0.5) return next;
    previous = next;
  }
  return previous!;
}

async function clipped(locator: Locator) {
  return locator.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
}

test.describe("Topology long names", () => {
  test.beforeEach(async ({ page }) => {
    await setupCoreMocks(page);
    await setupTopologyMocks(page, [
      mockDevice({ id: 1, hostname: "router-01", display_name: LONG, ip_address: "10.30.20.10", topology_group: "Core" }),
      mockDevice({ id: 2, hostname: "switch-01", ip_address: "10.30.20.11", topology_group: "Core" }),
    ], []);
    await page.goto("/topology");
  });

  test("map labels wrap instead of cutting the name off", async ({ page }) => {
    const label = page.locator(".topology-overlay-node[title^='This is a really'] .topology-overlay-label");
    await expect(label).toBeVisible({ timeout: 8000 });
    await page.screenshot({ path: "test-results/topology-labels-map.png" });
    await expect(label).toContainText(LONG);
    expect(await clipped(label)).toBe(false);
    for (const line of await label.locator("span").all()) expect(await clipped(line)).toBe(false);
  });

  test("the device list and details panel show the whole name", async ({ page }) => {
    await page.locator(".topo-stat-btn--devices").click();
    const name = page.locator(".topo-entity-row .topo-entity-name", { hasText: "This is a really" });
    await expect(name).toBeVisible();
    await page.screenshot({ path: "test-results/topology-labels-list.png" });
    expect(await clipped(name)).toBe(false);
    await name.click();
    const heading = page.locator(".topology-details-panel .details-heading h3");
    await expect(heading).toHaveText(LONG);
    await page.screenshot({ path: "test-results/topology-labels-details.png" });
    expect(await clipped(heading)).toBe(false);
    const box = await heading.boundingBox();
    const panel = await page.locator(".topology-details-panel").boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(panel!.x + panel!.width + 1);
  });
});

test.describe("Topology display reset", () => {
  async function openDisplay(page: import("@playwright/test").Page) {
    await setupCoreMocks(page);
    await setupTopologyMocks(page, [
      mockDevice({ id: 1, hostname: "router-01", ip_address: "10.0.0.1", topology_group: "Core" }),
      mockDevice({ id: 2, hostname: "switch-01", ip_address: "10.0.0.2", topology_group: "Core" }),
      mockDevice({ id: 3, hostname: "ap-01", ip_address: "10.0.0.3", topology_group: "Core" }),
    ], []);
    await page.goto("/topology");
    await page.getByRole("button", { name: "Display" }).click();
    const panel = page.locator(".toolbar-display-panel");
    const slider = (name: string) => panel.locator("label", { hasText: name });
    return { panel, slider, reset: panel.getByRole("button", { name: "Reset to defaults" }) };
  }

  const DEFAULTS: Record<string, string> = {
    "Node size": "125%", Spacing: "120%", "Per row": "4", Background: "10%", "Device labels": "13px", "Link labels": "15px",
  };

  test("Reset to defaults returns every slider to its default", async ({ page }) => {
    const { panel, slider, reset } = await openDisplay(page);
    const resetBox = (await reset.boundingBox())!;
    const selectBox = (await panel.locator("select[aria-label=Group]").boundingBox())!;
    expect(Math.abs(resetBox.x - selectBox.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(resetBox.width - selectBox.width)).toBeLessThanOrEqual(1);
    for (const [name, value] of Object.entries(DEFAULTS)) await expect(slider(name).locator("span"), name).toHaveText(value);
    await expect(reset).toBeDisabled();

    const changed: Record<string, string> = { "Node size": "160", Spacing: "200", "Per row": "6", Background: "60", "Device labels": "22", "Link labels": "20" };
    for (const [name, value] of Object.entries(changed)) await slider(name).locator("input").fill(value);
    await expect(slider("Link labels").locator("span")).toHaveText("20px");
    await expect(reset).toBeEnabled();
    await page.screenshot({ path: "test-results/topology-display-changed.png" });

    await reset.click();
    for (const [name, value] of Object.entries(DEFAULTS)) await expect(slider(name).locator("span"), name).toHaveText(value);
    await expect(reset).toBeDisabled();
    await expect(page.locator(".topology-overlay-label").first()).toHaveCSS("font-size", "13px");
    await page.screenshot({ path: "test-results/topology-display-reset.png" });
  });

  test("Reset to defaults leaves the group where it is", async ({ page }) => {
    const { slider, reset } = await openDisplay(page);
    await slider("Spacing").locator("input").fill("200");
    await slider("Per row").locator("input").fill("6");
    await expect(slider("Per row").locator("span")).toHaveText("6");
    const middle = page.locator(".topology-overlay-node[title='router-01'] .topology-device-icon-frame");
    const canvas = page.locator(".graph-canvas");
    const before = await settledBox(middle);
    const canvasBefore = (await canvas.boundingBox())!;
    await reset.click();
    await expect(slider("Spacing").locator("span")).toHaveText("120%");
    const after = await settledBox(middle);
    const canvasAfter = (await canvas.boundingBox())!;
    expect(Math.abs(after.x - canvasAfter.x - (before.x - canvasBefore.x))).toBeLessThanOrEqual(2);
    expect(Math.abs(after.y - canvasAfter.y - (before.y - canvasBefore.y))).toBeLessThanOrEqual(2);
  });

  test("Reset to defaults keeps a Radial group radial", async ({ page }) => {
    const { panel, slider, reset } = await openDisplay(page);
    await panel.getByRole("button", { name: "Radial" }).click();
    await slider("Rings").locator("input").fill("3");
    await expect(slider("Rings").locator("span")).toHaveText("3");
    await reset.click();
    await expect(panel.getByRole("button", { name: "Radial" })).toHaveClass(/nm-btn--active/);
    await expect(slider("Rings").locator("span")).toHaveText("1");
    await expect(reset).toBeDisabled();
  });
});

test.describe("Topology toolbar menus", () => {
  test("Display menu labels are readable on the menu surface in light mode", async ({ page }) => {
    await setupCoreMocks(page);
    await setupTopologyMocks(page, [mockDevice({ id: 1, hostname: "router-01", topology_group: "Core" })], []);
    await page.goto("/topology");
    await page.getByRole("button", { name: "Display" }).click();
    const panel = page.locator(".toolbar-display-panel");
    const contrast = await panel.evaluate((el) => {
      const rgb = (v: string) => (v.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
      const lum = (v: string) => {
        const [r, g, b] = rgb(v).map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const bg = lum(getComputedStyle(el).backgroundColor);
      return [...el.querySelectorAll("label")].map((label) => {
        const fg = lum(getComputedStyle(label).color);
        return { text: label.firstChild?.textContent?.trim(), ratio: (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) };
      });
    });
    await page.screenshot({ path: "test-results/topology-display-light.png" });
    expect(contrast.length).toBeGreaterThan(4);
    for (const row of contrast) expect(row.ratio, row.text).toBeGreaterThan(4.5);
  });
});

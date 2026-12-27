import { expect, test, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const names = ["Alanas", "Google-Nest-Mini", "my-gateway", "Rhys-s-S25-Ultra"];
const devices = names.map((hostname, i) => mockDevice({ id: i + 1, hostname, ip_address: `192.168.0.${i + 1}`, topology_group: "Home" }));

async function boot(page: Page, width: number, theme: "light" | "dark" = "dark") {
  await page.addInitScript(([mode, positions]) => {
    localStorage.setItem("netmap.theme", mode as string);
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(positions));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
  }, [theme, Object.fromEntries(devices.map((d, i) => [`device-${d.id}`, { x: i * 180, y: 0 }]))] as const);
  await page.setViewportSize({ width, height: 1000 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, []);
  await page.goto("/topology#full");
  await expect(page.locator(".topology-overlay-node")).toHaveCount(devices.length);
}

async function openDetails(page: Page) {
  await page.locator(".topology-overlay-node").first().dispatchEvent("click");
  await expect(page.locator(".topology-details-panel")).toBeVisible();
}
const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;

for (const theme of ["light", "dark"] as const) {
  test(`the map and details panel meet with no gap in ${theme} mode`, async ({ page }) => {
    await boot(page, 1600, theme);
    await openDetails(page);
    const map = await box(page, ".graph-surface");
    const panel = await box(page, ".topology-details-panel");
    expect(Math.abs(panel.x - (map.x + map.width))).toBeLessThanOrEqual(0.5);
  });
}

test("the stacked phone layout has no gap either", async ({ page }) => {
  await boot(page, 700);
  await openDetails(page);
  const map = await box(page, ".graph-surface");
  const panel = await box(page, ".topology-details-panel");
  expect(Math.abs(panel.y - (map.y + map.height))).toBeLessThanOrEqual(0.5);
});

test("the details panel header and tabs have room to breathe", async ({ page }) => {
  await boot(page, 1600);
  await openDetails(page);
  expect((await box(page, ".topology-details-panel .details-heading")).height).toBeGreaterThanOrEqual(52);
  expect((await box(page, ".topology-details-panel .device-detail-tab.active")).height).toBeGreaterThanOrEqual(40);
});

test("device labels keep their width at the edge of the map", async ({ page }) => {
  await boot(page, 1600);
  const label = page.locator(".topology-overlay-node").filter({ hasText: "Rhys-s-S25-Ultra" }).locator(".topology-overlay-label");
  const size = () => label.evaluate((el: HTMLElement) => ({ width: el.offsetWidth, height: el.offsetHeight }));
  const before = await size();
  await page.locator(".topology-overlay-node").filter({ hasText: "Rhys-s-S25-Ultra" }).evaluate((el: HTMLElement) => {
    el.style.left = `${el.parentElement!.clientWidth - 20}px`;
  });
  expect(await size()).toEqual(before);
});

for (const width of [390, 700]) {
  test(`the stacked details panel fits a ${width}px screen`, async ({ page }) => {
    await boot(page, width, "light");
    await openDetails(page);
    const map = await box(page, ".graph-surface");
    const panel = await box(page, ".topology-details-panel");
    expect(Math.abs(panel.width - map.width)).toBeLessThanOrEqual(0.5);
    const pause = await box(page, ".topology-details-panel .details-heading .nm-btn");
    expect(pause.x + pause.width).toBeLessThanOrEqual(map.x + map.width - 12);
  });
}

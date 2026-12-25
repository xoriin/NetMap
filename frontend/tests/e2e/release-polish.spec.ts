import { expect, test, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

async function theme(page: Page, name: "light" | "slate" | "zinc") {
  await page.addInitScript((value) => {
    localStorage.setItem("netmap.theme", value === "light" ? "light" : "dark");
    localStorage.setItem("netmap.dark_style", value === "zinc" ? "zinc" : "slate");
  }, name);
}

const types = ["server", "switch", "router", "firewall", "access_point", "camera", "phone", "laptop", "workstation", "printer"];
const devices = Array.from({ length: 30 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${i + 1}`, ip_address: `10.0.0.${i + 1}`, device_type: types[i % 10] }));

for (const width of [1280, 1366]) {
  test(`the Inventory summary stays short at ${width}px`, async ({ page }) => {
    await theme(page, "slate");
    await setupCoreMocks(page);
    await setupTopologyMocks(page, devices, []);
    await page.setViewportSize({ width, height: 950 });
    await page.goto("/inventory");
    await expect(page.locator(".inventory-bento .nm-bar-list li")).toHaveCount(10);
    await expect.poll(async () => (await page.locator(".inventory-bento").boundingBox())!.height).toBeLessThanOrEqual(230);
    const ring = (await page.locator(".inventory-bento .nm-chart-pair-visual").first().boundingBox())!;
    const list = (await page.locator(".inventory-bento .nm-bar-list").boundingBox())!;
    expect(list.x).toBeGreaterThanOrEqual(ring.x + ring.width);
  });
}

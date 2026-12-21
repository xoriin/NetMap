import { expect, test } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const devices = [
  mockDevice({ id: 1, hostname: "alpha", ip_address: "10.0.0.2" }),
  mockDevice({ id: 2, hostname: "mid", ip_address: "10.0.0.9" }),
  mockDevice({ id: 3, hostname: "zeta", ip_address: "10.0.0.10" }),
];

async function open(page: import("@playwright/test").Page) {
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices);
  await setupInventoryMocks(page, devices);
  await setupMonitoringMocks(page);
}

const firstDevice = (page: import("@playwright/test").Page) => page.locator(".inventory-table .inventory-row .inventory-row-device").first();
const ipHeading = (page: import("@playwright/test").Page) => page.locator(".inventory-sort-btn", { hasText: /^IP$/ });

test("inventory remembers the sort column and direction across reloads and navigation", async ({ page }) => {
  await open(page);
  await page.goto("/inventory#devices");
  await expect(firstDevice(page)).toContainText("alpha");

  await ipHeading(page).click();
  await ipHeading(page).click();
  await expect(firstDevice(page)).toContainText("zeta");
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem("netmap.inventory.sort") ?? "null"))).toEqual({ key: "ip", dir: "desc" });

  await page.reload();
  await expect(ipHeading(page)).toHaveClass(/active/);
  await expect(firstDevice(page)).toContainText("zeta");

  await page.goto("/monitoring#devices");
  await page.goto("/inventory#devices");
  await expect(firstDevice(page)).toContainText("zeta");
});

test("inventory ignores an unknown saved sort", async ({ page }) => {
  await open(page);
  await page.addInitScript(() => localStorage.setItem("netmap.inventory.sort", JSON.stringify({ key: "nope", dir: "sideways" })));
  await page.goto("/inventory#devices");
  await expect(page.locator(".inventory-sort-btn", { hasText: /^Device$/ })).toHaveClass(/active/);
  await expect(firstDevice(page)).toContainText("alpha");
});

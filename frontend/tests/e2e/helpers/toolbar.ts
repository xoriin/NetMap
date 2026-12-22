import { expect, type Locator, type Page } from "@playwright/test";
import { mockDevice, mockRelationship, setupCoreMocks, setupInventoryMocks, setupTopologyMocks } from "./api-mocks";

export const toolbarDevices = Array.from({ length: 30 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${String(i).padStart(2, "0")}`, ip_address: `192.168.1.${i + 1}`, topology_group: ["Core", "Servers", "Wireless"][i % 3] }));

export async function bootToolbar(page: Page, width: number, path: string, { theme = "light", height = 1000, list = toolbarDevices } = {}) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
  await setupCoreMocks(page);
  await setupTopologyMocks(page, list, [mockRelationship({ id: 1, source_device_id: 1, target_device_id: 2 })]);
  await setupInventoryMocks(page, list);
  await page.addInitScript((value) => localStorage.setItem("netmap.theme", value), theme);
  await page.setViewportSize({ width, height });
  await page.goto(path);
}

export async function expectOneRow(header: Locator) {
  await expect.poll(async () => (await header.boundingBox())!.height).toBeLessThanOrEqual(50);
  const layout = await header.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const controls = [...el.querySelectorAll<HTMLElement>("button, select, .nm-search, .inv-stat-chip")]
      .filter((c) => c.offsetParent && !c.closest(".nm-menu-panel, .toolbar-display-panel, .toolbar-groups-panel, .nm-phone-filter-group.is-open"))
      .map((c) => c.getBoundingClientRect()).sort((a, b) => a.left - b.left);
    return {
      spill: controls.some((c) => c.right > box.right || c.left < box.left),
      overlap: controls.some((c, i) => i > 0 && c.left < controls[i - 1].right - 1),
      uneven: controls.some((c) => Math.abs(c.top + c.height / 2 - (box.top + box.height / 2)) > 3),
    };
  });
  expect(layout).toEqual({ spill: false, overlap: false, uneven: false });
}

export async function expectInsideScreen(panel: Locator, width: number) {
  const box = (await panel.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

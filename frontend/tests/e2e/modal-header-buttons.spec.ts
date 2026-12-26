import { expect, test } from "@playwright/test";
import { setupCoreMocks } from "./helpers/api-mocks";

const subnet = {
  id: 1, name: "Office LAN", cidr: "192.168.1.0/24", gateway: "192.168.1.1", dhcp_start: null, dhcp_end: null, vlan_id: "10", description: null,
  site_id: null, total_hosts: 254, used: 12, free: 242, utilization: 0.05, online: 5, offline: 1, reserved: 2, created_at: "2026-06-14T00:00:00Z", updated_at: "2026-06-14T00:00:00Z",
};

for (const theme of ["light", "dark"]) {
  test(`popup header buttons match the close button in ${theme}`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem("netmap.theme", value), theme);
    await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
    await setupCoreMocks(page);
    await page.route("**/api/v1/ipam/subnets", (route) => route.fulfill({ json: [subnet] }));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/ipam");
    await page.locator(".ipam-subnets-table tbody tr").first().click();
    const actions = page.locator(".modal-header-actions").first();
    await expect(actions.getByRole("button", { name: /Reserve next IP/ })).toBeVisible();
    // Measured together: the popup changes height while its addresses load.
    const [reserve, close] = await actions.evaluate(el => ["Reserve next IP", "Close"].map(name => {
      const button = [...el.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name));
      const { y, width, height } = button!.getBoundingClientRect();
      return { y, width, height };
    }));
    expect(reserve.height).toBe(close.height);
    expect(close.width).toBe(close.height);
    expect(reserve.y).toBe(close.y);
    const radii = await actions.locator("button").evaluateAll(els => els.map(el => getComputedStyle(el).borderRadius));
    expect(new Set(radii).size).toBe(1);
  });
}

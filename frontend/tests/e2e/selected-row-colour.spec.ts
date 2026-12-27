import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockDevice, mockUser, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

async function expectSelectedColour(page: Page, cell: Locator, hover = true) {
  const selected = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.background = "var(--nm-row-selected)";
    document.body.appendChild(probe);
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  });
  await page.mouse.move(0, 0);
  await expect(cell).toHaveCSS("background-color", selected);
  if (!hover) return;
  await cell.hover();
  await page.waitForTimeout(250);
  await expect(cell, "hovering keeps the selected colour").toHaveCSS("background-color", selected);
}

for (const theme of ["dark", "light"]) {
  test(`the VLAN being edited stays marked in ${theme} mode`, async ({ page }) => {
    await setupCoreMocks(page);
    await setupTopologyMocks(page, [mockDevice({ topology_group: "Servers" })]);
    await page.route("**/api/v1/topology/groups*", (route) => route.fulfill({ json: [{
      id: 20, name: "Servers", display_name: "Servers", vlan_id: "20", ip_range: "10.30.20.0/24",
      gateway: "10.30.20.1", dns_servers: "", description: "", color: null,
    }] }));
    await page.addInitScript((value) => localStorage.setItem("netmap.theme", value), theme);
    await page.goto("/vlans");
    const row = page.locator(".vlan-row", { hasText: "Servers" });
    await row.getByRole("button", { name: /Edit/ }).click();
    await expect(row).toHaveClass(/vlan-row--selected/);
    await expectSelectedColour(page, row, false); // the edit window covers the table
  });

  test(`the open user stays marked in ${theme} mode`, async ({ page }) => {
    await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
    await setupCoreMocks(page);
    await setupTopologyMocks(page);
    await page.route("**/api/v1/auth/users", (route) => route.fulfill({ json: [{ ...mockUser, id: 7, username: "bob", role: "Viewer", display_name: null, avatar_data: null, auth_source: "local" }] }));
    await page.addInitScript((value) => localStorage.setItem("netmap.theme", value), theme);
    await page.goto("/admin#users");
    const row = page.locator(".admin-accounts-table tbody tr", { hasText: "bob" });
    await row.click();
    await expect(row).toHaveClass(/is-selected/);
    await expectSelectedColour(page, row.locator("td").nth(1));
  });
}

import { expect, test } from "@playwright/test";
import { setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

for (const theme of ["light", "dark"]) {
  test(`the new group name field uses NetMap's own focus ring in ${theme}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("netmap.theme", value), theme);
    await setupCoreMocks(page);
    await setupTopologyMocks(page);
    await page.route("**/api/v1/auth/users", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/admin/role-permissions**", (route) => route.fulfill({ json: { permissions: [], roles: { SuperAdmin: [] } } }));
    await page.goto("/admin#groups");
    await page.locator(".admin-layout").getByRole("button", { name: "New group" }).click();
    const field = page.getByPlaceholder("Group name (e.g. ReadOnly)");
    await expect(field).toBeFocused();
    const ring = await field.evaluate((element) => {
      const probe = document.createElement("i");
      probe.style.color = "var(--nm-focus-border)";
      document.body.append(probe);
      const style = getComputedStyle(element);
      const result = { style: style.outlineStyle, colour: style.outlineColor, expected: getComputedStyle(probe).color };
      probe.remove();
      return result;
    });
    expect(ring.style).toBe("solid");
    expect(ring.colour).toBe(ring.expected);
  });
}

import { expect, test } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, setupCoreMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

for (const [theme, width] of [["light", 1440], ["slate", 820], ["zinc", 390]] as const) {
  for (const section of ["devices", "endpoints"]) {
    test(`${section} combine multiple tags with search in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.addInitScript(style => {
        localStorage.setItem("netmap.theme", style === "light" ? "light" : "dark");
        localStorage.setItem("netmap.dark_style", style);
      }, theme);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await setupCoreMocks(page);
      const rows = Array.from({ length: 34 }, (_, i) => ({
        id: i + 1, name: `Service ${i + 1}`,
        tags: i === 0 ? ["North", "Live"] : i === 1 ? ["South"] : i === 2 ? [] : [`Branch-${i}-${"x".repeat(40)}`],
      }));
      await setupTopologyMocks(page, rows.map(row => mockDevice({ ...row, display_name: row.name })));
      await setupMonitoringMocks(page, rows.map(row => mockMonitoringDevice({ device_id: row.id, display_name: row.name, status: row.id === 2 ? "offline" : "online" })));
      await page.route("**/api/v1/monitors", route => route.fulfill({ json: rows.map(row => ({
        ...row, url: "https://example.com", enabled: true, last_status: row.id === 2 ? "offline" : "online", heartbeat: [],
        uptime_24h: 100, uptime_7d: 100, avg_response_time_24h: 10,
      })) }));
      await page.goto("/monitoring#" + section);
      const panel = page.locator(".mon-view-window--" + section);
      const tags = panel.locator(".mon-row-tags");
      await expect(tags.first()).toBeVisible();
      const button = panel.locator(".mon-tag-filter > button");
      if (section === "devices" && width < 760) await panel.getByRole("button", { name: "Filters" }).click();
      await button.click();
      const menu = panel.locator(".mon-tag-filter .nm-menu-panel");
      expect(await menu.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
      await menu.getByLabel("Find tags").fill("th");
      await menu.getByLabel("North").check();
      await expect(tags).toHaveCount(1);
      await menu.getByLabel("South").check();
      await expect(tags).toHaveCount(2);
      await page.keyboard.press("Escape");
      await expect(button).toBeFocused();
      const status = async (value: string, label: string) => {
        if (section === "endpoints") {
          await panel.getByLabel("Filter endpoints by status").selectOption(value);
        } else {
          await panel.getByLabel("Filter by status").click();
          await panel.getByRole("option", { name: label, exact: true }).click();
        }
      };
      await status("offline", "Offline");
      await expect(tags).toHaveText("South");
      await status("all", "All statuses");
      await expect(tags).toHaveCount(2);
      const search = panel.getByPlaceholder(/^Search/);
      await search.fill("LIVE");
      await expect(tags).toHaveText("North, Live");
      await search.fill("Branch");
      await expect(panel.locator(".dash-empty")).toBeVisible();
      await button.click();
      await menu.getByText("Clear tags").click();
      await page.keyboard.press("Escape");
      await expect(tags.first()).toContainText("Branch");
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(errors).toEqual([]);
    });
  }
}

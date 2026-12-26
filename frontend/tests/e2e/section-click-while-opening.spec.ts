import { expect, test } from "@playwright/test";
import { setupMonitoringMocks } from "./helpers/api-mocks";
import { setupExternalIps } from "./helpers/external-ip";

const PAGES = [
  { link: "Monitoring", path: "/monitoring", event: "netmap:monitoring-view-change", section: "endpoints", shown: ".mon-view-window--endpoints" },
  { link: "Inventory", path: "/inventory", event: "netmap:inventory-view-change", section: "cloud-assets", shown: ".inventory-cloud-layout" },
  { link: "IPAM", path: "/ipam", event: "netmap:ipam-view-change", section: "external", shown: ".external-ip-panel" },
  { link: "Admin", path: "/admin", event: "netmap:admin-tab-change", section: "groups", shown: ".admin-layout button:has-text('New group')" },
];

for (const { link, path, event, section, shown } of PAGES) {
  test(`a section chosen while ${link} is opening is the one shown`, async ({ page }) => {
    await setupExternalIps(page);
    await setupMonitoringMocks(page, []);
    await page.route("**/api/v1/auth/users", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/v1/admin/role-permissions**", (route) => route.fulfill({ json: { permissions: [], roles: { SuperAdmin: [] } } }));
    for (const endpoint of ["admin/settings", "admin/notification-profiles", "admin/status-page-default-css", "exports/scheduled-backups", "syslog/status", "system/diagnostics"]) {
      await page.route(`**/api/v1/${endpoint}`, (route) => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
    }
    await page.goto("/overview");
    const opener = page.getByRole("link", { name: link, exact: true });
    await expect(opener).toBeVisible();

    // The choice lands after the page has drawn but just before it starts listening.
    await page.evaluate(([type, hash]) => {
      const listen = window.addEventListener;
      window.addEventListener = function (this: Window, ...args: Parameters<typeof listen>) {
        if (args[0] === type) {
          window.addEventListener = listen;
          document.documentElement.dataset.chosen = location.pathname;
          history.pushState(null, "", `${location.pathname}#${hash}`);
          window.dispatchEvent(new CustomEvent(type, { detail: hash }));
        }
        return listen.apply(window, args);
      } as typeof listen;
    }, [event, section]);
    await opener.click();

    await expect(page.locator("html")).toHaveAttribute("data-chosen", path);
    await expect(page).toHaveURL(new RegExp(`${path}#${section}$`));
    await expect(page.locator(shown).first()).toBeVisible();
  });
}

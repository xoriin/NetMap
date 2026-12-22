import { expect, test } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const devices = [mockDevice({ id: 1, hostname: "router-01" }), mockDevice({ id: 2, hostname: "switch-01" })];

async function boot(page: import("@playwright/test").Page, theme: "light" | "dark", style = "slate") {
  await page.setViewportSize({ width: 1500, height: 900 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices);
  await setupInventoryMocks(page, devices);
  await setupMonitoringMocks(page, [mockMonitoringDevice()]);
  await page.addInitScript(([t, s]) => { localStorage.setItem("netmap.theme", t); localStorage.setItem("netmap.dark_style", s); }, [theme, style]);
}

test("Overview header links are white in dark mode and turn teal on hover", async ({ page }) => {
  await boot(page, "dark");
  await page.goto("/overview");
  const link = page.locator(".overview-panel-link").first();
  await expect(link).toHaveCSS("color", "rgb(255, 255, 255)");
  await link.hover();
  await expect(link).toHaveCSS("color", "rgb(103, 232, 249)");
});

for (const theme of ["light", "dark"] as const) {
  test(`dropdown options show a strong highlight with an accent edge in ${theme} mode`, async ({ page }) => {
    await boot(page, theme);
    await page.goto("/inventory");
    await page.locator(".inventory-row .inventory-row-check input").first().check();
    await page.locator(".inv-bulk-menu > .nm-btn").click();
    await page.locator(".inv-bulk-menu-field .nm-swatch-trigger").first().click();
    const option = page.locator(".inv-bulk-menu .nm-swatch-option").nth(1);
    await option.hover();
    await expect(option).toHaveClass(/nm-swatch-option--hl/);
    const expected = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "var(--nm-option-hover-bg)";
      document.querySelector(".inv-bulk-menu .nm-menu-panel")!.appendChild(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    });
    await expect(option).toHaveCSS("background-color", expected);
    expect(await option.evaluate((el) => getComputedStyle(el).boxShadow)).toContain("inset");
  });
}

for (const [theme, style, thumb] of [["light", "slate", "rgba(47, 68, 91, 0.38)"], ["dark", "slate", "rgb(71, 85, 105)"], ["dark", "zinc", "rgb(82, 82, 91)"]] as const) {
  test(`scrollbars use the ${theme} ${style} theme colour everywhere`, async ({ page }) => {
    await boot(page, theme, style);
    await page.goto("/inventory");
    await expect(page.locator(".inventory-table").first()).toBeVisible();
    const colours = await page.evaluate(() => ["html", ".sidebar", ".workspace", ".inventory-table"].map((sel) => getComputedStyle(document.querySelector(sel)!).scrollbarColor.split(" rgb")[0]));
    for (const colour of colours) expect(colour).toBe(thumb);
  });
}

test("panel headers have no dash between the icon and the title", async ({ page }) => {
  await boot(page, "light");
  await page.route("**/api/v1/syslog/status", route => route.fulfill({ json: { enabled: false, total_events: 0, retention_days: 7, udp_enabled: false, tcp_enabled: false, tls_enabled: false, udp_port: 1514, tcp_port: 1514, tls_port: 6514, allowlist_enabled: false } }));
  await page.route("**/api/v1/syslog/events?*", route => route.fulfill({ json: { events: [], total: 0, offset: 0, limit: 100, retention_days: 7 } }));
  await page.route("**/api/v1/syslog/searches", route => route.fulfill({ json: [] }));
  for (const route of ["/overview", "/topology", "/vlans", "/locations", "/tools", "/profile", "/security"]) {
    await page.goto(route);
    await expect(page.locator(".nm-app-panel-header, .topology-toolbar--ribbon, .security-panel-identity").first()).toBeVisible();
    const dashes = await page.locator(".nm-app-panel-header, .topology-toolbar--ribbon, .security-panel-identity").evaluateAll((headers) =>
      headers.flatMap((header) => Array.from(header.querySelectorAll("span")).filter((span) => span.textContent?.trim() === "-").map(() => header.textContent?.trim().slice(0, 30))));
    expect(dashes, route).toEqual([]);
  }
});

test("heartbeat beats stay thick on long histories", async ({ page }) => {
  await boot(page, "light");
  await setupMonitoringMocks(page, [mockMonitoringDevice({ device_id: 1, display_name: "Core Router", heartbeat: Array(60).fill("online"), heartbeat_health: Array(60).fill("healthy") })]);
  const history = Array.from({ length: 300 }, (_, i) => ({ id: i + 1, checked_at: new Date(Date.UTC(2026, 9, 22, 0, i)).toISOString(), status: "online", is_healthy: true, latency_ms: 5 }));
  await page.route("**/api/v1/monitoring/devices/*/history?*", (route) => route.fulfill({ json: history }));
  await page.goto("/monitoring");
  const row = page.locator(".mon-row", { hasText: "Core Router" });
  const small = await row.locator(".heartbeat-bar--sm .heartbeat-beat").first().boundingBox();
  expect(small!.width).toBeGreaterThanOrEqual(7);
  await row.click();
  const beats = page.locator(".mon-hero .heartbeat-bar--lg .heartbeat-beat");
  await expect(beats).toHaveCount(60);
  expect((await beats.first().boundingBox())!.width).toBeGreaterThanOrEqual(6);
});

for (const [theme, style, fill] of [["light", "slate", "rgb(223, 230, 238)"], ["dark", "slate", "rgba(34, 211, 238, 0.2)"], ["dark", "zinc", "rgba(45, 212, 191, 0.18)"]] as const) {
  test(`dropdown triggers darken clearly on hover in ${theme} ${style}`, async ({ page }) => {
    await boot(page, theme, style);
    await page.goto("/inventory");
    const filter = page.locator(".inventory-panel-header .nm-swatch-trigger").first();
    await filter.hover();
    await expect(filter).toHaveCSS("background-color", fill);
    await page.locator(".inventory-row .inventory-row-check input").first().check();
    await page.locator(".inv-bulk-menu > .nm-btn").click();
    const bulkField = page.locator(".inv-bulk-menu-field .nm-swatch-trigger").first();
    await bulkField.hover();
    await expect(bulkField).toHaveCSS("background-color", fill);
    await bulkField.click();
    await page.mouse.move(5, 5);
    await expect(bulkField).toHaveCSS("background-color", fill);
  });
}

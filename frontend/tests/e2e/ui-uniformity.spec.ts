import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, mockUser, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const themes = ["light", "dark"] as const;

async function start(page: Page, theme: string, path: string, settings?: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  await setupCoreMocks(page);
  await setupTopologyMocks(page, [mockDevice({ id: 1 })]);
  await setupInventoryMocks(page, [mockDevice({ id: 1 })]);
  await setupMonitoringMocks(page, [mockMonitoringDevice()]);
  const json: Record<string, unknown> = {
    "ipam/summary": { subnet_count: 0, total_hosts: 0, used: 0, free: 0, utilization: 0, conflict_count: 0, dhcp_lease_count: 0, reservation_count: 0 },
    "ipam/subnets": [], "ipam/conflicts": [], "ipam/dhcp-leases": [], "ipam/reservations": [],
    "admin/snmp-profiles": [], "auth/users": [mockUser], "admin/groups": [], "admin/permissions": [], "admin/role-permissions": {}, "syslog/searches": [],
    "syslog/events": { retention_days: 7, total: 0, offset: 0, limit: 100, events: [] },
    ...extra,
    "syslog/status": { enabled: true, udp_enabled: true, tcp_enabled: true, tls_enabled: false, udp_port: 1514, tcp_port: 1514, tls_port: 6514, retention_days: 7, allowlist_enabled: false, total_events: 0, received_packets: 0, stored_events: 0, dropped_unparsed: 0, denied_senders: 0 },
  };
  for (const [name, body] of Object.entries(json)) {
    await page.route((url) => url.pathname === `/api/v1/${name}`, (route) => route.fulfill({ json: body }));
  }
  if (settings) {
    for (const name of ["public", "app"]) {
      await page.route(`**/api/v1/admin/settings/${name}`, (route) => route.fulfill({ json: { app_name: "NetMap", idle_timeout_minutes: 15, announcement: null, ...settings } }));
    }
  }
  await page.addInitScript((value) => window.localStorage.setItem("netmap.theme", value), theme);
  await page.goto(path);
}

const tokenColour = (page: Page, token: string) => page.evaluate((name) => {
  const probe = document.createElement("i");
  probe.style.color = `var(${name})`;
  document.querySelector(".app-main")!.append(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return value;
}, token);

for (const theme of themes) {
  test(`insight cards share the panel surface in ${theme}`, async ({ page }) => {
    await start(page, theme, "/monitoring#devices");
    const insight = page.locator(".nm-insight").first();
    await expect(insight).toBeVisible();
    await expect(insight).toHaveCSS("background-color", await tokenColour(page, "--nm-modal-section"));
    await expect(insight).toHaveCSS("border-top-color", await tokenColour(page, "--nm-border"));
  });

  test(`checkboxes use the product accent in ${theme}`, async ({ page }) => {
    await start(page, theme, "/inventory#devices");
    const box = page.locator('.inventory-layout input[type="checkbox"]').first();
    await expect(box).toBeAttached();
    await expect(box).toHaveCSS("accent-color", await tokenColour(page, "--nm-accent"));
  });

  test(`security filters use the standard control text in ${theme}`, async ({ page }) => {
    await start(page, theme, "/security");
    const quick = page.locator(".quick-filter-pass");
    await expect(quick).toHaveCSS("font-size", "12px");
    const input = page.locator(".security-filters label input").last();
    await expect(input).toHaveCSS("font-size", "13px");
    await expect(input).toHaveCSS("font-weight", "400");
    await expect(input).toHaveCSS("border-top-left-radius", "8px");
  });
}

test("panel titles share one weight across workspaces", async ({ page }) => {
  await start(page, "light", "/overview");
  for (const [path, selector] of [
    ["/overview", ".overview-panel-title"],
    ["/inventory#devices", ".inv-panel-title"],
    ["/ipam", ".ipam-panel-title"],
    ["/vlans", ".vlan-panel-title"],
    ["/locations", ".locations-panel-title"],
    ["/tools", ".tool-panel-title"],
  ]) {
    await page.goto(path);
    const title = page.locator(selector).first();
    await expect(title, path).toBeAttached();
    await expect(title, path).toHaveCSS("font-weight", "600");
  }
});

test("primary add buttons use the plus icon rather than a typed plus", async ({ page }) => {
  await start(page, "light", "/inventory#devices");
  for (const path of ["/inventory#devices", "/locations", "/vlans"]) {
    await page.goto(path);
    await expect(page.locator(".app-main .nm-btn--primary svg.lucide-plus").first(), path).toBeVisible();
    expect(await page.locator(".app-main button").evaluateAll((buttons) => buttons.filter((b) => b.textContent?.trim().startsWith("+")).length), path).toBe(0);
  }
});

test("admin chart options stay beside the title on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page, "light", "/admin#users");
  const header = page.locator(".admin-system-card-header", { hasText: "Sign-In Security" });
  await expect.poll(async () => {
    const title = await header.locator(".admin-section-title").boundingBox();
    const options = await header.getByRole("button", { name: /^Visual options/ }).boundingBox();
    return Math.abs((title!.y + title!.height / 2) - (options!.y + options!.height / 2));
  }).toBeLessThanOrEqual(2);
});

test("inventory keeps the last known status when live ping is off", async ({ page }) => {
  await start(page, "light", "/inventory#devices", { live_ping_enabled: false });
  await expect(page.locator(".inventory-row .status-pill").first()).toHaveText(/online/i);
  await expect(page.locator(".inventory-stats .dash-stat--green").first()).toContainText("Last known, live ping off");
});

test("small controls keep a usable click area", async ({ page }) => {
  await start(page, "light", "/inventory#devices");
  for (const [selector, size] of [[".fav-btn", 28], [".inventory-sort-btn", 24], [".inventory-row-device", 24]] as const) {
    const box = await page.locator(selector).first().boundingBox();
    expect(box!.height, selector).toBeGreaterThanOrEqual(size);
  }
});

test("alert rule actions are fully visible on a laptop-width screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const rule = {
    id: 1, name: "Core device offline", enabled: true, event_type: "device_offline", device_id: null, port_target_id: null, monitor_id: null,
    channels: ["email", "webhook"], cooldown_minutes: 15, threshold_ms: null, loss_pct_threshold: null, loss_window_minutes: null,
    open_incident: false, incident_min_failures: 1, last_triggered_at: null, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z",
  };
  await start(page, "light", "/admin#alerts", undefined, { "alerts/rules": [rule], "alerts/deliveries": [], "admin/notification-profiles": [] });
  const table = page.locator(".admin-data-table", { hasText: rule.name });
  const remove = await table.getByRole("button", { name: "Delete" }).boundingBox();
  const wrap = await table.locator("xpath=..").boundingBox();
  expect(remove!.x + remove!.width).toBeLessThanOrEqual(wrap!.x + wrap!.width);
});

test("inventory addresses use the fixed-width font", async ({ page }) => {
  await start(page, "light", "/inventory#devices");
  const address = page.locator(".inventory-row .nm-ip").first();
  await expect(address).toHaveCSS("font-family", /mono/i);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.locator(".inventory-row-device").first().click();
  await expect(page.locator(".details-panel")).toBeVisible();
  await address.evaluate((node) => { node.textContent = "192.168.100.100"; });
  await expect.poll(() => address.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
});

test("sidebar workspaces each have their own icon", async ({ page }) => {
  await start(page, "light", "/inventory#devices");
  await expect(page.locator(".sidebar nav")).toBeVisible();
  const icons = await page.locator('.sidebar nav a[href]:not(.sidebar-admin-link) svg:first-of-type').evaluateAll((nodes) => nodes.map((node) => node.innerHTML));
  expect(icons.length).toBeGreaterThan(8);
  expect(new Set(icons).size).toBe(icons.length);
});

import { expect, test, type Page } from "@playwright/test";
import { setupExternalIps } from "./helpers/external-ip";
import { mockDevice, mockMonitoringDevice, setupCoreMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const found = {
  monitor_target: "hostname", monitor_hostname: "nas.home.lan", monitor_resolved_ip: "192.168.1.57",
  monitor_resolved_at: new Date(Date.now() - 120_000).toISOString(), monitor_resolution_error: null,
};
const failing = {
  ...found, monitor_resolved_at: new Date(Date.now() - 3 * 3_600_000).toISOString(), monitor_resolution_error: "No address found",
};
const nas = { display_name: "Lab NAS", hostname: "nas", ip_address: "192.168.1.40" };

async function openInventory(page: Page, target: Record<string, unknown>, theme: "light" | "dark" = "dark") {
  const patches: Record<string, unknown>[] = [];
  const device = mockDevice({ id: 7, ...nas, ...target });
  await setupExternalIps(page, {
    theme, devices: [device], beforeGoto: async (page) => {
      await page.route("**/api/v1/topology/devices/*/security-events?*", (route) => route.fulfill({
        json: { device_id: 7, window_hours: 24, blocked_count: 0, passed_count: 0, total_count: 0, last_seen_event_time: null, events: [] },
      }));
      await page.route(/\/api\/v1\/monitoring\/devices\/\d+$/, (route) => route.fulfill({ json: mockMonitoringDevice({ device_id: 7, ...nas, ...target }) }));
      await page.route(/\/api\/v1\/topology\/devices\/7$/, (route) => {
        if (route.request().method() === "PATCH") patches.push(route.request().postDataJSON());
        return route.fulfill({ json: { ...device, ...(patches.at(-1) ?? {}) } });
      });
    },
  });
  await page.goto("/inventory#devices");
  return patches;
}

async function openEdit(page: Page) {
  await page.getByRole("button", { name: "Open Lab NAS details" }).click();
  await page.getByRole("complementary", { name: "Device overview" }).locator('dt:has-text("Monitored by") + dd').dblclick();
  return page.getByRole("dialog", { name: "Edit monitoring" });
}

test("a device can be switched to its hostname, tested and saved", async ({ page }) => {
  const patches = await openInventory(page, { monitor_target: "ip", monitor_hostname: null });
  let answer: Record<string, unknown> = { hostname: "nas", addresses: [], error: "No address found" };
  const asked: unknown[] = [];
  await page.route("**/api/v1/topology/devices/resolve-hostname", (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ json: answer });
  });
  const form = await openEdit(page);
  await expect(form.getByLabel("Hostname to monitor")).toHaveCount(0);
  await form.getByLabel("Monitor by").selectOption("hostname");
  const hostname = form.getByLabel("Hostname to monitor");
  await expect(hostname).toHaveValue("nas");

  await form.getByRole("button", { name: "Test lookup" }).click();
  await expect(form.getByRole("alert")).toContainText("No address found for nas");
  await hostname.fill("nas.home.lan");
  await expect(form.getByRole("alert")).toHaveCount(0);

  answer = { hostname: "nas.home.lan", addresses: ["192.168.1.57"], error: null };
  await form.getByRole("button", { name: "Test lookup" }).click();
  await expect(form.getByRole("status")).toHaveText("Found 192.168.1.57. The saved IP address stays 192.168.1.40.");
  expect(asked).toEqual([{ hostname: "nas" }, { hostname: "nas.home.lan" }]);

  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toHaveCount(0);
  expect(patches.at(-1)).toMatchObject({ monitor_target: "hostname", monitor_hostname: "nas.home.lan", ip_address: "192.168.1.40" });
});

test("a new device can be added with hostname monitoring", async ({ page }) => {
  await openInventory(page, {});
  const posts: Record<string, unknown>[] = [];
  await page.route("**/api/v1/topology/devices", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: mockDevice({ id: 8, display_name: "Web", ...found }) });
  });
  await page.getByRole("button", { name: /^(\+ )?Device$|^Add device$/ }).first().click();
  const form = page.getByRole("dialog", { name: "Add device" });
  await form.getByLabel("Display name").fill("Web");
  await form.getByLabel("Hostname", { exact: true }).fill("web.home.lan");
  await form.getByLabel("Monitor by").selectOption("hostname");
  await expect(form.getByLabel("Hostname to monitor")).toHaveValue("web.home.lan");
  await form.getByRole("button", { name: "Add device" }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toMatchObject({ monitor_target: "hostname", monitor_hostname: "web.home.lan", ip_address: "" });
});

test("hostname monitoring needs a hostname before saving", async ({ page }) => {
  const patches = await openInventory(page, { ...found });
  const form = await openEdit(page);
  await form.getByLabel("Hostname to monitor").fill("");
  await expect(form.getByRole("button", { name: "Test lookup" })).toBeDisabled();
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toBeVisible();
  expect(patches).toEqual([]);
});

test("device details show the current address and can save it", async ({ page }) => {
  const patches = await openInventory(page, found);
  await expect(page.getByTitle("Monitored by nas.home.lan, currently 192.168.1.57")).toHaveText("192.168.1.40");
  await page.getByRole("button", { name: "Open Lab NAS details" }).click();
  const panel = page.getByRole("complementary", { name: "Device overview" });
  await expect(panel.locator('dt:has-text("Monitored by") + dd')).toHaveText("nas.home.lan");
  const current = panel.locator('dt:has-text("Current address") + dd');
  await expect(current).toContainText("192.168.1.57");
  await expect(current).toContainText("looked up 2 min ago");
  await current.getByRole("button", { name: "Save as IP address" }).click();
  await expect.poll(() => patches.at(-1)?.ip_address).toBe("192.168.1.57");
  expect(patches.at(-1)).toMatchObject({ monitor_target: "hostname", monitor_hostname: "nas.home.lan" });
});

test("device details explain a failed lookup", async ({ page }) => {
  await openInventory(page, failing);
  await page.getByRole("button", { name: "Open Lab NAS details" }).click();
  const current = page.getByRole("complementary", { name: "Device overview" }).locator('dt:has-text("Current address") + dd');
  await expect(current).toContainText("Lookup failed");
  await expect(current).toContainText("last found 192.168.1.57, 3 h ago");
  await expect(current.getByRole("button")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`Monitoring shows the hostname and a failed lookup in ${theme}`, async ({ page }) => {
    await page.addInitScript((value) => localStorage.setItem("netmap.theme", value), theme);
    await setupCoreMocks(page);
    await setupTopologyMocks(page);
    await setupMonitoringMocks(page, [
      mockMonitoringDevice({ device_id: 1, ...nas, ...found }),
      mockMonitoringDevice({ device_id: 2, display_name: "Broken", ...failing, status: "unknown", health_status: "unknown" }),
      mockMonitoringDevice({ device_id: 3, display_name: "Plain" }),
    ]);
    await page.goto("/monitoring#devices");
    const row = (name: string) => page.locator("tr.mon-row", { hasText: name });
    await expect(row("Lab NAS").locator(".mon-cell-address")).toHaveText("nas.home.lan");
    await expect(row("Broken").locator(".mon-cell-address")).toHaveText("nas.home.lanlookup failed");
    await expect(row("Plain").locator(".mon-cell-address")).toHaveText("192.168.1.1");

    await row("Lab NAS").click();
    await expect(page.locator(".mon-hero-sub")).toHaveText("nas.home.lan · 192.168.1.57 · observed online · expected online");
    await expect(page.locator(".mon-hero .nm-alert")).toHaveCount(0);
    await page.locator(".mon-hero-close").click();

    await row("Broken").click();
    const warning = page.locator(".mon-hero").getByRole("alert");
    await expect(warning).toHaveText("NetMap can't find an address for nas.home.lan, so this device isn't being checked. Last found: 192.168.1.57, 3 h ago.");
    await expect(warning).toHaveClass(/nm-alert--warning/);
    await expect(page.locator(".mon-hero-sub")).toHaveText("nas.home.lan · observed unknown · expected online");
  });
}

const nameless = { display_name: null, hostname: null, ip_address: "" };

test("the Overview favourite window follows the hostname", async ({ page }) => {
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  await setupMonitoringMocks(page, [
    mockMonitoringDevice({ device_id: 1, ...nas, ...found }),
    mockMonitoringDevice({ device_id: 2, ...nameless, ...failing, monitor_hostname: "gone.home.lan" }),
  ]);
  await page.route("**/api/v1/topology/devices/favourites", (route) => route.fulfill({ json: [1, 2] }));
  await page.goto("/overview");
  const row = (name: string) => page.locator(".dash-device-row--favourite", { hasText: name });
  await row("Lab NAS").click();
  await expect(page.locator(".mon-hero-sub")).toHaveText("nas.home.lan · 192.168.1.57");
  await page.locator(".mon-hero-close").click();
  await row("gone.home.lan").click();
  await expect(page.locator(".mon-hero").getByRole("alert")).toContainText("can't find an address for gone.home.lan");
});

test("Topology names a device by its hostname and shows a monitoring change at once", async ({ page }) => {
  const device = mockDevice({ id: 1, ...nameless, ...found });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, [device]);
  await setupMonitoringMocks(page, []);
  await page.route("**/api/v1/topology/devices/*/security-events?*", (route) => route.fulfill({
    json: { device_id: 1, window_hours: 24, blocked_count: 0, passed_count: 0, total_count: 0, last_seen_event_time: null, events: [] },
  }));
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(/\/api\/v1\/topology\/devices\/1$/, async (route) => {
    await held;
    await route.fulfill({ json: { ...device, ...route.request().postDataJSON() } });
  });
  await page.goto("/topology");
  await page.locator(".topo-stat-btn--devices").click();
  await page.locator(".topo-entity-row", { hasText: "nas.home.lan" }).click();
  const monitoredBy = page.locator('dt:has-text("Monitored by") + dd');
  await monitoredBy.dblclick();
  const popup = page.getByRole("dialog", { name: "Edit monitoring" });
  await popup.getByLabel("Monitor by").selectOption("ip");
  await popup.getByRole("button", { name: "Save changes" }).click();
  await expect(monitoredBy).toHaveText("IP address");
  release();
});

import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const hour = 3_600_000;
const names = ["AP Boardroom", "Core Switch A", "Branch Router", "NAS-01", "Printer", "Old Server"];
const groupsOf = ["Wireless", "Core", "Branch", "Servers", "Wireless", "Servers"];
const devices = names.map((display_name, i) => mockDevice({
  id: i + 1, display_name, hostname: `host-${i + 1}`, ip_address: `10.20.${i}.13`, topology_group: groupsOf[i], topology_group_id: null,
  device_type: ["wireless", "switch", "router", "nas", "printer", "server"][i],
  status: "online", monitor_status: i === 0 || i === 5 ? "offline" : "online", expected_status: i === 5 ? "offline" : "online",
  monitoring_paused: i === 4,
}));
const fleet = (down: number | null = 75 * 60_000) => devices.map((device, i) => mockMonitoringDevice({
  device_id: device.id, display_name: names[i], status: device.monitor_status, expected_status: device.expected_status, health_status: i === 0 ? "unhealthy" : "healthy", avg_rtt_24h: 1.3 + i,
  last_checked: "2026-12-27T09:40:00Z", down_since: i === 0 && down !== null ? new Date(Date.now() - down).toISOString() : null,
}));

type Options = { list?: typeof devices; monitors?: object[]; theme?: string; width?: number; path?: string; down?: number | null };
async function boot(page: Page, { list = devices, monitors = [], theme = "dark", width = 390, path = "/overview", down }: Options = {}) {
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, list);
  await setupInventoryMocks(page, list);
  await setupMonitoringMocks(page, fleet(down));
  await page.route(/\/api\/v1\/monitoring\/devices\/\d+$/, (route) => route.fulfill({ json: fleet(down)[Number(route.request().url().split("/").pop()) - 1] }));
  await page.route("**/api/v1/monitors", (route) => route.fulfill({ json: monitors }));
  await page.route("**/api/v1/topology/devices/*/favourite", (route) => route.fulfill({ json: list[1] }));
  await page.route("**/api/v1/topology/devices/favourites", (route) => route.fulfill({ json: [3] }));
  for (const url of ["admin/cloud-providers", "ipam/external/addresses"]) await page.route(`**/api/v1/${url}`, (route) => route.fulfill({ json: [] }));
  await page.addInitScript((mode) => localStorage.setItem("netmap.theme", mode), theme);
  await page.goto(path);
}
const bar = (page: Page) => page.getByRole("navigation", { name: "Primary navigation" });
const tabs = (page: Page) => page.getByRole("navigation", { name: "Sections" });
const rows = (page: Page) => page.locator(".phone-device");
const title = (page: Page) => page.locator(".app-topbar-copy strong");
const up = devices.filter((device) => device.id !== 1);

test("Home opens with what is down and for how long", async ({ page }) => {
  await boot(page);
  await expect(title(page)).toHaveText("Home");
  const state = page.getByRole("region", { name: "Status" });
  await expect(state.getByRole("heading")).toHaveText("1 device down");
  await expect(state).toContainText("4 of 5 devices online");
  await expect(state.locator(".phone-device")).toHaveCount(1);
  await expect(state.locator(".phone-device")).toContainText(/AP Boardroom.*10\.20\.0\.13 · Wireless.*Down 1 h 15 min/);
  await state.locator(".phone-device").click();
  await expect(page).toHaveURL(/\/inventory#device-1$/);
  await expect(page.getByRole("region", { name: "Device details" })).toContainText("AP Boardroom");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(/\/overview$/);
});

for (const [down, label] of [[12 * 60_000, "Down 12 min"], [20_000, "Down 1 min"], [51 * hour, "Down 2 d 3 h"], [null, "Down"]] as const) {
  test(`Home shows an outage as "${label}"`, async ({ page }) => {
    await boot(page, { down });
    await expect(page.locator(".phone-device .phone-row-value").first()).toHaveText(label);
  });
}

test("Home says when everything is up, and when nothing has been checked", async ({ page }) => {
  await boot(page, { list: up });
  await expect(page.getByRole("region", { name: "Status" }).getByRole("heading")).toHaveText("Everything is up");
  await setupTopologyMocks(page, []);
  await setupInventoryMocks(page, []);
  await page.reload();
  await expect(page.getByRole("region", { name: "Status" }).getByRole("heading")).toHaveText("No devices yet");
});

test("Home lists the five newest outages and links to the rest", async ({ page }) => {
  const list = Array.from({ length: 9 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${i + 1}`, ip_address: `10.0.0.${i + 1}`, monitor_status: i < 8 ? "offline" : "online" }));
  await boot(page, { list });
  await page.route(/\/api\/v1\/monitoring\/devices$/, (route) => route.fulfill({ json: list.map((device, i) => mockMonitoringDevice({
    device_id: device.id, status: device.monitor_status, down_since: i < 8 ? new Date(Date.now() - (9 - i) * hour).toISOString() : null })) }));
  await page.reload();
  const state = page.getByRole("region", { name: "Status" });
  await expect(state.locator(".phone-device")).toHaveText([/host-8.*2 h/, /host-7.*3 h/, /host-6/, /host-5/, /host-4/]);
  await state.getByRole("link", { name: "All 8 down devices" }).click();
  await expect(page.getByRole("button", { name: "Down 8" })).toHaveAttribute("aria-pressed", "true");
  await expect(rows(page)).toHaveCount(8);
  await page.getByRole("button", { name: "All 9" }).click();
  await expect(page).toHaveURL(/\/inventory$/);
});

test("Home counts endpoints that are down", async ({ page }) => {
  const endpoint = { id: 9, name: "Customer portal", url: "https://portal.example.com", enabled: true, last_status: "offline", last_checked_at: "2026-12-27T09:40:00Z", uptime_24h: 90, uptime_7d: 90, avg_response_time_24h: 10, heartbeat: [], tags: [] };
  await boot(page, { monitors: [endpoint, { ...endpoint, id: 10, name: "Old site", enabled: false }] });
  const state = page.getByRole("region", { name: "Status" });
  await expect(state.getByRole("heading")).toHaveText("1 device and 1 endpoint down");
  await state.getByText("Customer portal").click();
  await expect(page).toHaveURL(/\/monitoring#endpoints$/);
  await expect(tabs(page).getByRole("button", { name: "Endpoints" })).toHaveAttribute("aria-current", "page");
});

test("Home lists networks with problems first and opens their devices", async ({ page }) => {
  await boot(page);
  const networks = page.getByRole("region", { name: "Networks" }).getByRole("link");
  await expect(networks).toHaveText([/Wireless1 down of 2/, /Core1 up/, /Servers2 up/, /Branch1 up/]);
  await networks.filter({ hasText: "Servers" }).click();
  await expect(page).toHaveURL(/\/inventory/);
  await expect(rows(page)).toHaveText([/NAS-01/, /Old Server/]);
});

test("the charts are one tap from Home and Back returns", async ({ page }) => {
  await boot(page);
  await expect(page.getByText("Network Health", { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Charts" }).click();
  await expect(page.getByText("Network Health", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page.getByRole("region", { name: "Status" })).toBeVisible();
  await page.getByRole("link", { name: "Charts" }).click();
  await bar(page).getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("region", { name: "Status" })).toBeVisible();
});

test("the bottom bar has Home, Devices, Map, IPAM and More", async ({ page }) => {
  await boot(page);
  await expect(bar(page).locator(".mobile-tab > span")).toHaveText(["Home", "Devices", "Map", "IPAM", "More"]);
  await bar(page).getByRole("link", { name: "Devices" }).click();
  await expect(title(page)).toHaveText("Devices");
  await expect(bar(page).getByRole("link", { name: "Devices" })).toHaveAttribute("aria-current", "page");
  await bar(page).getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("dialog", { name: "More" }).getByRole("link", { name: "Monitoring" })).toBeVisible();
});

test("Devices puts what is down first and starts on the first screen", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  await expect(rows(page)).toHaveText([/AP Boardroom.*Down 1 h 15 min/, /Branch Router.*3\.3 ms/, /Core Switch A.*2\.3 ms/, /NAS-01.*4\.3 ms/, /Old Server.*Expected offline/, /Printer.*Paused/]);
  expect((await rows(page).first().boundingBox())!.y).toBeLessThan(320);
  await expect(page.locator(".inventory-table, .dash-stats, .nm-bento")).toHaveCount(0);
});

test("Devices, Endpoints and Cloud share one set of tabs", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  await expect(tabs(page).getByRole("button")).toHaveText(["Devices", "Endpoints", "Cloud"]);
  await tabs(page).getByRole("button", { name: "Endpoints" }).click();
  await expect(page).toHaveURL(/\/monitoring#endpoints$/);
  await expect(title(page)).toHaveText("Devices");
  await expect(bar(page).getByRole("link", { name: "Devices" })).toHaveAttribute("aria-current", "page");
  await tabs(page).getByRole("button", { name: "Cloud" }).click();
  await expect(page).toHaveURL(/\/inventory#cloud-assets$/);
  await expect(tabs(page).getByRole("button", { name: "Cloud" })).toHaveAttribute("aria-current", "page");
  await tabs(page).getByRole("button", { name: "Devices" }).click();
  await expect(rows(page)).toHaveCount(6);
  await page.goBack();
  await expect(page).toHaveURL(/#cloud-assets$/);
  await expect(tabs(page).getByRole("button", { name: "Cloud" })).toHaveAttribute("aria-current", "page");
});

test("search, chips and filters narrow the list", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  const search = page.getByRole("searchbox", { name: "Search devices" });
  await search.fill("10.20.1");
  await expect(rows(page)).toHaveText([/Core Switch A/]);
  await search.fill("nothing");
  await expect(page.getByText("No devices match.")).toBeVisible();
  await search.fill("");
  await page.getByRole("button", { name: "Down 1" }).click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Favourites 1" }).click();
  await expect(rows(page)).toHaveText([/Branch Router/]);
  await page.getByRole("button", { name: "All 6" }).click();
  await expect(rows(page)).toHaveCount(6);
  await page.getByRole("button", { name: "Filters" }).click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await sheet.getByRole("button", { name: /VLAN \/ group/ }).click();
  await page.getByRole("option", { name: "Servers" }).click();
  await sheet.getByRole("button", { name: "Show 2 devices" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Filters, 1 on" })).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows(page)).toHaveCount(6);
});

test("adding, importing and scanning sit behind the + button", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  for (const [item, dialog] of [["Add a device", /Add device/], ["Import from a file", /Import/], ["Scan the network", /Scan|Discover/]] as const) {
    await page.getByRole("button", { name: "Add devices" }).click();
    await page.getByRole("menuitem", { name: item }).click();
    await expect(page.getByRole("dialog", { name: dialog })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("a viewer cannot add devices", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { id: 2, username: "viewer", role: "Viewer", is_active: true, permissions: [] } }));
  await page.reload();
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByRole("button", { name: "Add devices" })).toHaveCount(0);
});

test("a device opens as its own page and Back keeps your place", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  await page.getByRole("searchbox").fill("o");
  const count = await rows(page).count();
  await rows(page).filter({ hasText: "Core Switch A" }).click();
  await expect(page).toHaveURL(/#device-2$/);
  const details = page.getByRole("region", { name: "Device details" });
  await expect(details).toContainText("Core Switch A");
  await expect(rows(page)).toHaveCount(0);
  await expect(tabs(page)).toBeHidden();
  await details.getByRole("button", { name: "Add to favourites" }).click();
  await expect(details.getByRole("button", { name: "Remove from favourites" })).toBeVisible();
  await page.goBack();
  await expect(rows(page)).toHaveCount(count);
  await expect(page.getByRole("searchbox")).toHaveValue("o");
});

test("a device link opened directly goes back to the list", async ({ page }) => {
  await boot(page, { path: "/inventory#device-2" });
  await page.getByRole("button", { name: "Back" }).click();
  await expect(rows(page)).toHaveCount(6);
});

test("the search button on Home opens Devices ready to type", async ({ page }) => {
  await boot(page);
  await page.getByRole("button", { name: "Search devices" }).click();
  await expect(page.getByRole("searchbox", { name: "Search devices" })).toBeFocused();
});

test("a device can be deleted from its page", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  await page.route("**/api/v1/topology/devices/2", (route) => route.request().method() === "DELETE" ? route.fulfill({ status: 204 }) : route.fallback());
  await rows(page).filter({ hasText: "Core Switch A" }).click();
  await page.getByRole("region", { name: "Device details" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete device" }).click();
  await expect(rows(page)).toHaveCount(5);
  await expect(page).toHaveURL(/\/inventory$/);
});

test("network changes still show above the list", async ({ page }) => {
  await boot(page, { path: "/inventory" });
  const changes = [1, 2, 3].map((id) => ({ id, observation_type: "ip_change", status: "open", device_id: id, ip_address: "10.0.0.1", created_at: "2026-12-27T09:00:00Z" }));
  await page.route("**/api/v1/discovery/observations*", (route) => route.fulfill({ json: changes }));
  await page.reload();
  await expect(bar(page).locator(".mobile-tab-badge")).toHaveText("3");
  await expect(page.locator(".phone-page")).toContainText("3 network changes detected");
});

test("Back returns to the same place in a long list", async ({ page }) => {
  await boot(page, { path: "/inventory", list: Array.from({ length: 45 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${String(i).padStart(3, "0")}`, ip_address: `10.0.${i}.1` })) });
  await rows(page).nth(30).scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => scrollY);
  expect(before).toBeGreaterThan(300);
  await rows(page).nth(30).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await page.getByRole("button", { name: "Back" }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(before);
});

test("long lists load in steps", async ({ page }) => {
  await boot(page, { path: "/inventory", list: Array.from({ length: 130 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${String(i).padStart(3, "0")}`, ip_address: `10.0.${i}.1` })) });
  await expect(rows(page)).toHaveCount(50);
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(rows(page)).toHaveCount(100);
});

for (const theme of ["light", "dark"]) for (const path of ["/overview", "/inventory"]) for (const width of [320, 390]) {
  test(`${path} is easy to tap and read at ${width}px in ${theme}`, async ({ page }) => {
    await boot(page, { theme, path, width });
    await expect(page.locator(".phone-device").first()).toBeVisible();
    const found = await page.evaluate(() => {
      const small: string[] = [], tiny: string[] = [];
      for (const element of document.querySelectorAll<HTMLElement>(".phone-page :is(a, button, input), .app-topbar button, .mobile-section-tab, .mobile-tab")) {
        const box = element.getBoundingClientRect();
        if (box.width && (box.height < 43.5 || box.width < 43.5)) small.push(`${element.textContent || element.ariaLabel} ${box.width}x${box.height}`);
      }
      for (const element of document.querySelectorAll<HTMLElement>(".phone-page *, .mobile-tab span")) {
        const size = parseFloat(getComputedStyle(element).fontSize);
        if (size < 12 || (element instanceof HTMLInputElement && size < 16)) tiny.push(element.className);
      }
      return { small, tiny, sideways: document.documentElement.scrollWidth - innerWidth };
    });
    expect(found).toEqual({ small: [], tiny: [], sideways: 0 });
  });
}

test("a wide window keeps the desktop Overview and Inventory", async ({ page }) => {
  await boot(page, { width: 1280 });
  await expect(page.getByText("Network Health", { exact: true }).first()).toBeVisible();
  await page.goto("/inventory");
  await expect(page.locator(".inventory-row")).toHaveCount(6);
  await expect(page.locator(".phone-page")).toHaveCount(0);
});

import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, mockRelationship, mockUser, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const names = ["AP Boardroom", "Core Switch A", "Branch Router", "Old Server"];
const base = names.map((display_name, i) => mockDevice({
  id: i + 1, display_name, hostname: `host-${i + 1}`, ip_address: `10.20.${i}.13`, mac_address: i === 1 ? "aa:bb:cc:00:00:02" : null, vendor: i === 1 ? "Cisco" : null, os: null,
  device_type: "switch", topology_group: "Core", topology_group_id: null, notes: i === 1 ? "Rack 2, top" : null, tags: [],
  status: "online", monitor_status: i === 0 ? "offline" : "online", expected_status: "online",
}));
const links = [
  mockRelationship({ id: 1, source_device_id: 2, target_device_id: 3, link_speed_mbps: 1000 }),
  mockRelationship({ id: 2, source_device_id: 1, target_device_id: 2, link_speed_mbps: null }),
];
const events = { device_id: 2, window_hours: 24, blocked_count: 3, passed_count: 9, total_count: 12, last_seen_event_time: null, events: [] };

type Options = { theme?: string; width?: number; id?: number; hash?: string; change?: object; summary?: object; ports?: object; relationships?: object[]; list?: typeof base; role?: string; failSave?: boolean };
async function open(page: Page, { theme = "dark", width = 390, id = 2, hash = "", change = {}, summary = {}, ports = {}, relationships = links, list, role, failSave }: Options = {}) {
  const devices = (list ?? base).map((device) => device.id === id ? { ...device, ...change } : device);
  const patches: Record<string, unknown>[] = [];
  const snoozes: unknown[] = [];
  const fleet = devices.map((device) => mockMonitoringDevice({
    device_id: device.id, status: device.monitor_status, health_status: device.monitor_status === "offline" ? "unhealthy" : "healthy", compliance_24h: 0.9954, avg_rtt_24h: 1.62,
    last_checked: "2026-12-27T09:40:00Z", down_since: device.monitor_status === "offline" ? new Date(Date.now() - 75 * 60_000).toISOString() : null, ...(device.id === id ? summary : {}),
  }));
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setupCoreMocks(page);
  if (role) await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, role, effective_permissions: [] } }));
  await setupTopologyMocks(page, devices, relationships as typeof links);
  await setupInventoryMocks(page, devices);
  await page.route("**/api/v1/topology/graph", (route) => route.fulfill({ json: { devices, relationships } }));
  await setupMonitoringMocks(page, fleet);
  await page.route(/\/api\/v1\/monitoring\/devices\/\d+$/, (route) => route.fulfill({ json: fleet.find((row) => row.device_id === Number(route.request().url().split("/").pop())) }));
  await page.route("**/api/v1/topology/devices/*/security-events?*", (route) => route.fulfill({ json: events }));
  await page.route("**/api/v1/topology/devices/*/remote-ports", (route) => route.fulfill({ json: { ssh: false, rdp: false, ...ports } }));
  await page.route("**/api/v1/topology/devices/favourites", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/topology/devices/*/favourite", (route) => route.fulfill({ json: devices[0] }));
  await page.route("**/api/v1/monitoring/devices/*/snooze", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: null });
    snoozes.push(route.request().postDataJSON());
    return route.fulfill({ json: { until: new Date(Date.now() + 3_600_000).toISOString(), by: "admin" } });
  });
  await page.route(/\/api\/v1\/topology\/devices\/\d+$/, (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    if (failSave) return route.fulfill({ status: 400, json: { detail: "That address is taken" } });
    patches.push(route.request().postDataJSON());
    return route.fulfill({ json: { ...devices.find((device) => device.id === id), ...patches.at(-1) } });
  });
  await page.addInitScript((mode) => {
    localStorage.setItem("netmap.theme", mode);
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } });
  }, theme);
  await page.goto(`/inventory#device-${id}${hash}`);
  return { patches, snoozes };
}
const status = (page: Page) => page.getByRole("region", { name: "Status" });
const region = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const title = (page: Page) => page.locator(".app-topbar-copy strong");

test("the device's name is the title and its state comes first", async ({ page }) => {
  await open(page);
  await expect(title(page)).toHaveText("Core Switch A");
  await expect(status(page).getByRole("heading")).toHaveText("Online");
  await expect(status(page)).toContainText("10.20.1.13 · Core · checked");
  await expect(status(page).getByRole("img", { name: /^Last 48 checks/ })).toBeVisible();
  await expect(status(page)).toContainText(/1\.6 ms\s*Average, 24 h/);
  await expect(status(page)).toContainText(/99\.5%\s*Uptime, 24 h/);
  await expect(page.locator(".phone-details .details-panel")).toHaveCount(0);
});

test("a device that is down says for how long", async ({ page }) => {
  await open(page, { id: 1 });
  await expect(status(page).getByRole("heading")).toHaveText("Down for 1 h 15 min");
  await expect(status(page)).toHaveClass(/phone-card--down/);
});

test("a device that was never checked shows no made-up numbers", async ({ page }) => {
  await open(page, { change: { status: "unknown", monitor_status: "unknown" }, summary: { status: "unknown", health_status: "unknown", heartbeat: [], heartbeat_health: [], avg_rtt_24h: null, compliance_24h: null, last_checked: null } });
  await expect(status(page).getByRole("heading")).toHaveText("Not checked");
  await expect(status(page).getByRole("img")).toHaveCount(0);
  await expect(status(page)).not.toContainText(/24 h|checked \d/);
});

test("connect buttons show only for open ports", async ({ page }) => {
  await open(page, { ports: { ssh: true } });
  await expect(page.getByRole("link", { name: "SSH" })).toHaveAttribute("href", /^ssh:\/\/.*10\.20\.1\.13/);
  await expect(page.getByRole("button", { name: "RDP" })).toHaveCount(0);
});

test("RDP downloads a file", async ({ page }) => {
  await open(page, { ports: { rdp: true } });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "RDP" }).click()]);
  expect(download.suggestedFilename()).toBe("Core-Switch-A.rdp");
});

test("alerts can be snoozed and monitoring paused", async ({ page }) => {
  const { patches, snoozes } = await open(page);
  await page.getByRole("button", { name: "Snooze alerts" }).click();
  await page.getByRole("menu").locator("[role^=menuitem]").first().click();
  await expect(status(page)).toContainText("Alerts snoozed until");
  expect(snoozes).toHaveLength(1);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(() => patches.at(-1)?.monitoring_paused).toBe(true);
  await expect(status(page).getByRole("heading")).toHaveText("Paused");
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
});

test("scrolled buttons pass under the header, and the actions line up", async ({ page }) => {
  await open(page, { ports: { ssh: true, rdp: true } });
  await page.setViewportSize({ width: 390, height: 600 });
  const back = page.getByRole("button", { name: "Back" });
  const snooze = page.getByRole("button", { name: "Snooze alerts" });
  await expect(page.getByRole("button", { name: "RDP" })).toBeVisible();
  const tops = await page.locator(".phone-actions").first().locator(":scope > *").evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map((box) => [Math.round(box.top), Math.round(box.width)]));
  expect(new Set(tops.map(([, width]) => width)).size).toBe(1);
  const gap = (await snooze.boundingBox())!.y - (await back.boundingBox())!.y;
  await page.evaluate((y) => scrollTo(0, y), gap);
  const onTop = await back.evaluate((button) => { const box = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); });
  expect(onTop).toBe(true);
});

test("connected devices open, down ones first, and Back returns", async ({ page }) => {
  await open(page);
  const list = region(page, "Connected to").getByRole("link");
  await expect(list).toHaveText([/AP Boardroom.*Down/, /Branch Router.*1 Gbps/]);
  await list.nth(1).click();
  await expect(title(page)).toHaveText("Branch Router");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(title(page)).toHaveText("Core Switch A");
});

test("a long list of connections starts short", async ({ page }) => {
  const list = Array.from({ length: 12 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${i + 1}`, ip_address: `10.0.0.${i + 1}` }));
  await open(page, { list, id: 1, relationships: list.slice(1).map((device, i) => mockRelationship({ id: i + 1, source_device_id: 1, target_device_id: device.id })) });
  await expect(region(page, "Connected to").getByRole("link")).toHaveCount(5);
  await page.getByRole("button", { name: "Show all 11" }).click();
  await expect(region(page, "Connected to").getByRole("link")).toHaveCount(11);
});

test("details list what is known, with copy buttons", async ({ page }) => {
  await open(page);
  const details = region(page, "Details");
  await expect(details.locator("dt")).toHaveText(["IP address", "Hostname", "MAC address", "Type", "Vendor", "Network", "Notes"]);
  await details.getByRole("button", { name: "Copy MAC address" }).click();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe("aa:bb:cc:00:00:02");
});

test("a device watched by name shows the address it was found at", async ({ page }) => {
  const watched = { monitor_target: "hostname", monitor_hostname: "nas.lan", monitor_resolved_ip: "10.20.1.99", monitor_resolved_at: new Date().toISOString(), monitor_resolution_error: null };
  await open(page, { change: watched, summary: watched });
  await expect(region(page, "Details")).toContainText(/Monitored by\s*nas\.lan/);
  await expect(region(page, "Details")).toContainText(/Current address\s*10\.20\.1\.99/);
});

test("the pencil edits the device", async ({ page }) => {
  const { patches } = await open(page);
  await page.getByRole("button", { name: "Edit device" }).click();
  await page.getByRole("dialog").getByLabel("Display name").fill("Core Switch B");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(title(page)).toHaveText("Core Switch B");
  expect(patches).toHaveLength(1);
});

test("a failed save keeps the form open and says why", async ({ page }) => {
  await open(page, { failSave: true });
  await page.getByRole("button", { name: "Edit device" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".nm-toast", { hasText: "That address is taken" })).toBeVisible();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("firewall activity has its own page", async ({ page }) => {
  await open(page);
  await page.getByRole("link", { name: "Firewall activity" }).click();
  await expect(page).toHaveURL(/#device-2-activity$/);
  await expect(title(page)).toHaveText("Firewall activity");
  await expect(page.locator(".phone-page")).toContainText("12 events");
  await expect(page.getByRole("button", { name: "Edit device" })).toHaveCount(0);
  await page.getByRole("button", { name: "Back" }).click();
  await expect(title(page)).toHaveText("Core Switch A");
});

test("an activity link opened directly goes back to the device", async ({ page }) => {
  await open(page, { hash: "-activity" });
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(/#device-2$/);
});

test("remote access settings can be changed", async ({ page }) => {
  const { patches } = await open(page);
  await page.getByRole("button", { name: "Remote access" }).click();
  await page.getByRole("dialog").getByLabel("SSH", { exact: true }).check();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => (patches.at(-1)?.remote_access as { ssh?: boolean })?.ssh).toBe(true);
});

test("a viewer can look but not change anything", async ({ page }) => {
  await open(page, { role: "Viewer", ports: { ssh: true } });
  await expect(status(page).getByRole("heading")).toHaveText("Online");
  await expect(page.getByRole("link", { name: "SSH" })).toBeVisible();
  for (const name of ["Edit device", "Pause", "Snooze alerts", "Remote access", "Delete"]) await expect(page.getByRole("button", { name })).toHaveCount(0);
});

for (const theme of ["light", "dark"]) for (const hash of ["", "-activity"]) for (const width of [320, 390]) {
  test(`the device page${hash} is easy to tap and read at ${width}px in ${theme}`, async ({ page }) => {
    await open(page, { theme, width, hash, ports: { ssh: true, rdp: true }, change: { notes: "A long note with a-very-long-unbroken-word-that-could-push-the-page-sideways-if-allowed", display_name: "A device with a really long display name that cannot fit" } });
    await expect(page.locator(".phone-page > .phone-card").first()).toBeVisible();
    const found = await page.evaluate(() => {
      const small: string[] = [], tiny: string[] = [];
      for (const element of document.querySelectorAll<HTMLElement>(".phone-page :is(a, button), .phone-topbar button")) {
        const box = element.getBoundingClientRect();
        if (box.width && (box.height < 43.5 || box.width < 43.5)) small.push(`${element.textContent || element.ariaLabel} ${box.width}x${box.height}`);
      }
      for (const element of document.querySelectorAll<HTMLElement>(".phone-page *")) if (parseFloat(getComputedStyle(element).fontSize) < 12) tiny.push(element.className);
      return { small, tiny, sideways: document.documentElement.scrollWidth - innerWidth };
    });
    expect(found).toEqual({ small: [], tiny: [], sideways: 0 });
  });
}

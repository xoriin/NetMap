import { expect, test, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const NAMES = { hierarchy: "Hierarchy", vlan: "VLAN", location: "Location", subnet: "Subnet", type: "Device type", health: "Health" };
const viewButton = (page: Page) => page.locator(".topology-canvas-controls [aria-haspopup=menu]");

async function choose(page: Page, key: string) {
  await viewButton(page).click();
  await page.getByRole("menuitemradio", { name: NAMES[key as keyof typeof NAMES] }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
}

for (const [theme, width] of [["light", 1440], ["slate", 820], ["zinc", 390]] as const) {
  test(`whole-map presets preserve inventory groups and support undo in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(style => {
      localStorage.setItem("netmap.theme", style === "light" ? "light" : "dark");
      localStorage.setItem("netmap.dark_style", style);
    }, theme);
    await setupCoreMocks(page);
    const devices = Array.from({ length: 12 }, (_, i) => mockDevice({
      id: i + 1, hostname: `node-${i}`, ip_address: `10.0.0.${i + 1}`, topology_group: "Original",
      vlan_id: i % 2 ? "10" : "20", subnet: "10.0.0.0/24", device_type: i % 2 ? "Switch" : null,
      monitor_status: "offline", expected_status: i % 2 ? "offline" : "online",
    }));
    await setupTopologyMocks(page, devices, []);
    await page.goto("/topology#full");
    const headers = page.locator(".topology-group-header__identity");
    await expect(headers).toHaveText("Original");
    const arrange = (key: string) => choose(page, key);
    await arrange("vlan");
    await expect(headers).toHaveCount(2);
    await expect(headers.filter({ hasText: "VLAN 10" })).toBeVisible();
    await page.locator(".topo-pathbar").getByRole("button", { name: "Undo" }).click();
    await expect(headers).toHaveText("Original");
    await arrange("type");
    await expect(headers.filter({ hasText: "No type" })).toBeVisible();
    await arrange("location");
    await expect(headers).toHaveText("No location");
    await arrange("subnet");
    await expect(headers).toHaveText("10.0.0.0/24");
    await arrange("health");
    await expect(headers.filter({ hasText: /^Healthy/ })).toBeVisible();
    await expect(headers.filter({ hasText: /^Unhealthy/ })).toBeVisible();
    await page.reload();
    await expect(headers).toHaveCount(2);
    await arrange("hierarchy");
    await expect(headers).toHaveText("Original");
  });
}

test("a named preset restores the saved boxes and coordinates without editing inventory", async ({ page }) => {
  await setupCoreMocks(page);
  await setupTopologyMocks(page, [1, 2, 3, 4].map(id => mockDevice({
    id, hostname: `router-${id}`, site_id: id % 2 + 1, topology_group: "Routers",
  })));
  await page.route("**/api/v1/topology/sites*", route => route.fulfill({ json: [
    { id: 1, name: "East" }, { id: 2, name: "West" },
  ] }));
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.url().includes("/topology/")) writes.push(new URL(request.url()).pathname);
  });
  const layouts = new Map<string, unknown>();
  await page.route("**/api/v1/topology/layouts", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: [...layouts.values()] });
    const layout = { ...route.request().postDataJSON(), id: layouts.size + 1, updated_at: new Date().toISOString() };
    layouts.set(layout.name, layout);
    return route.fulfill({ json: layout });
  });
  await page.goto("/topology#full");
  const headers = page.locator(".topology-group-header__identity");
  await expect(headers).toHaveText("Routers");
  const arrange = (key: string) => choose(page, key);
  const open = page.getByRole("button", { name: "Layouts", exact: true });
  await arrange("location");
  await expect(headers.filter({ hasText: "East" })).toBeVisible();
  await expect(headers.filter({ hasText: "West" })).toBeVisible();
  const positions = () => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}")["device-1"]);
  const before = await positions();
  expect(before).toBeDefined();
  await open.click();
  await page.getByPlaceholder("e.g. Rack overview").fill("Offices");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Offices", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await arrange("hierarchy");
  await expect(headers).toHaveText("Routers");
  await open.click();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(headers.filter({ hasText: "East" })).toBeVisible();
  expect(await positions()).toEqual(before);
  expect([...new Set(writes)]).toEqual(["/api/v1/topology/layouts"]);
});

const seen = (page: Page) => page.locator(".topology-group-header__identity");

async function openMap(page: Page, devices: ReturnType<typeof mockDevice>[], groups: Record<string, unknown>[] = []) {
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices);
  await page.route("**/api/v1/topology/groups*", route => route.fulfill({ json: groups }));
  await page.goto("/topology#full");
  await expect(seen(page).first()).toBeVisible();
}

async function display(page: Page, act: () => Promise<unknown>) {
  await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
  await act();
  await page.keyboard.press("Escape");
}

const placed = (page: Page) => page.evaluate(() => {
  const all = JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}") as Record<string, { x: number; y: number }>;
  return Object.fromEntries(Object.entries(all).filter(([id]) => id.startsWith("device-")).map(([id, at]) => [id, [Math.round(at.x), Math.round(at.y)]]));
});

test("the View button names the layout in use and lists what each would make", async ({ page }) => {
  await openMap(page, [1, 2].map(id => mockDevice({ id, hostname: `n${id}`, vlan_id: String(id) })));
  await expect(viewButton(page)).toHaveText("View: Hierarchy");
  await viewButton(page).click();
  const items = page.getByRole("menuitemradio");
  await expect(items).toHaveText(["HierarchyYour own map", "VLAN2 boxes", "Location1 box", "Subnet1 box", "Device type1 box", "Health1 box"]);
  await expect(page.locator("[role=menuitemradio][aria-checked=true]")).toHaveText("HierarchyYour own map");
  await expect(items.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(viewButton(page)).toHaveText("View: VLAN");
  await expect(page.locator(".topo-pathbar")).toContainText("Arranged by VLAN");
  await expect(seen(page)).toHaveCount(2);
  await viewButton(page).click();
  await expect(page.locator("[role=menuitemradio][aria-checked=true]")).toHaveText("VLAN2 boxes");
  await page.keyboard.press("Escape");
  await choose(page, "hierarchy");
  await expect(page.locator(".topo-pathbar")).toContainText("Your own map is back");
  await page.locator(".topo-pathbar").getByRole("button", { name: "Undo" }).click();
  await expect(viewButton(page)).toHaveText("View: VLAN");
  await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
  await expect(page.getByRole("button", { name: "Auto-arrange" })).toBeVisible();
  await expect(page.getByLabel("Arrange whole map")).toHaveCount(0);
});

test("choosing the layout already in use moves nothing", async ({ page }) => {
  await openMap(page, [1, 2, 3].map(id => mockDevice({ id, hostname: `n${id}`, topology_group: id < 3 ? "A" : "B" })));
  const before = await placed(page);
  await choose(page, "hierarchy");
  await page.waitForTimeout(300);
  expect(await placed(page)).toEqual(before);
  await expect(page.locator(".topo-pathbar")).toHaveCount(0);
});

test("the View button leaves room for the counters and message at every width", async ({ page }) => {
  await openMap(page, [1, 2, 3].map(id => mockDevice({ id, hostname: `n${id}`, device_type: "server" })));
  await choose(page, "type");
  await page.setViewportSize({ width: 360, height: 800 });
  for (const key of ["hierarchy", "location", "type"]) {
    await choose(page, key);
    expect((await page.locator(".topology-canvas-controls").boundingBox())!.height, `${key} wraps on a phone`).toBeLessThan(50);
  }
  const at = async (selector: string) => (await page.locator(selector).boundingBox())!;
  for (const width of [1600, 1440, 1360, 1300, 1240, 1180, 1100, 1000, 920, 780, 700, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(80);
    const parts = [await at(".topology-canvas-controls"), await at(".topo-entity-actions"), await at(".topo-pathbar")];
    parts.forEach((a, i) => parts.slice(i + 1).forEach((b) => {
      const apart = a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
      expect(apart, `controls overlap at ${width}px`).toBe(true);
    }));
    expect(parts[0].height, `controls wrap at ${width}px`).toBeLessThan(50);
  }
});

test("VLAN and subnet come from the group and the address when the device has none", async ({ page }) => {
  await openMap(page, [
    mockDevice({ id: 1, hostname: "a", ip_address: "10.30.20.5", topology_group: "Servers", topology_group_id: 3 }),
    mockDevice({ id: 2, hostname: "b", ip_address: "10.30.40.5", topology_group: "Things", topology_group_id: 4 }),
    mockDevice({ id: 3, hostname: "c", ip_address: "10.30.40.6", topology_group: "Things", topology_group_id: 4, vlan_id: "99", subnet: "10.30.0.0/16" }),
    mockDevice({ id: 4, hostname: "d", ip_address: "", topology_group: "Everything", topology_group_id: 5 }),
    mockDevice({ id: 5, hostname: "e", ip_address: "fd00:0:0:7::12", topology_group: "Everything", topology_group_id: 5 }),
  ], [{ id: 3, name: "Servers", vlan_id: "20" }, { id: 4, name: "Things", vlan_id: "40" }, { id: 5, name: "Everything", vlan_id: "0" }]);
  await choose(page, "vlan");
  await expect.poll(async () => (await seen(page).allInnerTexts()).sort()).toEqual(["No VLAN", "VLAN 20", "VLAN 40", "VLAN 99"]);
  await choose(page, "subnet");
  await expect.poll(async () => (await seen(page).allInnerTexts()).sort()).toEqual(["10.30.0.0/16", "10.30.20.0/24", "10.30.40.0/24", "No subnet", "fd00:0:0:7::/64"]);
});

test("Hierarchy brings back the map as it was, even after other layouts and a reload", async ({ page }) => {
  const devices = [1, 2, 3, 4, 5, 6].map(id => mockDevice({ id, hostname: `n${id}`, vlan_id: String(id % 3), topology_group: id < 4 ? "A" : "B" }));
  const mine = Object.fromEntries(devices.map((d, i) => [`device-${d.id}`, { x: 137 * i, y: i < 3 ? 40 + 11 * i : 520 - 23 * i }]));
  let autosave: Record<string, unknown> = { id: 1, name: "__autosave__", positions: mine, display_prefs: null, updated_at: "2026-12-27T00:00:00Z" };
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices);
  await page.route("**/api/v1/topology/layouts", route => {
    if (route.request().method() !== "GET") autosave = { ...autosave, ...route.request().postDataJSON(), updated_at: new Date().toISOString() };
    return route.fulfill({ json: route.request().method() === "GET" ? [autosave] : autosave });
  });
  await page.goto("/topology#full");
  await expect(seen(page)).toHaveCount(2);
  await expect.poll(async () => (await placed(page))["device-1"]).toEqual([0, 40]);
  const before = await placed(page);
  await choose(page, "vlan");
  await expect(seen(page)).toHaveCount(3);
  expect(await placed(page)).not.toEqual(before);
  await choose(page, "health");
  await expect(seen(page)).toHaveCount(1);
  await page.reload();
  await expect(seen(page)).toHaveCount(1);
  await choose(page, "hierarchy");
  await expect(seen(page)).toHaveCount(2);
  await expect.poll(() => placed(page)).toEqual(before);
});

test("Auto-arrange sorts devices into the current layout again", async ({ page }) => {
  const devices = [1, 2, 3].map(id => mockDevice({ id, hostname: `n${id}`, vlan_id: id < 3 ? "10" : "20" }));
  await openMap(page, devices);
  await choose(page, "vlan");
  await expect(seen(page)).toHaveCount(2);
  devices[1].vlan_id = "30" as never;
  await page.reload();
  await expect(seen(page)).toHaveCount(2);
  await display(page, () => page.getByRole("button", { name: "Auto-arrange" }).click());
  await expect(seen(page).filter({ hasText: "VLAN 30" })).toBeVisible();
});

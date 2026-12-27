import { expect, test, type Page } from "@playwright/test";
import { busyMap, readmeMap } from "./helpers/arrange-maps";
import { mockDevice, mockRelationship, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

type Positions = Record<string, { x: number; y: number }>;
const names = ["Core", "Servers", "Wireless", "Cameras", "Office"];
const devices = Array.from({ length: 20 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${i + 1}`, ip_address: `10.0.0.${i + 1}`, topology_group: names[i % 5], site_id: i === 19 ? 2 : 1 }));
const relationships = [2, 3, 4, 5].map((target, i) => mockRelationship({ id: i + 1, source_device_id: 1, target_device_id: target }));
const piledUp: Positions = Object.fromEntries(devices.map((d, i) => [`device-${d.id}`, { x: (i % 5) * 60 + Math.floor(i / 5) * 130, y: (i % 5) * 45 + (i % 2) * 20 }]));

const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}") as Positions);
const displayButton = (page: Page) => page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" });
async function arrange(page: Page) {
  await displayButton(page).click();
  await page.locator(".toolbar-display-panel").getByRole("button", { name: "Auto-arrange" }).click();
  await page.keyboard.press("Escape");
}

async function boot(page: Page, { prefs = {}, hidden = [] as string[], width = 1440, list = devices, links = relationships, positions = piledUp } = {}) {
  await page.addInitScript(([startAt, display, hiddenNames]) => {
    if (localStorage.getItem("netmap.topology-layout.v3.1")) return;
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(startAt));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
    localStorage.setItem("netmap.topology-display-prefs.1", JSON.stringify(display));
    localStorage.setItem("netmap.topology-hidden-groups.1", JSON.stringify(hiddenNames));
  }, [positions, { groups: {}, ...prefs }, hidden] as const);
  await page.setViewportSize({ width, height: 900 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, list, links);
  await page.goto("/topology#full");
  await expect(page.locator(".topology-overlay-node").first()).toBeVisible();
}

function overlapping(positions: Positions) {
  const boxes = names.map((name) => {
    const own = devices.filter((d) => d.topology_group === name).map((d) => positions[`device-${d.id}`]);
    return { name, x1: Math.min(...own.map((p) => p.x)) - 75, x2: Math.max(...own.map((p) => p.x)) + 75, y1: Math.min(...own.map((p) => p.y)) - 75, y2: Math.max(...own.map((p) => p.y)) + 75 };
  });
  return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2).map((b) => `${a.name}/${b.name}`));
}

function tooClose(positions: Positions) {
  return devices.flatMap((a, i) => devices.slice(i + 1).filter((b) => {
    const [p, q] = [positions[`device-${a.id}`], positions[`device-${b.id}`]];
    return Math.hypot(p.x - q.x, p.y - q.y) < 100;
  }).map((b) => `${a.id}/${b.id}`));
}

function innerShape(positions: Positions) {
  return names.map((name) => {
    const own = devices.filter((d) => d.topology_group === name).map((d) => positions[`device-${d.id}`]);
    return own.map((p) => [Math.round(p.x - own[0].x), Math.round(p.y - own[0].y)]);
  });
}

test("Auto-arrange with All groups separates every group, lines up its devices and saves", async ({ page }) => {
  await boot(page);
  expect(overlapping(piledUp).length).toBeGreaterThan(0);
  const save = page.waitForRequest((r) => r.url().includes("/topology/layouts") && r.method() !== "GET");
  await arrange(page);
  const after = await saved(page);
  expect(overlapping(after)).toEqual([]);
  expect(tooClose(after)).toEqual([]);
  expect((await save).postDataJSON().positions["device-1"]).toEqual(after["device-1"]);
  const canvas = (await page.locator(".graph-canvas").boundingBox())!;
  for (const node of await page.locator(".topology-overlay-node").all()) {
    const box = (await node.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(canvas.x);
    expect(box.x + box.width).toBeLessThanOrEqual(canvas.x + canvas.width);
  }
});

test("Undo puts the groups back where they were", async ({ page }) => {
  await boot(page);
  const node = page.locator(".topology-overlay-node[title='host-1']");
  const before = (await node.boundingBox())!;
  await arrange(page);
  await expect.poll(async () => (await saved(page))["device-1"]).not.toEqual(piledUp["device-1"]);
  await page.locator(".topo-pathbar").getByRole("button", { name: "Undo" }).click();
  const after = await saved(page);
  for (const d of devices) expect(after[`device-${d.id}`]).toEqual(piledUp[`device-${d.id}`]);
  await expect.poll(async () => Math.abs((await node.boundingBox())!.x - before.x)).toBeLessThan(2);
  await expect(page.locator(".topo-pathbar")).toHaveCount(0);
});

const lopsided = [...Array.from({ length: 48 }, () => "VLAN 20"), ...Array.from({ length: 6 }, () => "VLAN 40"), "Core", "Core", "Cloud"]
  .map((group, i) => mockDevice({ id: i + 1, hostname: `node-${i + 1}`, ip_address: `10.0.1.${i + 1}`, topology_group: group }));
const tower: Positions = Object.fromEntries(lopsided.map((d, i) => [`device-${d.id}`, i < 48 ? { x: (i % 4) * 150, y: Math.floor(i / 4) * 134 } : { x: 1000 + (i - 48) * 150, y: 500 }]));
const lopsidedLinks = [49, 55, 57].map((target, i) => mockRelationship({ id: i + 1, source_device_id: 1, target_device_id: target }));
const prefsNow = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-display-prefs.1") ?? "{}").groups ?? {});

function groupSize(positions: Positions, name: string) {
  const own = lopsided.filter((d) => d.topology_group === name).map((d) => positions[`device-${d.id}`]);
  return { width: Math.max(...own.map((p) => p.x)) - Math.min(...own.map((p) => p.x)), height: Math.max(...own.map((p) => p.y)) - Math.min(...own.map((p) => p.y)) };
}

test("a tall narrow group is reshaped to suit the map, and Undo brings it back", async ({ page }) => {
  await boot(page, { list: lopsided, links: lopsidedLinks, positions: tower });
  const icon = page.locator(".topology-overlay-node .topology-device-icon-frame").first();
  const sizeBefore = (await icon.boundingBox())!.width;
  await arrange(page);
  const after = await saved(page);
  const size = groupSize(after, "VLAN 20");
  expect(size.width).toBeGreaterThan(size.height * 0.8);
  await expect.poll(async () => (await icon.boundingBox())!.width).toBeGreaterThan(sizeBefore * 1.1);
  await expect.poll(async () => (await prefsNow(page))["VLAN 20"]?.maxDevicesPerRow).toBeGreaterThan(4);
  await page.locator(".topo-pathbar").getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await prefsNow(page))["VLAN 20"]).toBeUndefined();
  expect(groupSize(await saved(page), "VLAN 20")).toEqual(groupSize(tower, "VLAN 20"));
});

test("a radial group stays radial", async ({ page }) => {
  await boot(page, { prefs: { groups: { Core: { nodeScalePercent: 125, spacingScalePercent: 120, maxDevicesPerRow: 4, layoutShape: "radial", maxRings: 1 } } } });
  await arrange(page);
  const after = await saved(page);
  expect(overlapping(after)).toEqual([]);
  expect(innerShape(after)[0]).toEqual(innerShape(piledUp)[0]);
});

test("Undo goes away once the map is changed another way", async ({ page }) => {
  await boot(page);
  await arrange(page);
  await expect(page.locator(".topo-pathbar")).toBeVisible();
  await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
  await page.getByRole("button", { name: "Reset view" }).click();
  await expect(page.locator(".topo-pathbar")).toHaveCount(0);
});

test("Auto-arrange works with the boxes switched off", async ({ page }) => {
  await boot(page, { prefs: { showGroupZones: false } });
  await arrange(page);
  const after = await saved(page);
  expect(overlapping(after)).toEqual([]);
  expect(tooClose(after)).toEqual([]);
});

test("a hidden group is kept whole and clear of the arranged ones", async ({ page }) => {
  await boot(page, { hidden: ["Office"] });
  await arrange(page);
  const after = await saved(page);
  expect(overlapping(after)).toEqual([]);
  expect(innerShape(after).at(-1)).toEqual(innerShape(piledUp).at(-1));
});

test("the map controls have no arrange button of their own", async ({ page }) => {
  await boot(page);
  await expect(page.locator(".topology-canvas-controls").getByRole("button", { name: "Path" })).toBeVisible();
  await expect(page.getByRole("button", { name: /arrange/i })).toHaveCount(0);
});

for (const width of [1280, 390]) {
  test(`the map controls stay on one line inside the map at ${width}px`, async ({ page }) => {
    await boot(page, { width });
    await expect(page.locator(".topology-canvas-controls").getByRole("button", { name: "Path" })).toBeVisible();
    const box = (await page.locator(".topology-canvas-controls").boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.height).toBeLessThanOrEqual(50);
  });
}

for (const width of [1160, 1040, 920, 780]) {
  test(`the map controls and the counters stay apart at ${width}px`, async ({ page }) => {
    await boot(page, { width });
    const controls = (await page.locator(".topology-canvas-controls").boundingBox())!;
    const counters = (await page.locator(".topo-entity-actions").boundingBox())!;
    expect(controls.x + controls.width <= counters.x || controls.y + controls.height <= counters.y).toBe(true);
  });
}

for (const width of [1920, 1440, 1280, 1200, 1100, 1000]) {
  test(`the map controls and the Undo bar stay clear of the counters at ${width}px with details open`, async ({ page }) => {
    await boot(page, { width });
    await page.locator(".topo-stat-btn--devices").click();
    await page.locator(".topo-entity-row", { hasText: "host-1" }).first().click();
    await expect(page.locator(".details-panel")).toBeVisible();
    await arrange(page);
    await expect(page.locator(".topo-pathbar")).toBeVisible();
    const at = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const parts = [await at(".topology-canvas-controls"), await at(".topo-entity-actions"), await at(".topo-pathbar")];
    const clash = parts.some((a, i) => parts.slice(i + 1).some((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height));
    expect(clash).toBe(false);
  });
}

for (const width of [1280, 1000, 390]) {
  test(`arranged groups are not hidden behind the map controls at ${width}px`, async ({ page }) => {
    await boot(page, { width });
    await arrange(page);
    const controls = (await page.locator(".topology-canvas-controls").boundingBox())!;
    const headers = page.locator(".topology-group-header");
    await expect(headers).toHaveCount(5);
    await expect.poll(async () => {
      const tops = await headers.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
      return Math.min(...tops) >= controls.y + controls.height;
    }).toBe(true);
  });
}

test("the menu closes after arranging on a phone, so the Undo bar can be reached", async ({ page }) => {
  await boot(page, { width: 390 });
  await displayButton(page).click();
  await page.locator(".toolbar-display-panel").getByRole("button", { name: "Auto-arrange" }).click();
  await expect(page.locator(".toolbar-display-panel")).toHaveCount(0);
  const undo = page.locator(".topo-pathbar").getByRole("button", { name: "Undo" });
  await undo.click({ timeout: 3000 });
  await expect(page.locator(".topo-pathbar")).toHaveCount(0);
});

for (const [name, map] of [["README", readmeMap], ["busy", busyMap]] as const) {
  test(`the mini-map does not cover a device after arranging the ${name} map`, async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await setupCoreMocks(page);
    await setupTopologyMocks(page, map.devices, map.relationships);
    await page.goto("/topology#full");
    await expect(page.locator(".topo-minimap")).toBeVisible();
    await arrange(page);
    await expect(page.locator(".topo-pathbar")).toBeVisible();
    const mini = (await page.locator(".topo-minimap").boundingBox())!;
    await expect.poll(async () => page.locator(".topology-overlay-node").evaluateAll((nodes, box) => nodes.filter((node) => {
      const own = node.getBoundingClientRect();
      return own.right > box.x && own.bottom > box.y;
    }).length, mini)).toBe(0);
  });
}

test("Auto-arrange, Spacing and Per row keep the group's lead device on top", async ({ page }) => {
  const list = readmeMap.devices.filter((d) => d.topology_group === "Wireless");
  const ids = new Set(list.map((d) => d.id));
  const links = readmeMap.relationships.filter((l) => ids.has(l.source_device_id) && ids.has(l.target_device_id));
  const scattered: Positions = Object.fromEntries(list.map((d, i) => [`device-${d.id}`, { x: i * 130, y: d.display_name === "WLAN Controller" ? 300 : 0 }]));
  await boot(page, { list, links, positions: scattered });
  await page.getByRole("button", { name: "Display" }).click();
  const panel = page.locator(".toolbar-display-panel");
  const lead = `device-${readmeMap.id("WLAN Controller")}`;
  const alone = async () => {
    const now = await saved(page);
    return list.every((d) => `device-${d.id}` === lead || now[`device-${d.id}`].y > now[lead].y + 80);
  };
  await panel.getByRole("button", { name: "Auto-arrange" }).click();
  await expect.poll(alone).toBe(true);
  await panel.locator("label", { hasText: "Per row" }).locator("input").fill("6");
  await expect.poll(alone).toBe(true);
  const narrow = await saved(page);
  await panel.locator("label", { hasText: "Spacing" }).locator("input").fill("200");
  await expect.poll(async () => JSON.stringify(await saved(page)) !== JSON.stringify(narrow)).toBe(true);
  expect(await alone()).toBe(true);
});

test("the bar offering Undo does not cover a device", async ({ page }) => {
  await boot(page, { list: readmeMap.devices, links: readmeMap.relationships, positions: {} });
  await arrange(page);
  const bar = page.locator(".topo-pathbar");
  await expect(bar).toBeVisible();
  const box = (await bar.boundingBox())!;
  await expect.poll(async () => page.locator(".topology-overlay-node").evaluateAll((nodes, b) => nodes.filter((node) => {
    const own = node.getBoundingClientRect();
    return own.left < b.x + b.width && own.right > b.x && own.top < b.y + b.height && own.bottom > b.y;
  }).length, box)).toBe(0);
});

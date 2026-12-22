import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockRelationship, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

type Positions = Record<string, { x: number; y: number }>;
const names = ["Core", "Servers", "Wireless", "Cameras", "Office"];
const devices = Array.from({ length: 20 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${i + 1}`, ip_address: `10.0.0.${i + 1}`, topology_group: names[i % 5], site_id: i === 19 ? 2 : 1 }));
const relationships = [2, 3, 4, 5].map((target, i) => mockRelationship({ id: i + 1, source_device_id: 1, target_device_id: target }));
const piledUp: Positions = Object.fromEntries(devices.map((d, i) => [`device-${d.id}`, { x: (i % 5) * 60 + Math.floor(i / 5) * 130, y: (i % 5) * 45 + (i % 2) * 20 }]));

const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}") as Positions);
const arrange = (page: Page) => page.locator(".topology-canvas-controls").getByRole("button", { name: "Arrange groups" });

async function boot(page: Page, { prefs = {}, hidden = [] as string[], width = 1440, list = devices, links = relationships } = {}) {
  await page.addInitScript(([positions, display, hiddenNames]) => {
    if (localStorage.getItem("netmap.topology-layout.v3.1")) return;
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(positions));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
    localStorage.setItem("netmap.topology-display-prefs.1", JSON.stringify(display));
    localStorage.setItem("netmap.topology-hidden-groups.1", JSON.stringify(hiddenNames));
  }, [piledUp, { groups: {}, ...prefs }, hidden] as const);
  await page.setViewportSize({ width, height: 900 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, list, links);
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node").first()).toBeVisible();
}

function overlapping(positions: Positions) {
  const boxes = names.map((name) => {
    const own = devices.filter((d) => d.topology_group === name).map((d) => positions[`device-${d.id}`]);
    return { name, x1: Math.min(...own.map((p) => p.x)) - 75, x2: Math.max(...own.map((p) => p.x)) + 75, y1: Math.min(...own.map((p) => p.y)) - 75, y2: Math.max(...own.map((p) => p.y)) + 75 };
  });
  return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2).map((b) => `${a.name}/${b.name}`));
}

function innerShape(positions: Positions) {
  return names.map((name) => {
    const own = devices.filter((d) => d.topology_group === name).map((d) => positions[`device-${d.id}`]);
    return own.map((p) => [Math.round(p.x - own[0].x), Math.round(p.y - own[0].y)]);
  });
}

test("Arrange groups separates every group, keeps each one's own layout and saves", async ({ page }) => {
  await boot(page);
  expect(overlapping(piledUp).length).toBeGreaterThan(0);
  const save = page.waitForRequest((r) => r.url().includes("/topology/layouts") && r.method() !== "GET");
  await arrange(page).click();
  const after = await saved(page);
  expect(overlapping(after)).toEqual([]);
  expect(innerShape(after)).toEqual(innerShape(piledUp));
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
  await arrange(page).click();
  await expect.poll(async () => (await saved(page))["device-1"]).not.toEqual(piledUp["device-1"]);
  await page.locator(".topo-pathbar").getByRole("button", { name: "Undo" }).click();
  const after = await saved(page);
  for (const d of devices) expect(after[`device-${d.id}`]).toEqual(piledUp[`device-${d.id}`]);
  await expect.poll(async () => Math.abs((await node.boundingBox())!.x - before.x)).toBeLessThan(2);
  await expect(page.locator(".topo-pathbar")).toHaveCount(0);
});

test("Undo goes away once the map is changed another way", async ({ page }) => {
  await boot(page);
  await arrange(page).click();
  await expect(page.locator(".topo-pathbar")).toBeVisible();
  await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
  await page.getByRole("button", { name: "Reset view" }).click();
  await expect(page.locator(".topo-pathbar")).toHaveCount(0);
});

test("Arrange groups works with the boxes switched off", async ({ page }) => {
  await boot(page, { prefs: { showGroupZones: false } });
  await arrange(page).click();
  const after = await saved(page);
  expect(overlapping(after)).toEqual([]);
  expect(innerShape(after)).toEqual(innerShape(piledUp));
});

test("a hidden group is kept whole and clear of the arranged ones", async ({ page }) => {
  await boot(page, { hidden: ["Office"] });
  await arrange(page).click();
  const after = await saved(page);
  expect(overlapping(after)).toEqual([]);
  expect(innerShape(after)).toEqual(innerShape(piledUp));
});

test("Arrange groups needs at least two groups", async ({ page }) => {
  await boot(page, { list: devices.filter((d) => d.topology_group === "Core"), links: [] });
  await expect(arrange(page)).toBeDisabled();
});

for (const width of [1280, 390]) {
  test(`the map controls stay on one line inside the map at ${width}px`, async ({ page }) => {
    await boot(page, { width });
    await expect(arrange(page)).toBeVisible();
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
    await arrange(page).click();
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
    await arrange(page).click();
    const controls = (await page.locator(".topology-canvas-controls").boundingBox())!;
    const headers = page.locator(".topology-group-header");
    await expect(headers).toHaveCount(5);
    await expect.poll(async () => {
      const tops = await headers.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
      return Math.min(...tops) >= controls.y + controls.height;
    }).toBe(true);
  });
}

test("the Undo bar is readable on a phone", async ({ page }) => {
  await boot(page, { width: 390 });
  await arrange(page).click();
  const undo = page.locator(".topo-pathbar").getByRole("button", { name: "Undo" });
  await undo.click({ timeout: 3000 });
  await expect(page.locator(".topo-pathbar")).toHaveCount(0);
});

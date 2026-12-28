import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockRelationship, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";
import type { Device, Relationship } from "../../src/api/client";
import { arrangeTopologyGroups } from "../../src/utils/groupArrange";
import { wrapRows } from "../../src/utils/groupRows";
import { CELL_X, layoutGroupDevices } from "../../src/utils/groupTree";

type Point = { x: number; y: number };
type Positions = Record<string, Point>;

const legacy = [
  mockDevice({ id: 1, hostname: "router", ip_address: "10.0.0.1", device_type: "router", topology_group: "Legacy" }),
  mockDevice({ id: 2, hostname: "firewall", ip_address: "10.0.0.2", device_type: "firewall", topology_group: "Legacy" }),
  mockDevice({ id: 3, hostname: "switch", ip_address: "10.0.0.3", device_type: "switch", topology_group: "Legacy" }),
  mockDevice({ id: 4, hostname: "wifi", ip_address: "10.0.0.4", device_type: "access_point", topology_group: "Legacy" }),
  mockDevice({ id: 5, hostname: "controller", ip_address: "10.0.0.5", device_type: "server", topology_group: "Legacy" }),
];
const cloud = ["mail", "healthchecks", "lab", "vpn", "oracle"].map((hostname, index) =>
  mockDevice({ id: 11 + index, hostname, ip_address: `203.0.113.${20 + index}`, device_type: "cloud", topology_group: "Cloud" }));
const devices = [...legacy, ...cloud] as Device[];
const links = [
  ...[[1, 2], [2, 3], [3, 4], [3, 5]].map(([from, to], index) => mockRelationship({ id: index + 1, source_device_id: from, target_device_id: to })),
  ...cloud.map((device, index) => mockRelationship({ id: 20 + index, source_device_id: 1, target_device_id: device.id, relationship_type: "link" })),
] as Relationship[];
const cloudIds = cloud.map((device) => `device-${device.id}`);

/** How many devices stand on each line, from the top. */
function rowSizes(places: Point[]) {
  const rows = new Map<number, number>();
  for (const { y } of places) rows.set(Math.round(y), (rows.get(Math.round(y)) ?? 0) + 1);
  return [...rows].sort(([a], [b]) => a - b).map(([, size]) => size);
}
const expected: Record<number, number[]> = { 1: [1, 1, 1, 1, 1], 2: [2, 2, 1], 3: [3, 2], 4: [4, 1], 5: [5], 8: [5] };

for (const [perRow, rows] of Object.entries(expected)) {
  test(`Per row ${perRow} puts devices linked to another group on rows of ${rows}`, () => {
    const places = layoutGroupDevices({ devices: cloud as Device[], relationships: links, perRow: Number(perRow), spacingScale: 1.2, gateway: null, exact: true });
    expect(rowSizes([...places.values()])).toEqual(rows);
  });

  test(`Per row ${perRow} puts hand-placed devices on rows of ${rows}`, () => {
    const places = wrapRows(Object.fromEntries(cloudIds.map((id, index) => [id, { x: 0, y: index * 200 }])), { cellX: 150, cellY: 134, readY: 134, perRow: Number(perRow) });
    expect(rowSizes(Object.values(places))).toEqual(rows);
  });

  test(`Per row ${perRow} puts the devices under a switch on rows of ${rows}`, () => {
    const hub = mockDevice({ id: 30, hostname: "hub", device_type: "switch", topology_group: "Cloud", ip_address: "10.9.0.1" });
    const inside = cloud.map((device, index) => mockRelationship({ id: 40 + index, source_device_id: 30, target_device_id: device.id }));
    const places = layoutGroupDevices({ devices: [hub, ...cloud] as Device[], relationships: inside as Relationship[], perRow: Number(perRow), spacingScale: 1.2, gateway: null, exact: true });
    expect(rowSizes([...places.values()])).toEqual([1, ...rows]);
  });
}

const vlan = ["Devices Gateway", "Phone", "10.30.30.105", "TV", "RHYS-PC", "Laptop", "10.30.30.194"].map((hostname, index) =>
  mockDevice({ id: 51 + index, hostname, ip_address: `10.30.30.${index === 0 ? 1 : 100 + index}`, device_type: index === 0 ? "router" : "workstation", topology_group: "Cloud" })) as Device[];
const joined = (pairs: number[][]) => pairs.map(([from, to], index) => mockRelationship({ id: 60 + index, source_device_id: from, target_device_id: to, relationship_type: "link" })) as Relationship[];
const chain = joined([[51, 52], [52, 53], [53, 54]]);
const rowsOf = (list: Device[], relationships: Relationship[], perRow: number, exact = true) =>
  rowSizes([...layoutGroupDevices({ devices: list, relationships, perRow, spacingScale: 1.2, gateway: null, exact }).values()]);

for (const [perRow, rows] of Object.entries({ 1: [1, 1, 1, 1, 1, 1, 1], 2: [2, 2, 2, 1], 3: [3, 3, 1], 5: [5, 2], 9: [7] })) {
  test(`Per row ${perRow} puts a chain of linked devices on rows of ${rows}`, () => {
    expect(rowsOf(vlan, chain, Number(perRow))).toEqual(rows);
  });
}

test("linked devices in a chain stay next to each other, also where a row ends", () => {
  for (const perRow of [2, 3, 9]) {
    const places = layoutGroupDevices({ devices: vlan, relationships: chain, perRow, spacingScale: 1.2, gateway: null, exact: true });
    const at = (id: number) => places.get(`device-${id}`)!;
    for (const [from, to] of [[51, 52], [52, 53], [53, 54]]) {
      const between = vlan.filter(({ id }) => id !== from && id !== to && at(id).y === at(from).y && at(from).y === at(to).y && (at(id).x - at(from).x) * (at(id).x - at(to).x) < 0);
      expect(between).toEqual([]);
      if (at(from).y !== at(to).y) expect(Math.abs(at(from).x - at(to).x)).toBeLessThanOrEqual(CELL_X * 1.2);
    }
  }
});

test("a chain in the middle of a lead's two links stays on one row", () => {
  expect(rowsOf(vlan.slice(0, 5), joined([[51, 52], [51, 53], [53, 54]]), 9)).toEqual([5]);
});

test("a branch starts a new row, so no link runs behind another device", () => {
  expect(rowsOf(vlan, joined([[51, 52], [52, 53], [53, 54], [53, 55]]), 9)).toEqual([3, 4]);
});

test("Auto-arrange does not stand a chain of links in a column", () => {
  const { positions } = arrangeTopologyGroups({
    devices: vlan, visibleDeviceIds: new Set(vlan.map((device) => device.id)), relationships: chain, positions: {}, hitSize: () => undefined, aspect: 1.6,
    groupStyle: () => ({ spacingScale: 1.2, radial: false, gateway: null }),
  });
  const rows = rowSizes(vlan.map((device) => positions[`device-${device.id}`]));
  expect(rows.length).toBeLessThanOrEqual(3);
});

function arrange(perRow?: number, aspect = 1.6) {
  return arrangeTopologyGroups({
    devices, visibleDeviceIds: new Set(devices.map((device) => device.id)), relationships: links, positions: {}, hitSize: () => undefined, aspect,
    groupStyle: (name) => ({ spacingScale: 1.2, radial: false, gateway: null, perRow: name === "Cloud" ? perRow : undefined }),
  });
}

for (const aspect of [0.5, 1, 1.6, 2.4]) {
  test(`Auto-arrange never stacks unlinked neighbours in one column (map shape ${aspect})`, () => {
    const { positions } = arrange(undefined, aspect);
    expect(Math.max(...rowSizes(cloudIds.map((id) => positions[id])))).toBeGreaterThan(1);
  });

  test(`Auto-arrange keeps a chosen Per row (map shape ${aspect})`, () => {
    const { positions, devicesPerRow } = arrange(5, aspect);
    expect(rowSizes(cloudIds.map((id) => positions[id]))).toEqual([5]);
    expect(devicesPerRow.Cloud).toBe(5);
  });
}

const start: Positions = {
  "device-1": { x: 500, y: 0 }, "device-2": { x: 500, y: 180 }, "device-3": { x: 500, y: 360 }, "device-4": { x: 330, y: 560 }, "device-5": { x: 670, y: 560 },
  ...Object.fromEntries(cloudIds.map((id, index) => [id, { x: 0, y: index * 150 }])),
};
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}") as Positions);
const cloudRows = async (page: Page) => { const now = await saved(page); return rowSizes(cloudIds.map((id) => now[id])); };
const menu = (page: Page) => page.locator(".toolbar-display-panel");
const perRow = (page: Page) => menu(page).locator("label", { hasText: "Per row" }).locator("input");
const choose = (page: Page, label: string) => menu(page).locator("select[aria-label=Group]").selectOption({ label });

async function openDisplay(page: Page) {
  if (!(await menu(page).isVisible())) await page.getByRole("button", { name: "Display" }).click();
}

function apart(positions: Positions) {
  const box = (ids: string[]) => {
    const own = ids.map((id) => positions[id]);
    return { x1: Math.min(...own.map((p) => p.x)) - 55, x2: Math.max(...own.map((p) => p.x)) + 55, y1: Math.min(...own.map((p) => p.y)) - 55, y2: Math.max(...own.map((p) => p.y)) + 55 };
  };
  const [a, b] = [box(cloudIds), box(legacy.map((device) => `device-${device.id}`))];
  return a.x2 <= b.x1 || b.x2 <= a.x1 || a.y2 <= b.y1 || b.y2 <= a.y1;
}

async function boot(page: Page) {
  await page.addInitScript((positions) => {
    if (localStorage.getItem("netmap.topology-layout.v3.1")) return;
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(positions));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
  }, start);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, links);
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node")).toHaveCount(devices.length);
  await openDisplay(page);
}

test("a group set to one row stays on one row through Auto-arrange and a reload", async ({ page }) => {
  await boot(page);
  await menu(page).getByRole("button", { name: "Auto-arrange" }).click();
  await expect(page.getByText("Groups arranged")).toBeVisible();
  await openDisplay(page);
  await choose(page, "Cloud");
  await expect(perRow(page)).toHaveValue(String(Math.max(...(await cloudRows(page)))));
  for (const count of ["3", "4", "5"]) {
    await perRow(page).fill(count);
    await expect.poll(() => cloudRows(page)).toEqual(expected[Number(count)]);
    expect(apart(await saved(page))).toBe(true);
  }
  const now = await saved(page);
  const xs = cloudIds.map((id) => now[id].x).sort((a, b) => a - b);
  const gaps = xs.slice(1).map((x, index) => x - xs[index]);
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(2);

  await choose(page, "All groups");
  await menu(page).getByRole("button", { name: "Auto-arrange" }).click();
  await expect(page.getByText("Groups arranged")).toBeVisible();
  expect(await cloudRows(page)).toEqual([5]);
  await page.reload();
  await expect(page.locator(".topology-overlay-node")).toHaveCount(devices.length);
  await openDisplay(page);
  await menu(page).getByRole("button", { name: "Auto-arrange" }).click();
  await expect(page.getByText("Groups arranged")).toBeVisible();
  expect(await cloudRows(page)).toEqual([5]);
});

test("widening one hand-placed group moves its neighbour out of the way, and Undo puts both back", async ({ page }) => {
  await boot(page);
  await choose(page, "Cloud");
  await perRow(page).fill("5");
  await expect.poll(() => cloudRows(page)).toEqual([5]);
  expect(apart(await saved(page))).toBe(true);
  await page.locator(".graph-surface").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => saved(page).then((now) => [now["device-1"], now["device-11"]])).toEqual([start["device-1"], start["device-11"]]);
});

test("Reset to defaults lets Auto-arrange choose again", async ({ page }) => {
  await boot(page);
  const chosen = () => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-display-prefs.1") ?? "{}").groups?.Cloud?.perRowChosen);
  await choose(page, "Cloud");
  await perRow(page).fill("3");
  await expect.poll(chosen).toBe(true);
  await menu(page).getByRole("button", { name: "Reset to defaults" }).click();
  await expect.poll(chosen).toBeFalsy();
});

/** Links to the Cloud group that run across another of its devices. */
function linksOverDevices(positions: Positions) {
  return cloudIds.flatMap((end) => {
    const [from, to] = [positions["device-1"], positions[end]];
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    return cloudIds.filter((id) => {
      const p = positions[id];
      const along = ((p.x - from.x) * dx + (p.y - from.y) * dy) / (dx * dx + dy * dy);
      return id !== end && along > 0 && along < 1 && Math.abs((p.x - from.x) * dy - (p.y - from.y) * dx) / Math.hypot(dx, dy) < 27;
    }).map((id) => `${end} over ${id}`);
  });
}

test("one long row is kept clear of its own links and stays on screen", async ({ page }) => {
  await boot(page);
  await menu(page).getByRole("button", { name: "Auto-arrange" }).click();
  await expect(page.getByText("Groups arranged")).toBeVisible();
  await openDisplay(page);
  await choose(page, "Cloud");
  await perRow(page).fill("5");
  await expect.poll(() => cloudRows(page)).toEqual([5]);
  const now = await saved(page);
  expect(linksOverDevices(now)).toEqual([]);
  expect(apart(now)).toBe(true);
  const map = (await page.locator(".graph-surface").boundingBox())!;
  await expect.poll(async () => {
    const boxes = await page.locator(".topology-overlay-node").evaluateAll((nodes) => nodes.map((node) => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom }; }));
    return boxes.length === devices.length && boxes.every((box) => box.left >= map.x && box.right <= map.x + map.width && box.top >= map.y && box.bottom <= map.y + map.height);
  }).toBe(true);
});

test("Per row turns a column of linked devices into rows on the map, and Auto-arrange keeps them", async ({ page }) => {
  const ids = vlan.map((device) => `device-${device.id}`);
  const column = Object.fromEntries(ids.map((id, index) => [id, index < 4 ? { x: 0, y: index * 277 } : { x: (index - 5) * 246, y: 1050 }]));
  await page.addInitScript((positions) => {
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(positions));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
  }, column);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, vlan, chain);
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node")).toHaveCount(vlan.length);
  await openDisplay(page);
  const rows = async () => { const now = await saved(page); return rowSizes(ids.map((id) => now[id])); };
  await perRow(page).fill("5");
  await expect.poll(rows).toEqual([5, 2]);
  await perRow(page).fill("9");
  await expect.poll(rows).toEqual([7]);
  await menu(page).getByRole("button", { name: "Auto-arrange" }).click();
  await expect.poll(rows).toEqual([7]);
});

import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockRelationship, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";
import { scaleGroup, wrapRows } from "../../src/utils/groupRows";

type Point = { x: number; y: number };
type Positions = Record<string, Point>;

const pitch = { cellX: 151, cellY: 134 };
const reading = (places: Positions) => Object.keys(places).sort((a, b) => places[a].y - places[b].y || places[a].x - places[b].x);

test("wrapping to fewer per row keeps the reading order", () => {
  const row: Positions = { d: { x: 0, y: 4 }, a: { x: 200, y: 0 }, c: { x: 400, y: 9 }, b: { x: 600, y: 2 } };
  const places = wrapRows(row, { ...pitch, readY: 134, perRow: 2 });
  expect(reading(places)).toEqual(["d", "a", "c", "b"]);
  expect(new Set(Object.values(places).map((p) => p.y)).size).toBe(2);
  expect(reading(wrapRows(places, { ...pitch, readY: 134, perRow: 4 }))).toEqual(["d", "a", "c", "b"]);
});

test("scaling keeps the shape, the top and the middle", () => {
  const places = scaleGroup({ a: { x: 0, y: 10 }, b: { x: 200, y: 10 }, c: { x: 50, y: 110 } }, 1.5, "top");
  expect(places).toEqual({ a: { x: -50, y: 10 }, b: { x: 250, y: 10 }, c: { x: 25, y: 160 } });
});

const devices = [
  mockDevice({ id: 1, hostname: "cambridge", ip_address: "10.0.0.40", topology_group: "ISPs" }),
  mockDevice({ id: 2, hostname: "zen", ip_address: "10.0.0.30", topology_group: "ISPs" }),
  mockDevice({ id: 3, hostname: "giffgaff", ip_address: "10.0.0.20", topology_group: "ISPs" }),
  mockDevice({ id: 4, hostname: "backup", ip_address: "10.0.0.10", topology_group: "ISPs" }),
  ...[5, 6].map((id) => mockDevice({ id, hostname: `isp-router-${id}`, ip_address: `10.0.1.${id}`, topology_group: "Routers" })),
];
const start: Positions = {
  "device-1": { x: 0, y: 0 }, "device-2": { x: 200, y: 0 }, "device-3": { x: 400, y: 0 }, "device-4": { x: 600, y: 0 },
  "device-5": { x: 0, y: 900 }, "device-6": { x: 300, y: 900 },
};
const placed = ["device-1", "device-2", "device-3", "device-4"];
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}") as Positions);
const isps = async (page: Page) => { const now = await saved(page); return Object.fromEntries(placed.map((id) => [id, now[id]])); };
const slider = (page: Page, name: string) => page.locator(".toolbar-display-panel label", { hasText: name }).locator("input");

async function boot(page: Page, group: string) {
  await page.addInitScript((positions) => {
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(positions));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
  }, start);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, [mockRelationship({ id: 1, source_device_id: 1, target_device_id: 5 })]);
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node")).toHaveCount(6);
  await page.getByRole("button", { name: "Display" }).click();
  await page.locator(".toolbar-display-panel select[aria-label=Group]").selectOption({ label: group });
}

for (const group of ["ISPs", "All groups"]) {
  test(`Spacing, Per row and Reset to defaults keep hand-placed order with ${group}`, async ({ page }) => {
    await boot(page, group);
    await slider(page, "Spacing").fill("200");
    await expect.poll(async () => { const p = await isps(page); return p["device-2"].x - p["device-1"].x; }).toBeGreaterThan(300);
    expect(reading(await isps(page))).toEqual(placed);
    await slider(page, "Per row").fill("2");
    await expect.poll(async () => new Set(Object.values(await isps(page)).map((p) => p.y)).size).toBe(2);
    expect(reading(await isps(page))).toEqual(placed);
    await page.getByRole("button", { name: "Reset to defaults" }).click();
    await expect.poll(async () => new Set(Object.values(await isps(page)).map((p) => p.y)).size).toBe(1);
    expect(reading(await isps(page))).toEqual(placed);
  });
}

test("moving Spacing away and back leaves devices where they were", async ({ page }) => {
  await boot(page, "ISPs");
  for (const value of ["180", "80", "120"]) await slider(page, "Spacing").fill(value);
  await expect.poll(async () => {
    const now = await isps(page);
    return Math.max(...placed.map((id) => Math.hypot(now[id].x - start[id].x, now[id].y - start[id].y)));
  }).toBeLessThanOrEqual(1);
});

for (const width of [1000, 1100, 1180]) {
  test(`the Display menu stays on screen at ${width}px`, async ({ page }) => {
    await boot(page, "ISPs");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole("button", { name: "Display" }).click();
    const box = (await page.locator(".toolbar-display-panel").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 4);
  });
}

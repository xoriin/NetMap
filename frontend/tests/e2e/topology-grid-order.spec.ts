import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockRelationship, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";
import { straightenRows } from "../../src/utils/groupRows";

type Point = { x: number; y: number };
type Positions = Record<string, Point>;

const pitch = { cellX: 151, cellY: 134 };
const order = (places: Positions, ids: string[]) => [...ids].sort((a, b) => places[a].y - places[b].y || places[a].x - places[b].x);

test("uneven devices line up in the order they already have", () => {
  const places = straightenRows({ fibre: { x: 0, y: 0 }, zen: { x: 300, y: 8 }, giffgaff: { x: 568, y: 19 } }, pitch);
  expect(order(places, ["giffgaff", "zen", "fibre"])).toEqual(["fibre", "zen", "giffgaff"]);
  expect(new Set(Object.values(places).map((p) => p.y)).size).toBe(1);
  expect(places.zen.x - places.fibre.x).toBe(places.giffgaff.x - places.zen.x);
});

test("a device placed between two others stays between them", () => {
  const places = straightenRows({ core1: { x: 0, y: 12 }, vrrp: { x: 226, y: 0 }, core2: { x: 515, y: -20 } }, pitch);
  expect(order(places, ["core1", "core2", "vrrp"])).toEqual(["core1", "vrrp", "core2"]);
  expect(new Set(Object.values(places).map((p) => p.y)).size).toBe(1);
});

test("separate rows stay separate and a lone device keeps its side", () => {
  const places = straightenRows({ a: { x: 0, y: 0 }, b: { x: 160, y: 10 }, c: { x: 310, y: -8 }, d: { x: 305, y: 140 } }, pitch);
  expect(places.d.y).toBeGreaterThan(places.c.y);
  expect(places.d.x).toBe(places.c.x);
});

test("devices too close together are moved apart", () => {
  const places = straightenRows({ a: { x: 0, y: 0 }, b: { x: 40, y: 0 }, c: { x: 20, y: 90 } }, pitch);
  expect(places.b.x - places.a.x).toBeGreaterThanOrEqual(151);
  expect(places.c.y - places.a.y).toBeGreaterThanOrEqual(134);
});

test("straightening twice changes nothing", () => {
  const once = straightenRows({ a: { x: 0, y: 0 }, b: { x: 190, y: 15 }, c: { x: 410, y: -10 }, d: { x: 90, y: 170 }, e: { x: 300, y: 160 } }, pitch);
  expect(straightenRows(once, pitch)).toEqual(once);
});

const devices = [
  mockDevice({ id: 1, hostname: "cambridge", ip_address: "10.0.0.10", topology_group: "ISPs" }),
  mockDevice({ id: 2, hostname: "zen", ip_address: "10.0.0.30", topology_group: "ISPs" }),
  mockDevice({ id: 3, hostname: "giffgaff", ip_address: "10.0.0.20", topology_group: "ISPs" }),
  ...[4, 5, 6].map((id) => mockDevice({ id, hostname: `isp-router-${id}`, ip_address: `10.0.1.${id}`, topology_group: "Routers" })),
];
const start: Positions = {
  "device-1": { x: 0, y: 0 }, "device-2": { x: 300, y: 8 }, "device-3": { x: 568, y: 19 },
  "device-4": { x: 0, y: 500 }, "device-5": { x: 300, y: 500 }, "device-6": { x: 600, y: 500 },
};
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}") as Positions);
const panel = (page: Page) => page.locator(".toolbar-display-panel");
const undo = (page: Page) => page.locator(".graph-surface").getByRole("button", { name: "Undo" });

async function boot(page: Page, group: string) {
  await page.addInitScript((positions) => {
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(positions));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
  }, start);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, [1, 2, 3].map((id) => mockRelationship({ id, source_device_id: id, target_device_id: id + 3 })));
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node")).toHaveCount(6);
  await page.getByRole("button", { name: "Display" }).click();
  await panel(page).locator("select[aria-label=Group]").selectOption({ label: group });
}

for (const group of ["ISPs", "All groups"]) {
  test(`Grid keeps the order of devices with ${group} selected`, async ({ page }) => {
    await boot(page, group);
    await panel(page).getByRole("button", { name: "Grid", exact: true }).click();
    await expect.poll(async () => { const p = await saved(page); return new Set([1, 2, 3].map((id) => p[`device-${id}`].y)).size; }).toBe(1);
    expect(order(await saved(page), ["device-1", "device-2", "device-3"])).toEqual(["device-1", "device-2", "device-3"]);
  });
}

for (const action of ["Grid", "Radial", "Auto-arrange", "Reset group"]) {
  test(`${action} on one group can be undone`, async ({ page }) => {
    await boot(page, "ISPs");
    await panel(page).getByRole("button", { name: action, exact: true }).click();
    await expect.poll(async () => (await saved(page))["device-3"]).not.toEqual(start["device-3"]);
    await expect(page.locator(".graph-surface").getByRole("status").filter({ hasText: "ISPs changed" })).toBeVisible();
    await undo(page).click();
    await expect.poll(() => saved(page).then((p) => [1, 2, 3].map((id) => p[`device-${id}`]))).toEqual([1, 2, 3].map((id) => start[`device-${id}`]));
    await expect(undo(page)).toHaveCount(0);
  });
}

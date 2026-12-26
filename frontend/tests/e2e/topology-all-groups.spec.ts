import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockRelationship, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

type Positions = Record<string, { x: number; y: number }>;
type Prefs = Record<string, { nodeScalePercent: number; spacingScalePercent: number; maxDevicesPerRow: number; labelFontSize?: number; layoutShape?: string }>;

const names = ["Core", "Servers", "Wireless", "Cameras"];
const devices = Array.from({ length: 24 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${i + 1}`, ip_address: `10.0.0.${i + 1}`, topology_group: names[i % 4] }));
const corner = [{ x: 0, y: 0 }, { x: 800, y: 0 }, { x: 0, y: 600 }, { x: 800, y: 600 }];
const start: Positions = Object.fromEntries(devices.map((d, i) => {
  const n = Math.floor(i / 4);
  return [`device-${d.id}`, { x: corner[i % 4].x + (n % 3) * 150, y: corner[i % 4].y + Math.floor(n / 3) * 134 }];
}));

const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}") as Positions);
const prefs = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-display-prefs.1") ?? "{}").groups as Prefs);
const panel = (page: Page) => page.locator(".toolbar-display-panel");
const slider = (page: Page, label: string) => panel(page).locator("label", { hasText: label }).locator('input[type="range"]');
const shown = (page: Page, label: string) => panel(page).locator("label", { hasText: label }).locator("span");

async function boot(page: Page, { groups = {} as Partial<Prefs>, list = devices, hidden = [] as string[] } = {}) {
  await page.addInitScript(([positions, display, hiddenNames]) => {
    if (localStorage.getItem("netmap.topology-layout.v3.1")) return;
    localStorage.setItem("netmap.topology-layout.v3.1", JSON.stringify(positions));
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
    localStorage.setItem("netmap.topology-display-prefs.1", JSON.stringify({ groups: display }));
    localStorage.setItem("netmap.topology-hidden-groups.1", JSON.stringify(hiddenNames));
  }, [start, groups, hidden] as const);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, list, list === devices ? [mockRelationship({ id: 1, source_device_id: 1, target_device_id: 2 })] : []);
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node").first()).toBeVisible();
  await page.getByRole("button", { name: "Display" }).click();
}
const chooseAll = (page: Page) => panel(page).locator("select[aria-label=Group]").selectOption({ label: "All groups" });

const boxOf = (positions: Positions, name: string) => {
  const own = devices.filter((d) => d.topology_group === name).map((d) => positions[`device-${d.id}`]);
  return { x1: Math.min(...own.map((p) => p.x)), x2: Math.max(...own.map((p) => p.x)), y1: Math.min(...own.map((p) => p.y)), y2: Math.max(...own.map((p) => p.y)) };
};
const overlaps = (positions: Positions) => names.flatMap((a, i) => names.slice(i + 1).filter((b) => {
  const [p, q] = [boxOf(positions, a), boxOf(positions, b)];
  return p.x1 - 60 < q.x2 + 60 && q.x1 - 60 < p.x2 + 60 && p.y1 - 60 < q.y2 + 60 && q.y1 - 60 < p.y2 + 60;
}).map((b) => `${a}/${b}`));

test("one slider sets every group and leaves their other settings alone", async ({ page }) => {
  await boot(page, { groups: { Core: { nodeScalePercent: 100, spacingScalePercent: 120, maxDevicesPerRow: 6 } } });
  await chooseAll(page);
  await slider(page, "Node size").fill("150");
  await expect.poll(async () => Object.fromEntries(Object.entries(await prefs(page)).map(([name, p]) => [name, [p.nodeScalePercent, p.maxDevicesPerRow]])))
    .toEqual({ Core: [150, 6], Servers: [150, 4], Wireless: [150, 4], Cameras: [150, 4] });
  await expect(shown(page, "Node size")).toHaveText("150%");
});

test("settings that differ between groups read Mixed", async ({ page }) => {
  await boot(page, { groups: { Core: { nodeScalePercent: 100, spacingScalePercent: 120, maxDevicesPerRow: 4 }, Servers: { nodeScalePercent: 125, spacingScalePercent: 120, maxDevicesPerRow: 4, layoutShape: "radial" } } });
  await chooseAll(page);
  await expect(shown(page, "Node size")).toHaveText("Mixed");
  await expect(shown(page, "Spacing")).toHaveText("120%");
  await expect(panel(page).locator(".toolbar-display-shape .nm-btn--active")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Reset to defaults" }).click();
  await expect(shown(page, "Node size")).toHaveText("125%");
  await expect(panel(page).getByRole("button", { name: "Reset to defaults" })).toBeDisabled();
  await expect.poll(async () => (await prefs(page)).Servers.layoutShape).toBe("radial");
});

test("spreading every group out keeps the groups apart and in the same arrangement", async ({ page }) => {
  await boot(page);
  await chooseAll(page);
  await slider(page, "Spacing").fill("220");
  await expect.poll(async () => (await prefs(page)).Cameras?.spacingScalePercent).toBe(220);
  const after = await saved(page);
  expect(overlaps(after)).toEqual([]);
  const [core, servers, wireless] = names.map((name) => boxOf(after, name));
  expect(core.x2 - core.x1).toBeGreaterThan(400);
  expect(servers.x1).toBeGreaterThan(core.x2);
  expect(wireless.y1).toBeGreaterThan(core.y2);
  expect(servers.y1).toBe(core.y1);
});

test("devices per row applies to every grid group without overlaps", async ({ page }) => {
  await boot(page);
  await chooseAll(page);
  await slider(page, "Per row").fill("2");
  await expect.poll(async () => (await prefs(page)).Cameras?.maxDevicesPerRow).toBe(2);
  expect(overlaps(await saved(page))).toEqual([]);
});

test("Radial turns every group into rings and Undo puts the map back", async ({ page }) => {
  await boot(page);
  await chooseAll(page);
  await panel(page).getByRole("button", { name: "Radial" }).click();
  await expect.poll(async () => Object.values(await prefs(page)).map((p) => p.layoutShape)).toEqual(["radial", "radial", "radial", "radial"]);
  expect(overlaps(await saved(page))).toEqual([]);
  await page.locator(".graph-surface").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => saved(page).then((p) => p["device-1"])).toEqual(start["device-1"]);
  await expect.poll(async () => Object.values(await prefs(page)).filter((p) => p.layoutShape === "radial").length).toBe(0);
});

test("one Undo takes back a whole slider drag", async ({ page }) => {
  await boot(page);
  await chooseAll(page);
  for (const value of ["130", "150", "180"]) await slider(page, "Spacing").fill(value);
  await page.locator(".graph-surface").getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Display" }).click();
  await expect(shown(page, "Spacing")).toHaveText("120%");
  await expect.poll(() => saved(page).then((p) => p["device-24"])).toEqual(start["device-24"]);
});

test("Display starts on All groups", async ({ page }) => {
  await boot(page);
  await expect(panel(page).locator("select[aria-label=Group] option:checked")).toHaveText("All groups");
  await expect(panel(page).getByRole("button", { name: "Reset groups" })).toBeEnabled();
});

test("Auto-arrange on one group leaves the others where they are", async ({ page }) => {
  await boot(page);
  await panel(page).locator("select[aria-label=Group]").selectOption({ label: "Core" });
  await panel(page).getByRole("button", { name: "Auto-arrange" }).click();
  await expect.poll(() => saved(page).then((p) => p["device-5"])).not.toEqual(start["device-5"]);
  const after = await saved(page);
  for (const d of devices.filter((own) => own.topology_group !== "Core")) expect(after[`device-${d.id}`]).toEqual(start[`device-${d.id}`]);
});

test("Rings moves the devices straight away and Undo puts them back", async ({ page }) => {
  await boot(page);
  await chooseAll(page);
  await panel(page).getByRole("button", { name: "Radial" }).click();
  await expect.poll(async () => (await prefs(page)).Cameras?.layoutShape).toBe("radial");
  const oneRing = await saved(page);
  await slider(page, "Rings").fill("2");
  await expect.poll(async () => { const now = await saved(page); return names.every((group) => devices.some((d) => d.topology_group === group && JSON.stringify(now[`device-${d.id}`]) !== JSON.stringify(oneRing[`device-${d.id}`]))); }).toBe(true);
  expect(overlaps(await saved(page))).toEqual([]);
  await page.locator(".graph-surface").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => saved(page).then((p) => p["device-5"])).toEqual(oneRing["device-5"]);
});

test("Auto-arrange and Reset groups work on every group", async ({ page }) => {
  await boot(page);
  await chooseAll(page);
  for (const name of ["Auto-arrange", "Reset groups"]) {
    const before = await saved(page);
    await panel(page).getByRole("button", { name }).click();
    await expect.poll(async () => { const now = await saved(page); return names.filter((group) => devices.some((d) => d.topology_group === group && JSON.stringify(now[`device-${d.id}`]) !== JSON.stringify(before[`device-${d.id}`]))); }).toEqual(names);
    expect(overlaps(await saved(page))).toEqual([]);
  }
});

test("hidden groups keep their settings and are not covered", async ({ page }) => {
  await boot(page, { hidden: ["Servers"] });
  await chooseAll(page);
  await slider(page, "Spacing").fill("220");
  await expect.poll(async () => (await prefs(page)).Cameras?.spacingScalePercent).toBe(220);
  expect((await prefs(page)).Servers).toBeUndefined();
  expect(overlaps(await saved(page))).toEqual([]);
});

test("a single group can still be changed on its own", async ({ page }) => {
  await boot(page);
  await chooseAll(page);
  await panel(page).locator("select[aria-label=Group]").selectOption({ label: "Core" });
  await slider(page, "Spacing").fill("150");
  await expect.poll(async () => Object.keys(await prefs(page))).toEqual(["Core"]);
  expect((await saved(page))["device-2"]).toEqual(start["device-2"]);
});

test("All groups is not offered when there is only one", async ({ page }) => {
  await boot(page, { list: devices.filter((d) => d.topology_group === "Core") });
  await expect(panel(page).locator("select[aria-label=Group] option")).toHaveText(["Core"]);
});

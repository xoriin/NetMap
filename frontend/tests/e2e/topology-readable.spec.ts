import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockRelationship, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

type Box = { left: number; right: number; top: number; bottom: number; text: string };

const devices = [
  mockDevice({ id: 1, hostname: "router", ip_address: "10.30.10.1", topology_group: "10.30.10.0/24", device_type: "router" }),
  mockDevice({ id: 2, hostname: "switch", ip_address: "10.30.10.2", topology_group: "10.30.10.0/24", device_type: "switch" }),
  mockDevice({ id: 3, hostname: "cloud-a", ip_address: "142.250.207.1", topology_group: "142.250.207.0/24" }),
  mockDevice({ id: 4, hostname: "cloud-b", ip_address: "152.67.104.1", topology_group: "152.67.104.0/24" }),
  mockDevice({ id: 5, hostname: "cloud-c", ip_address: "10.30.80.1", topology_group: "10.30.80.0/24" }),
  mockDevice({ id: 6, hostname: "firewall", ip_address: "10.30.1.1", topology_group: "10.30.1.0/24", device_type: "firewall" }),
  ...Array.from({ length: 5 }, (_, i) => mockDevice({ id: 10 + i, hostname: `lab-${i}`, ip_address: `10.30.30.${i + 1}`, topology_group: "10.30.30.0/24", monitor_status: i < 3 ? "offline" : "online" })),
  ...Array.from({ length: 50 }, (_, i) => mockDevice({ id: 100 + i, hostname: `server-${i}`, ip_address: `10.30.20.${i + 1}`, topology_group: "10.30.20.0/24" })),
];
const pairs: [number, number, string][] = [
  [1, 3, "Router to Cloud"], [1, 4, "Router to Cloud"], [1, 5, "Router to Cloud"], [1, 6, "Router → Firewall"], [6, 2, "Firewall → Switch"],
  [2, 100, "Switch to servers"], [100, 101, "link"], [100, 102, "link"], [100, 103, "link"], [100, 104, "link"], [2, 120, "link"],
];

async function openMap(page: Page, width: number) {
  await page.setViewportSize({ width, height: 950 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, pairs.map(([source_device_id, target_device_id, relationship_type], i) =>
    mockRelationship({ id: i + 1, source_device_id, target_device_id, relationship_type, link_speed_mbps: 2500 })));
  await page.goto("/topology#full");
  await expect(page.locator(".topology-group-header")).toHaveCount(7);
  await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
  await page.getByRole("button", { name: "Auto-arrange" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Dismiss" }).click();
  await page.waitForTimeout(400);
}

const boxes = (page: Page, selector: string) => page.locator(selector).evaluateAll((all) => all
  .filter((element) => element.checkVisibility())
  .map((element) => { const { left, right, top, bottom } = element.getBoundingClientRect(); return { left, right, top, bottom, text: element.textContent ?? "" }; }));
const overlap = (a: Box, b: Box, allowed = 1) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > allowed && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > allowed;
const clashes = (first: Box[], second: Box[], allowed = 1) => first.flatMap((a) => second.filter((b) => overlap(a, b, allowed)).map((b) => `${a.text} / ${b.text}`));
const titles = async (page: Page) => [...await boxes(page, ".topology-group-header__identity"), ...await boxes(page, ".topology-group-header__counts")];

for (const width of [1600, 1100]) {
  test(`every box shows its whole name, clear of the devices, at ${width}px`, async ({ page }) => {
    await openMap(page, width);
    const cut = await page.locator(".topology-group-header__identity > span").evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
    expect(cut).toEqual([]);
    const names = await titles(page);
    expect(clashes(names, await boxes(page, ".topology-device-icon-frame"))).toEqual([]);
    expect(names.flatMap((a, i) => clashes([a], names.slice(i + 1)))).toEqual([]);
    const map = (await page.locator(".graph-canvas").boundingBox())!;
    for (const name of names) {
      expect(name.left).toBeGreaterThanOrEqual(map.x);
      expect(name.right).toBeLessThanOrEqual(map.x + map.width);
    }
  });

  test(`link labels keep clear of each other, the names and the devices at ${width}px`, async ({ page }) => {
    await openMap(page, width);
    const labels = await boxes(page, ".topology-link-label");
    expect(labels).toHaveLength(pairs.length);
    expect(labels.flatMap((a, i) => clashes([a], labels.slice(i + 1)))).toEqual([]);
    // The narrow map is too full for every label: one may touch the corner of a name.
    expect(clashes(labels, await titles(page), width < 1200 ? 5 : 1)).toEqual([]);
    expect(clashes(labels, await boxes(page, ".topology-device-icon-frame"))).toEqual([]);
  });
}

test("a name moves back inside its box when there is room for it", async ({ page }) => {
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices.slice(0, 2));
  await page.goto("/topology#full");
  const header = page.locator(".topology-group-header");
  await expect(header).toHaveCount(1);
  await expect.poll(async () => {
    const title = (await header.boundingBox())!;
    const icons = await boxes(page, ".topology-device-icon-frame");
    return title.y + title.height <= Math.min(...icons.map((icon) => icon.top)) && await header.evaluate((el) => !el.classList.contains("is-above"));
  }).toBe(true);
});

test("long names do not shrink the map on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices);
  await page.goto("/topology#full");
  await expect(page.locator(".topology-group-header")).toHaveCount(7);
  await page.getByRole("button", { name: "Display" }).click();
  await page.getByRole("button", { name: "Auto-arrange" }).click();
  await expect(page.getByText("Groups arranged")).toBeVisible();
  const map = (await page.locator(".graph-canvas").boundingBox())!;
  await expect.poll(async () => {
    const icons = await boxes(page, ".topology-overlay-node");
    const [wide, high] = [Math.max(...icons.map((icon) => icon.right)) - Math.min(...icons.map((icon) => icon.left)), Math.max(...icons.map((icon) => icon.bottom)) - Math.min(...icons.map((icon) => icon.top))];
    return Math.max(wide / map.width, high / map.height);
  }).toBeGreaterThan(0.55);
});

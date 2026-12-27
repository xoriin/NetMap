import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, mockRelationship, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const make = (id: number, display_name: string, topology_group: string, down = false) => mockDevice({
  id, display_name, hostname: `host-${id}`, ip_address: `10.20.0.${id}`, topology_group, topology_group_id: null,
  status: down ? "offline" : "online", monitor_status: down ? "offline" : "online", expected_status: "online",
});
const devices = [
  make(1, "Core Switch A", "Core"), make(2, "Core Switch B", "Core"), make(3, "NAS-01", "Servers"), make(4, "Mail", "Servers"),
  make(5, "AP Boardroom", "Wireless", true), make(6, "AP Lobby", "Wireless"), make(7, "Camera 1", "Cameras"), make(8, "Spare", "Ungrouped"),
];
const link = (id: number, source_device_id: number, target_device_id: number, link_speed_mbps: number | null = null) => mockRelationship({ id, source_device_id, target_device_id, link_speed_mbps });
const links = [link(1, 1, 2, 10_000), link(2, 1, 3, 1000), link(3, 4, 2), link(4, 5, 1, 1000), link(5, 6, 4)];

type Options = { theme?: string; width?: number; path?: string; list?: typeof devices; relationships?: typeof links };
async function open(page: Page, { theme = "dark", width = 390, path = "/topology", list = devices, relationships = links }: Options = {}) {
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, list, relationships);
  await setupInventoryMocks(page, list);
  await page.route("**/api/v1/topology/graph", (route) => route.fulfill({ json: { devices: list, relationships } }));
  await setupMonitoringMocks(page, list.map((device) => mockMonitoringDevice({
    device_id: device.id, status: device.monitor_status, avg_rtt_24h: 1.62, down_since: device.monitor_status === "offline" ? new Date(Date.now() - 75 * 60_000).toISOString() : null,
  })));
  await page.route("**/api/v1/topology/devices/favourites", (route) => route.fulfill({ json: [] }));
  await page.addInitScript((mode) => localStorage.setItem("netmap.theme", mode), theme);
  await page.goto(path);
}
const title = (page: Page) => page.locator(".app-topbar-copy strong");
const tiles = (page: Page) => page.getByRole("region", { name: "Groups" }).getByRole("link");
const back = (page: Page) => page.getByRole("button", { name: "Back" });

test("Map shows each group with its state, the most connected one at the top", async ({ page }) => {
  await open(page);
  await expect(title(page)).toHaveText("Map");
  await expect(tiles(page)).toHaveText([/^Core2 up3 links$/, /^Servers2 up3 links$/, /^Wireless1 down of 22 links$/, /^Cameras1 up$/, /^Ungrouped1 up$/]);
  await expect(page.locator(".topology-toolbar--ribbon")).toHaveCount(0);
  const [hub, first] = [(await tiles(page).nth(0).boundingBox())!, (await tiles(page).nth(1).boundingBox())!];
  expect(Math.abs(hub.x + hub.width / 2 - 195)).toBeLessThan(2);
  expect(first.y).toBeGreaterThan(hub.y + hub.height);
});

test("only groups linked to the top one are joined to it", async ({ page }) => {
  await open(page);
  await expect(page.locator(".phone-tile--joined")).toHaveText([/Servers/, /Wireless/]);
});

test("the line from the top group has no breaks", async ({ page }) => {
  const extra = [10, 11, 12].map((id) => make(id, `Host ${id}`, `VLAN ${id}`));
  await open(page, { list: [...devices, ...extra], relationships: [...links, ...extra.map((device) => link(device.id, device.id, 1))] });
  await expect(page.locator(".phone-tile--joined")).toHaveCount(5);
  const breaks = await page.evaluate(() => {
    let from = document.querySelector(".phone-tile--hub")!.getBoundingClientRect().bottom;
    return [...document.querySelectorAll<HTMLElement>(".phone-tile--joined:nth-child(odd)")].map((tile) => {
      const box = tile.getBoundingClientRect(), line = getComputedStyle(tile, "::after");
      const end = box.bottom - parseFloat(getComputedStyle(tile).borderBottomWidth) - parseFloat(line.bottom);
      const gap = end - parseFloat(line.height) - from;
      from = end;
      return Math.round(gap);
    });
  });
  expect(breaks).toEqual([0, 0, 0]);
});

test("with no links between groups there is no top group", async ({ page }) => {
  await open(page, { relationships: [] });
  await expect(tiles(page)).toHaveCount(5);
  await expect(page.locator(".phone-tile--hub, .phone-tile--joined")).toHaveCount(0);
});

test("a map with no devices says so", async ({ page }) => {
  await open(page, { list: [], relationships: [] });
  await expect(page.locator(".phone-page")).toContainText("No devices yet.");
});

test("a group opens with its devices and its links to other groups", async ({ page }) => {
  await open(page);
  await tiles(page).filter({ hasText: "Wireless" }).click();
  await expect(title(page)).toHaveText("Wireless");
  await expect(page.getByRole("region", { name: "Devices" }).getByRole("link")).toHaveText([/AP Boardroom.*Down 1 h 15 min/, /AP Lobby.*1\.6 ms/]);
  const out = page.getByRole("region", { name: "Links to other groups" }).getByRole("link");
  await expect(out).toHaveText([/AP Boardroomto Core Switch A · Core1 Gbps/, /AP Lobbyto Mail · Servers/]);
  await out.nth(1).click();
  await expect(title(page)).toHaveText("Servers");
  await back(page).click();
  await expect(title(page)).toHaveText("Wireless");
  await back(page).click();
  await expect(tiles(page)).toHaveCount(5);
});

test("a device opened from a group comes back to the group", async ({ page }) => {
  await open(page, { path: "/topology#group-Servers" });
  await page.getByRole("link", { name: /NAS-01.*10\.20/ }).click();
  await expect(page).toHaveURL(/\/inventory#device-3$/);
  await expect(title(page)).toHaveText("NAS-01");
  await back(page).click();
  await expect(title(page)).toHaveText("Servers");
});

test("group links survive odd names, and unknown groups say so", async ({ page }) => {
  await open(page, { list: [make(1, "Printer", "R&D / 50% #2")], relationships: [] });
  await tiles(page).click();
  await expect(title(page)).toHaveText("R&D / 50% #2");
  await expect(page.getByRole("region", { name: "Devices" }).getByRole("link")).toHaveCount(1);
  await page.goto("/topology?x#group-Gone");
  await expect(page.locator(".phone-page")).toContainText("This group is no longer here.");
  await page.goto("/topology?y#group-%E0%A4%A");
  await expect(page.locator(".phone-page")).toContainText("This group is no longer here.");
  await back(page).click();
  await expect(title(page)).toHaveText("Map");
});

test("a long list of groups scrolls to its end", async ({ page }) => {
  await open(page, { list: Array.from({ length: 24 }, (_, i) => make(i + 1, `Host ${i + 1}`, `VLAN ${i + 1}`)), relationships: [] });
  await expect(tiles(page)).toHaveCount(24);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const last = (await tiles(page).last().boundingBox())!;
  const bar = (await page.getByRole("navigation", { name: "Primary navigation" }).boundingBox())!;
  expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
});

test("the full map is one tap away and Back returns", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Open the full map" }).click();
  await expect(page).toHaveURL(/\/topology#full$/);
  await expect(page.locator(".topology-toolbar--ribbon")).toBeVisible();
  await expect(title(page)).toHaveText("Full map");
  await back(page).click();
  await expect(tiles(page)).toHaveCount(5);
  await page.getByRole("button", { name: "Open the full map" }).click();
  await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Map" }).click();
  await expect(tiles(page)).toHaveCount(5);
});

test("a wide window keeps the full map", async ({ page }) => {
  await open(page, { width: 1280 });
  await expect(page.locator(".topology-toolbar--ribbon")).toBeVisible();
  await expect(page.locator(".phone-page")).toHaveCount(0);
});

for (const theme of ["light", "dark"]) for (const path of ["/topology", "/topology#group-Wireless"]) for (const width of [320, 390]) {
  test(`${path} is easy to tap and read at ${width}px in ${theme}`, async ({ page }) => {
    await open(page, { theme, width, path, list: [...devices.slice(0, 7), make(8, "Spare", "A-very-long-group-name-without-any-breaks-at-all")] });
    await expect(page.locator(".phone-page a").first()).toBeVisible();
    const found = await page.evaluate(() => {
      const small: string[] = [], tiny: string[] = [];
      for (const element of document.querySelectorAll<HTMLElement>(".phone-page :is(a, button), .phone-topbar button")) {
        const box = element.getBoundingClientRect();
        if (box.width && (box.height < 43.5 || box.width < 43.5)) small.push(`${element.textContent} ${box.width}x${box.height}`);
      }
      for (const element of document.querySelectorAll<HTMLElement>(".phone-page *")) if (parseFloat(getComputedStyle(element).fontSize) < 12) tiny.push(element.className);
      return { small, tiny, sideways: document.documentElement.scrollWidth - innerWidth, spills: [...document.querySelectorAll<HTMLElement>(".phone-tile")].filter((tile) => [...tile.children].some((part) => part.getBoundingClientRect().right > tile.getBoundingClientRect().right + 0.5)).length };
    });
    expect(found).toEqual({ small: [], tiny: [], sideways: 0, spills: 0 });
  });
}

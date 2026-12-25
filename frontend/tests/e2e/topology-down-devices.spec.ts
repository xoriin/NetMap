import { expect, test, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const make = (id: number, hostname: string, topology_group: string, extra: Record<string, unknown> = {}) =>
  mockDevice({ id, hostname, topology_group, ip_address: `10.0.0.${id}`, ...extra });
const off = { status: "offline", monitor_status: "offline" };
const devices = [
  make(1, "nas", "Servers", off), make(2, "plex", "Servers"), make(3, "backup", "Servers", { ...off, expected_status: "offline" }),
  make(4, "cam-1", "Cameras", off), make(5, "cam-2", "Cameras", { ...off, color: "#22aa88" }),
  make(6, "printer", "Office"), make(7, "tv", "Office", { status: "unknown", monitor_status: "unknown" }), make(8, "laptop", "Office", { ...off, monitoring_paused: true }),
];
const spots = [[0, 0], [150, 0], [300, 0], [700, 0], [850, 0], [0, 420], [150, 420], [300, 420]];

async function boot(page: Page, theme: "light" | "slate" | "zinc", width = 1440) {
  await page.addInitScript(([name, places]) => {
    localStorage.setItem("netmap.theme", name === "light" ? "light" : "dark");
    localStorage.setItem("netmap.dark_style", name === "zinc" ? "zinc" : "slate");
    localStorage.setItem("netmap.topology-layout.v3.1", places);
    localStorage.setItem("netmap.topology-layout.meta.1", JSON.stringify({ savedAt: Date.now() + 86_400_000 }));
  }, [theme, JSON.stringify(Object.fromEntries(spots.map(([x, y], i) => [`device-${i + 1}`, { x, y }])))] as const);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, []);
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node")).toHaveCount(devices.length);
}

const tile = (page: Page, name: string) => page.locator(`.topology-overlay-node[title='${name}'] .topology-device-icon-frame`);
const header = (page: Page, name: string) => page.locator(".topology-group-header", { hasText: name });
const paint = (page: Page, name: string) => tile(page, name).evaluate((element) => {
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const rgb = (colour: string) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
  const style = getComputedStyle(element);
  return { back: rgb(style.backgroundColor), icon: rgb(style.color) };
});
const isRed = ([r, g, b]: number[]) => r > g + 20 && r > b + 12;
const isSolid = ([r, g, b]: number[]) => r > 140 && r > g * 2 && r > b * 2;
const light = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);

for (const theme of ["light", "slate", "zinc"] as const) {
  test(`down devices get a soft red tile and a red icon in ${theme}`, async ({ page }) => {
    await boot(page, theme);
    for (const name of ["nas", "cam-1", "cam-2"]) {
      await expect.poll(async () => isRed((await paint(page, name)).back)).toBe(true);
      const { back, icon } = await paint(page, name);
      expect(isSolid(back)).toBe(false);
      expect(isRed(icon)).toBe(true);
      const [bright, dim] = [light(icon), light(back)].sort((a, b) => b - a);
      expect((bright + 0.05) / (dim + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
    for (const name of ["plex", "backup", "printer", "tv", "laptop"]) expect(isRed((await paint(page, name)).back)).toBe(false);
  });
}

test("a down device stays red while hovered and selected", async ({ page }) => {
  await boot(page, "slate");
  const box = (await tile(page, "nas").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator(".topology-overlay-node.selected[title='nas']")).toHaveCount(1);
  await expect.poll(async () => isRed((await paint(page, "nas")).back)).toBe(true);
});

test("a device expected to be offline keeps a grey dot", async ({ page }) => {
  await boot(page, "slate");
  const dot = (name: string) => tile(page, name).evaluate((element) => getComputedStyle(element, "::after").backgroundColor);
  expect(await dot("backup")).toBe(await dot("laptop"));
});

test("each group says how many of its devices are down", async ({ page }) => {
  await boot(page, "slate");
  await expect(header(page, "Servers").locator(".nm-pill--offline")).toHaveText("1 down");
  await expect(header(page, "Cameras").locator(".nm-pill--offline")).toHaveText("2 down");
  await expect(header(page, "Office").locator(".nm-pill--offline")).toHaveCount(0);
  await expect(header(page, "Servers").locator(".topology-group-header__count")).toHaveText("1");
});

test("a small group box keeps its name beside the down label", async ({ page }) => {
  await boot(page, "zinc", 390);
  const cameras = header(page, "Cameras");
  await expect(cameras.locator(".nm-pill--offline")).toBeVisible();
  await expect.poll(async () => (await cameras.boundingBox())!.width).toBeLessThan(130);
  await expect(cameras.locator(".topology-group-header__count")).toBeHidden();
  expect((await cameras.locator(".topology-group-header__identity > span").boundingBox())!.width).toBeGreaterThan(24);
  const [box, pill] = [(await cameras.boundingBox())!, (await cameras.locator(".nm-pill--offline").boundingBox())!];
  expect(pill.x + pill.width).toBeLessThanOrEqual(box.x + box.width + 1);
});

import { expect, test } from "@playwright/test";
import { setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";
import { roomDevices, roomLinks } from "./helpers/room-map";

type Box = { x: number; y: number; width: number; height: number };
const gapBetween = (a: Box, b: Box) => Math.max(b.x - a.x - a.width, a.x - b.x - b.width, b.y - a.y - a.height, a.y - b.y - b.height);

test("Auto-arrange leaves room around link labels, inside groups and between them", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, roomDevices, roomLinks);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/topology");
  await expect(page.locator(".topology-overlay-node")).toHaveCount(roomDevices.length);
  await page.getByRole("button", { name: "Display" }).click();
  await page.locator(".toolbar-display-panel").getByRole("button", { name: "Auto-arrange" }).click();
  await expect(page.getByText("Groups arranged")).toBeVisible();

  const node = (name: string) => page.locator(`.topology-overlay-node[title='${name}']`);
  const label = (text: string) => page.locator(".topology-link-label", { hasText: text }).first();
  const box = async (locator: ReturnType<typeof node>) => (await locator.boundingBox())!;
  for (const [text, above, below] of [["Router to Firewall", "OPNsense", "Firewall"], ["Firewall to Switch", "Firewall", "Switch"]]) {
    await expect.poll(async () => {
      const middle = await box(label(text));
      const icon = await box(node(above).locator(".topology-device-icon-frame"));
      return Math.min(gapBetween(middle, await box(node(above))), gapBetween(middle, await box(node(below)))) / icon.height;
    }).toBeGreaterThan(0.48);
  }
  await expect.poll(async () => {
    const icons = await page.locator(".topology-overlay-node").evaluateAll((all) => all.map((element) => {
      const frame = element.querySelector<HTMLElement>(".topology-device-icon-frame")!;
      const { x, y, width, height } = frame.getBoundingClientRect();
      return { name: element.getAttribute("title"), x, y, width, height, padding: (52 * height) / frame.offsetHeight };
    }));
    const groups = [...new Set(roomDevices.map((device) => device.topology_group))].map((group): Box => {
      const own = icons.filter((icon) => roomDevices.some((device) => device.topology_group === group && (device.display_name || device.hostname) === icon.name));
      const [left, top] = [Math.min(...own.map((icon) => icon.x - icon.padding)), Math.min(...own.map((icon) => icon.y - icon.padding))];
      return { x: left, y: top, width: Math.max(...own.map((icon) => icon.x + icon.width + icon.padding)) - left, height: Math.max(...own.map((icon) => icon.y + icon.height + icon.padding)) - top };
    });
    const gaps = groups.flatMap((a, i) => groups.slice(i + 1).filter((b) => Math.abs(a.y - b.y) < 2).map((b) => gapBetween(a, b)));
    expect(gaps.length).toBeGreaterThan(0);
    return Math.min(...gaps) / (await box(label("Router to Cloud"))).width;
  }).toBeGreaterThan(1.45);
  const middleOf = async (name: string) => { const b = await box(node(name).locator(".topology-device-icon-frame")); return b.x + b.width / 2; };
  expect(Math.abs(await middleOf("Backup") - await middleOf("OPNsense"))).toBeLessThan(3);
});

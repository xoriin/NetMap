import { expect, test, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const LONG = ["Firewall database room", "Headquarters Building North Wing Second Floor", "Uninterruptiblepowersupplyforthemainserverroomrack", "DC"];
const view = (overrides: Record<string, unknown>) => ({ version: 2, chart: true, bars: true, legend: false, labels: true, ...overrides });

async function boot(page: Page, names: string[], theme = "slate", views: Record<string, unknown> = {}) {
  await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
  await setupCoreMocks(page);
  await setupTopologyMocks(page, names.flatMap((_, i) => Array.from({ length: i + 2 }, (__, j) => mockDevice({ id: i * 20 + j + 1, site_id: i + 1 }))), []);
  await setupMonitoringMocks(page);
  await page.route("**/api/v1/topology/sites*", (route) => route.fulfill({ json: names.map((name, i) => ({ id: i + 1, name, display_name: name, color: null, description: "", address: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" })) }));
  await page.route("**/api/v1/auth/me/chart-views", (route) => route.fulfill({ json: views }));
  await page.addInitScript((value) => {
    localStorage.setItem("netmap.theme", value === "light" ? "light" : "dark");
    localStorage.setItem("netmap.dark_style", value === "zinc" ? "zinc" : "slate");
  }, theme);
  await page.emulateMedia({ reducedMotion: "reduce" });
}

const measure = (page: Page) => page.locator('[data-chart-id="locations.devices"]').evaluate((el) => {
  const list = el.querySelector(".nm-bar-list, .nm-chart-legend")!, box = list.getBoundingClientRect();
  const labels = [...list.querySelectorAll<HTMLElement>(".nm-bar-list-label, .nm-chart-legend-label")];
  const tracks = [...list.querySelectorAll(".nm-bar-list-track")].map((n) => n.getBoundingClientRect());
  return {
    cut: labels.filter((n) => n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1).map((n) => n.textContent),
    covered: labels.filter((n, i) => tracks[i] && n.getBoundingClientRect().right > tracks[i].left).map((n) => n.textContent),
    values: [...list.querySelectorAll("strong")].every((n) => n.getBoundingClientRect().right <= box.right + 1),
    aligned: tracks.every((t) => Math.abs(t.left - tracks[0].left) < 1 && Math.abs(t.right - tracks[0].right) < 1),
    barsVisible: tracks.every((t) => t.width >= 20),
    rowsHidden: (list.closest('[data-chart-element="bars"]') ?? list).scrollHeight > (list.closest('[data-chart-element="bars"]') ?? list).clientHeight + 1,
    page: document.documentElement.scrollWidth <= innerWidth,
  };
});
const good = { cut: [], covered: [], values: true, aligned: true, barsVisible: true, rowsHidden: false, page: true };

for (const theme of ["light", "slate", "zinc"]) {
  test(`long names beside bars and in lists are shown in full in ${theme}`, async ({ page }) => {
    const views: Record<string, unknown> = {};
    await boot(page, LONG, theme, views);
    for (const options of [null, view({ type: "pie", values: "both" }), view({ type: "bars" }), view({ type: "pie", bars: false, legend: true })]) {
      if (options) views["locations.devices"] = options;
      for (const width of [1440, 820, 390, 320]) {
        await page.setViewportSize({ width, height: 1000 });
        await page.goto("/locations");
        await expect(page.locator('[data-chart-id="locations.devices"] :is(.nm-bar-list, .nm-chart-legend) li')).toHaveCount(4);
        await expect.poll(() => measure(page), { message: `${JSON.stringify(options)} at ${width}px` }).toEqual(good);
      }
    }
  });
}

test("short names keep the standard column split and single-line rows", async ({ page }) => {
  await boot(page, ["DC", "Branch", "Lab"], "slate", { "locations.devices": view({ type: "bars" }) });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/locations");
  const list = page.locator('[data-chart-id="locations.devices"] .nm-bar-list');
  await expect(list.locator("li")).toHaveCount(3);
  const [label, track, value, rows] = await list.evaluate((el) => [...getComputedStyle(el).gridTemplateColumns.split(" ").map(parseFloat), Math.max(...[...el.querySelectorAll("li")].map((n) => n.getBoundingClientRect().height))]);
  expect(Math.abs(track / label - 1.6)).toBeLessThan(0.02);
  expect(value).toBe(32);
  expect(rows).toBeLessThan(22);
});

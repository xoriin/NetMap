import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockUser, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

async function theme(page: Page, name: "light" | "slate" | "zinc") {
  await page.addInitScript((value) => {
    localStorage.setItem("netmap.theme", value === "light" ? "light" : "dark");
    localStorage.setItem("netmap.dark_style", value === "zinc" ? "zinc" : "slate");
  }, name);
}

const types = ["server", "switch", "router", "firewall", "access_point", "camera", "phone", "laptop", "workstation", "printer"];
const devices = Array.from({ length: 30 }, (_, i) => mockDevice({ id: i + 1, hostname: `host-${i + 1}`, ip_address: `10.0.0.${i + 1}`, device_type: types[i % 10] }));

for (const width of [1280, 1366]) {
  test(`the Inventory summary stays short at ${width}px`, async ({ page }) => {
    await theme(page, "slate");
    await setupCoreMocks(page);
    await setupTopologyMocks(page, devices, []);
    await page.setViewportSize({ width, height: 950 });
    await page.goto("/inventory");
    await expect(page.locator(".inventory-bento .nm-bar-list li")).toHaveCount(10);
    await expect.poll(async () => (await page.locator(".inventory-bento").boundingBox())!.height).toBeLessThanOrEqual(230);
    const ring = (await page.locator(".inventory-bento .nm-chart-pair-visual").first().boundingBox())!;
    const list = (await page.locator(".inventory-bento .nm-bar-list").boundingBox())!;
    expect(list.x).toBeGreaterThanOrEqual(ring.x + ring.width);
  });
}

for (const name of ["light", "slate", "zinc"] as const) {
  test(`red pills are readable in ${name}`, async ({ page }) => {
    await theme(page, name);
    await setupCoreMocks(page);
    await setupTopologyMocks(page);
    await page.goto("/inventory");
    await expect(page.locator(".inventory-layout")).toBeVisible();
    const ratios = await page.evaluate(() => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const paint = (...colours: string[]) => {
        canvas.clearRect(0, 0, 1, 1);
        for (const colour of colours) { canvas.fillStyle = colour; canvas.fillRect(0, 0, 1, 1); }
        return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
      };
      const light = (rgb: number[]) => rgb.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      return ["--nm-modal-section", "--nm-row-hover"].map((surface) => {
        const host = document.createElement("div");
        host.style.background = `linear-gradient(var(${surface}), var(${surface}))`;
        host.style.backgroundColor = `var(${surface})`;
        host.innerHTML = '<span class="nm-pill nm-pill--offline">Error</span>';
        document.body.append(host);
        const pill = getComputedStyle(host.firstElementChild!);
        const base = getComputedStyle(document.body).backgroundColor;
        const back = paint(base, getComputedStyle(host).backgroundColor, pill.backgroundColor);
        const [a, b] = [light(paint(pill.color)), light(back)].sort((x, y) => y - x);
        host.remove();
        return Number(((a + 0.05) / (b + 0.05)).toFixed(2));
      });
    });
    for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(4.5);
  });
}

const logs = { entries: [], order: "desc", count: 0, has_more: false, next_since_id: 0, next_before_id: null, oldest_id: null, latest_id: null, capacity: 5000, dropped: 0, wrapped: false, gap: false, sources: ["syslog"], loggers: [], levels: ["INFO"] };

async function openLogs(page: Page, user?: object) {
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  await page.route("**/api/v1/auth/users", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/tools/logs**", (route) => route.fulfill({ json: logs }));
  if (user) await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: user }));
  await page.goto("/admin#logs");
  await expect(page.getByRole("heading", { name: "Logs", exact: true })).toBeVisible();
}

test("Logs points to Security for firewall events", async ({ page }) => {
  await page.route("**/api/v1/syslog/**", (route) => route.fulfill({ json: [] }));
  await openLogs(page);
  await page.locator(".admin-logs-panel").getByRole("link", { name: "Firewall events" }).click();
  await expect(page).toHaveURL(/\/security$/);
});

test("Logs does not point to Security without access to it", async ({ page }) => {
  await openLogs(page, { ...mockUser, role: "Viewer", permissions: ["diagnostics_view"] });
  await expect(page.getByRole("link", { name: "Firewall events" })).toHaveCount(0);
});

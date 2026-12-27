import { expect, test, type Page } from "@playwright/test";
import { mockUser, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const ROWS = [
  { name: "Front door camera", group: "Cameras", devices: 1, uptime: 0.97412, down_seconds: 67080, outages: 9, longest_seconds: 22320, coverage: 1 },
  { name: "Access point", group: null, devices: 1, uptime: 0.999996, down_seconds: 45, outages: 1, longest_seconds: 45, coverage: 0.034 },
  { name: "Core switch", group: "Core", devices: 1, uptime: 1, down_seconds: 0, outages: 0, longest_seconds: 0, coverage: 1 },
  { name: "New sensor", group: null, devices: 1, uptime: null, down_seconds: 0, outages: 0, longest_seconds: 0, coverage: 0 },
];

async function openExports(page: Page, options: { user?: Record<string, unknown>; status?: number } = {}) {
  const asked: URLSearchParams[] = [];
  const state = { status: options.status ?? 200 };
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  if (options.user) await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, ...options.user } }));
  await page.route("**/api/v1/exports/summary", (route) => route.fulfill({ json: {
    inventory_rows: 5, firewall_events: 5, exports_last_30_days: 0, last_export_at: null, last_export_type: null, last_export_detail: null,
  } }));
  await page.route("**/api/v1/exports/uptime?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    asked.push(query);
    if (state.status !== 200) return route.fulfill({ status: state.status, json: { detail: "Choose dates in the last 30 days, with the start before the end." } });
    const grouped = query.get("by") !== "device";
    return route.fulfill({ json: {
      start: "2026-11-27T12:00:00Z", end: "2026-12-27T12:00:00Z", total: grouped ? 1 : 42,
      rows: grouped ? [{ ...ROWS[0], name: "Cameras", group: null, devices: 2 }] : ROWS,
      groups: ["Cameras", "Core"], sites: [{ id: 3, name: "Garage" }], vlans: ["20"],
    } });
  });
  await page.goto("/exports");
  return { asked, state };
}

const panel = (page: Page) => page.locator(".uptime-report");

test("the report shows the lowest uptime first, and counts nobody's rounding as perfect", async ({ page }) => {
  await openExports(page);
  const rows = panel(page).locator("tbody tr");
  await expect(rows.nth(0).locator("td")).toHaveText(["Front door cameraCameras", "97.41%", "18h 38m", "9", "6h 12m"]);
  await expect(rows.nth(0).locator(".uptime-low")).toHaveCount(1);
  await expect(rows.nth(1).locator("td")).toHaveText(["Access pointchecked 3% of the time", "99.99%", "45s", "1", "45s"]);
  await expect(rows.nth(2).locator("td")).toHaveText(["Core switchCore", "100%", "0m", "0", "—"]);
  await expect(rows.nth(3).locator("td")).toHaveText(["New sensorNo checks in this period", "—", "—", "—", "—"]);
  await expect(panel(page)).toContainText(/Lowest 4 of 42 devices · .*Nov.* to .*Dec.*\. Paused time and maintenance are not counted\./);
  await expect(page.locator(".exports-console-grid > *").first()).toHaveClass(/uptime-report/);
});

test("the choices reach the preview and the download", async ({ page }) => {
  const { asked } = await openExports(page);
  await panel(page).getByLabel("Period").selectOption({ label: "Last 7 days" });
  await panel(page).getByLabel("One row per").selectOption({ label: "Group" });
  await panel(page).getByLabel("Include").selectOption({ label: "Location: Garage" });
  await expect(panel(page).locator("tbody tr")).toContainText("2 devices");
  await expect(panel(page)).toContainText("1 group ·");
  await expect.poll(() => asked.at(-1)?.toString()).toBe("by=group&days=7&site_id=3");
  await page.route("**/api/v1/exports/uptime.csv?*", (route) => route.fulfill({
    body: "group,uptime_percent\n", contentType: "text/csv", headers: { "content-disposition": "attachment; filename=netmap-uptime-group.csv" },
  }));
  const request = page.waitForRequest("**/api/v1/exports/uptime.csv?*");
  await panel(page).getByRole("button", { name: "Download CSV" }).click();
  expect(new URL((await request).url()).search).toBe("?by=group&days=7&site_id=3");
});

test("chosen dates cover whole days and mistakes are explained", async ({ page }) => {
  const { asked, state } = await openExports(page);
  const day = (back: number) => {
    const date = new Date(Date.now() - back * 86_400_000);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  await panel(page).getByLabel("Period").selectOption({ label: "Choose dates…" });
  await panel(page).getByLabel("From").fill(day(5));
  await panel(page).getByLabel("To", { exact: true }).fill(day(3));
  await expect.poll(() => {
    const last = asked.at(-1)!;
    return last.has("start") ? (Date.parse(last.get("end")!) - Date.parse(last.get("start")!)) / 3_600_000 : 0;
  }).toBe(72);
  expect(asked.at(-1)!.has("days")).toBe(false);
  state.status = 422;
  await panel(page).getByLabel("To", { exact: true }).fill(day(6));
  await expect(panel(page).getByRole("alert")).toContainText("with the start before the end");
  await expect(panel(page).getByRole("button", { name: "Download CSV" })).toBeDisabled();
});

test("only people who can make reports see it, and phones get cards", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openExports(page);
  await expect(panel(page).locator("tbody tr").first()).toContainText("Front door camera");
  await expect(panel(page).locator("thead")).toBeHidden();
  const unit = (row: number) => panel(page).locator("tbody tr").nth(row).locator("td").nth(3).evaluate((cell) => getComputedStyle(cell, "::after").content);
  expect([await unit(0), await unit(1)]).toEqual(['" outages"', '" outage"']);
  await expect(panel(page).locator("tbody tr").nth(2).locator("td").nth(4)).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, role: "Viewer", permissions: ["inventory_export"] } }));
  await page.reload();
  await expect(page.getByText("Device Inventory")).toBeVisible();
  await expect(panel(page)).toHaveCount(0);
});

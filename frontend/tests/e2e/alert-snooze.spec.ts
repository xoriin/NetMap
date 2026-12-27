import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, mockUser, setupCoreMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

type Snooze = { until: string | null; by: string } | null;
const DOWN = { display_name: "Backup server", hostname: "backup-01", ip_address: "10.0.0.20" };
const MONITOR = {
  id: 7, name: "Intranet", url: "https://intranet.test/", enabled: true, last_status: "offline", last_checked_at: "2026-12-27T02:00:00Z",
  uptime_24h: 90, uptime_7d: 98, avg_response_time_24h: 20, heartbeat: Array(24).fill("online"), tags: [], http_method: "GET",
  accepted_status_codes: "200-299", check_interval_seconds: 60, timeout_seconds: 10, max_retries: 0, consecutive_failures: 3, auth_type: "none",
};

async function setup(page: Page, options: { theme?: string; width?: number; snooze?: Snooze; health?: "unhealthy" | "healthy" } = {}) {
  const { theme = "dark", width = 1440, health = "unhealthy" } = options;
  const state = { snooze: options.snooze ?? null as Snooze, sent: [] as { method: string; path: string; body: { until: string | null } | null }[], fail: false };
  const status = health === "healthy" ? "online" : "offline";
  await page.clock.setFixedTime(new Date(2026, 11, 27, 12, 30));
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript((t) => localStorage.setItem("netmap.theme", t), theme);
  await setupCoreMocks(page);
  await setupTopologyMocks(page, [mockDevice({ id: 1, ...DOWN, monitor_status: status })] as never);
  await setupMonitoringMocks(page);
  await page.route("**/api/v1/monitoring/devices", (route) => route.fulfill({ json: [mockMonitoringDevice({ ...DOWN, status, health_status: health, alert_snooze: state.snooze })] }));
  await page.route("**/api/v1/monitors", (route) => route.fulfill({ json: [{ ...MONITOR, alert_snooze: state.snooze }] }));
  await page.route("**/api/v1/monitors/7/history*", (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/(monitoring\/devices\/1|monitors\/7)\/snooze$/, (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: state.snooze });
    state.sent.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() });
    if (state.fail) return route.fulfill({ status: 500, json: { detail: "Could not save the snooze" } });
    state.snooze = request.method() === "PUT" ? { until: request.postDataJSON().until, by: "rhys" } : null;
    return state.snooze ? route.fulfill({ json: state.snooze }) : route.fulfill({ status: 204 });
  });
  return state;
}

const openPopup = async (page: Page) => {
  await page.goto("/monitoring#devices");
  await page.locator(".mon-device-name", { hasText: "Backup server" }).click();
  await expect(page.locator(".mon-hero")).toBeVisible();
};
const button = (page: Page) => page.locator(".mon-hero").getByRole("button", { name: /Snooze/ });

test("snoozes a device for an hour from its popup, marks the list, and can end it", async ({ page }) => {
  const state = await setup(page);
  await openPopup(page);
  await expect(button(page)).toHaveText("Snooze alerts");
  await button(page).click();
  await expect(page.getByRole("menu").locator("[role^=menuitem]")).toHaveText(["1 hour1:30 PM", "4 hours4:30 PM", "Until tomorrow8:00 AM", "Until it recovers"]);
  await expect(page.getByRole("menu")).toContainText("Checks keep running");
  await page.keyboard.press("Enter");
  await expect(button(page)).toHaveText("Snoozed until 1:30 PM");
  expect(state.sent).toEqual([{ method: "PUT", path: "/api/v1/monitoring/devices/1/snooze", body: { until: new Date(2026, 11, 27, 13, 30).toISOString() } }]);
  await page.locator(".mon-hero-close").click();
  await expect(page.locator(".nm-snooze-mark")).toHaveAttribute("title", "Alerts snoozed until 1:30 PM by rhys");
  await page.locator(".mon-device-name").click();
  await button(page).click();
  await page.getByRole("menuitem", { name: "End snooze now" }).click();
  await expect(button(page)).toHaveText("Snooze alerts");
  await page.locator(".mon-hero-close").click();
  await expect(page.locator(".nm-snooze-mark")).toHaveCount(0);
});

test("tomorrow means 8 AM the next day, and until it recovers sends no time", async ({ page }) => {
  const state = await setup(page);
  await openPopup(page);
  await button(page).click();
  await page.getByRole("menuitemradio", { name: "Until tomorrow" }).click();
  await expect(button(page)).toHaveText("Snoozed until 8:00 AM tomorrow");
  await button(page).click();
  await expect(page.getByRole("menuitemradio", { name: "Until tomorrow" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemradio", { name: "Until it recovers" }).click();
  await expect(button(page)).toHaveText("Snoozed until it recovers");
  expect(state.sent.map((s) => s.body?.until)).toEqual([new Date(2026, 11, 28, 8).toISOString(), null]);
});

test("a healthy device is not offered until it recovers", async ({ page }) => {
  await setup(page, { health: "healthy" });
  await page.route("**/api/v1/monitoring/devices", (route) => route.fulfill({ json: [mockMonitoringDevice(DOWN)] }));
  await openPopup(page);
  await button(page).click();
  await expect(page.getByRole("menuitemradio")).toHaveCount(3);
});

test("a finished snooze is not shown, and a failed save changes nothing", async ({ page }) => {
  const state = await setup(page, { snooze: { until: new Date(2026, 11, 27, 12, 0).toISOString(), by: "rhys" } });
  state.fail = true;
  await openPopup(page);
  await expect(page.locator(".nm-snooze-mark")).toHaveCount(0);
  await expect(button(page)).toHaveText("Snooze alerts");
  await button(page).click();
  await page.getByRole("menuitemradio", { name: "1 hour" }).click();
  await expect(page.getByText("Could not save the snooze")).toBeVisible();
  await expect(button(page)).toHaveText("Snooze alerts");
});

test("snoozes an endpoint from its popup and marks its row", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/monitoring#endpoints");
  await page.locator(".monitors-table tbody tr").click();
  await button(page).click();
  await page.getByRole("menuitemradio", { name: "4 hours" }).click();
  await expect(button(page)).toHaveText("Snoozed until 4:30 PM");
  expect(state.sent[0].path).toBe("/api/v1/monitors/7/snooze");
  await page.locator(".mon-hero-close").click();
  await expect(page.locator(".monitors-table .nm-snooze-mark")).toHaveCount(1);
});

test("device details shows and changes the snooze on the Status row", async ({ page }) => {
  await setup(page, { snooze: { until: new Date(2026, 11, 28, 8).toISOString(), by: "rhys" } });
  await page.goto("/topology");
  await page.locator(".topo-stat-btn--devices").click();
  await page.locator(".topo-entity-row", { hasText: "Backup server" }).first().click();
  const row = page.locator(".details-panel dt", { hasText: "Status" }).locator("xpath=following-sibling::dd[1]");
  await expect(row).toContainText("Alerts snoozed until 8:00 AM tomorrow");
  await row.getByRole("button", { name: "Snooze alerts" }).click();
  await page.getByRole("menuitem", { name: "End snooze now" }).click();
  await expect(row).not.toContainText("snoozed");
  await row.getByRole("button", { name: "Snooze alerts" }).click();
  await page.getByRole("menuitemradio", { name: "Until it recovers" }).click();
  await expect(row).toContainText("Alerts snoozed until it recovers");
});

test("someone who can only view sees the mark but no button", async ({ page }) => {
  await setup(page, { snooze: { until: null, by: "rhys" } });
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, role: "Viewer", permissions: [] } }));
  await openPopup(page);
  await expect(button(page)).toHaveCount(0);
  await expect(page.locator(".nm-snooze-mark")).toHaveCount(1);
});

for (const theme of ["dark", "light"]) for (const width of [1440, 390, 360]) {
  test(`the menu is readable and on screen at ${width}px in ${theme}`, async ({ page }) => {
    await setup(page, { theme, width, snooze: { until: null, by: "rhys" } });
    await openPopup(page);
    await button(page).click();
    const box = (await page.getByRole("menu").boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(900);
    const [text, background] = await page.getByRole("menuitemradio").first().evaluate((el) => {
      const light = (c: string) => { const [r, g, b] = c.match(/[\d.]+/g)!.map(Number); return (r + g + b) / 3; };
      return [light(getComputedStyle(el).color), light(getComputedStyle(el.closest("[role=menu]")!).backgroundColor)];
    });
    expect(Math.abs(text - background)).toBeGreaterThan(120);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.locator(".mon-hero")).toBeVisible();
    await expect(button(page)).toBeFocused();
    const actions = await page.locator(".mon-hero-actions > *").evaluateAll((els) => new Set(els.map((el) => Math.round(el.getBoundingClientRect().top / 20))).size);
    expect(actions).toBeLessThanOrEqual(width > 760 ? 1 : 2);
  });
}

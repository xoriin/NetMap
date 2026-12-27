import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockUser, setupCoreMocks, setupInventoryMocks, setupTopologyMocks } from "./helpers/api-mocks";

const update = {
  current: "1.8.4", channel: null, latest: "1.8.5" as string | null, up_to_date: false, update_dismissed: false,
  release_url: "https://github.com/xoriin/netmap/releases/tag/v1.8.5", current_release_url: "https://github.com/xoriin/netmap/releases/tag/v1.8.4", whats_new: [],
};
const banner = (page: Page) => page.getByRole("status", { name: "Update available" });
const sidebarLink = (page: Page) => page.locator(".sidebar").getByRole("link", { name: "v1.8.5 available" });

async function open(page: Page, { info = {}, role = "SuperAdmin", phone = false, route = "/overview", theme = "dark", fail = false } = {}) {
  await setupCoreMocks(page);
  const devices = [mockDevice({ id: 1, hostname: "router-01" })];
  await setupTopologyMocks(page, devices);
  await setupInventoryMocks(page, devices);
  await page.route("**/api/v1/auth/me", (r) => r.fulfill({ json: { ...mockUser, role, whats_new_acknowledged_version: "1.8.4" } }));
  let dismissed = false;
  const sent: unknown[] = [];
  await page.route("**/api/v1/system/version", (r) => r.fulfill({ json: { ...update, update_dismissed: dismissed, ...info } }));
  await page.route("**/api/v1/system/version/dismiss", (r) => {
    if (fail) return r.fulfill({ status: 500, json: { detail: "Database is busy" } });
    sent.push(r.request().postDataJSON());
    dismissed = true;
    return r.fulfill({ status: 204, body: "" });
  });
  await page.addInitScript((t) => localStorage.setItem("netmap.theme", t), theme);
  await page.setViewportSize(phone ? { width: 390, height: 800 } : { width: 1440, height: 900 });
  await page.goto(route);
  await expect(page.locator(".workspace")).toBeVisible();
  return sent;
}

test("with the sidebar open, only the sidebar shows the update", async ({ page }) => {
  await open(page);
  await expect(sidebarLink(page)).toHaveAttribute("href", update.release_url);
  await expect(sidebarLink(page)).toHaveAttribute("target", "_blank");
  await expect(sidebarLink(page)).toHaveAttribute("rel", /noreferrer/);
  await expect(page.locator(".sidebar-version")).toHaveText("v1.8.4");
  await expect(banner(page)).toHaveCount(0);
});

test("collapsing the sidebar adds the banner, and dismissing it keeps the icon", async ({ page }) => {
  const sent = await open(page);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(banner(page)).toContainText("NetMap v1.8.5 is available. You're on v1.8.4.");
  await expect(banner(page).getByRole("link", { name: "See what's new" })).toHaveAttribute("href", update.release_url);
  await expect(sidebarLink(page)).toBeVisible();
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(banner(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await banner(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(banner(page)).toHaveCount(0);
  await expect(sidebarLink(page)).toBeVisible();
  expect(sent).toEqual([{ version: "1.8.5" }]);
  await page.reload();
  await expect(sidebarLink(page)).toBeVisible();
  await expect(banner(page)).toHaveCount(0);
});

test("a failed dismiss says so and keeps the banner", async ({ page }) => {
  await open(page, { phone: true, fail: true });
  await banner(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText("Database is busy")).toBeVisible();
  await expect(banner(page).getByRole("button", { name: "Dismiss" })).toBeEnabled();
});

test("phones have no sidebar, so they show the banner", async ({ page }) => {
  await open(page, { phone: true });
  await expect(banner(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

for (const [name, options] of [
  ["other roles", { role: "NetworkAdmin" }],
  ["an up-to-date install", { info: { latest: "1.8.4", up_to_date: true } }],
  ["an install that cannot check", { info: { latest: null } }],
] as const) {
  test(`nothing is shown for ${name}`, async ({ page }) => {
    await open(page, options);
    await expect(page.locator(".sidebar-version")).toHaveText("v1.8.4");
    await expect(page.locator(".sidebar-update-link")).toHaveCount(0);
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    await expect(page.locator(".sidebar-update-link")).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
  });
}

for (const theme of ["light", "dark"]) {
  test(`the sidebar link uses the warning colour and matches its neighbours: ${theme}`, async ({ page }) => {
    await open(page, { theme });
    const style = (selector: string) => page.locator(selector).first().evaluate((node) => {
      const css = getComputedStyle(node);
      return { height: css.height, radius: css.borderRadius, size: css.fontSize, weight: css.fontWeight, width: css.width };
    });
    expect(await style(".sidebar-update-link")).toEqual(await style(".sidebar-theme-toggle"));
    const [colour, warning] = await page.locator(".sidebar-update-link").evaluate((node) => {
      const probe = node.parentElement!.appendChild(document.createElement("i"));
      probe.style.color = "var(--nm-warning)";
      const result = [getComputedStyle(node).color, getComputedStyle(probe).color];
      probe.remove();
      return result;
    });
    expect(colour).toBe(warning);
    await page.locator(".sidebar-update-link").hover();
    await expect(page.locator(".sidebar-update-link")).toHaveCSS("color", warning);
  });
}

for (const route of ["/inventory#devices", "/topology"]) {
  test(`the banner keeps the page gutters on ${route}`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("netmap.sidebar.collapsed", "true"));
    await open(page, { route });
    if (await page.getByRole("button", { name: "Collapse sidebar" }).isVisible()) await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const [box, workspace] = [await banner(page).boundingBox(), await page.locator(".workspace").boundingBox()];
    expect(box!.x).toBeGreaterThan(workspace!.x);
    expect(box!.x + box!.width).toBeLessThan(workspace!.x + workspace!.width);
  });
}

import { expect, test, type Page } from "@playwright/test";
import { FORM_POPUPS, setupPopupMocks } from "./helpers/popups";

const shown = (page: Page, name: string) => page.locator(".sidebar nav").getByRole("link", { name, exact: true }).last();

for (const [at, name] of [["/admin#users", "Users"], ["/admin#logs", "Logs"], ["/profile", "Profile"]] as const) {
  test(`the sidebar scrolls to the selected page on a laptop screen: ${at}`, async ({ page }) => {
    await setupPopupMocks(page, "dark");
    await page.setViewportSize({ width: 1440, height: 760 });
    await page.goto(at);
    await expect(shown(page, name)).toHaveAttribute("aria-current", "page");
    await expect(shown(page, name)).toBeInViewport({ ratio: 1 });
    const [link, nav] = [await shown(page, name).boundingBox(), await page.locator(".sidebar nav").boundingBox()];
    expect(link!.y + link!.height).toBeLessThanOrEqual(nav!.y + nav!.height + 0.5);
  });
}

test("the sidebar stays put when the selected page is already in view", async ({ page }) => {
  await setupPopupMocks(page, "dark");
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.goto("/overview");
  await shown(page, "Locations").click();
  await expect(page).toHaveURL(/locations/);
  expect(await page.locator(".sidebar nav").evaluate((nav) => nav.scrollTop)).toBe(0);
});

test("the Admin page names the section you are in", async ({ page }) => {
  await setupPopupMocks(page, "dark");
  await page.goto("/admin#users");
  await expect(page.locator(".app-topbar-copy strong")).toHaveText("Admin · Users");
  await expect(page).toHaveTitle("Admin · Users");
  await page.goto("/admin#logs");
  await expect(page.locator(".app-topbar-copy strong")).toHaveText("Admin · Logs");
  await expect(page).toHaveTitle("Admin · Logs");
  await page.goBack();
  await expect(page).toHaveTitle("Admin · Users");
});

// Opened by double-clicking a value, so there is no button to return to.
for (const popup of FORM_POPUPS.filter(({ name }) => name !== "Edit monitoring")) {
  test(`closing the ${popup.name} popup returns focus to the button that opened it`, async ({ page }) => {
    await setupPopupMocks(page, "light");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(popup.at);
    await popup.open(page);
    await page.locator(".modal").first().waitFor();
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal")).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BUTTON");
  });
}

const faint = (page: Page, scope: string) => page.locator(scope).first().evaluate((root) => {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const rgba = (color: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1); const d = context.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a: number[], b: number[]) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const luminance = (c: number[]) => { const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const found = new Set<string>();
  for (const element of root.querySelectorAll<HTMLElement>("*")) {
    if (![...element.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim()) || !element.checkVisibility() || element.closest(":disabled, svg")) continue;
    const layers: number[][] = [];
    for (let node: HTMLElement | null = element; node; node = node.parentElement) { const c = rgba(getComputedStyle(node).backgroundColor); if (c[3]) layers.push(c); if (c[3] === 1) break; }
    const background = layers.reverse().reduce((below, layer) => over(layer, below), [255, 255, 255, 1]);
    const [a, b] = [luminance(over(rgba(getComputedStyle(element).color), background)), luminance(background)];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5) found.add(`${element.className || element.tagName} "${element.textContent!.trim().slice(0, 20)}" ${ratio.toFixed(2)}`);
  }
  return [...found];
});

for (const theme of ["light", "slate", "zinc"] as const) {
  test(`status labels and device details are readable in ${theme}`, async ({ page }) => {
    await setupPopupMocks(page, theme === "light" ? "light" : "dark");
    await page.addInitScript((style) => localStorage.setItem("netmap.dark_style", style), theme);
    await page.goto("/inventory");
    await page.getByRole("button", { name: "Open router-01 details" }).click();
    const body = page.locator(".inventory-device-sidebar-body");
    await body.waitFor();
    await body.evaluate((element) => element.insertAdjacentHTML("beforeend", ["nm-pill nm-pill--online", "nm-pill nm-pill--offline", "nm-status nm-status--online", "nm-status nm-status--offline", "details-live-badge details-live-badge--unhealthy", "details-live-badge details-live-badge--healthy", "details-monitor-state details-monitor-state--unhealthy", "details-monitor-state details-monitor-state--healthy", "details-monitor-meta", "dash-dim", "ep-trigger-sub", "notif-modal-type-desc"].map((name) => `<span class="${name}">Sample</span>`).join("")));
    expect(await faint(page, ".inventory-device-sidebar-body")).toEqual([]);
    await page.evaluate(() => { document.querySelector(".inventory-device-sidebar-body")!.innerHTML = ""; });
    await page.goto("/admin#devices-icons");
    await page.locator(".device-types-table-wrap").waitFor();
    expect(await faint(page, ".device-types-table-wrap")).toEqual([]);
  });
}

import { expect, test, type Page } from "@playwright/test";
import { setupPopupMocks } from "./helpers/popups";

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

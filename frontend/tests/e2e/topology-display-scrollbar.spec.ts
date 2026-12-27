import { expect, test, type Page } from "@playwright/test";
import { bootToolbar as boot } from "./helpers/toolbar";

test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

async function openDisplay(page: Page, width: number, height: number) {
  await boot(page, width, "/topology#full", { height });
  await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
  const body = page.locator(".toolbar-display-body");
  await expect(body).toBeVisible();
  return body;
}

for (const [width, height] of [[1440, 1000], [1440, 800], [1280, 640], [390, 700]]) {
  test(`the Display menu never scrolls sideways at ${width}x${height}`, async ({ page }) => {
    const body = await openDisplay(page, width, height);
    for (const shape of ["Grid", "Radial"]) {
      await body.getByRole("button", { name: shape, exact: true }).click();
      expect(await body.evaluate((el) => ({ over: el.scrollWidth - el.clientWidth, bar: el.offsetHeight - el.clientHeight }))).toEqual({ over: 0, bar: 0 });
    }
  });
}

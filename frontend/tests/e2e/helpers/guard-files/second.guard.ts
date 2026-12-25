import { expect, test } from "@playwright/test";
import { setupCoreMocks } from "../api-mocks";

test("second file makes an unmocked request", async ({ page }) => {
  await setupCoreMocks(page);
  await page.route("**/fixture-check", route => route.fulfill({ contentType: "text/html", body: "Fixture check" }));
  await page.goto("/fixture-check");
  expect(await page.evaluate(async () => (await fetch("/api/v1/missing")).status)).toBe(501);
});

import { expect, test } from "@playwright/test";
import { setupCoreMocks } from "../api-mocks";

test("first file only uses mocked requests", async ({ page }) => {
  await setupCoreMocks(page);
  await page.route("**/fixture-check", route => route.fulfill({ contentType: "text/html", body: "Fixture check" }));
  await page.goto("/fixture-check");
  expect(await page.evaluate(async () => (await fetch("/api/v1/monitors")).status)).toBe(200);
});

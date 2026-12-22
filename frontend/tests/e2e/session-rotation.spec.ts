import { expect, test } from "@playwright/test";
import { mockTokenPair, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

test("a tab that loses the session refresh race retries instead of signing out", async ({ page, context, baseURL }) => {
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  await context.addCookies([{ name: "netmap_csrf", value: "before", url: baseURL! }]);
  let calls = 0;
  await page.route("**/api/v1/auth/refresh", async (route) => {
    calls += 1;
    if (calls > 1) return route.fulfill({ json: mockTokenPair });
    await route.fulfill({ status: 401, json: { detail: "Invalid refresh token" } });
    setTimeout(() => void context.addCookies([{ name: "netmap_csrf", value: "after", url: baseURL! }]), 200);
  });
  await page.goto("/locations");
  await expect(page.locator(".locations-panel")).toBeVisible();
  expect(calls).toBe(2);
});

test("a session that has really ended still goes to sign-in without retrying", async ({ page, context, baseURL }) => {
  await setupCoreMocks(page);
  await context.addCookies([{ name: "netmap_csrf", value: "before", url: baseURL! }]);
  let calls = 0;
  await page.route("**/api/v1/auth/refresh", (route) => {
    calls += 1;
    return route.fulfill({ status: 401, json: { detail: "Invalid refresh token" } });
  });
  await page.goto("/locations");
  await expect(page.locator('input[type="password"]')).toBeVisible();
  expect(calls).toBe(1);
});

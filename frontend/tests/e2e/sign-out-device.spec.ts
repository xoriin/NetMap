import { expect, test, type Page } from "@playwright/test";
import { setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

async function open(page: Page, notice: Record<string, unknown> = {}, status = 200) {
  const calls: string[] = [];
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  await page.route("**/api/v1/auth/sign-in-notice**", (route) => {
    const path = new URL(route.request().url()).pathname;
    calls.push(`${path.split("/").pop()} ${route.request().postDataJSON().token}`);
    if (status !== 200) return route.fulfill({ status, json: { detail: "This link has expired or is not valid" } });
    if (path.endsWith("/sign-out")) return route.fulfill({ status: 204 });
    return route.fulfill({ json: { device: "Chrome on Android", place: "Germany", signed_in_at: "2026-12-27T09:14:00Z", active: true, has_password: true, ...notice } });
  });
  await page.goto("/?signout_token=abc");
  return calls;
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 800 }]) {
  test(`a device is signed out only after confirming at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const calls = await open(page);
    await expect(page.getByRole("heading", { name: "Sign Out This Device?" })).toBeVisible();
    await expect(page.getByText("Chrome on Android, signed in from Germany on 27 Dec 2026 at 09:14 UTC. Your other devices stay signed in.")).toBeVisible();
    await expect(page).toHaveTitle(/Sign out device/);
    expect(new URL(page.url()).search, "the token leaves the address bar").toBe("");
    expect(calls.every((call) => call === "sign-in-notice abc")).toBe(true);
    await page.getByRole("button", { name: "Sign out this device" }).click();
    await expect(page.getByRole("heading", { name: "Device Signed Out" })).toBeVisible();
    await expect(page.getByText(/sign in and change your password now/)).toBeVisible();
    expect(calls.filter((call) => call === "sign-out abc")).toHaveLength(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Go to sign in" }).click();
    await expect(page.getByRole("heading", { name: "Device Signed Out" })).toHaveCount(0);
  });
}

test("the wording leaves out an unknown place", async ({ page }) => {
  await open(page, { place: "" });
  await expect(page.getByText("Chrome on Android, signed in on 27 Dec 2026 at 09:14 UTC.")).toBeVisible();
});

test("a device that is already signed out says so", async ({ page }) => {
  await open(page, { active: false });
  await expect(page.getByRole("heading", { name: "Already Signed Out" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out this device" })).toHaveCount(0);
});

test("an expired link explains what to do instead", async ({ page }) => {
  await open(page, {}, 400);
  await expect(page.getByRole("heading", { name: "Link Not Valid" })).toBeVisible();
  await expect(page.getByText(/change your password, which signs out every device/)).toBeVisible();
});

test("a temporary failure can be tried again", async ({ page }) => {
  await open(page);
  await page.route("**/api/v1/auth/sign-in-notice/sign-out", (route) => route.fulfill({ status: 503, json: { detail: "Try again shortly" } }));
  await page.getByRole("button", { name: "Sign out this device" }).click();
  await expect(page.getByText("Try again shortly")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out this device" })).toBeEnabled();
});

test("a single sign-on account is not told to change a password", async ({ page }) => {
  await open(page, { has_password: false });
  await page.getByRole("button", { name: "Sign out this device" }).click();
  await expect(page.getByText(/single sign-on provider now/)).toBeVisible();
  await expect(page.getByText(/change your password/)).toHaveCount(0);
});

import { expect, test } from "@playwright/test";
import { back, bar, lookOver, openPhone, title } from "./helpers/phone-pages";

test("More is a page of grouped rows and nothing is missing", async ({ page }) => {
  await openPhone(page, { path: "/overview" });
  await bar(page).getByRole("link", { name: "More" }).click();
  await expect(title(page)).toHaveText("More");
  await expect(bar(page).getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
  await expect(bar(page).locator("[aria-current]")).toHaveCount(1);
  const names = (index: number) => page.locator(".phone-page .phone-card").nth(index).locator(".phone-row strong");
  await expect(names(0)).toHaveText(["Profile"]);
  await expect(names(1)).toHaveText(["Security", "Monitoring", "Status pages", "Locations", "Tools", "Exports", "Admin", "VLANs"]);
  await expect(names(2)).toHaveText(["Light mode", "Docs", "Sign out"]);
  await expect(page.getByRole("link", { name: "Docs" })).toHaveAttribute("href", "https://docs.netmap.dev");
});

test("a page opened from More has Back, and so does the browser", async ({ page }) => {
  await openPhone(page, { path: "/topology" });
  await bar(page).getByRole("link", { name: "More" }).click();
  await page.locator(".phone-page").getByRole("link", { name: "Locations" }).click();
  await expect(page).toHaveURL(/\/locations$/);
  await expect(bar(page).getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
  await back(page).click();
  await expect(title(page)).toHaveText("More");
  await page.goBack();
  await expect(title(page)).toHaveText("Map");
  await bar(page).getByRole("link", { name: "More" }).click();
  await bar(page).getByRole("link", { name: "Home" }).click();
  await expect(title(page)).toHaveText("Home");
});

test("Back on a page opened directly goes to More, and Home has no Back", async ({ page }) => {
  await openPhone(page, { path: "/locations" });
  await back(page).click();
  await expect(title(page)).toHaveText("More");
  await page.goto("/");
  await expect(bar(page)).toBeVisible();
  await expect(back(page)).toHaveCount(0);
});

for (const width of [320, 390]) for (const path of ["/monitoring", "/security", "/locations"]) {
  test(`Back lines up with the title on ${path} at ${width}px`, async ({ page }) => {
    await page.route("**/api/v1/syslog/**", (route) => route.fulfill({ json: route.request().url().includes("searches") ? [] : { total_events: 0, stored_events: 0, retention_days: 7, retention_last_deleted: 0, total: 0, offset: 0, limit: 100, events: [] } }));
    await openPhone(page, { width, path });
    await expect(back(page)).toBeVisible();
    await page.waitForTimeout(400);
    if (path === "/monitoring") expect((await page.locator(".app-topbar").boundingBox())!.height).toBeLessThan(60);
    const middle = async (target: ReturnType<typeof title>) => { const box = (await target.boundingBox())!; return box.y + box.height / 2; };
    expect(Math.abs(await middle(back(page)) - await middle(title(page)))).toBeLessThan(3);
    expect(await page.locator(".app-topbar").evaluate((bar) => [...bar.querySelectorAll("button, label, strong")].filter((item) => item.getBoundingClientRect().right > innerWidth).length)).toBe(0);
  });
}

test("More only lists what a viewer can open", async ({ page }) => {
  await openPhone(page, { role: "Viewer", path: "/overview#more" });
  const list = page.locator(".phone-page");
  await expect(list.getByRole("link", { name: "Tools" })).toBeVisible();
  for (const name of ["Admin", "Status pages"]) await expect(list.getByRole("link", { name })).toHaveCount(0);
});

test("the theme and Sign out rows work", async ({ page }) => {
  await openPhone(page, { path: "/overview#more" });
  await page.getByRole("button", { name: "Light mode" }).click();
  await expect(page.locator("body")).not.toHaveClass(/theme-dark/);
  const out = page.waitForRequest("**/api/v1/auth/logout");
  await page.route("**/api/v1/auth/logout", (route) => route.fulfill({ status: 204 }));
  await page.getByRole("button", { name: "Sign out" }).click();
  await out;
});

for (const theme of ["light", "dark"]) for (const width of [320, 390]) {
  test(`More is easy to tap and read at ${width}px in ${theme}`, async ({ page }) => {
    await openPhone(page, { theme, width, path: "/overview#more" });
    await expect(page.locator(".phone-page .phone-row").first()).toBeVisible();
    expect(await lookOver(page)).toEqual({ small: [], tiny: [], spills: [], sideways: 0 });
  });
}

import { expect, test, type Page } from "@playwright/test";
import { mockUser, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const person = (row: Record<string, unknown>) => ({ ...mockUser, display_name: null, avatar_data: null, auth_source: "local", totp_enabled: false, ...row });
const people = [
  person({ id: 1, username: "admin", totp_enabled: true }),
  person({ id: 7, username: "bob", email: "bob@example.com", role: "Viewer", totp_enabled: true }),
  person({ id: 8, username: "carol", email: null, role: "NetworkAdmin", auth_source: "oidc", has_local_password: false }),
  person({ id: 9, username: "dave", email: "dave@example.com", role: "Viewer", is_active: false }),
];

async function open(page: Page, { theme = "light", width = 1440, rows = people, me = {} }: { theme?: string; width?: number; rows?: ReturnType<typeof person>[]; me?: Record<string, unknown> } = {}) {
  const patches: unknown[] = [];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width, height: 950 });
  await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  if (Object.keys(me).length) await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, ...me } }));
  await page.route("**/api/v1/admin/role-permissions", (route) => route.fulfill({ json: { permissions: [], roles: { Viewer: [], Helpdesk: [] } } }));
  await page.route("**/api/v1/auth/users", (route) => route.fulfill({ json: rows }));
  await page.route(/\/api\/v1\/auth\/users\/\d+$/, (route) => {
    const body = route.request().postDataJSON();
    patches.push(body);
    const id = Number(new URL(route.request().url()).pathname.split("/").pop());
    return route.fulfill({ json: { ...rows.find((row) => row.id === id), ...body } });
  });
  await page.addInitScript((value) => window.localStorage.setItem("netmap.theme", value), theme);
  await page.goto("/admin#users");
  await expect(row(page, "bob")).toBeVisible();
  return patches;
}

const list = (page: Page) => page.getByRole("region", { name: "Users", exact: true });
const row = (page: Page, name: string) => list(page).locator("tbody tr").filter({ has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
const details = (page: Page) => page.getByRole("region", { name: "User details", exact: true });

test("users can be searched by email and filtered by role and status", async ({ page }) => {
  await open(page);
  const names = list(page).locator("tbody tr strong");
  await list(page).getByRole("searchbox", { name: "Search users" }).fill("DAVE@example");
  await expect(names).toHaveText(["dave"]);
  await list(page).getByRole("searchbox", { name: "Search users" }).fill("");
  await list(page).getByRole("combobox", { name: "Role" }).selectOption("Viewer");
  await expect(names).toHaveText(["bob", "dave"]);
  await list(page).getByRole("combobox", { name: "Status" }).selectOption("active");
  await expect(names).toHaveText(["bob"]);
  await list(page).getByRole("combobox", { name: "Role" }).selectOption("NetworkAdmin");
  await list(page).getByRole("combobox", { name: "Status" }).selectOption("disabled");
  await expect(list(page)).toContainText("No users match these filters.");
});

test("a role change waits for Save and sends only what changed", async ({ page }) => {
  const patches = await open(page);
  await row(page, "bob").click();
  await expect(details(page).getByRole("button", { name: "Save changes" })).toBeDisabled();
  await details(page).getByRole("combobox", { name: "Role" }).selectOption("Helpdesk");
  await expect(row(page, "bob")).toContainText("Viewer");
  expect(patches).toEqual([]);
  await details(page).getByRole("button", { name: "Cancel" }).click();
  await expect(details(page).getByRole("combobox", { name: "Role" })).toHaveValue("Viewer");
  await details(page).getByRole("combobox", { name: "Role" }).selectOption("Helpdesk");
  await details(page).getByRole("button", { name: "Save changes" }).click();
  await expect(row(page, "bob")).toContainText("Helpdesk");
  expect(patches).toEqual([{ role: "Helpdesk" }]);
  await expect(details(page).getByRole("button", { name: "Save changes" })).toBeDisabled();
});

test("clearing an email saves it as empty", async ({ page }) => {
  const patches = await open(page);
  await row(page, "bob").click();
  await details(page).getByLabel("Email").fill("");
  await details(page).getByRole("button", { name: "Save changes" }).click();
  await expect(row(page, "bob")).toContainText("No email");
  expect(patches).toEqual([{ email: null }]);
});

test("the details panel opens from the keyboard and closes again", async ({ page }) => {
  await open(page);
  const opener = row(page, "bob").getByRole("button");
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(details(page)).toContainText("bob");
  await expect(opener).toHaveAttribute("aria-pressed", "true");
  await details(page).getByRole("button", { name: "Close user details" }).click();
  await expect(details(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.getByRole("region", { name: "Users by Role", exact: true })).toBeVisible();
});

test("disabling an account asks first", async ({ page }) => {
  const patches = await open(page);
  await row(page, "bob").click();
  await details(page).getByRole("button", { name: "Disable account" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  expect(patches).toEqual([]);
  await details(page).getByRole("button", { name: "Disable account" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disable account" }).click();
  await expect(row(page, "bob")).toContainText("Disabled");
  expect(patches).toEqual([{ is_active: false }]);
});

test("Add user opens a form and adds the new account to the list", async ({ page }) => {
  await open(page);
  let sent: unknown;
  await page.route("**/api/v1/auth/users", (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: people });
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: person({ id: 12, username: "erin", email: null, role: "Helpdesk" }) });
  });
  await list(page).getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog", { name: "Add user" });
  await expect(dialog.getByLabel("Username")).toBeFocused();
  await dialog.getByLabel("Username").fill("erin");
  await dialog.getByLabel("Password").fill("a-long-test-password");
  await dialog.getByLabel("Role").selectOption("Helpdesk");
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, "erin")).toBeVisible();
  expect(sent).toEqual({ username: "erin", password: "a-long-test-password", email: "", role: "Helpdesk", is_active: true });
});

test("a failed Add user keeps the form open with what was typed", async ({ page }) => {
  await open(page);
  await page.route("**/api/v1/auth/users", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 409, json: { detail: "Username already exists" } }) : route.fulfill({ json: people }));
  await list(page).getByRole("button", { name: "Add user" }).click();
  const dialog = page.getByRole("dialog", { name: "Add user" });
  await dialog.getByLabel("Username").fill("bob");
  await dialog.getByLabel("Password").fill("a-long-test-password");
  await dialog.getByRole("button", { name: "Add user" }).click();
  await expect(dialog.getByRole("alert")).toContainText("Username already exists");
  await expect(dialog.getByLabel("Username")).toHaveValue("bob");
});

test("someone who cannot manage SuperAdmins sees them read-only", async ({ page }) => {
  await open(page, { me: { id: 50, username: "helpdesk", role: "Helpdesk", permissions: ["user_manage"] } });
  await row(page, "admin").click();
  await expect(details(page).getByLabel("Email")).toBeDisabled();
  await expect(details(page).getByRole("combobox", { name: "Role" })).toBeDisabled();
  for (const name of ["Reset password", "Unlock sign-in", "Sign out everywhere", "Disable account"]) {
    await expect(details(page).getByRole("button", { name })).toBeDisabled();
  }
  await expect(details(page).getByRole("button", { name: "Reset 2FA" })).toHaveCount(0);
  await expect(details(page).getByRole("button", { name: "View audit history" })).toHaveCount(0);
  await row(page, "bob").click();
  await expect(details(page).getByRole("combobox", { name: "Role" }).locator("option", { hasText: "SuperAdmin" })).toHaveCount(0);
});

test("an SSO account can still be given a password", async ({ page }) => {
  await open(page);
  await row(page, "carol").click();
  await expect(details(page)).toContainText("Signs in with single sign-on");
  await expect(details(page).getByRole("button", { name: "Set password" })).toBeEnabled();
});

test("a profile photo can be added and removed from the details panel", async ({ page }) => {
  const patches = await open(page);
  await row(page, "bob").click();
  const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await details(page).locator("input[type=file]").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: pixel });
  await expect(details(page).locator("img")).toBeVisible();
  await details(page).getByRole("button", { name: "Remove photo" }).click();
  await expect(details(page).locator("img")).toHaveCount(0);
  expect(patches[1]).toEqual({ avatar_data: null });
});

for (const theme of ["light", "dark"]) {
  test(`the open user is marked in the list in ${theme}`, async ({ page }) => {
    await open(page, { theme });
    await row(page, "bob").click();
    await page.mouse.move(0, 0);
    const [selected, other] = await Promise.all([row(page, "bob"), row(page, "dave")].map((r) => r.locator("td").first().evaluate((td) => getComputedStyle(td).backgroundColor + getComputedStyle(td.parentElement!).backgroundColor)));
    expect(selected).not.toBe(other);
  });
}

const uncovered = (locator: ReturnType<Page["getByRole"]>) => locator.evaluate((node) => {
  const box = node.getBoundingClientRect();
  const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return Boolean(top && (node.contains(top) || top.contains(node)));
});

test("the details panel stays in view beside a long list", async ({ page }) => {
  await open(page, { rows: [...people, ...Array.from({ length: 40 }, (_, i) => person({ id: 100 + i, username: `user${i}`, role: "Viewer" }))] });
  await row(page, "user39").scrollIntoViewIfNeeded();
  await row(page, "user39").click();
  await expect(details(page).getByRole("heading", { name: "User Details" })).toBeInViewport();
});

for (const width of [1280, 1000, 390]) {
  test(`the users toolbar and details fit at ${width}px`, async ({ page }) => {
    await open(page, { width });
    await row(page, "bob").click();
    await expect(details(page).getByRole("heading", { name: "User Details" })).toBeInViewport();
    const close = details(page).getByRole("button", { name: "Close user details" });
    await expect.poll(() => uncovered(close)).toBe(true);
    const title = (await details(page).getByRole("heading", { name: "User Details" }).boundingBox())!;
    const closeBox = (await close.boundingBox())!;
    expect(Math.abs(title.y + title.height / 2 - closeBox.y - closeBox.height / 2)).toBeLessThanOrEqual(4);
    const table = await list(page).locator(".nm-table-wrap").evaluate((node) => node.clientWidth - node.querySelector("thead")!.getBoundingClientRect().width);
    expect(table).toBeLessThanOrEqual(1);
    const spill = await page.locator(".admin-purpose-content").evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(spill).toBeLessThanOrEqual(1);
    const header = (await list(page).locator(".nm-app-panel-header").boundingBox())!;
    const controls = list(page).locator(".admin-toolbar").locator("input, select, button");
    const tops: number[] = [];
    for (const control of await controls.all()) {
      const box = (await control.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(header.x + header.width);
      tops.push(box.y + box.height / 2);
    }
    if (width === 1280) expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(2);
  });
}

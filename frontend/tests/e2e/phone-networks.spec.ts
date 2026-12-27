import { expect, test, type Page } from "@playwright/test";
import { back, bar, lookOver, openPhone, subnet, subnets, title } from "./helpers/phone-pages";

const rows = (page: Page) => page.getByRole("region", { name: "Networks", exact: true }).getByRole("link");
const fact = (page: Page, label: string) => page.locator(".phone-facts > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) }).locator("dd");

test("Networks joins address ranges and VLANs into one list", async ({ page }) => {
  await openPhone(page);
  await expect(title(page)).toHaveText("Networks");
  await expect(bar(page).getByRole("link", { name: "Networks" })).toHaveAttribute("aria-current", "page");
  await expect(rows(page)).toHaveText([
    /^ServersVLAN 20 · 10\.30\.20\.0\/24.*12 of 254 used$/, /^Home LANVLAN 10 · 10\.30\.10\.0\/24.*12 of 254 used$/, /^CamerasVLAN 60 · 10\.30\.60\.0\/24.*1 device$/, /^Lab192\.168\.50\.0\/24.*12 of 254 used$/, /^AWSAmazon.*0 devices$/,
  ]);
  await expect(page.locator(".phone-page .ipam-util-fill")).toHaveCount(3);
  await expect(page.locator(".ipam-workspace")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Sections" })).toHaveCount(0);
});

test("a network shows its addresses and its devices, down first", async ({ page }) => {
  await openPhone(page);
  await rows(page).filter({ hasText: "Servers" }).click();
  await expect(title(page)).toHaveText("Servers");
  await expect(fact(page, "VLAN")).toHaveText("20");
  await expect(fact(page, "Range")).toHaveText("10.30.20.0/24");
  await expect(fact(page, "Gateway")).toHaveText("10.30.20.1");
  await expect(fact(page, "DNS")).toHaveText("10.30.20.1, 1.1.1.1");
  await expect(fact(page, "DHCP")).toHaveText("10.30.20.100 to 10.30.20.150");
  await expect(fact(page, "In use")).toHaveText("12 of 254");
  await expect(page.getByRole("region", { name: "Devices" }).getByRole("link")).toHaveText([/Mail.*Down 1 h 15 min/, /NAS-01.*1\.6 ms/, /Stray/]);
  await page.getByRole("link", { name: /NAS-01/ }).click();
  await expect(page).toHaveURL(/\/inventory#device-1$/);
  await back(page).click();
  await expect(title(page)).toHaveText("Servers");
  await back(page).click();
  await expect(rows(page)).toHaveCount(5);
});

test("a VLAN without an address range record still opens", async ({ page }) => {
  await openPhone(page, { path: "/ipam#network-group-13" });
  await expect(title(page)).toHaveText("Cameras");
  await expect(fact(page, "Gateway")).toHaveText("10.30.60.1");
  await expect(page.getByRole("region", { name: "Devices" }).getByRole("link")).toHaveText([/Cam/]);
  await expect(page.getByRole("button", { name: "Edit network" })).toHaveCount(0);
  await page.getByRole("link", { name: "Edit in Groups & VLANs" }).click();
  await expect(page).toHaveURL(/\/vlans$/);
  await expect(page.locator(".vlan-workspace")).toBeVisible();
  await expect(bar(page).getByRole("link", { name: "Networks" })).toHaveAttribute("aria-current", "page");
  await back(page).click();
  await expect(title(page)).toHaveText("Cameras");
});

test("a network that is gone says so, and Back goes to the list", async ({ page }) => {
  await openPhone(page, { path: "/ipam#network-subnet-99" });
  await expect(page.locator(".phone-page")).toContainText("This network is no longer here.");
  await back(page).click();
  await expect(rows(page)).toHaveCount(5);
});

test("the address pages stay one tap away", async ({ page }) => {
  await openPhone(page);
  await page.getByRole("link", { name: "Addresses and reservations" }).click();
  await expect(title(page)).toHaveText("Addresses");
  await expect(page.locator(".ipam-subnets-panel")).toBeVisible();
  await back(page).click();
  await page.getByRole("link", { name: "External IPs" }).click();
  await expect(title(page)).toHaveText("External IPs");
  await expect(page.locator(".external-ip-panel")).toBeVisible();
  await back(page).click();
  await page.getByRole("link", { name: "Groups & VLANs" }).click();
  await expect(page.locator(".vlan-workspace")).toBeVisible();
  await bar(page).getByRole("link", { name: "Networks" }).click();
  await expect(rows(page)).toHaveCount(5);
});

test("Show every address opens that range", async ({ page }) => {
  await openPhone(page, { path: "/ipam#network-subnet-1" });
  await page.getByRole("link", { name: "Show every address" }).click();
  await expect(page.getByRole("dialog")).toContainText("10.30.20.0/24");
  await expect(title(page)).toHaveText("Addresses");
});

test("an older link to one range still opens it", async ({ page }) => {
  await openPhone(page, { path: "/ipam?subnet=10.30.20.0/24" });
  await expect(page.getByRole("dialog")).toContainText("10.30.20.0/24");
  await page.keyboard.press("Escape");
  await expect(page.locator(".ipam-subnets-panel")).toBeVisible();
});

test("Add makes a network, with a matching VLAN when asked", async ({ page }) => {
  const { saves } = await openPhone(page);
  await page.getByRole("button", { name: "Add network" }).click();
  const form = page.getByRole("dialog", { name: "Add subnet" });
  await form.getByLabel("Name *").fill("Guests");
  await form.getByLabel("CIDR *").fill("bad");
  await form.getByRole("button", { name: "Add subnet" }).click();
  await expect(form.getByRole("alert")).toContainText("That is not a range");
  await form.getByLabel("CIDR *").fill("10.30.70.0/24");
  await form.getByLabel(/matching group/).check();
  await form.getByRole("button", { name: "Add subnet" }).click();
  await expect(form).toHaveCount(0);
  await expect(rows(page).filter({ hasText: "Guests" })).toHaveCount(1);
  expect(saves.map((save) => save.url)).toEqual(["subnets", "subnets", "groups"]);
  expect(saves[2].body).toMatchObject({ name: "Guests", ip_range: "10.30.70.0/24" });
});

test("Edit changes the network", async ({ page }) => {
  const { saves } = await openPhone(page, { path: "/ipam#network-subnet-1" });
  await page.getByRole("button", { name: "Edit network" }).click();
  const form = page.getByRole("dialog", { name: "Edit subnet" });
  await form.getByLabel("Name *").fill("Server room");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(title(page)).toHaveText("Server room");
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ method: "PATCH", url: "1", body: { name: "Server room", cidr: "10.30.20.0/24" } });
});

test("someone who can only look gets no Add or Edit", async ({ page }) => {
  await openPhone(page, { role: "Viewer" });
  await expect(rows(page)).toHaveCount(5);
  await expect(page.getByRole("button", { name: "Add network" })).toHaveCount(0);
  await rows(page).filter({ hasText: "Servers" }).click();
  await expect(title(page)).toHaveText("Servers");
  await expect(page.getByRole("button", { name: "Edit network" })).toHaveCount(0);
});

test("an empty list and a failed load say so", async ({ page }) => {
  await openPhone(page, { subnetList: [], groupList: [] });
  await expect(page.locator(".phone-page")).toContainText("No networks yet.");
  await openPhone(page, { subnetList: "fail", path: "/ipam?again" });
  await expect(page.locator(".phone-page")).toContainText("Address ranges could not be loaded.");
  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("a wide window keeps the IPAM page", async ({ page }) => {
  await openPhone(page, { width: 1280 });
  await expect(page.locator(".ipam-workspace")).toBeVisible();
  await expect(title(page)).toHaveText("IPAM");
  await expect(page.locator(".phone-page")).toHaveCount(0);
});

for (const theme of ["light", "dark"]) for (const path of ["/ipam", "/ipam#network-subnet-1"]) for (const width of [320, 390]) {
  test(`${path} is easy to tap and read at ${width}px in ${theme}`, async ({ page }) => {
    await openPhone(page, { theme, width, path, subnetList: [subnets[0], subnet(2, "A-very-long-network-name-without-any-breaks-at-all", "2001:db8:abcd:0012::/64", { total_hosts: 65534 }), subnets[2]] });
    await expect(page.locator(".phone-page .phone-row").first()).toBeVisible();
    expect(await lookOver(page)).toEqual({ small: [], tiny: [], spills: [], sideways: 0 });
  });
}

for (const width of [320, 390]) for (const path of ["/vlans", "/ipam#internal"]) {
  test(`Back lines up with the title on ${path} at ${width}px`, async ({ page }) => {
    await openPhone(page, { width, path });
    await expect(back(page)).toBeVisible();
    await page.waitForTimeout(400);
    const middle = async (target: ReturnType<typeof title>) => { const box = (await target.boundingBox())!; return box.y + box.height / 2; };
    expect(Math.abs(await middle(back(page)) - await middle(title(page)))).toBeLessThan(3);
    expect(await page.locator(".app-topbar").evaluate((bar) => [...bar.querySelectorAll("button, label, strong")].filter((item) => item.getBoundingClientRect().right > innerWidth).length)).toBe(0);
  });
}

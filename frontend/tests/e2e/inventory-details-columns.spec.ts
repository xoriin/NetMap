import { expect, test, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const KEY = "netmap.inv_col_widths_v2";
const ALL = ["Device", "IP", "Device Type", "OS", "Status", "Latency", "VLAN / Group", "Location"];
const sites = [{ id: 1, name: "Head Office", color: "#14b8a6" }, { id: 2, name: "Branch Office", color: "#f97316" }];
const devices = [
  ["WLAN Controller", "192.168.100.100", "wireless", "Wireless", "AireOS 8.10", "online"],
  ["Core Switch A", "10.20.0.3", "switch", "Core", "IOS-XE 17.9", "online"],
  ["Reception PC", "10.20.30.41", "workstation", "Office", "Windows Server 2022", "offline"],
  ["Backup Server", "10.20.10.40", "server", "Servers", "Ubuntu 24.04", "offline"],
].map(([display_name, ip_address, device_type, topology_group, os, monitor_status], index) =>
  mockDevice({ id: index + 1, display_name, hostname: `host-${index}`, ip_address, device_type, topology_group, os, monitor_status, status: monitor_status, site_id: 1 + (index % 2), expected_status: index === 2 ? "offline" : "online" }));

async function open(page: Page, width: number, theme = "dark") {
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices);
  await setupMonitoringMocks(page);
  await page.route(/\/api\/v1\/monitoring\/devices\/\d+$/, (route) => route.fulfill({ status: 404, json: { detail: "Not monitored" } }));
  await page.route("**/api/v1/topology/sites", (route) => route.fulfill({ json: sites }));
  await page.addInitScript((mode) => localStorage.setItem("netmap.theme", mode), theme);
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/inventory");
  await expect(page.locator(".inventory-row")).toHaveCount(devices.length);
  await expect(page.getByTitle("expected offline")).toBeVisible();
}
const showDetails = async (page: Page) => {
  await page.getByRole("button", { name: "Open Core Switch A details" }).click();
  await expect(page.getByRole("complementary", { name: "Device overview" })).toBeVisible();
};
const headings = (page: Page) => page.locator(".inventory-table-header .inventory-sort-btn:visible").allInnerTexts().then((all) => all.map((text) => text.trim().toLowerCase()));
const without = (...hidden: string[]) => ALL.filter((name) => !hidden.includes(name)).map((name) => name.toLowerCase());
const widths = (page: Page) => page.locator(".inventory-table-header .inventory-th").evaluateAll((all) => all.map((cell) => Math.round(cell.getBoundingClientRect().width)));

const layout = (page: Page) => page.locator(".inventory-table").evaluate((table) => {
  const cut: string[] = [];
  for (const cell of table.querySelectorAll(".inventory-row > *, .inventory-table-header > *")) {
    if (!cell.checkVisibility()) continue;
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      const right = range.getBoundingClientRect().right;
      for (let node = walker.currentNode.parentElement; node && node !== cell.parentElement; node = node.parentElement) {
        if (right > node.getBoundingClientRect().right + 1 || node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== "visible") { cut.push(walker.currentNode.textContent!); break; }
      }
    }
  }
  const [header, row] = [".inventory-table-header", ".inventory-row"].map((name) => [...table.querySelector(name)!.children].filter((cell) => cell.checkVisibility()).map((cell) => Math.round(cell.getBoundingClientRect().left)));
  return { cut, sideways: table.scrollWidth - table.clientWidth, aligned: JSON.stringify(header) === JSON.stringify(row) };
});

for (const [width, hidden] of [[1280, ["OS", "Latency", "VLAN / Group", "Location"]], [1440, ["OS", "Latency", "Location"]], [1680, ["OS", "Location"]], [1920, ["OS"]], [2560, []]] as const) {
  test(`with details open at ${width}px the list keeps the columns that fit`, async ({ page }) => {
    await open(page, width);
    expect(await headings(page)).toEqual(without());
    await showDetails(page);
    expect(await headings(page)).toEqual(without(...hidden));
    expect(await layout(page)).toEqual({ cut: [], sideways: 0, aligned: true });
    await page.getByRole("button", { name: "Close device overview" }).click();
    expect(await headings(page)).toEqual(without());
  });
}

test("collapsing the sidebar gives the list room for another column", async ({ page }) => {
  await open(page, 1440);
  await showDetails(page);
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect.poll(() => headings(page)).toEqual(without("OS", "Location"));
  expect((await layout(page)).cut).toEqual([]);
});

test("your own column widths come back when details close", async ({ page }) => {
  const saved = [260, 140, 150, 170, 150, 90, 150, 160];
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [KEY, JSON.stringify(saved)]);
  await open(page, 1440);
  expect(await widths(page)).toEqual(saved);
  await showDetails(page);
  expect(await layout(page)).toEqual({ cut: [], sideways: 0, aligned: true });
  await expect(page.locator(".inventory-col-resize-handle:visible")).toHaveCount(0);
  await page.getByRole("button", { name: "Close device overview" }).click();
  expect(await widths(page)).toEqual(saved);
  expect(await page.evaluate((key) => localStorage.getItem(key), KEY)).toBe(JSON.stringify(saved));
});

test("a wide screen keeps your own column widths with details open", async ({ page }) => {
  const saved = [260, 140, 150, 170, 150, 90, 150, 160];
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [KEY, JSON.stringify(saved)]);
  await open(page, 2560);
  await showDetails(page);
  expect(await widths(page)).toEqual(saved);
  await expect(page.locator(".inventory-col-resize-handle:visible").first()).toBeVisible();
});

test("the panel shows what the list leaves out", async ({ page }) => {
  await open(page, 1280);
  await showDetails(page);
  const labels = (await page.locator(".inventory-device-sidebar dt").allInnerTexts()).map((text) => text.trim().toLowerCase());
  for (const name of ["os", "rtt", "vlan / group", "location"]) expect(labels).toContain(name);
});

test("a phone still shows its cards in full with details open", async ({ page }) => {
  await open(page, 390);
  await showDetails(page);
  await expect(page.locator(".inventory-row").first().getByText("Branch Office").or(page.locator(".inventory-row").first().getByText("Head Office"))).toBeVisible();
});

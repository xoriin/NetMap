import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockUser, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const DEVICES = [
  mockDevice({ id: 1, hostname: "Core switch", ip_address: "10.0.0.2", snmp_profile_id: 1 }),
  mockDevice({ id: 2, hostname: "Router", ip_address: "10.0.0.1" }),
  mockDevice({ id: 3, hostname: "Office switch", ip_address: "10.0.0.3", snmp_profile_id: 1 }),
  mockDevice({ id: 4, hostname: "Access point", ip_address: "10.0.0.4" }),
];

function neighbour(id: number, extra: Record<string, unknown>) {
  return {
    id, source_device_id: 1, local_port_index: id, local_port_id: `Port ${id}`, local_port_desc: null,
    remote_chassis_id: `02:00:00:00:00:0${id}`, remote_port_id: "eth0", remote_port_desc: null, remote_sys_name: null,
    remote_mgmt_addr: null, matched_device_id: null, linked: false, dismissed: false,
    last_seen: new Date(Date.now() - 120_000).toISOString(), created_at: "2026-12-27T00:00:00Z", ...extra,
  };
}

async function openLldp(page: Page, options: { stored?: boolean; user?: Record<string, unknown>; theme?: string } = {}) {
  const rows = [
    neighbour(1, { matched_device_id: 2, linked: true, remote_port_id: "igb1" }),
    neighbour(2, { matched_device_id: 3, remote_port_id: "Port 24" }),
    neighbour(5, { matched_device_id: 4 }),
    neighbour(6, { remote_sys_name: "cam-garage", remote_mgmt_addr: "10.0.0.41" }),
    neighbour(7, { dismissed: true }),
  ];
  const calls: string[] = [];
  const state = { stored: options.stored ?? true, scan: "ok" as "ok" | "error" };
  await setupCoreMocks(page);
  await setupTopologyMocks(page, DEVICES as never);
  if (options.user) await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, ...options.user } }));
  await page.route("**/api/v1/admin/snmp-profiles", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/lldp/**", (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/v1/lldp/", "");
    if (request.method() !== "GET") calls.push(`${request.method()} ${path}`);
    const id = Number(path.split("/")[1]);
    const row = rows.find((item) => item.id === id);
    if (path.startsWith("scan/")) {
      if (state.scan === "error") return route.fulfill({ json: { source_device_id: id, neighbours: [], error: "timed out" } });
      state.stored = true;
      return route.fulfill({ json: { source_device_id: id, neighbours: rows, error: null } });
    }
    if (path.endsWith("/create-link")) {
      row!.linked = true;
      return route.fulfill({ json: { relationship_id: 9, created: true } });
    }
    if (request.method() === "PATCH") {
      Object.assign(row!, request.postDataJSON());
      return route.fulfill({ json: row });
    }
    return route.fulfill({ json: state.stored ? rows : [] });
  });
  await page.addInitScript((theme) => localStorage.setItem("netmap.theme", theme), options.theme ?? "dark");
  await page.goto("/tools");
  await page.getByRole("tab", { name: "LLDP" }).click();
  return { calls, state };
}

const row = (page: Page, name: string) => page.locator(".lldp-table tbody tr").filter({ hasText: name });

test("the last scan is shown when you come back, with what each port leads to", async ({ page }) => {
  await openLldp(page);
  await expect(page.getByLabel("Switch or router").locator("option")).toHaveText(["Core switch (10.0.0.2)", "Office switch (10.0.0.3)"]);
  await expect(page.locator(".lldp-meta")).toHaveText("4 neighboursScanned 2m ago");
  await expect(row(page, "Router")).toContainText("Port 1Router10.0.0.1igb1On the map");
  await expect(row(page, "Router").getByRole("button")).toHaveCount(0);
  await expect(row(page, "cam-garage")).toContainText("10.0.0.41 · Not in NetMap");
  await expect(page.getByRole("button", { name: "Scan again" })).toBeVisible();
  await expect(page.locator(".tools-guide")).toContainText("How LLDP Works");
});

test("scanning fills the list, and an unanswered scan says so and keeps the last one", async ({ page }) => {
  const { calls, state } = await openLldp(page, { stored: false });
  await expect(page.getByText("Scan a switch to see what is plugged into each port.")).toBeVisible();
  await page.getByRole("button", { name: "Scan", exact: true }).click();
  await expect(page.locator(".lldp-table tbody tr")).toHaveCount(4);
  expect(calls).toEqual(["POST scan/1"]);
  await expect(page.locator(".tools-activity")).toContainText("4 neighbours");
  state.scan = "error";
  await page.getByRole("button", { name: "Scan again" }).click();
  await expect(page.locator(".tool-card").getByRole("alert")).toHaveText("Core switch did not answer. Check that SNMP is on and that its profile is right.");
  await expect(page.locator(".lldp-table tbody tr")).toHaveCount(4);
});

test("links are added one at a time or all at once", async ({ page }) => {
  const { calls } = await openLldp(page);
  await row(page, "Office switch").getByRole("button", { name: "Add link" }).click();
  await expect(row(page, "Office switch")).toContainText("On the map");
  await page.getByRole("button", { name: "Add 1 link to the map" }).click();
  await expect(row(page, "Access point")).toContainText("On the map");
  await expect(page.getByRole("button", { name: /to the map$/ })).toHaveCount(0);
  expect(calls).toEqual(["POST neighbours/2/create-link", "POST neighbours/5/create-link"]);
});

test("neighbours can be hidden and shown again", async ({ page }) => {
  const { calls } = await openLldp(page);
  await row(page, "cam-garage").getByRole("button", { name: "Hide this neighbour" }).click();
  await expect(row(page, "cam-garage")).toHaveCount(0);
  await page.getByRole("button", { name: "Show hidden (2)" }).click();
  await expect(row(page, "cam-garage")).toContainText("Hidden");
  await row(page, "cam-garage").getByRole("button", { name: "Show again" }).click();
  await expect(row(page, "cam-garage").getByRole("button", { name: "Add device" })).toBeVisible();
  expect(calls).toEqual(["PATCH neighbours/6", "PATCH neighbours/6"]);
});

test("adding a missing device fills in what the scan found and then offers the link", async ({ page }) => {
  await openLldp(page);
  let sent: Record<string, unknown> = {};
  await page.route("**/api/v1/topology/devices", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: mockDevice({ id: 9, hostname: "cam-garage", ip_address: "10.0.0.41" }) });
  });
  await row(page, "cam-garage").getByRole("button", { name: "Add device" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Add device" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(sent).toMatchObject({ ip_address: "10.0.0.41", mac_address: "02:00:00:00:00:06" });
  await expect(row(page, "cam-garage").getByRole("button", { name: "Add link" })).toBeVisible();
});

test("people without scan or edit rights can only look", async ({ page }) => {
  await openLldp(page, { user: { role: "Viewer", permissions: ["tools_passive"] } });
  await expect(page.locator(".lldp-table tbody tr")).toHaveCount(4);
  await expect(page.locator(".tool-card").getByRole("button", { name: /Scan|Add|Hide this/ })).toHaveCount(0);
});

test("all eight tabs fit at normal desktop width, and phones get cards", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLldp(page);
  expect(await page.locator(".tools-nav").evaluate((nav) => nav.scrollWidth - nav.clientWidth)).toBeLessThanOrEqual(0);
  const clipped = () => page.locator(".tools-nav-label").evaluateAll((labels) => labels.filter((l) => l.scrollWidth > l.clientWidth + 1).length);
  expect(await clipped()).toBe(0);
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator(".lldp-table thead")).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await clipped()).toBe(0);
});

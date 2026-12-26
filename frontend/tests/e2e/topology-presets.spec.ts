import { expect, test } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

for (const [theme, width] of [["light", 1440], ["slate", 820], ["zinc", 390]] as const) {
  test(`whole-map presets preserve inventory groups and support undo in ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(style => {
      localStorage.setItem("netmap.theme", style === "light" ? "light" : "dark");
      localStorage.setItem("netmap.dark_style", style);
    }, theme);
    await setupCoreMocks(page);
    const devices = Array.from({ length: 12 }, (_, i) => mockDevice({
      id: i + 1, hostname: `node-${i}`, ip_address: `10.0.0.${i + 1}`, topology_group: "Original",
      vlan_id: i % 2 ? "10" : "20", subnet: "10.0.0.0/24", device_type: i % 2 ? "Switch" : null,
      monitor_status: "offline", expected_status: i % 2 ? "offline" : "online",
    }));
    await setupTopologyMocks(page, devices, []);
    await page.goto("/topology");
    const headers = page.locator(".topology-group-header__identity");
    await expect(headers).toHaveText("Original");
    const arrange = async (key: string) => {
      const select = page.getByLabel("Arrange whole map");
      if (!await select.isVisible()) await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
      await expect(select).toBeVisible();
      expect(await select.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(width);
      await select.selectOption(key);
      await page.keyboard.press("Escape");
    };
    await arrange("vlan");
    await expect(headers).toHaveCount(2);
    await expect(headers.filter({ hasText: "VLAN 10" })).toBeVisible();
    await page.locator(".topo-pathbar").getByRole("button", { name: "Undo" }).click();
    await expect(headers).toHaveText("Original");
    await arrange("type");
    await expect(headers.filter({ hasText: "Unassigned" })).toBeVisible();
    await arrange("location");
    await expect(headers).toHaveText("Location · Unassigned");
    await arrange("subnet");
    await expect(headers).toHaveText("Subnet · 10.0.0.0/24");
    await arrange("health");
    await expect(headers.filter({ hasText: "· Healthy" })).toBeVisible();
    await expect(headers.filter({ hasText: "· Unhealthy" })).toBeVisible();
    await page.reload();
    await expect(headers).toHaveCount(2);
    await arrange("hierarchy");
    await expect(headers).toHaveText("Original");
  });
}

test("a named preset restores the saved boxes and coordinates without editing inventory", async ({ page }) => {
  await setupCoreMocks(page);
  await setupTopologyMocks(page, [1, 2, 3, 4].map(id => mockDevice({
    id, hostname: `router-${id}`, site_id: id % 2 + 1, topology_group: "Routers",
  })));
  await page.route("**/api/v1/topology/sites*", route => route.fulfill({ json: [
    { id: 1, name: "East" }, { id: 2, name: "West" },
  ] }));
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() !== "GET" && request.url().includes("/topology/")) writes.push(new URL(request.url()).pathname);
  });
  const layouts = new Map<string, unknown>();
  await page.route("**/api/v1/topology/layouts", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: [...layouts.values()] });
    const layout = { ...route.request().postDataJSON(), id: layouts.size + 1, updated_at: new Date().toISOString() };
    layouts.set(layout.name, layout);
    return route.fulfill({ json: layout });
  });
  await page.goto("/topology");
  const headers = page.locator(".topology-group-header__identity");
  await expect(headers).toHaveText("Routers");
  const arrange = async (key: string) => {
    await page.locator(".topology-toolbar--ribbon").getByRole("button", { name: "Display" }).click();
    await page.getByLabel("Arrange whole map").selectOption(key);
    await page.keyboard.press("Escape");
  };
  const open = page.getByRole("button", { name: "Layouts", exact: true });
  await arrange("location");
  await expect(headers.filter({ hasText: "East" })).toBeVisible();
  await expect(headers.filter({ hasText: "West" })).toBeVisible();
  const positions = () => page.evaluate(() => JSON.parse(localStorage.getItem("netmap.topology-layout.v3.1") ?? "{}")["device-1"]);
  const before = await positions();
  expect(before).toBeDefined();
  await open.click();
  await page.getByPlaceholder("e.g. Rack overview").fill("Offices");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Offices", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await arrange("hierarchy");
  await expect(headers).toHaveText("Routers");
  await open.click();
  await page.getByRole("button", { name: "Load", exact: true }).click();
  await expect(headers.filter({ hasText: "East" })).toBeVisible();
  expect(await positions()).toEqual(before);
  expect([...new Set(writes)]).toEqual(["/api/v1/topology/layouts"]);
});

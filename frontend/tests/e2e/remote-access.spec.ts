import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { setupExternalIps } from "./helpers/external-ip";
import { mockDevice, mockMonitoringDevice, mockUser, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const base = { id: 7, display_name: "Lab NAS", hostname: "nas", ip_address: "192.168.1.40" };
const access = { ssh: false, ssh_username: null, ssh_port: 22, rdp: false, rdp_username: null, rdp_port: 3389 };

async function openDevice(page: Page, values: Record<string, unknown>, { role = "SuperAdmin", open = {} as { ssh?: boolean; rdp?: boolean } } = {}) {
  const patches: Record<string, unknown>[] = [];
  const checks: string[] = [];
  const device = mockDevice({ ...base, ...values });
  await setupExternalIps(page, {
    theme: "dark", devices: [device], beforeGoto: async (page) => {
      if (role !== "SuperAdmin") await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, role, effective_permissions: [] } }));
      await page.route("**/api/v1/topology/devices/*/security-events?*", (route) => route.fulfill({
        json: { device_id: 7, window_hours: 24, blocked_count: 0, passed_count: 0, total_count: 0, last_seen_event_time: null, events: [] },
      }));
      await page.route("**/api/v1/topology/devices/7/remote-ports", (route) => {
        checks.push(route.request().url());
        return route.fulfill({ json: { ssh: false, rdp: false, ...open } });
      });
      await page.route(/\/api\/v1\/monitoring\/devices\/\d+$/, (route) => route.fulfill({ json: mockMonitoringDevice({ device_id: 7, ...base }) }));
      await page.route(/\/api\/v1\/topology\/devices\/7$/, (route) => {
        if (route.request().method() === "PATCH") patches.push(route.request().postDataJSON());
        return route.fulfill({ json: { ...device, ...(patches.at(-1) ?? {}) } });
      });
    },
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } });
  });
  await page.goto("/inventory#devices");
  const phone = page.viewportSize()!.width <= 760;
  await page.locator(phone ? ".phone-device" : '[aria-label="Open Lab NAS details"]').click();
  const row = page.locator(".inventory-device-sidebar").locator('dt:has-text("Connect") + dd');
  return { patches, checks, row };
}

const settings = (page: Page) => page.getByRole("button", { name: "Remote access", exact: true });

const copied = (page: Page) => page.evaluate(() => (window as unknown as { copied: string }).copied);

async function rdpFile(page: Page, row: ReturnType<Page["locator"]>) {
  const [download] = await Promise.all([page.waitForEvent("download"), row.getByRole("button", { name: "RDP" }).click()]);
  return { name: download.suggestedFilename(), text: await readFile((await download.path())!, "utf8") };
}

test("an open SSH port offers SSH and a command to copy", async ({ page }) => {
  const { row } = await openDevice(page, {}, { open: { ssh: true } });
  await expect(row.getByRole("link", { name: "SSH" })).toHaveAttribute("href", "ssh://192.168.1.40");
  await expect(row.getByRole("button", { name: "RDP" })).toHaveCount(0);
  await row.getByRole("button", { name: "Copy SSH command" }).click();
  expect(await copied(page)).toBe("ssh 192.168.1.40");
});

test("an open RDP port downloads a Remote Desktop file without a password", async ({ page }) => {
  const { row } = await openDevice(page, {}, { open: { rdp: true } });
  await expect(row.getByRole("button", { name: "RDP" })).toBeVisible();
  await expect(row.getByRole("link", { name: "SSH" })).toHaveCount(0);
  const file = await rdpFile(page, row);
  expect(file.name).toBe("Lab-NAS.rdp");
  expect(file.text).toBe("full address:s:192.168.1.40:3389\r\nprompt for credentials:i:1\r\n");
});

test("both open ports show both buttons", async ({ page }) => {
  const { row } = await openDevice(page, {}, { open: { ssh: true, rdp: true } });
  await expect(row.getByRole("link", { name: "SSH" })).toBeVisible();
  await expect(row.getByRole("button", { name: "RDP" })).toBeVisible();
});

test("a button turned on in the settings stays hidden while its port is closed", async ({ page }) => {
  const { checks, row } = await openDevice(page, { remote_access: { ...access, ssh: true, rdp: true } }, { open: { rdp: true } });
  await expect(row.getByRole("button", { name: "RDP" })).toBeVisible();
  await expect(row.getByRole("link", { name: "SSH" })).toHaveCount(0);
  expect(checks).toHaveLength(1);
});

test("no open port means no Connect line, and the settings are below", async ({ page }) => {
  const { checks, row } = await openDevice(page, { os: "Debian 13" });
  await expect(settings(page)).toBeVisible();
  await expect.poll(() => checks.length).toBe(1);
  await expect(row).toHaveCount(0);
});

test("saved usernames and ports are used", async ({ page }) => {
  const { row } = await openDevice(page, {
    remote_access: { ssh: true, ssh_username: "admin", ssh_port: 2222, rdp: true, rdp_username: "CORP\\rhys", rdp_port: 3390 },
  }, { open: { ssh: true, rdp: true } });
  await expect(row.getByRole("link", { name: "SSH" })).toHaveAttribute("href", "ssh://admin@192.168.1.40:2222");
  await row.getByRole("button", { name: "Copy SSH command" }).click();
  expect(await copied(page)).toBe("ssh -p 2222 admin@192.168.1.40");
  expect((await rdpFile(page, row)).text).toBe("full address:s:192.168.1.40:3390\r\nusername:s:CORP\\rhys\r\nprompt for credentials:i:1\r\n");
});

test("a device monitored by hostname connects by hostname", async ({ page }) => {
  const { row } = await openDevice(page, { monitor_target: "hostname", monitor_hostname: "nas.home.arpa" }, { open: { ssh: true } });
  await expect(row.getByRole("link", { name: "SSH" })).toHaveAttribute("href", "ssh://nas.home.arpa");
});

test("IPv6 addresses are bracketed only where needed", async ({ page }) => {
  const { row } = await openDevice(page, { ip_address: "fd00::5", remote_access: { ...access, ssh: true, rdp: true } }, { open: { ssh: true, rdp: true } });
  await expect(row.getByRole("link", { name: "SSH" })).toHaveAttribute("href", "ssh://[fd00::5]");
  await row.getByRole("button", { name: "Copy SSH command" }).click();
  expect(await copied(page)).toBe("ssh fd00::5");
  expect((await rdpFile(page, row)).text).toContain("full address:s:[fd00::5]:3389\r\n");
});

test("a device on another port is set up in the popup", async ({ page }) => {
  const open = { ssh: false };
  const { checks, patches, row } = await openDevice(page, {}, { open });
  await settings(page).click();
  const form = page.getByRole("dialog", { name: "Remote access" });
  await expect(form.getByLabel("SSH username")).toHaveCount(0);
  await form.getByLabel("SSH", { exact: true }).check();
  await form.getByLabel("SSH username").fill("-oProxyCommand=calc");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toBeVisible();
  expect(patches).toHaveLength(0);

  await form.getByLabel("SSH username").fill("admin");
  await form.getByLabel("SSH port").fill("2222");
  await expect.poll(() => checks.length).toBe(1);
  open.ssh = true;
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toHaveCount(0);
  expect(patches[0].remote_access).toEqual({ ...access, ssh: true, ssh_username: "admin", ssh_port: 2222 });
  await expect(row.getByRole("link", { name: "SSH" })).toHaveAttribute("href", "ssh://admin@192.168.1.40:2222");
});

test("a button for an open port can be turned off", async ({ page }) => {
  const { patches, row } = await openDevice(page, {}, { open: { ssh: true } });
  await row.getByRole("button", { name: "Remote access settings" }).click();
  const form = page.getByRole("dialog", { name: "Remote access" });
  await expect(form.getByLabel("SSH", { exact: true })).toBeChecked();
  await form.getByLabel("SSH username").fill("bad name");
  await form.getByLabel("SSH", { exact: true }).uncheck();
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(settings(page)).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(patches[0].remote_access).toEqual(access);
});

test("other edits keep the saved settings", async ({ page }) => {
  const saved = { ...access, ssh: true, ssh_username: "admin" };
  const { patches } = await openDevice(page, { remote_access: saved });
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0].remote_access).toEqual(saved);
});

for (const host of ["192.168.1.40;calc", "-oProxyCommand=calc", "a b", "nas\r\nalternate shell:s:calc"]) {
  test(`an unsafe address gets no buttons: ${JSON.stringify(host)}`, async ({ page }) => {
    const { row } = await openDevice(page, { ip_address: host, remote_access: { ...access, ssh: true, rdp: true } }, { open: { ssh: true, rdp: true } });
    await expect(settings(page)).toBeVisible();
    await expect(row).toHaveCount(0);
  });
}

test("someone who can only view connects but cannot change settings", async ({ page }) => {
  const { row } = await openDevice(page, {}, { role: "Viewer", open: { ssh: true } });
  await expect(row.getByRole("link", { name: "SSH" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Remote access settings" })).toHaveCount(0);
});

test("someone who can only view sees no Connect line when no port is open", async ({ page }) => {
  const { row } = await openDevice(page, {}, { role: "Viewer" });
  await expect(page.locator('dt:has-text("Monitored by")')).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(settings(page)).toHaveCount(0);
});

test("the buttons stay inside the panel on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { row } = await openDevice(page, { remote_access: { ...access, ssh: true, rdp: true } }, { open: { ssh: true, rdp: true } });
  await expect(row.getByRole("button", { name: "RDP" })).toBeVisible();
  const panel = (await page.locator(".inventory-device-sidebar").boundingBox())!;
  const last = (await row.getByRole("button", { name: "Remote access settings" }).boundingBox())!;
  expect(panel.x + panel.width - (last.x + last.width)).toBeGreaterThanOrEqual(8);
});

test("Topology shows the same line, and a clone keeps the settings", async ({ page }) => {
  const saved = { ...access, ssh: true, ssh_username: "admin" };
  const device = mockDevice({ ...base, topology_group: "Core" });
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  await setupCoreMocks(page);
  await setupTopologyMocks(page, [device], []);
  await page.route(/\/api\/v1\/topology\/devices(\/7)?$/, (route) => {
    const method = route.request().method();
    if (method === "GET") return route.fallback();
    sent.push({ method, body: route.request().postDataJSON() });
    if (method === "PATCH") Object.assign(device, route.request().postDataJSON(), { topology_group: "Core" });
    return route.fulfill({ json: { ...device, id: method === "POST" ? 8 : 7 } });
  });
  await page.route("**/api/v1/topology/devices/7/remote-ports", (route) => route.fulfill({ json: { ssh: sent.length > 0, rdp: false } }));
  await page.goto("/topology");
  await page.locator(".topo-stat-btn--devices").click();
  await page.locator(".topo-entity-row .topo-entity-name", { hasText: "Lab NAS" }).click();
  const panel = page.locator(".topology-details-panel");
  const row = panel.locator('dt:has-text("Connect") + dd');
  await panel.getByRole("button", { name: "Remote access", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Remote access" });
  await form.getByLabel("SSH", { exact: true }).check();
  await form.getByLabel("SSH username").fill("admin");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(row.getByRole("link", { name: "SSH" })).toHaveAttribute("href", "ssh://admin@192.168.1.40");
  expect(sent[0]).toMatchObject({ method: "PATCH", body: { remote_access: saved } });

  await panel.getByRole("button", { name: "Clone" }).click();
  const clone = page.getByRole("dialog", { name: "Clone device" });
  await clone.getByLabel("IP address", { exact: true }).fill("192.168.1.41");
  await clone.getByRole("button", { name: "Add device" }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toMatchObject({ method: "POST", body: { remote_access: saved } });
});

import type { Page } from "@playwright/test";
import { mockDevice, mockRelationship, mockUser, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./api-mocks";
import { setupExternalIps } from "./external-ip";

type Popup = { name: string; at: string; open: (page: Page) => Promise<void>; cancel?: string };

const button = (name: string | RegExp) => (page: Page) => page.getByRole("button", { name }).first().click();
const menu = (item: string | RegExp) => async (page: Page) => {
  await page.getByRole("button", { name: "More ways to add" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};

/** Every form popup, and how to open it. */
export const FORM_POPUPS: Popup[] = [
  { name: "Add device", at: "/inventory", open: button(/^(\+ )?Device$|^Add device$/) },
  { name: "Edit monitoring", at: "/inventory", open: async (page) => {
    await page.getByRole("button", { name: "Open router-01 details" }).click();
    await page.locator('dt:has-text("Monitored by") + dd').dblclick();
  } },
  { name: "Remote access", at: "/inventory", open: async (page) => {
    await page.getByRole("button", { name: "Open router-01 details" }).click();
    await page.locator('dt:has-text("Connect") + dd').getByRole("button", { name: "Set up" }).click();
    await page.getByRole("dialog", { name: "Remote access" }).getByLabel("SSH", { exact: true }).check();
  } },
  { name: "Scan", at: "/inventory", open: menu("Scan the network") },
  { name: "Add cloud asset", at: "/inventory#cloud-assets", open: button(/^(Add )?cloud asset$|^Add asset$|^Asset$/i) },
  { name: "Add link", at: "/topology", open: menu(/link/i) },
  { name: "Add subnet", at: "/ipam", open: button(/subnet$/i) },
  { name: "Reserve IP", at: "/ipam", open: button(/^Reserve/) },
  { name: "Add external IP", at: "/ipam#external", open: button(/^Add (external IP|address)/i) },
  { name: "New group", at: "/vlans", open: button("New group") },
  { name: "New location", at: "/locations", open: button("New location") },
  { name: "Port monitoring", at: "/monitoring", open: button("Ports"), cancel: "Close" },
  { name: "Add endpoint", at: "/monitoring#endpoints", open: button("Add endpoint") },
  { name: "New status page", at: "/monitoring#status-pages", open: button(/^New (status )?page$/) },
  { name: "Save search", at: "/security", open: button("Save search") },
  { name: "Encrypted backup", at: "/admin#system", open: button("Download encrypted backup") },
  { name: "Add user", at: "/admin#users", open: button("Add user") },
  { name: "Add SNMP profile", at: "/admin#credentials", open: button(/^Add( SNMP)? profile$/) },
  { name: "Add notification method", at: "/admin#notifications", open: button("Add method") },
  { name: "Create API key", at: "/profile", open: button(/^(Create|New).*key$/i) },
  { name: "Set up 2FA", at: "/profile", open: (page) => page.getByRole("button", { name: "Set up", exact: true }).first().click() },
  { name: "Saved layouts", at: "/topology", open: async (page) => {
    await page.getByRole("button", { name: /^Layout/ }).first().click();
    const item = page.getByRole("menuitem", { name: /layouts/i });
    if (await item.count()) await item.first().click();
  } },
];

const adminSettings = {
  app_name: "NetMap", login_message: "", announcement: "", support_email: "", support_url: "",
  live_ping_enabled: true, monitor_interval_seconds: 120, idle_timeout_minutes: 15,
  active_network_public_targets_enabled: false, ip_reservation_default_expiry_enabled: true,
  ip_reservation_reminder_enabled: false, ip_reservation_reminder_days: 3, ip_reservation_reminder_channels: [],
  backup_schedule_enabled: true, backup_schedule_interval_hours: 24, backup_retention_count: 7,
};

export async function setupPopupMocks(page: Page, theme: "light" | "dark") {
  const devices = [mockDevice(), mockDevice({ id: 2, hostname: "switch-01", ip_address: "192.168.1.2" })];
  await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
  for (const path of ["syslog/status", "system/diagnostics", "admin/email-branding"]) {
    await page.route(`**/api/v1/${path}`, (route) => route.fulfill({ status: 503, json: { detail: "Unavailable" } }));
  }
  await page.route("**/api/v1/admin/settings", (route) => route.fulfill({ json: adminSettings }));
  await page.addInitScript((value) => localStorage.setItem("netmap.theme", value), theme);
  await setupCoreMocks(page);
  await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, email: "user@example.com", avatar_data: null, auth_source: "local", has_local_password: true, totp_enabled: false, totp_required: false, recovery_codes_remaining: 0 } }));
  await setupTopologyMocks(page, devices, [mockRelationship()]);
  await setupInventoryMocks(page, devices);
  await setupExternalIps(page, { devices, theme });
  await setupMonitoringMocks(page);
}

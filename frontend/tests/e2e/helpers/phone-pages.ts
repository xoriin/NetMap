import type { Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, mockUser, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./api-mocks";

const make = (id: number, display_name: string, ip_address: string, topology_group: string, down = false) => mockDevice({
  id, display_name, hostname: `host-${id}`, ip_address, topology_group, topology_group_id: null,
  status: down ? "offline" : "online", monitor_status: down ? "offline" : "online", expected_status: "online",
});
export const devices = [
  make(1, "NAS-01", "10.30.20.6", "Servers"), make(2, "Mail", "10.30.20.7", "Servers", true),
  make(3, "Stray", "10.30.20.200", "Somewhere else"), make(4, "Rhys-PC", "10.30.10.11", "Home"), make(5, "Cam", "10.30.60.2", "Cameras"),
];
const when = "2026-08-01T00:00:00Z";
export const subnet = (id: number, name: string, cidr: string, over: object = {}) => ({
  id, name, cidr, description: null, vlan_id: null, site_id: null, gateway: null, dhcp_start: null, dhcp_end: null, dns_servers: null, notes: null, created_at: when, updated_at: when,
  total_hosts: 254, used: 12, free: 242, utilization: 12 / 254, device_count: 2, dhcp_count: 0, reservation_count: 0, ...over,
});
const group = (id: number, name: string, over: object = {}) => ({
  id, name, display_name: null, vlan_id: null, ip_range: null, gateway: null, dhcp_start: null, dhcp_end: null, dns_servers: null, description: null, color: "#14b8a6", kind: "network", provider: null, created_at: when, updated_at: when, ...over,
});
export const subnets = [
  subnet(1, "Servers", "10.30.20.0/24", { gateway: "10.30.20.1", dhcp_start: "10.30.20.100", dhcp_end: "10.30.20.150" }),
  subnet(2, "Home LAN", "10.30.10.0/24", { vlan_id: "10" }),
  subnet(3, "Lab", "192.168.50.0/24"),
];
const groups = [
  group(11, "Servers", { vlan_id: "20", ip_range: "10.30.20.0/24", dns_servers: "10.30.20.1, 1.1.1.1" }),
  group(12, "Home", { vlan_id: "10" }),
  group(13, "Cameras", { vlan_id: "60", ip_range: "10.30.60.0/24", gateway: "10.30.60.1" }),
  group(14, "AWS", { kind: "cloud", provider: "Amazon" }),
];

type Options = { theme?: string; width?: number; path?: string; role?: string; subnetList?: typeof subnets | "fail"; groupList?: typeof groups };
export async function openPhone(page: Page, { theme = "dark", width = 390, path = "/ipam", role, subnetList = subnets, groupList = groups }: Options = {}) {
  const saves: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const list = subnetList === "fail" ? [] : [...subnetList];
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await setupCoreMocks(page);
  if (role) await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { ...mockUser, role, effective_permissions: [] } }));
  await setupTopologyMocks(page, devices);
  await setupInventoryMocks(page, devices);
  await page.route("**/api/v1/topology/graph", (route) => route.fulfill({ json: { devices, relationships: [] } }));
  await setupMonitoringMocks(page, devices.map((device) => mockMonitoringDevice({
    device_id: device.id, status: device.monitor_status, avg_rtt_24h: 1.62, down_since: device.monitor_status === "offline" ? new Date(Date.now() - 75 * 60_000).toISOString() : null,
  })));
  await page.route("**/api/v1/topology/devices/favourites", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/topology/groups", (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: groupList });
    saves.push({ method: "POST", url: "groups", body: route.request().postDataJSON() });
    return route.fulfill({ json: groupList[0] });
  });
  for (const path of ["conflicts", "dhcp-leases", "reservations", "external/addresses"]) await page.route(`**/api/v1/ipam/${path}`, (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/ipam/external/migration-report", (route) => route.fulfill({ json: null }));
  await page.route("**/api/v1/admin/cloud-providers", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/ipam/summary", (route) => route.fulfill({ json: { subnet_count: 3, total_hosts: 762, used: 36, free: 726, utilization: 0.05, conflict_count: 0, dhcp_lease_count: 0, reservation_count: 0 } }));
  await page.route("**/api/v1/ipam/subnets/*/addresses", (route) => route.fulfill({ json: [] }));
  await page.route(/\/api\/v1\/ipam\/subnets(\/\d+)?$/, (route) => {
    const request = route.request();
    if (request.method() === "GET") return subnetList === "fail" ? route.fulfill({ status: 500, json: { detail: "nope" } }) : route.fulfill({ json: list });
    const body = request.postDataJSON();
    saves.push({ method: request.method(), url: request.url().split("/").pop()!, body });
    if (body.cidr === "bad") return route.fulfill({ status: 400, json: { detail: "That is not a range" } });
    if (request.method() === "POST") list.push(subnet(9, body.name, body.cidr));
    else list.splice(list.findIndex((item) => item.id === Number(request.url().split("/").pop())), 1, { ...list[0], ...body });
    return route.fulfill({ json: list.at(-1) });
  });
  await page.addInitScript((mode) => localStorage.setItem("netmap.theme", mode), theme);
  await page.goto(path);
  return { saves };
}
export const title = (page: Page) => page.locator(".app-topbar-copy strong");
export const back = (page: Page) => page.getByRole("button", { name: "Back" });
export const bar = (page: Page) => page.getByRole("navigation", { name: "Primary navigation" });

export async function lookOver(page: Page) {
  return page.evaluate(() => {
    const small: string[] = [], tiny: string[] = [], spills: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(".phone-page :is(a, button), .phone-topbar button")) {
      const box = element.getBoundingClientRect();
      if (box.width && (box.height < 43.5 || box.width < 43.5)) small.push(`${element.textContent} ${box.width}x${box.height}`);
    }
    for (const element of document.querySelectorAll<HTMLElement>(".phone-page *")) {
      if (parseFloat(getComputedStyle(element).fontSize) < 12) tiny.push(element.className);
      if (element.getBoundingClientRect().right > innerWidth) spills.push(element.className);
    }
    return { small, tiny, spills, sideways: document.documentElement.scrollWidth - innerWidth };
  });
}

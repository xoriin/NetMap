import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";
import { setupExternalIps } from "./helpers/external-ip";

const iso = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
const sites = [1, 2].map((id) => ({ id, name: `site-${id}`, display_name: `Site ${id}`, description: "Office", address: null, color: null, created_at: iso(500), updated_at: iso(5) }));
const groups = [1, 2, 3].map((id) => ({ id, name: `Group ${id}`, display_name: `Group ${id}`, vlan_id: `${id * 10}`, ip_range: `10.30.${id * 10}.0/24`, gateway: null, dns_servers: null, description: "", color: null }));
const devices = Array.from({ length: 9 }, (_, i) => mockDevice({ id: i + 1, display_name: `Device ${i + 1}`, device_type: ["router", "server", "access_point"][i % 3], topology_group: `Group ${(i % 3) + 1}`, site_id: (i % 2) + 1 }));
const lists = ["admin/notification-profiles", "status-pages", "status-pages/incidents", "status-pages/maintenance", "alerts/deliveries*", "alerts/rules", "exports/scheduled-backups", "syslog/searches", "tools/snmp/profiles**"];

async function open(page: Page, path: string, width: number) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/v1/**", (route) => route.fulfill({ json: /summary|status|settings|version|analysis|whats-new|overview|health|stats|policy|config/.test(route.request().url()) ? {} : [] }));
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, []);
  await setupInventoryMocks(page, devices);
  await setupMonitoringMocks(page, devices.map((device) => mockMonitoringDevice({ device_id: device.id, display_name: device.display_name })));
  await page.route("**/api/v1/topology/sites*", (route) => route.fulfill({ json: sites }));
  await page.route("**/api/v1/topology/groups*", (route) => route.fulfill({ json: groups }));
  for (const path_ of lists) await page.route(`**/api/v1/${path_}`, (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/exports/uptime?*", (route) => route.fulfill({ json: { start: iso(720), end: iso(0), total: 0, rows: [], groups: [], sites: [], vlans: [] } }));
  await page.route("**/api/v1/exports/summary", (route) => route.fulfill({ json: { inventory_rows: 1, firewall_events: 0, exports_last_30_days: 0, last_export_at: null, last_export_type: null, last_export_detail: null } }));
  await page.route("**/api/v1/syslog/status", (route) => route.fulfill({ json: { enabled: true, udp_enabled: true, tcp_enabled: false, tls_enabled: false, udp_port: 1514, tcp_port: 1514, tls_port: 6514, retention_days: 7, allowlist_enabled: false, total_events: 0, received_packets: 0, stored_events: 0, dropped_unparsed: 0, denied_senders: 0 } }));
  await page.route("**/api/v1/syslog/events*", (route) => route.fulfill({ json: { retention_days: 7, total: 0, offset: 0, limit: 100, events: [] } }));
  await page.route("**/api/v1/admin/email-branding", (route) => route.fulfill({ json: { email_brand_theme: "login_banner", email_brand_name: "", email_brand_accent: "#1d9ab0", email_brand_logo: "", email_brand_footer: "", email_brand_url: "", email_brand_show_support: true } }));
  await page.route("**/api/v1/admin/role-permissions", (route) => route.fulfill({ json: { permissions: [], roles: {} } }));
  await page.route("**/api/v1/tools/logs**", (route) => route.fulfill({ json: { entries: [], order: "desc", count: 0, has_more: false, next_since_id: 0, next_before_id: null, oldest_id: null, latest_id: null, capacity: 5000, dropped: 0, wrapped: false, gap: false, sources: [], loggers: [], levels: ["INFO"] } }));
  if (path === "/ipam#external") await setupExternalIps(page, { theme: "dark" });
  await page.setViewportSize({ width, height: 1000 });
  await page.goto(path);
  await expect(page.locator(".workspace .nm-app-panel").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(".workspace .nm-skeleton-workspace")).toHaveCount(0);
}

/** Outermost cards on the page, relative to the workspace, and the space to the next card right and below. */
function measure(page: Page) {
  return page.evaluate(() => {
    const workspace = document.querySelector(".workspace")!;
    const frame = workspace.getBoundingClientRect();
    const cards: { name: string; left: number; right: number; top: number; bottom: number }[] = [];
    const walk = (node: Element) => {
      const style = getComputedStyle(node);
      const box = node.getBoundingClientRect();
      if (style.display === "none" || style.position === "fixed" || node.matches("[role=tablist], .nm-workspace-stage")) return;
      if (parseFloat(style.borderTopWidth) > 0 && parseFloat(style.borderLeftWidth) > 0 && box.width > 60 && box.height > 24) {
        cards.push({ name: [...node.classList].slice(0, 3).join("."), left: box.left - frame.left, right: box.right - frame.left, top: box.top, bottom: box.bottom });
        return;
      }
      for (const child of node.children) walk(child);
    };
    for (const child of workspace.children) walk(child);
    const gaps: string[] = [];
    const sizes = new Set<number>();
    for (const a of cards) {
      const below = cards.filter((b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 20 && b.top >= a.bottom - 1).sort((x, y) => x.top - y.top)[0];
      const beside = cards.filter((b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 10 && b.left >= a.right - 1).sort((x, y) => x.left - y.left)[0];
      for (const [gap, b] of [[below && below.top - a.bottom, below], [beside && beside.left - a.right, beside]] as const) {
        if (!b || gap! > 40) continue;
        sizes.add(Math.round(gap!));
        gaps.push(`${Math.round(gap!)} ${a.name} > ${b.name}`);
      }
    }
    return { width: frame.width, left: Math.min(...cards.map((c) => c.left)), right: frame.width - Math.max(...cards.map((c) => c.right)), top: Math.min(...cards.map((c) => c.top)) - frame.top, sizes: [...sizes], gaps };
  });
}

const pages = [
  "/overview#charts", "/inventory#devices", "/inventory#cloud-assets", "/monitoring#devices", "/monitoring#endpoints", "/monitoring#status-pages",
  "/locations", "/vlans", "/ipam#internal", "/ipam#external", "/security", "/tools", "/exports", "/profile",
  "/admin#system", "/admin#users", "/admin#security", "/admin#devices-icons", "/admin#credentials", "/admin#automation", "/admin#alerts", "/admin#notifications", "/admin#groups", "/admin#logs",
];

for (const path of pages) for (const [width, gutter, gap] of [[1920, 24, 16], [1440, 24, 16], [390, 12, 12]] as const) {
  // Phones show Inventory devices as their own full-screen list.
  if (path === "/inventory#devices" && width === 390) continue;
  test(`${path} keeps one margin and one gap at ${width}px`, async ({ page }) => {
    await open(page, path, width);
    const found = await measure(page);
    expect({ left: Math.round(found.left), right: Math.round(found.right), top: Math.round(found.top) }).toEqual({ left: gutter, right: gutter, top: gutter });
    expect(found.gaps.filter((entry) => !entry.startsWith(`${gap} `))).toEqual([]);
  });
}

for (const path of pages) {
  test(`${path} starts panel titles and their content on the same line`, async ({ page }) => {
    await open(page, path, 1600);
    const insets = await page.locator(".workspace .nm-app-panel-header").evaluateAll((headers) => headers.filter((header) => header.getBoundingClientRect().width > 0).map((header) => {
      const style = getComputedStyle(header);
      return `${style.paddingLeft} ${style.paddingRight}`;
    }));
    expect(new Set(insets)).toEqual(new Set(["16px 16px"]));
    const bodies = await page.locator(".workspace :is(.nm-chart-body, .nm-event-list):not(.nm-hero-visual *)").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).paddingLeft));
    expect(bodies.filter((value) => !["0px", "16px", "32px"].includes(value))).toEqual([]);
  });
}

const edge = (page: Page, selector: string, side: "left" | "right" = "left") => page.locator(selector).first().evaluate((node, which) => node.getBoundingClientRect()[which], side);

test("dismiss buttons on alert bars have a visible border", async ({ page }) => {
  await open(page, "/overview#charts", 1440);
  const offline = devices.map((device) => ({ ...device, status: "offline" })) as typeof devices;
  await setupTopologyMocks(page, offline, []);
  await setupMonitoringMocks(page, offline.map((device) => mockMonitoringDevice({ device_id: device.id, display_name: device.display_name, status: "offline" } as never)));
  await page.reload();
  const dismiss = page.locator(".dash-alert-dismiss").first();
  await expect(dismiss).toHaveCSS("border-top-style", "solid");
  await expect(dismiss).toHaveCSS("border-top-width", "1px");
});

for (const width of [1920, 1440, 1280]) {
  test(`Overview's top row and the pair below split at the same line at ${width}px`, async ({ page }) => {
    await open(page, "/overview#charts", width);
    expect(Math.abs(await edge(page, ".nm-bento > :first-child", "right") - await edge(page, ".nm-pair > :first-child", "right"))).toBeLessThanOrEqual(1);
  });
  test(`Security's first card lines up with the filters below at ${width}px`, async ({ page }) => {
    await open(page, "/security", width);
    expect(Math.abs(await edge(page, ".security-bento > :nth-child(2)") - await edge(page, ".security-results-panel, .security-content > :nth-child(2)"))).toBeLessThanOrEqual(1);
  });
}

for (const width of [2560, 1920, 1440, 1280, 390]) {
  test(`Security keeps its legend labels and quick filters on one line at ${width}px`, async ({ page }) => {
    await open(page, "/security", width);
    const events = Array.from({ length: 100 }, (_, id) => ({ id, received_at: iso(1), event_time: null, action: id < 28 ? "block" : "pass", src_ip: "10.0.0.1", dst_ip: "1.1.1.1", protocol: "tcp", interface: "wan", raw_log: "" }));
    await page.route("**/api/v1/syslog/events*", (route) => route.fulfill({ json: { retention_days: 7, total: 100, offset: 0, limit: 100, events } }));
    await page.reload();
    const labels = page.locator(".security-mix-panel .nm-chart-legend-label");
    await expect(labels).toHaveText(["Blocked", "Passed", "Other"]);
    // Room for a desktop scrollbar, which this browser hides.
    if (width > 760) await page.locator(".security-filters").evaluate((node: HTMLElement) => { node.style.paddingRight = "31px"; });
    expect(await labels.evaluateAll((nodes) => nodes.map((node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getClientRects().length; }))).toEqual([1, 1, 1]);
    expect(await page.locator(".quick-filters button").evaluateAll((nodes) => new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().top))).size)).toBe(1);
    if (width === 390) return;
    expect(await page.locator(".security-source-bar").first().evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThan(50);
    expect(await page.locator(".security-row .security-host").first().evaluate((node) => [...node.querySelectorAll("*")].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible").map((el) => el.textContent))).toEqual([]);
  });
}

for (const path of ["/locations", "/admin#users", "/admin#security", "/admin#automation", "/monitoring#status-pages", "/admin#devices-icons"]) {
  test(`${path} lines its side column up with the last tile column on a wide screen`, async ({ page }) => {
    await open(page, path, 1920);
    expect(Math.abs(await edge(page, ".nm-bento-stats > :nth-child(2)") - await edge(page, ".nm-console-side"))).toBeLessThanOrEqual(1);
  });
}

for (const width of [1440, 1920, 2560]) {
  test(`Security keeps its filters compact at ${width}px`, async ({ page }) => {
    await open(page, "/security", width);
    const widths = await page.locator(".security-mix-panel, .security-filters").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().width)));
    expect(widths).toEqual([380, 380]);
  });
}

test("side columns share one width on every page but Security", async ({ page }) => {
  const widths: Record<string, number> = {};
  for (const [path, side] of [["/locations", ".nm-console-side"], ["/ipam#internal", ".ipam-context"], ["/tools", ".tools-support-rail"], ["/exports", ".exports-context"]] as const) {
    await open(page, path, 1920);
    widths[path] = Math.round(await page.locator(side).first().evaluate((node) => node.getBoundingClientRect().width));
  }
  expect(new Set(Object.values(widths)).size, JSON.stringify(widths)).toBe(1);
});

for (const path of ["/overview#charts", "/admin#system", "/monitoring#devices", "/ipam#internal"]) for (const width of [1440, 1700, 1920]) {
  test(`${path} never cuts off or wraps a tile's text at ${width}px`, async ({ page }) => {
    await open(page, path, width);
    const cut = await page.locator(".dash-stat :is(.dash-stat-label, .dash-stat-sub)").evaluateAll((nodes) => nodes.filter((node) => node.scrollWidth > node.clientWidth + 1 || node.getBoundingClientRect().height > 20).map((node) => node.textContent));
    expect(cut).toEqual([]);
  });
}

for (const [path, body, card] of [["/ipam#internal", ".ipam-busiest-body", 16], ["/security", ".security-sources-body", 32]] as const) {
  test(`${path} insets an empty card's message once`, async ({ page }) => {
    await open(page, path, 1600);
    const inset = await page.locator(`${body} > .dash-empty`).evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const panel = node.closest(".nm-app-panel, .ipam-panel, .security-insight")!;
      return Math.round(range.getBoundingClientRect().left - panel.getBoundingClientRect().left - panel.clientLeft);
    });
    expect(inset).toBe(card);
  });
}

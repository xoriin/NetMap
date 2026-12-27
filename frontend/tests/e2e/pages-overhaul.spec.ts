import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, mockUser, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const iso = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();

const sites = [
  { id: 1, name: "brisbane-hq", display_name: "Brisbane HQ", description: "Primary office", address: "123 Main Street", color: "#2d9d78" },
  { id: 2, name: "sydney-edge", display_name: "Sydney Edge", description: "Branch", address: null, color: null },
].map((site) => ({ ...site, created_at: iso(500), updated_at: iso(5) }));

const groups = [
  { id: 1, name: "Servers", vlan_id: "20", ip_range: "10.30.20.0/24" },
  { id: 2, name: "Wi-Fi", vlan_id: "30", ip_range: "10.30.30.0/23" },
].map((group) => ({ ...group, display_name: group.name, gateway: null, dns_servers: null, description: "", color: null }));

const devices = [
  mockDevice({ id: 1, display_name: "Core Router", device_type: "router", topology_group: "Servers", site_id: 1 }),
  mockDevice({ id: 2, display_name: "NAS-01", device_type: "server", topology_group: "Servers", site_id: 1, monitor_status: "offline", expected_status: "online" }),
  mockDevice({ id: 3, display_name: "AP Lobby", device_type: "access_point", topology_group: "Wi-Fi", site_id: 2 }),
];

const monitorDevices = [
  mockMonitoringDevice({ device_id: 1, display_name: "Core Router", avg_rtt_24h: 1.2, uptime_24h: 1, health_status: "healthy" }),
  mockMonitoringDevice({ device_id: 2, display_name: "NAS-01", avg_rtt_24h: 9.4, uptime_24h: 0.975, health_status: "unhealthy", status: "offline" }),
];

const monitors = [
  { id: 1, name: "Public API", enabled: true, last_status: "online", avg_response_time_24h: 40, uptime_24h: 99.9, last_cert_expires_at: iso(-24 * 12), last_cert_issuer: "R11" },
  { id: 2, name: "Auth (SSO)", enabled: true, last_status: "offline", avg_response_time_24h: 139, uptime_24h: 91.2, last_cert_expires_at: null, last_cert_issuer: null },
].map((monitor) => ({ ...monitor, url: "https://example.com/health", last_checked_at: iso(0.1), uptime_7d: 99, heartbeat: [], certificate_expiry_days: 14, tags: [] }));

async function boot(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices, []);
  await setupMonitoringMocks(page, monitorDevices);
  await page.route("**/api/v1/topology/sites*", (route) => route.fulfill({ json: sites }));
  await page.route("**/api/v1/topology/groups*", (route) => route.fulfill({ json: groups }));
  await page.route("**/api/v1/monitors", (route) => route.fulfill({ json: monitors }));
  await page.setViewportSize({ width: 1600, height: 1000 });
}

async function barLabels(page: Page, region: string) {
  const rows = page.getByRole("region", { name: region, exact: true }).locator(".nm-bar-list li");
  await expect(rows.first()).toBeVisible();
  return rows.evaluateAll((items) => items.map((row) => [...row.children].map((cell) => cell.textContent?.trim()).filter(Boolean).join(" ")));
}

async function expectSideColumn(page: Page, main: string, side: string) {
  const mainBox = (await page.getByRole("region", { name: main, exact: true }).boundingBox())!;
  const sideBox = (await page.getByRole("region", { name: side, exact: true }).boundingBox())!;
  expect(sideBox.x).toBeGreaterThan(mainBox.x + mainBox.width);
  expect(Math.abs(sideBox.y - mainBox.y)).toBeLessThanOrEqual(1);
}

test("Admin alerts chart deliveries per day and list recently triggered rules", async ({ page }) => {
  await boot(page);
  await page.route("**/api/v1/alerts/rules", (route) => route.fulfill({ json: [
    { id: 1, name: "Core switch down", enabled: true, event_type: "device_offline", channels: [], cooldown_minutes: 15, last_triggered_at: iso(2) },
    { id: 2, name: "Printer offline", enabled: false, event_type: "device_offline", channels: [], cooldown_minutes: 15, last_triggered_at: null },
  ] }));
  await page.route("**/api/v1/alerts/deliveries*", (route) => route.fulfill({ json: [
    { id: 1, rule_name: "Core switch down", device_id: null, target: "profile:1", status: "sent", detail: "ok", sent_at: iso(1) },
    { id: 2, rule_name: "Core switch down", device_id: null, target: "profile:1", status: "failed", detail: "timeout", sent_at: iso(1) },
  ] }));
  await page.goto("/admin#alerts");
  await expect(page.getByRole("region", { name: "Alerts Sent, Last 14 Days", exact: true }).locator(".nm-chart-body svg").first()).toBeVisible();
  await expect(page.locator(".dash-stat", { hasText: "Active" })).toContainText("Printer offline paused");
  await expect(page.locator(".dash-stat", { hasText: "Sent, 14 days" })).toContainText("50.0% delivered");
  expect(await barLabels(page, "Rules by Trigger")).toEqual(["Goes offline 2"]);
  await expect(page.getByRole("region", { name: "Recently Triggered", exact: true })).toContainText("Core switch down");
  await expectSideColumn(page, "Alert rules", "Rules by Trigger");
});

test("Admin SNMP profiles show version tags, separate columns and edit in a popup", async ({ page }) => {
  await boot(page);
  const saved: unknown[] = [];
  await page.route("**/api/v1/tools/snmp/profiles**", async (route) => {
    if (route.request().method() === "PATCH") {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: 1, name: "Core v3 renamed", version: "v3", port: 161, timeout_seconds: 2, retries: 1, username: "monitor", security_level: "authPriv", auth_protocol: "SHA-256", priv_protocol: "AES", context_name: null, has_community: false, has_auth_key: true, has_priv_key: true, created_at: iso(9), updated_at: iso(0) } });
    }
    return route.fulfill({ json: [
      { id: 1, name: "Core v3", version: "v3", port: 161, timeout_seconds: 2, retries: 1, username: "monitor", security_level: "authPriv", auth_protocol: "SHA-256", priv_protocol: "AES", context_name: null, has_community: false, has_auth_key: true, has_priv_key: true, created_at: iso(9), updated_at: iso(9) },
      { id: 2, name: "Lab", version: "v2c", port: 1161, timeout_seconds: 5, retries: 3, username: null, security_level: null, auth_protocol: null, priv_protocol: null, context_name: null, has_community: true, has_auth_key: false, has_priv_key: false, created_at: iso(9), updated_at: iso(9) },
    ] });
  });
  await page.goto("/admin#credentials");
  const row = page.getByRole("region", { name: "SNMP Profiles", exact: true }).locator("tbody tr", { hasText: "Lab" });
  await expect(row.locator("td")).toHaveText(["Lab", "SNMPv2c", "Community string", "1161", "5 s", "3", "EditDelete"]);
  await expect(page.locator(".dash-stat", { hasText: "SNMPv3" }).locator(".dash-stat-value")).toHaveText("1");
  await page.getByRole("button", { name: "Edit Core v3", exact: true }).click();
  const form = page.getByRole("dialog", { name: "Edit Core v3", exact: true });
  await form.getByLabel("Name", { exact: true }).fill("Core v3 renamed");
  await form.getByRole("button", { name: "Save changes", exact: true }).click();
  await expect(page.getByRole("region", { name: "SNMP Profiles", exact: true })).toContainText("Core v3 renamed");
  expect(saved).toEqual([{ name: "Core v3 renamed", version: "v3", port: 161, timeout_seconds: 2, retries: 1, username: "monitor", security_level: "authPriv", auth_protocol: "SHA-256", priv_protocol: "AES", context_name: null }]);
});

test("Admin groups cap long permission lists with their own scroll and count coverage", async ({ page }) => {
  await boot(page);
  const permissions = Array.from({ length: 24 }, (_, i) => ({ key: `area${i % 8}_perm${i}`, label: `Permission ${i + 1}`, description: "Allows something" }));
  await page.route("**/api/v1/admin/role-permissions", (route) => route.fulfill({ json: {
    permissions, roles: { SuperAdmin: [], NetworkAdmin: permissions.slice(0, 22).map((p) => p.key), SecurityAnalyst: [], Viewer: [] },
  } }));
  await page.route("**/api/v1/auth/users", (route) => route.fulfill({ json: [mockUser] }));
  await page.goto("/admin#groups");
  await expect(page.getByRole("region", { name: "Network Admin", exact: true }).locator(".admin-task-count")).toHaveText("22 of 24");
  const list = page.getByRole("region", { name: "Network Admin", exact: true }).locator(".admin-perm-scroll");
  const box = await list.evaluate((node) => ({ height: node.clientHeight, scroll: node.scrollHeight, overflow: getComputedStyle(node).overflowY }));
  expect(box.height).toBeLessThanOrEqual(330);
  expect(box.scroll).toBeGreaterThan(box.height);
  expect(box.overflow).toBe("auto");
  expect(await barLabels(page, "Permission Coverage")).toContain("Network Admin 22");
  await expect(page.locator(".dash-stat", { hasText: "Permissions" })).toContainText("Across 8 areas");
});

test("Tools summarise recent checks from this browser by tool", async ({ page }) => {
  await boot(page);
  await page.addInitScript((ranAt) => {
    const run = (tool: string, target: string) => ({ id: `${tool}-${target}`, tool, target, summary: "ok", status: "success", ranAt, durationMs: 5, inputs: {}, result: null });
    window.localStorage.setItem("netmap.tools.recent_v1", JSON.stringify([run("ping", "10.30.20.10"), run("ping", "10.30.20.11"), run("dns", "example.com")]));
  }, iso(0.05));
  await page.goto("/tools");
  expect(await barLabels(page, "Your Recent Checks")).toEqual(["Ping Test 2", "DNS Lookup 1"]);
  await expect(page.locator(".dash-stat", { hasText: "Last check" })).toContainText("Ping Test · 10.30.20.10");
});

test("Monitoring endpoints rank average response and list certificates below the table", async ({ page }) => {
  await boot(page);
  await page.goto("/monitoring#endpoints");
  const bars = page.getByRole("region", { name: "Average Response, Last 24 h", exact: true }).locator(".nm-bar-list li");
  await expect(bars).toHaveCount(2);
  await expect(bars.first()).toContainText("Auth (SSO)");
  await expect(page.locator(".dash-stat", { hasText: "Down" })).toContainText("Auth (SSO)");
  const certs = page.getByRole("region", { name: "Certificates Expiring", exact: true });
  await certs.scrollIntoViewIfNeeded();
  await expect(certs).toContainText("Public API");
  const tableBottom = await page.locator(".mon-view-window").evaluate((node) => node.getBoundingClientRect().bottom);
  expect((await certs.boundingBox())!.y).toBeGreaterThan(tableBottom);
});

test("Monitoring devices show fleet health and the slowest devices", async ({ page }) => {
  await boot(page);
  await page.goto("/monitoring#devices");
  await expect(page.getByRole("region", { name: "Fleet Health", exact: true }).locator(".dash-donut-svg")).toBeVisible();
  await expect(page.locator(".nm-bento .dash-stat")).toHaveCount(6);
  await expect(page.getByRole("region", { name: "Highest Latency", exact: true }).locator(".nm-bar-list li").first()).toHaveAttribute("aria-label", "NAS-01: 9.4 ms");
  await expect(page.getByRole("region", { name: "Devices by VLAN", exact: true }).locator(".nm-bar-list li").first()).toHaveAttribute("aria-label", "No VLAN: 2");
});

async function legendRows(page: Page, region: string) {
  const rows = page.getByRole("region", { name: region, exact: true }).locator(".nm-bar-list li");
  await expect(rows.first()).toBeVisible();
  return rows.evaluateAll((items) => items.map((row) => row.textContent?.trim()));
}

for (const theme of ["light", "slate", "zinc"]) {
  test(`main visual padding matches Overview while side visuals stay compact in ${theme}`, async ({ page }) => {
    await boot(page);
    await page.addInitScript(theme => {
      localStorage.setItem("netmap.theme", theme === "light" ? "light" : "dark");
      localStorage.setItem("netmap.dark_style", theme === "zinc" ? "zinc" : "slate");
    }, theme);
    await page.route("**/api/v1/ipam/summary", route => route.fulfill({ json: { total_hosts: 100, used: 25, free: 75, subnet_count: 1, reservation_count: 0, dhcp_lease_count: 0 } }));
    const cases = [
      ["/overview#charts", "overview.device-types"], ["/inventory", "inventory.device-types"],
      ["/monitoring", "monitoring.device-vlans"], ["/locations", "locations.devices"],
      ["/vlans", "vlans.devices"], ["/ipam#internal", "ipam.address-space"],
    ];
    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 1100 });
      for (const [route, id] of cases) {
        if (width === 390 && route === "/inventory") continue;
        await page.goto(route);
        const chart = page.locator(`[data-chart-id="${id}"]`);
        await expect(chart).toBeVisible();
        const inset = await chart.evaluate(el => {
          const panel = el.closest('.nm-hero-visual')!;
          const body = panel.querySelector('.nm-chart-body') ?? el;
          const content = [...el.children].find(child => !child.classList.contains('nm-chart-local-action') && !child.classList.contains('nm-chart-settings'))!;
          const p = panel.getBoundingClientRect(), c = content.getBoundingClientRect();
          const border = getComputedStyle(panel);
          return {
            left: c.left - p.left - parseFloat(border.borderLeftWidth),
            right: p.right - c.right - parseFloat(border.borderRightWidth),
            top: parseFloat(getComputedStyle(body).paddingTop),
          };
        });
        expect(inset.left).toBeCloseTo(32, 0);
        expect(inset.right).toBeCloseTo(32, 0);
        expect(inset.top).toBe(16);
        const overflow = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth, offenders: [...document.querySelectorAll("body *")].filter(el => el.getBoundingClientRect().right > innerWidth + 1).slice(0, 12).map(el => ({ name: el.className, right: el.getBoundingClientRect().right })) }));
        expect(overflow.scroll, `${route} at ${width}: ${JSON.stringify(overflow.offenders)}`).toBe(width);
      }
    }
    await page.goto('/overview?side#charts');
    const side = page.locator('[data-chart-id="overview.slowest"]');
    await expect(side).toHaveCSS('padding-inline-start', '0px');
    await expect(side).toHaveCSS('padding-inline-end', '0px');
    await expect(page.getByRole('region', { name: 'Endpoints', exact: true }).locator('.tool-note:not(.nm-chart-empty)')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Device Types', exact: true }).locator('.nm-insight-title strong')).toHaveText('Device Types');
    await page.goto('/monitoring');
    for (const name of ['Highest Latency', 'Devices by VLAN']) {
      await expect(page.getByRole('region', { name, exact: true }).locator('.tool-note:not(.nm-chart-empty)')).toHaveCount(0);
    }
    await expect(page.getByRole('region', { name: 'Fleet Health', exact: true }).locator('.nm-insight-title strong')).toHaveText('Fleet Health');
    await page.setViewportSize({ width: 820, height: 1100 });
    await page.goto('/inventory');
    const bars = page.locator('[data-chart-id="inventory.device-types"] [data-chart-element="bars"]');
    await expect(bars).toHaveCSS('padding-inline-end', '12px');
    await expect(bars).toHaveCSS('scrollbar-gutter', 'stable');
  });
}

async function expectHeroMatchesCards(page: Page, hero: string) {
  const heroBox = (await page.getByRole("region", { name: hero, exact: true }).boundingBox())!;
  const cards = (await page.locator(".nm-bento-stats").first().boundingBox())!;
  expect(Math.abs(heroBox.y + heroBox.height - (cards.y + cards.height)), "the chart ends level with the summary cards").toBeLessThanOrEqual(1);
}

test("Locations ring the occupied sites, level with the summary cards", async ({ page }) => {
  await boot(page);
  await page.goto("/locations");
  const hero = page.getByRole("region", { name: "Devices by Location", exact: true });
  await expect(hero.locator(".dash-donut-svg")).toBeVisible();
  expect(await legendRows(page, "Devices by Location"), "sites with no devices are left out").toEqual(["Brisbane HQ2", "Sydney Edge1"]);
  await expectHeroMatchesCards(page, "Devices by Location");
  const needs = page.getByRole("region", { name: "Needs Details", exact: true });
  await expect(needs).toContainText("Sydney Edge");
  await expect(needs).toContainText("No address · no colour set");
  await expect(needs).not.toContainText("Brisbane HQ");
  const panel = (await page.locator(".locations-panel").boundingBox())!;
  expect((await needs.boundingBox())!.x).toBeGreaterThan(panel.x + panel.width);
});

test("VLANs count devices per group and summarise address space", async ({ page }) => {
  await boot(page);
  await page.goto("/vlans");
  const vlans = page.getByRole("region", { name: "Devices by VLAN", exact: true });
  await expect(vlans.locator(".nm-column-chart .nm-chart-axis")).toHaveText(["Servers · 20", "Wi-Fi · 30"]);
  await expect(vlans.locator(".nm-chart-value")).toHaveText(["2", "1"]);
  await expect(vlans.locator(".nm-chart-value-bg")).toHaveCount(2);
  const ratio = await vlans.locator(".nm-column-chart svg").evaluate((svg) => {
    const bars = [...svg.querySelectorAll<SVGPathElement>(".nm-chart-col path")].map((path) => path.getBBox().height);
    return bars[1] / bars[0];
  });
  expect(ratio, "VLAN columns use the square-root scale").toBeCloseTo(Math.SQRT1_2, 1);
  await expect(page.locator(".dash-stat", { hasText: "Largest subnet" })).toContainText("/23");
  await expect(page.locator(".dash-stat", { hasText: "Usable addresses" }).locator(".dash-stat-value")).toHaveText("764");
});

test("ring bars are optional and use the canonical bar grid", async ({ page }) => {
  await boot(page);
  await page.goto("/monitoring");
  const panel = page.getByRole("region", { name: "Fleet Health", exact: true });
  await expect(panel.locator('.nm-bar-list li').first()).toBeVisible();
  await expect(panel.locator('.nm-chart-legend-track')).toHaveCount(0);
  await panel.getByRole('button', { name: /^Visual options:/ }).click();
  await panel.getByLabel('Show bars', { exact: true }).uncheck();
  await expect(panel.locator('.nm-bar-list')).toHaveCount(0);
  await panel.getByLabel('Show bars', { exact: true }).check();
  await expect(panel.getByLabel('Show legend', { exact: true })).toHaveCount(0);
  const shape = await panel.locator('.nm-bar-list').evaluate(ul => [...ul.querySelectorAll('li')].map(li => {
    const track = li.querySelector('.nm-bar-list-track')!.getBoundingClientRect();
    return { left: track.left, height: track.height, share: li.querySelector('i')!.getBoundingClientRect().width / track.width, numberWidth: li.querySelector('strong')!.getBoundingClientRect().width, gap: getComputedStyle(ul).rowGap };
  }));
  expect(new Set(shape.map(row => Math.round(row.left))).size).toBe(1);
  for (const row of shape) {
    expect(row.height).toBe(8);
    expect(row.numberWidth).toBeGreaterThanOrEqual(32);
    expect(row.gap).toBe('9px');
  }
  expect(shape[0].share).toBeCloseTo(1, 1);
});


test("Overview panels share one surface palette in Slate", async ({ page }) => {
  await boot(page);
  await page.addInitScript(() => { localStorage.setItem("netmap.theme", "dark"); localStorage.setItem("netmap.dark_style", "slate"); });
  await page.goto("/overview");
  await expect(page.getByRole("region", { name: "Current Outages", exact: true })).toBeVisible();
  const palette = await page.evaluate(() => [...document.querySelectorAll(".overview-workspace .dash-panel, .overview-workspace .nm-insight")].map((panel) => {
    const head = panel.querySelector(":scope > .nm-app-panel-header")!;
    const body = panel.querySelector(":scope > .dash-panel-body, :scope > .nm-chart-body")!;
    const paint = (el: Element) => { const bg = getComputedStyle(el).backgroundColor; return bg === "rgba(0, 0, 0, 0)" ? getComputedStyle(panel).backgroundColor : bg; };
    return `${paint(head)} / ${paint(body)}`;
  }));
  expect(new Set(palette).size, palette.join("\n")).toBe(1);
});

test("Current outages scroll inside a capped panel when many devices are down", async ({ page }) => {
  await boot(page);
  const many = Array.from({ length: 14 }, (_, i) => mockDevice({ id: 100 + i, display_name: `Down ${i + 1}`, monitor_status: "offline", expected_status: "online" }));
  await setupTopologyMocks(page, [...devices, ...many], []);
  await page.goto("/overview");
  const list = page.locator("#overview-outages");
  await expect(list.locator("li")).toHaveCount(16);
  const box = await list.evaluate((el) => ({ client: el.clientHeight, full: el.scrollHeight, overflow: getComputedStyle(el).overflowY }));
  expect(box.overflow).toBe("auto");
  expect(box.full).toBeGreaterThan(box.client);
  expect(box.client).toBeLessThanOrEqual(400);
});

test("clicking an Overview status column opens Monitoring filtered to that status", async ({ page }) => {
  await boot(page);
  await page.goto("/overview");
  const offline = page.getByRole("region", { name: "Network Health", exact: true }).locator(".nm-chart-col").filter({ has: page.locator('[aria-label^="Offline"]') });
  await offline.locator(".nm-chart-hit").click();
  await expect(page).toHaveURL(/\/monitoring/);
  await expect(page.locator(".mon-row", { hasText: "NAS-01" })).toBeVisible();
  await expect(page.locator(".mon-row", { hasText: "Core Router" })).toHaveCount(0);
});

test("a favourite endpoint opens its overview pop-up instead of leaving the page", async ({ page }) => {
  await boot(page);
  await page.route("**/api/v1/monitors", (route) => route.fulfill({ json: monitors.map((monitor, i) => ({ ...monitor, method: "GET", auth_type: "none", interval_seconds: 60, timeout_seconds: 10, expected_status_codes: "200", is_favourite: i === 0 })) }));
  await page.goto("/overview");
  await page.locator(".dash-device-row--favourite .dash-device-name", { hasText: "Public API" }).click();
  await expect(page.getByRole("dialog", { name: "Public API monitor overview" })).toBeVisible();
  await expect(page).toHaveURL(/\/overview$/);
});

test("the ports pop-up and the bulk menu stay legible in light mode", async ({ page }) => {
  await boot(page);
  await page.addInitScript(() => localStorage.setItem("netmap.theme", "light"));
  const checks = [[443, "HTTPS", "https", null], [22, "SSH", "tcp", 1]].map(([port, label, check_type, device_id], i) => ({ id: i + 1, device_id, port, label, check_type, http_path: null, http_method: "GET", expected_status_min: 200, expected_status_max: 399, timeout_seconds: null, verify_tls: true, follow_redirects: true, enabled: true, created_at: iso(1) }));
  await page.route("**/api/v1/monitoring/service-checks", (route) => route.fulfill({ json: checks }));
  await page.goto("/monitoring");
  await page.getByRole("button", { name: "Ports", exact: true }).first().click();
  const modal = page.locator(".mon-ports-modal-body");
  await expect(modal.locator(".incident-row").first()).toBeVisible();
  const ports = await modal.evaluate((body) => {
    const css = (el: Element | null) => (el ? getComputedStyle(el) : null);
    const labels = [...body.querySelectorAll(".modal-form > label")];
    const row = css(body.querySelector(".mon-ports-list-col .incident-row"))!;
    return {
      label: css(labels[0])!.color,
      labelToken: (() => { const probe = document.body.appendChild(document.createElement("i")); probe.style.color = "var(--nm-modal-label)"; const value = css(probe)!.color; probe.remove(); return value; })(),
      labelGap: labels[1].getBoundingClientRect().top - labels[0].getBoundingClientRect().bottom,
      rowBorder: `${row.borderTopWidth} ${row.borderTopColor}`,
      icon: css(body.querySelector(".mon-port-chip-del"))!.color,
    };
  });
  expect(ports.label, "field labels use the shared popup label colour").toBe(ports.labelToken);
  expect(ports.labelGap, "fields do not touch the label below").toBeGreaterThanOrEqual(10);
  expect(ports.rowBorder, "each configured check has a visible edge").toBe("1px rgb(216, 220, 225)");
  expect(ports.icon, "edit and delete icons use the muted text token").toBe("rgb(82, 98, 114)");

  await setupInventoryMocks(page, devices);
  await page.goto("/inventory#devices");
  await page.locator(".inventory-row .inventory-row-check input").first().check();
  await page.locator(".inv-bulk-menu > .nm-btn").click();
  const panel = await page.locator(".inv-bulk-menu .nm-menu-panel").evaluate((el) => {
    const css = getComputedStyle(el);
    const probe = el.appendChild(document.createElement("i"));
    probe.style.boxShadow = "var(--nm-shadow-md)";
    const shared = getComputedStyle(probe).boxShadow;
    probe.remove();
    return { border: css.borderTopColor, shadow: css.boxShadow, shared };
  });
  expect(panel.border, "the bulk menu uses the overlay border").toBe("rgb(188, 195, 203)");
  expect(panel.shadow, "the bulk menu uses the shared overlay shadow").toBe(panel.shared);
});

test("Inventory devices open with a type ring level with the summary cards", async ({ page }) => {
  await boot(page);
  await setupInventoryMocks(page, devices);
  await page.goto("/inventory#devices");
  const hero = page.getByRole("region", { name: "Devices by Type", exact: true });
  await expect(hero.locator(".dash-donut-svg")).toBeVisible();
  const rows = await legendRows(page, "Devices by Type");
  expect(rows).toHaveLength(3);
  expect(rows.every((row) => /1$/.test(row ?? ""))).toBe(true);
  await expectHeroMatchesCards(page, "Devices by Type");
  const heroBox = (await hero.boundingBox())!;
  const cards = (await page.locator(".nm-bento-stats").first().boundingBox())!;
  expect(Math.abs(heroBox.y - cards.y), "chart and cards start level").toBeLessThanOrEqual(1);
  await page.evaluate(() => { const banner = document.createElement("div"); banner.className = "dash-alert dash-alert--announcement"; banner.textContent = "NetMap Development Image"; document.querySelector(".workspace")!.prepend(banner); });
  await page.waitForTimeout(100);
  const withBanner = await page.evaluate(() => {
    const top = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().top;
    return top(".inventory-bento > .nm-bento-stats") - top(".inventory-bento > .nm-insight");
  });
  expect(Math.abs(withBanner), "an announcement banner does not push the cards below the chart").toBeLessThanOrEqual(1);
});

test("the Inventory Filters button counts folded filters and Clear filters resets them all", async ({ page }) => {
  await boot(page);
  await setupInventoryMocks(page, devices);
  await page.goto("/inventory#devices");
  const clear = page.getByRole("button", { name: "Clear filters" });
  await expect(page.locator(".inv-fav-filter")).toBeVisible();
  await expect(clear).toHaveCount(0);
  await page.locator(".inventory-stats .dash-stat", { hasText: "Online" }).click();
  await page.locator(".inventory-row-device").first().click();
  const count = page.locator(".nm-phone-filters-btn .nm-phone-filters-count");
  await expect(count).toHaveText("1");
  expect(await count.evaluate((el) => getComputedStyle(el).borderRadius)).toBe("999px");
  await page.locator(".inv-fav-filter").click();
  await expect(count).toHaveText("1");
  await clear.click();
  await expect(count).toHaveCount(0);
  await expect(clear).toHaveCount(0);
  await expect(page.locator(".inv-fav-filter")).toHaveAttribute("aria-pressed", "false");
});

test("clicking a VLAN column opens that subnet in IPAM", async ({ page }) => {
  await boot(page);
  const subnets = [
    { id: 7, name: "Servers subnet", cidr: "10.30.20.0/24", vlan_id: "20" },
    { id: 8, name: "Wi-Fi subnet", cidr: "10.30.30.0/23", vlan_id: "30" },
  ].map((subnet) => ({ ...subnet, description: null, site_id: null, gateway: null, dhcp_start: null, dhcp_end: null, dns_servers: null, notes: null, created_at: iso(48), total_hosts: 254, used: 2, utilization: 1 }));
  await page.route("**/api/v1/ipam/summary", (route) => route.fulfill({ json: { subnet_count: 2, total_hosts: 764, used: 3, free: 761, utilization: 0.4, conflict_count: 0, dhcp_lease_count: 0, reservation_count: 0 } }));
  await page.route("**/api/v1/ipam/subnets", (route) => route.fulfill({ json: subnets }));
  await page.route("**/api/v1/ipam/subnets/7/addresses", (route) => route.fulfill({ json: Array.from({ length: 8 }, (_, i) => ({ ip: `10.30.20.${i}`, kind: i === 0 ? "network" : i === 1 ? "gateway" : i < 4 ? "device" : "free" })) }));
  await page.goto("/vlans");
  const servers = page.getByRole("region", { name: "Devices by VLAN", exact: true }).locator(".nm-chart-col").filter({ has: page.locator('[aria-label^="Servers"]') });
  await servers.locator(".nm-chart-hit").click();
  await expect(page).toHaveURL(/\/ipam/);
  const dialog = page.getByRole("dialog", { name: "Servers subnet" });
  await expect(dialog).toBeVisible();
});

test("Inventory cards and the type ring animate in like the other pages", async ({ page }) => {
  await boot(page);
  await setupInventoryMocks(page, devices);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/inventory#devices");
  const card = page.locator(".inventory-bento .dash-stat").first();
  await expect(card).toBeVisible();
  expect(await card.evaluate((node) => getComputedStyle(node).animationName)).toBe("nm-rise");
  expect(await page.locator(".inventory-bento .nm-insight").evaluate((node) => getComputedStyle(node).animationName)).toBe("nm-rise");
  expect(await page.locator(".inventory-bento .nm-chart-seg").first().evaluate((node) => getComputedStyle(node).animationName)).toBe("nm-sweep");
  await expect(page.locator(".inventory-bento .nm-chart-legend-track")).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await card.evaluate((node) => getComputedStyle(node).animationName)).toBe("none");
});

test("Overview plays the shared entrance motion and drops it under reduced motion", async ({ page }) => {
  await boot(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/overview");
  const card = page.locator(".overview-workspace .nm-summary-band .dash-stat").first();
  await expect(card).toBeVisible();
  await expect(page.locator(".overview-workspace")).toHaveClass(/nm-motion/);
  expect(await card.evaluate((node) => getComputedStyle(node).animationName)).toBe("nm-rise");
  const delays = await page.locator(".overview-workspace .nm-summary-band .dash-stat").evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).animationDelay));
  expect(new Set(delays).size).toBe(delays.length);
  const panel = page.locator(".overview-workspace .overview-panel").first();
  expect(await panel.evaluate((node) => getComputedStyle(node).animationName)).toBe("nm-rise");
  expect(await page.locator(".dash-donut-svg .nm-chart-seg").first().evaluate((node) => getComputedStyle(node).animationName)).toBe("nm-sweep");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await card.evaluate((node) => getComputedStyle(node).animationName)).toBe("none");
});

test("Overview puts health beside the tiles, outages in the side column and breakdowns below", async ({ page }) => {
  await boot(page);
  await page.goto("/overview");
  const health = page.getByRole("region", { name: "Network Health", exact: true });
  await expect(health.locator(".dash-donut-svg")).toBeVisible();
  await expect(health.locator(".nm-chart-legend")).toHaveCount(0);
  const statusColumns = health.locator(".nm-column-chart .nm-chart-col");
  await expect(statusColumns, "statuses with no devices are left out").toHaveCount(2);
  await expect(health.locator(".nm-column-chart .nm-chart-axis")).toHaveText(["Online", "Offline"]);
  await expect(health.locator(".nm-chart-value")).toHaveText(["2", "1"]);
  const shape = await health.locator(".nm-column-chart svg").evaluate((svg) => {
    const bars = [...svg.querySelectorAll<SVGPathElement>(".nm-chart-col path")].map((path) => path.getBBox().height);
    const pills = [...svg.querySelectorAll(".nm-chart-col")].map((col) => {
      const pill = col.querySelector(".nm-chart-value-bg");
      const text = col.querySelector(".nm-chart-value")!;
      return pill ? [...col.children].indexOf(pill) < [...col.children].indexOf(text) : false;
    });
    return { ratio: bars[1] / bars[0], pills };
  });
  expect(shape.ratio, "a square-root scale keeps small statuses readable (linear would be 0.5)").toBeCloseTo(Math.SQRT1_2, 1);
  expect(shape.pills, "each value sits on its own pill").toEqual([true, true]);
  await statusColumns.first().locator(".nm-chart-hit").hover();
  await expect(statusColumns.first().locator("path")).toHaveCSS("fill", "rgb(45, 186, 124)");
  await expect(statusColumns.first().locator(".nm-chart-hit")).toHaveCSS("fill", "rgba(0, 0, 0, 0)");
  const tiles = page.locator(".overview-workspace .nm-bento-stats .dash-stat");
  await expect(tiles).toHaveCount(6);
  expect((await tiles.first().boundingBox())!.x).toBeGreaterThan((await health.boundingBox())!.x + (await health.boundingBox())!.width);
  await expect(tiles.filter({ hasText: "Offline" }).locator(".dash-stat-sub")).toHaveText("NAS-01");
  const outages = page.getByRole("region", { name: "Current Outages", exact: true });
  await expect(outages).toContainText("NAS-01");
  const recent = (await page.locator(".overview-panel", { hasText: "Recently updated" }).boundingBox())!;
  expect((await outages.boundingBox())!.x).toBeGreaterThan(recent.x + recent.width);
  expect((await barLabels(page, "Slowest Devices"))[0]).toBe("NAS-01 9.4 ms");
  expect(await barLabels(page, "Endpoints")).toEqual(["Up 1", "Down 1", "Paused 0"]);
  expect(await barLabels(page, "Top Groups")).toEqual(["Servers 2", "Wi-Fi 1"]);
  const pair = (await page.getByRole("region", { name: "Device Types", exact: true }).boundingBox())!;
  expect(pair.y + pair.height, "Device types and Top groups sit above Favourites and Current outages").toBeLessThan((await outages.boundingBox())!.y);
  expect(pair.y + pair.height).toBeLessThan((await page.locator(".overview-panel", { hasText: "Favourites" }).boundingBox())!.y);
});

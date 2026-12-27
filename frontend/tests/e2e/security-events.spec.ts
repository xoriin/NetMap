import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import type { FirewallEvent } from "../../src/api/client";
import { mockDevice, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const latest = Date.UTC(2026, 11, 27, 6, 14, 30);
const devices = [
  mockDevice({ id: 1, display_name: "Bitwarden", hostname: "bitwarden", ip_address: "10.30.20.6", device_type: "server", topology_group: "VLAN 20 - Server" }),
  mockDevice({ id: 2, display_name: "Rhys-PC", hostname: "rhys-pc", ip_address: "10.30.10.11", device_type: "workstation", topology_group: "VLAN 10 - Home" }),
];
const event = (id: number, over: Partial<FirewallEvent> = {}): FirewallEvent => ({
  id, received_at: new Date(latest - id * 30_000).toISOString(), event_time: null, source_host: "opnsense",
  src_ip: "10.30.10.11", dst_ip: "10.30.20.6", src_port: 49152 + id, dst_port: 443, protocol: "tcp", action: "pass",
  interface: "vlan10", direction: "in", rule_id: "1000000103", tracker_id: null, reason: "match", raw_log: `filterlog event ${id}`, ...over,
});
const events = [
  event(1),
  event(2, { src_ip: "10.30.40.73", dst_port: 22, action: "block", interface: "vlan40", rule_id: "1000000040" }),
  event(3, { src_ip: "45.148.10.77", dst_port: 3389, action: "reject", interface: "wan" }),
  event(4, { src_ip: "10.30.40.57", dst_ip: "10.30.40.255", dst_port: 137, protocol: "udp", action: "drop" }),
  event(5, { src_ip: null, dst_ip: "10.30.99.1", src_port: null, dst_port: null, protocol: "icmp", action: null, interface: null, rule_id: null, reason: null }),
];
const iot = { name: "VLAN 40 - IoT", key: "IoT", color: "#f97316", group_id: 4 };
const blank = { name: null, source: null, mac_address: null, network: null, country: null };
const known: Record<string, object> = {
  "10.30.40.73": { ...blank, kind: "unknown", network: iot },
  "10.30.99.1": { ...blank, kind: "unknown" },
  "45.148.10.77": { ...blank, kind: "internet", country: "Netherlands" },
  "10.30.40.57": { ...blank, kind: "named", name: "Pixel-9", source: "dhcp", mac_address: "aa:bb:cc:00:11:22", network: iot },
  "10.30.40.255": { ...blank, kind: "broadcast", network: iot },
};

type Options = { list?: FirewallEvent[]; theme?: string; width?: number; role?: "Viewer" | null; lookup?: "ok" | "fail" };
async function open(page: Page, { list = events, theme = "dark", width = 1600, role = null, lookup = "ok" }: Options = {}) {
  const asked: string[][] = [];
  const queries: URLSearchParams[] = [];
  const sockets: WebSocketRoute[] = [];
  await page.addInitScript((mode) => localStorage.setItem("netmap.theme", mode), theme);
  await page.setViewportSize({ width, height: 1000 });
  await setupCoreMocks(page);
  await setupTopologyMocks(page, devices);
  if (role) {
    await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: { id: 1, username: "analyst", role: "SecurityAnalyst", is_active: true, permissions: ["security_view"] } }));
  }
  await page.route("**/api/v1/syslog/status", (route) => route.fulfill({ json: { total_events: list.length, stored_events: list.length, retention_days: 7, retention_last_deleted: 0 } }));
  await page.route("**/api/v1/syslog/searches", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/syslog/events*", (route) => {
    queries.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { retention_days: 7, total: list.length, offset: 0, limit: 100, events: list } });
  });
  await page.route("**/api/v1/syslog/addresses", (route) => {
    const ips = (route.request().postDataJSON() as { ips: string[] }).ips;
    asked.push(ips);
    if (lookup === "fail") return route.fulfill({ status: 500, json: { detail: "nope" } });
    return route.fulfill({ json: ips.filter((ip) => known[ip]).map((ip) => ({ ip, ...known[ip] })) });
  });
  await page.routeWebSocket((url) => url.pathname === "/api/v1/syslog/events/live", (socket) => {
    sockets.push(socket);
    socket.onMessage(() => socket.send(JSON.stringify({ type: "ready" })));
  });
  await page.goto("/security");
  await expect(row(page, 0)).toBeVisible();
  return { asked, queries, emit: (next: FirewallEvent) => sockets[sockets.length - 1].send(JSON.stringify(next)) };
}
const row = (page: Page, index: number) => page.locator(".security-row").nth(index);
const details = (page: Page) => page.locator(".security-details");
const expand = (page: Page, index: number) => row(page, index).getByRole("button", { name: /event details/ });

test("the chevron opens and closes the details and never leaves the page", async ({ page }) => {
  await open(page);
  await expect(details(page)).toHaveCount(0);
  await expect(expand(page, 0)).toHaveAttribute("aria-expanded", "false");
  await expand(page, 0).click();
  await expect(details(page)).toHaveCount(1);
  await expect(expand(page, 0)).toHaveAttribute("aria-expanded", "true");
  await expect(page).toHaveURL(/\/security$/);
  await expand(page, 0).click();
  await expect(details(page)).toHaveCount(0);
  await row(page, 0).locator(".security-host strong").first().click();
  await expect(details(page)).toHaveCount(1);
  await expect(page).toHaveURL(/\/security$/);
});

test("rows name devices, addresses that are not devices, and services", async ({ page }) => {
  await open(page);
  const host = (index: number, side: number) => row(page, index).locator(".security-host").nth(side);
  await expect(host(0, 0)).toHaveText(/Rhys-PC\s*10\.30\.10\.11/);
  await expect(host(0, 1)).toHaveText(/Bitwarden\s*10\.30\.20\.6/);
  await expect(row(page, 0)).toContainText("HTTPS");
  await expect(row(page, 0)).toContainText("TCP 443");
  await expect(host(1, 0)).toHaveText(/10\.30\.40\.73\s*Not in NetMap/);
  await expect(host(1, 0).locator(".security-host-icon--unknown")).toHaveCount(1);
  await expect(host(2, 0)).toHaveText(/45\.148\.10\.77\s*Internet · Netherlands/);
  await expect(host(3, 0)).toHaveText(/Pixel-9\s*10\.30\.40\.57 · DHCP lease/);
  await expect(host(3, 1)).toHaveText(/10\.30\.40\.255\s*Broadcast/);
  await expect(host(4, 0)).toHaveText("Unknown address");
  await expect(row(page, 4)).toContainText("ICMP");
  await expect(page.locator(".security-table-heading")).toHaveText(["Time", "Result", "Source", "Destination", "Service", "Interface", "Rule"]);
});

test("the result is coloured and worded the same in the row, the chart and the timeline", async ({ page }) => {
  await open(page);
  await expect(page.locator(".security-row .action-pill")).toHaveText(["Passed", "Blocked", "Rejected", "Dropped", "Unknown"]);
  await expect(page.locator(".security-row .action-pill.block")).toHaveCount(3);
  await expect(page.locator(".security-row-group--blocked")).toHaveCount(3);
  await expect(page.locator(".security-mix-panel .nm-chart-legend")).toHaveText(/Blocked\s*3.*Passed\s*1.*Other\s*1/);
  const timeline = page.locator(".security-timeline");
  await expect(timeline).toContainText("5 loaded events");
  await expect(timeline.getByRole("img")).toHaveAttribute("aria-label", /1 passed, 3 blocked, 1 other/);
  await expect(timeline.locator("i[data-kind=blocked]")).toHaveCount(3);
});

test("only addresses that are not devices are looked up, once each", async ({ page }) => {
  const { asked, emit } = await open(page);
  await expect(row(page, 1)).toContainText("Not in NetMap");
  expect(asked.flat().sort()).toEqual(Object.keys(known).sort());
  emit(event(900, { received_at: new Date(latest + 1000).toISOString(), src_ip: "45.148.10.77" }));
  await expect(page.locator(".security-row")).toHaveCount(6);
  await expect(row(page, 0)).toContainText("Netherlands");
  expect(asked.flat()).toHaveLength(5);
});

test("a failed lookup still shows every address without calling it unknown", async ({ page }) => {
  await open(page, { lookup: "fail" });
  await expect(row(page, 1)).toContainText("10.30.40.73");
  await expect(row(page, 1)).not.toContainText("Not in NetMap");
  await expect(page.locator(".form-error")).toHaveCount(0);
});

test("details explain the event and keep the raw log", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await expand(page, 1).click();
  const panel = details(page);
  await expect(panel).toContainText("10.30.40.73");
  await expect(panel.locator(".security-ends tr")).toHaveText([/^Traffic\s*From\s*To$/, /^Device\s*Not in NetMap\s*Bitwarden$/, /^Address\s*10\.30\.40\.73\s*10\.30\.20\.6$/, /^Port\s*49154\s*22 \(SSH\)$/, /^Network\s*VLAN 40 - IoT\s*VLAN 20 - Server$/, /^Protocol\s*TCP$/]);
  await expect(panel.locator(".security-facts")).toContainText("1000000040");
  await expect(panel).toContainText("vlan40, incoming");
  await expect(panel).toContainText("1 of 5 loaded events, 1 blocked");
  await expect(panel).toContainText("opnsense");
  await expect(panel.locator(".raw-log")).toHaveText("filterlog event 2");
  await panel.getByRole("button", { name: "Copy raw log" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("filterlog event 2");
  await expand(page, 4).click();
  await expect(details(page)).toHaveCount(1);
  await expect(details(page)).toContainText("Outside the ranges set in NetMap");
  await expect(details(page).getByRole("button", { name: /Only this rule|Only this source/ })).toHaveCount(0);
});

test("details go to the map only from their own button", async ({ page }) => {
  await open(page);
  await expand(page, 1).click();
  await expect(details(page).getByRole("button", { name: /on map/ })).toHaveText(["Show Bitwarden on map"]);
  await details(page).getByRole("button", { name: "Show Bitwarden on map" }).click();
  await expect(page).toHaveURL(/\/topology/);
});

test("on a phone, Show on map opens the full map", async ({ page }) => {
  await open(page, { width: 390 });
  await expand(page, 0).click();
  await details(page).getByRole("button", { name: "Show Bitwarden on map" }).click();
  await expect(page).toHaveURL(/\/topology#full$/);
  await expect(page.locator(".details-panel")).toContainText("Bitwarden");
  await page.getByRole("button", { name: "Back" }).click();
  await expect(page).toHaveURL(/\/security$/);
});

test("details filter by source and rule, and cells still filter on click", async ({ page }) => {
  const { queries } = await open(page);
  await expand(page, 1).click();
  await details(page).getByRole("button", { name: "Only this source" }).click();
  await expect.poll(() => queries[queries.length - 1].get("src_ip")).toBe("10.30.40.73");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect.poll(() => queries[queries.length - 1].get("src_ip")).toBeNull();
  const open_ = await details(page).count();
  for (const [name, key, value] of [["Rejected", "action", "reject"], ["wan", "interface", "wan"], ["TCP 3389", "dst_port", "3389"], ["45.148.10.77", "src_ip", "45.148.10.77"]]) {
    await row(page, 2).locator(".clickable-cell", { hasText: name }).click();
    await expect.poll(() => queries[queries.length - 1].get(key)).toBe(value);
  }
  await expect(details(page)).toHaveCount(open_);
});

test("an unknown local address can be added as a device, filled in", async ({ page }) => {
  await open(page);
  let posted: Record<string, unknown> = {};
  await page.route("**/api/v1/topology/devices", (route) => {
    posted = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: mockDevice({ id: 9, display_name: "Door bell", hostname: "pixel-9", ip_address: "10.30.40.57" }) });
  });
  await expand(page, 3).click();
  await expect(details(page).getByRole("button", { name: /as a device/ })).toHaveText(["Add Pixel-9 as a device"]);
  await details(page).getByRole("button", { name: "Add Pixel-9 as a device" }).click();
  const form = page.getByRole("dialog");
  await expect(form.getByLabel(/IP address/i).first()).toHaveValue("10.30.40.57");
  await form.getByRole("button", { name: "Add device" }).click();
  await expect(form).toHaveCount(0);
  expect(posted).toMatchObject({ ip_address: "10.30.40.57", hostname: "Pixel-9", mac_address: "aa:bb:cc:00:11:22" });
  await expect(row(page, 3)).toContainText("Door bell");
});

test("internet addresses and read-only users get no add button", async ({ page }) => {
  await open(page);
  await expand(page, 2).click();
  await expect(details(page).getByRole("button", { name: /as a device/ })).toHaveCount(0);
});

test("a user who cannot change the map is not offered the add button", async ({ page }) => {
  await open(page, { role: "Viewer" });
  await expand(page, 1).click();
  await expect(details(page)).toContainText("Not in NetMap");
  await expect(details(page).getByRole("button", { name: /as a device/ })).toHaveCount(0);
});

test("live events do not scroll away or remove the event being read", async ({ page }) => {
  const { emit } = await open(page, { list: Array.from({ length: 100 }, (_, index) => event(index + 1)) });
  const table = page.locator(".security-table");
  await expand(page, 97).click();
  await expect(details(page)).toContainText("filterlog event 98");
  await details(page).scrollIntoViewIfNeeded();
  for (let id = 1001; id <= 1005; id += 1) emit(event(id, { received_at: new Date(latest + id).toISOString() }));
  await expect(row(page, 0)).toContainText("10.30.10.11");
  await expect(page.locator(".security-row")).toHaveCount(101);
  await expect(details(page)).toContainText("filterlog event 98");
  expect(await table.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(details(page)).toBeInViewport();
});

for (const theme of ["light", "dark"] as const) {
  for (const width of [390, 1280, 1600]) {
    test(`rows and details fit at ${width}px in ${theme} mode`, async ({ page }) => {
      await open(page, { theme, width, list: [event(1, { src_ip: "2001:db8:1234:5678:9abc:def0:1234:5678", interface: "a-very-long-interface-name", rule_id: "02f4bab031b57d1e30553ce08e0ec131" }), ...events] });
      await expand(page, 0).click();
      const spill = await page.evaluate(() => [...document.querySelectorAll(".security-table, .security-row, .security-details, .security-details *")]
        .filter((element) => !element.closest("svg") && !["hidden", "clip"].includes(getComputedStyle(element).overflowX) && getComputedStyle(element).display !== "inline" && element.scrollWidth > element.clientWidth + 1).map((element) => element.className));
      expect(spill).toEqual([]);
      const overlaps = await page.evaluate(() => [...document.querySelectorAll(".security-row")].filter((item) => {
        const boxes = [...item.querySelectorAll(".security-host, .action-pill, .nm-chip, .security-service, .security-when")].map((part) => part.getBoundingClientRect());
        return boxes.some((a, i) => boxes.some((b, j) => j > i && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
      }).length);
      expect(overlaps).toBe(0);
    });
  }
}

test("pointing at a row or value uses neutral colours", async ({ page }) => {
  await open(page);
  const cell = row(page, 1).locator(".clickable-cell", { hasText: "10.30.40.73" });
  const before = await cell.evaluate((element) => getComputedStyle(element).color);
  await cell.hover();
  await expect(cell).toHaveCSS("text-decoration-line", "underline");
  await expect(cell).toHaveCSS("color", before);
  await expect(cell).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
});

for (const width of [1280, 1600]) {
  test(`times, results and interfaces are never cut short at ${width}px`, async ({ page }) => {
    await open(page, { width, list: events.map((item) => ({ ...item, received_at: new Date(new Date(2026, 11, 27, 22, 58, 48).getTime() - item.id * 1000).toISOString() })) });
    const cut = await page.evaluate(() => [...document.querySelectorAll(".security-when strong, .security-row .action-pill, .security-row .nm-chip-label")]
      .filter((element) => element.scrollWidth > element.clientWidth).map((element) => element.textContent));
    expect(cut).toEqual([]);
  });
}

test("on a phone the timeline's start and end times share a line", async ({ page }) => {
  await open(page, { width: 390 });
  const [start, end] = await page.locator(".security-timeline-axis time").evaluateAll((times) => times.map((time) => time.getBoundingClientRect().top));
  expect(Math.abs(start - end)).toBeLessThanOrEqual(1);
});

test("an interface takes its VLAN's colour and a new device starts in the VLAN it was seen in", async ({ page }) => {
  let posted: Record<string, unknown> = {};
  await page.route("**/api/v1/topology/devices", (route) => {
    posted = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: mockDevice({ id: 9, ip_address: "10.30.40.73" }) });
  });
  await open(page);
  await page.route("**/api/v1/topology/groups", (route) => route.fulfill({ json: [{ id: 4, name: "IoT", display_name: "VLAN 40 - IoT", vlan_id: "40", ip_range: "10.30.40.0/24", color: "#f97316", kind: "network", provider: null }] }));
  await page.reload();
  await expect(row(page, 1).locator(".nm-chip")).toHaveAttribute("style", /#f97316/);
  await expand(page, 1).click();
  await details(page).getByRole("button", { name: "Add 10.30.40.73 as a device" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Add device" }).click();
  await expect.poll(() => posted.topology_group_id).toBe(4);
});

for (const width of [390, 768, 1000]) {
  test(`events stack into cards when the panel is too narrow for columns at ${width}px`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("netmap.securityEventColumnWidths.v2", JSON.stringify([200, 120, 300, 300, 150, 150, 200])));
    await open(page, { width });
    const box = async (selector: string) => (await row(page, 1).locator(selector).first().boundingBox())!;
    const [when, source, target] = [await box(".security-when"), await box(":scope > .security-host"), await box(".security-target .security-host")];
    expect(source.y).toBeGreaterThanOrEqual(when.y + when.height - 1);
    expect(target.y).toBeGreaterThanOrEqual(source.y + source.height - 1);
    await expect(page.locator(".security-table-header")).toBeHidden();
    expect(await page.locator(".security-table").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  });
}

for (const index of [0, 40]) {
  test(`the open event stays exactly where it is while live events arrive (row ${index + 1})`, async ({ page }) => {
    const { emit } = await open(page, { list: Array.from({ length: 100 }, (_, item) => event(item + 1)) });
    await expand(page, index).click();
    await expect(details(page)).toBeVisible();
    const top = () => page.locator(".security-row-group--open").evaluate((element) => element.getBoundingClientRect().top);
    const before = await top();
    for (let id = 1001; id <= 1004; id += 1) emit(event(id, { received_at: new Date(latest + id).toISOString(), rule_id: "live" }));
    await expect(page.locator(".security-rule", { hasText: "live" })).toHaveCount(4);
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  });
}

const sentences: [string, Partial<FirewallEvent>, RegExp, RegExp][] = [
  ["a passed event", {}, /^Rhys-PC contacted Bitwarden using HTTPS\.$/, /^The firewall allowed it on .+ at .+\.$/],
  ["a blocked stranger", { src_ip: "10.30.40.73", dst_port: 22, action: "block" }, /^An unknown device \(10\.30\.40\.73\) tried to reach Bitwarden using SSH\.$/, /^The firewall blocked it on/],
  ["the internet", { src_ip: "45.148.10.77", dst_port: 3389, action: "reject" }, /^45\.148\.10\.77 on the internet tried to reach Bitwarden using RDP\.$/, /^The firewall rejected it on/],
  ["a leased name and a broadcast", { src_ip: "10.30.40.57", dst_ip: "10.30.40.255", dst_port: 137, action: "drop" }, /^Pixel-9 tried to reach every device on VLAN 40 - IoT using NetBIOS\.$/, /^The firewall dropped it on/],
  ["a port with no usual service", { dst_port: 8123 }, /^Rhys-PC contacted Bitwarden on port 8123\.$/, /allowed/],
  ["traffic without ports", { dst_port: null, src_port: null, protocol: "icmp" }, /^Rhys-PC contacted Bitwarden using ICMP\.$/, /allowed/],
  ["an unknown device as the target", { dst_ip: "10.30.40.73" }, /^Rhys-PC contacted an unknown device \(10\.30\.40\.73\) using HTTPS\.$/, /allowed/],
  ["missing details", { src_ip: null, dst_port: null, protocol: null, action: null }, /^An unknown address sent traffic to Bitwarden\.$/, /^The firewall did not say what it did with it\. Logged on .+ at .+\.$/],
];
for (const [name, over, headline, result] of sentences) {
  test(`details say what happened in one sentence: ${name}`, async ({ page }) => {
    await open(page, { list: [event(1, over)] });
    if (over.src_ip || over.dst_ip) await expect(row(page, 0)).toContainText(/Not in NetMap|Internet ·|DHCP lease/);
    await expand(page, 0).click();
    await expect(details(page).locator(".security-story p")).toHaveText(headline);
    await expect(details(page).locator(".security-story small")).toHaveText(result);
  });
}

test("details say an address is just an address when the lookup failed", async ({ page }) => {
  await open(page, { lookup: "fail" });
  await expand(page, 1).click();
  await expect(details(page).locator(".security-story p")).toHaveText("10.30.40.73 tried to reach Bitwarden using SSH.");
  await expect(details(page)).not.toContainText("Not in NetMap");
});

for (const [theme, width] of [["dark", 1600], ["light", 1600], ["dark", 390]] as const) {
  test(`the details read as two regular NetMap tables in ${theme} mode at ${width}px`, async ({ page }) => {
    await open(page, { theme, width });
    await expand(page, 1).click();
    const tables = await details(page).locator("table.nm-table").evaluateAll((all) => all.map((table) => {
      const look = (selector: string) => [...table.querySelectorAll(selector)].map((cell) => {
        const style = getComputedStyle(cell);
        return { weight: style.fontWeight, size: style.fontSize, color: style.color, background: style.backgroundColor, cut: cell.scrollWidth > cell.clientWidth + 1 };
      });
      return {
        heads: look("thead th"), labels: look("tbody th"), values: look("tbody td"),
        rows: [...table.querySelectorAll("tr")].map((row) => Math.round(row.getBoundingClientRect().top)),
        heights: [...table.querySelectorAll("tbody tr")].map((row) => row.getBoundingClientRect().height),
      };
    }));
    expect(tables).toHaveLength(2);
    for (const { heads, labels, values, heights } of tables) {
      expect(labels).toHaveLength(5);
      for (const group of [heads, labels, values]) expect(new Set(group.map((cell) => JSON.stringify(cell))).size).toBe(1);
      expect(values[0].weight).toBe("400");
      expect(labels[0].color).not.toBe(values[0].color);
      expect(labels[0].background).not.toBe(values[0].background);
      expect(labels[0].background).toBe(heads[0].background);
      expect(labels[0].cut || values[0].cut).toBe(false);
      if (width > 620) expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
    }
    if (width > 620) expect(tables[1].rows).toEqual(tables[0].rows);
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`a clear line separates every column in the details in ${theme} mode`, async ({ page }) => {
    await open(page, { theme, width: 1600 });
    await expand(page, 1).click();
    const lines = await details(page).locator(".nm-table").evaluateAll((tables) => {
      const luminance = (color: string) => {
        const context = document.createElement("canvas").getContext("2d")!;
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const surface = luminance(getComputedStyle(document.querySelector(".security-details")!).backgroundColor);
      return tables.flatMap((table) => [...table.querySelectorAll("th + th, th + td, td + td")].map((cell) => {
        const style = getComputedStyle(cell);
        const line = luminance(style.borderLeftColor);
        return style.borderLeftStyle === "solid" && parseFloat(style.borderLeftWidth) >= 1 ? (Math.max(line, surface) + 0.05) / (Math.min(line, surface) + 0.05) : 0;
      }));
    });
    expect(lines).toHaveLength(16);
    expect(Math.min(...lines)).toBeGreaterThanOrEqual(1.5);
  });
}

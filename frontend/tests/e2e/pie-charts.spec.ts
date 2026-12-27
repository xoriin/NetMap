import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const THEMES = ["light", "slate", "zinc"] as const;
const pie = (overrides: Record<string, unknown> = {}) => ({ version: 2, type: "pie", chart: true, bars: false, legend: false, labels: true, ...overrides });
const devices = (counts: Record<string, number>, field = "device_type") => Object.entries(counts)
  .flatMap(([value, count]) => Array.from({ length: count }, () => value))
  .map((value, i) => mockDevice({ id: i + 1, hostname: `d${i + 1}`, ip_address: `10.0.${i >> 8}.${i & 255}`, [field]: value }));
const statuses = (counts: Record<string, number>) => devices(counts, "status").map((d) => ({ ...d, monitor_status: d.status, expected_status: "online", is_monitored: true })) as ReturnType<typeof mockDevice>[];

async function boot(page: Page, { theme = "slate", list = devices({ router: 1 }), views = {} }: { theme?: string; list?: ReturnType<typeof mockDevice>[]; views?: Record<string, unknown> } = {}) {
  await page.route("**/api/v1/**", (route) => route.fulfill({ json: [] }));
  await setupCoreMocks(page);
  await setupTopologyMocks(page, list, []);
  await setupMonitoringMocks(page);
  await page.route("**/api/v1/auth/me/chart-views", (route) => route.fulfill({ json: views }));
  await page.addInitScript((value) => {
    localStorage.setItem("netmap.theme", value === "light" ? "light" : "dark");
    localStorage.setItem("netmap.dark_style", value === "zinc" ? "zinc" : "slate");
  }, theme);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 1000 });
}

const owner = (page: Page, id: string) => page.locator(`[data-chart-id="${id}"]`);
const slices = (chart: Locator) => chart.locator("svg :is(path, circle)[tabindex]");

/** Text drawn outside the pie must clear every slice, other text and the panel edge. */
const labelProblems = (chart: Locator) => chart.evaluate((el) => {
  const svg = el.querySelector("svg")!, body = el.closest(".nm-app-panel")!.getBoundingClientRect(), found: string[] = [];
  const marks = [...svg.querySelectorAll<SVGGeometryElement>("path[tabindex], circle[tabindex]")];
  const texts = [...svg.querySelectorAll("text")].map((t) => ({ t, r: t.getBoundingClientRect() }));
  if (svg.querySelector("rect")) found.push("a box covers the pie");
  texts.forEach(({ t, r }, i) => {
    if (r.left < body.left || r.right > body.right) found.push(`${t.textContent} leaves the panel`);
    const m = marks[0].getScreenCTM()!.inverse();
    const hit = marks.filter((mark) => [[r.left, r.top], [r.right, r.top], [r.left, r.bottom], [r.right, r.bottom]].some(([x, y]) => mark.isPointInFill(new DOMPoint(x, y).matrixTransform(m))));
    if (!t.matches(".nm-pie-share") && hit.length) found.push(`${t.textContent} covers a slice`);
    if (t.matches(".nm-pie-share") && hit.length !== 1) found.push(`${t.textContent} leaves its slice`);
    texts.slice(i + 1).forEach(({ t: other, r: o }) => { if (r.left < o.right && o.left < r.right && r.top < o.bottom - 4 && o.top < r.bottom - 4) found.push(`${t.textContent} overlaps ${other.textContent}`); });
  });
  return found;
});

for (const theme of THEMES) {
  test(`the Overview pie never runs into the columns or the panel edge in ${theme}`, async ({ page }) => {
    const views: Record<string, unknown> = { "overview.health-ring": pie() };
    await boot(page, { theme, list: statuses({ online: 46, offline: 50, unknown: 1 }), views });
    for (const position of ["left", "right", "top", "bottom"]) {
      views["overview.health-layout"] = pie({ type: "default", position });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(`/overview?${position}#charts`);
      for (const width of [1440, 820, 390]) {
        await page.setViewportSize({ width, height: 1000 });
        await expect(slices(owner(page, "overview.health-ring"))).toHaveCount(3);
        await expect.poll(() => page.locator(".overview-health-combo").evaluate((el) => {
          const round = el.querySelector('[data-pair-slot="0"] svg')!.getBoundingClientRect(), columns = el.querySelector('[data-pair-slot="1"] svg')!.getBoundingClientRect(), box = el.getBoundingClientRect();
          const apart = round.right <= columns.left + 1 || columns.right <= round.left + 1 || round.bottom <= columns.top + 1 || columns.bottom <= round.top + 1;
          return { apart, inside: round.left >= box.left - 1 && round.right <= box.right + 1 && columns.right <= box.right + 1, columns: columns.width > 160, page: document.documentElement.scrollWidth <= innerWidth };
        }), { message: `${position} at ${width}px` }).toEqual({ apart: true, inside: true, columns: true, page: true });
        await expect.poll(() => labelProblems(owner(page, "overview.health-ring")), { message: `${position} at ${width}px` }).toEqual([]);
      }
    }
  });

  test(`a pie on its own names every slice without covering any in ${theme}`, async ({ page }) => {
    const views = { "overview.health-ring": pie(), "overview.health-layout": pie({ type: "default", position: "top" }) };
    await boot(page, { theme, list: statuses({ online: 46, offline: 50, unknown: 1 }), views });
    await page.goto("/overview#charts");
    const chart = owner(page, "overview.health-ring");
    for (const width of [1440, 820, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const name of ["Online", "Offline", "Unknown"]) await expect(chart.locator(".nm-pie-name, .nm-chart-legend-label").filter({ hasText: new RegExp(`^${name}$`) })).toBeVisible();
      await expect.poll(() => labelProblems(chart), { message: `${width}px` }).toEqual([]);
    }
  });

  test(`slices that share a colour are separated and tinted apart in ${theme}`, async ({ page }) => {
    const sites = ["Headquarters Building North Wing", "Branch", "DC"].map((name, i) => ({ id: i + 1, name, display_name: name, color: i === 1 ? null : "#06b6d4", description: "", address: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" }));
    await boot(page, { theme, list: Array.from({ length: 9 }, (_, i) => mockDevice({ id: i + 1, site_id: (i % 3) + 1 })), views: { "locations.devices": pie({ bars: true }) } });
    await page.route("**/api/v1/topology/sites*", (route) => route.fulfill({ json: sites }));
    await page.goto("/locations");
    const chart = owner(page, "locations.devices");
    await expect(slices(chart)).toHaveCount(3);
    const looks = await slices(chart).evaluateAll((nodes) => nodes.map((n) => { const s = getComputedStyle(n); return { fill: s.fill, gap: s.stroke, width: s.strokeWidth }; }));
    expect(new Set(looks.map((l) => l.fill)).size).toBe(3);
    expect(looks.every((l) => l.width === "2px" && l.gap !== "none")).toBe(true);
    const bars = await chart.locator(".nm-bar-list-track i").evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).backgroundColor));
    expect(bars).toEqual(looks.map((l) => l.fill));
  });

  test(`shares printed on slices keep readable contrast in ${theme}`, async ({ page }) => {
    await boot(page, { theme, list: statuses({ online: 40, offline: 35, unknown: 25 }), views: { "overview.health-ring": pie() } });
    await page.goto("/overview#charts");
    const chart = owner(page, "overview.health-ring");
    await expect(chart.locator(".nm-pie-share")).toHaveText(["40%", "35%", "25%"]);
    const ratios = await chart.evaluate((el) => {
      const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const lum = (color: string) => { cv.fillStyle = color; cv.fillRect(0, 0, 1, 1); const [r, g, b] = [...cv.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const fills = [...el.querySelectorAll("path[tabindex]")].map((n) => lum(getComputedStyle(n).fill));
      return [...el.querySelectorAll(".nm-pie-share")].map((n, i) => { const a = lum(getComputedStyle(n).fill); return (Math.max(a, fills[i]) + 0.05) / (Math.min(a, fills[i]) + 0.05); });
    });
    expect(Math.min(...ratios)).toBeGreaterThanOrEqual(4.5);
  });
}

test("the Overview columns keep every status name beside a ring or a pie", async ({ page }) => {
  const views: Record<string, unknown> = {};
  await boot(page, { list: statuses({ online: 46, offline: 50, unknown: 1 }), views });
  for (const view of [undefined, pie()]) {
    if (view) views["overview.health-ring"] = view;
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`/overview?${view ? "pie" : "ring"}-${width}`);
      await expect(owner(page, "overview.health-ring").locator(view ? ".nm-pie" : ".nm-donut-ring")).toBeVisible();
      for (const name of ["Online", "Offline", "Unknown"]) await expect(owner(page, "overview.health-status").locator("svg text").filter({ hasText: new RegExp(`^${name}$`) })).toBeVisible();
    }
  }
});

test("a total under a pie says what it counts", async ({ page }) => {
  await boot(page, { list: devices({ router: 3, switch: 2 }), views: { "overview.device-types": pie({ bars: true }) } });
  await page.goto("/overview#charts");
  await expect(owner(page, "overview.device-types").locator(".nm-pie-total")).toHaveText("5 devices");
});

test("more than eight slices group the smallest as Other while bars list every one", async ({ page }) => {
  const counts = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`type-${i + 1}`, 20 - i]));
  await boot(page, { list: devices(counts), views: { "inventory.device-types": pie({ bars: true }) } });
  await page.goto("/inventory");
  const chart = owner(page, "inventory.device-types");
  await expect(chart.locator(".nm-bar-list li")).toHaveCount(14);
  await expect(slices(chart)).toHaveCount(8);
  await expect(slices(chart).last()).toHaveAttribute("aria-label", /^Other \(7\): 70, /);
  await slices(chart).last().hover();
  await expect(chart.locator(".nm-bar-list li.is-active")).toHaveCount(7);
  await expect(page.locator(".nm-chart-tip .nm-chart-tip-row")).toHaveCount(7);
});

test("tiny slices stay visible and move to a list when labels would cross the pie", async ({ page }) => {
  await boot(page, { list: devices({ router: 300, switch: 1, server: 1, printer: 1 }), views: { "inventory.device-types": pie() } });
  await page.goto("/inventory");
  const chart = owner(page, "inventory.device-types");
  await expect(slices(chart)).toHaveCount(4);
  const arcs = await slices(chart).evaluateAll((nodes) => nodes.map((n) => (n as SVGGeometryElement).getBBox().width));
  expect(Math.min(...arcs)).toBeGreaterThanOrEqual(5);
  await expect(chart.locator(".nm-chart-legend li")).toHaveCount(4);
  expect(await labelProblems(chart)).toEqual([]);
});

test("a pie is one Tab stop, moves with the arrow keys and gives screen readers its values", async ({ page }) => {
  await boot(page, { list: statuses({ online: 46, offline: 50, unknown: 1 }), views: { "overview.health-ring": pie() } });
  await page.goto("/overview#charts");
  const chart = owner(page, "overview.health-ring"), svg = chart.locator("svg").first();
  await expect(svg).toHaveAttribute("role", "group");
  await expect(svg).toHaveAttribute("aria-label", /Total 97 devices.*Online 46, 47%.*Offline 50, 52%.*Unknown 1, 1%/);
  await expect(chart.locator('svg [tabindex="0"]')).toHaveCount(1);
  await slices(chart).first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(slices(chart).nth(1)).toBeFocused();
  await expect(page.locator(".nm-chart-tip")).toContainText("52% of 97 devices");
  await expect(chart.locator(".nm-pie-focus")).toBeVisible();
  await expect(slices(chart).nth(1)).toHaveCSS("outline-style", "none");
  await expect(slices(chart).nth(0)).toHaveCSS("opacity", "0.55");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect(slices(chart).nth(2)).toBeFocused();
  await expect(chart.locator('svg [tabindex="0"]')).toHaveCount(1);
});

test("a selectable pie opens the slice it shows", async ({ page }) => {
  await boot(page, { list: statuses({ online: 46, offline: 50, unknown: 1 }), views: { "overview.health-status": pie() } });
  await page.goto("/overview#charts");
  const offline = owner(page, "overview.health-status").getByRole("button", { name: /^Offline: 50/ });
  await offline.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/monitoring\?status=offline/);
});

test("Traffic Mix draws each part in the colour its list uses, and an empty pie says so", async ({ page }) => {
  const views: Record<string, unknown> = {};
  let events = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, received_at: "2026-06-14T00:00:00Z", event_time: "2026-06-14T00:00:00Z", action: i < 5 ? "block" : i < 9 ? "pass" : "nat", src_ip: "10.0.0.1", dst_ip: "1.1.1.1", protocol: "tcp", raw_message: "" }));
  await boot(page, { views });
  await page.route("**/api/v1/syslog/events*", (route) => route.fulfill({ json: { retention_days: 7, total: events.length, offset: 0, limit: 100, events } }));
  await page.goto("/security");
  const chart = owner(page, "security.traffic-mix");
  await expect(chart.locator(".dash-donut-pct")).toHaveText("50%");
  await expect(slices(chart)).toHaveCount(3);
  const ring = await slices(chart).evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).stroke));
  const list = await chart.locator("li > span:first-child").evaluateAll((nodes) => nodes.map((n) => getComputedStyle(n).backgroundColor));
  expect(ring).toEqual(list);
  events = [];
  views["security.traffic-mix"] = pie();
  await page.reload();
  await expect(chart.locator("svg")).toContainText("No data");
});

test("a very large ring total stays inside the ring", async ({ page }) => {
  await boot(page);
  await page.route("**/api/v1/status-pages", (route) => route.fulfill({ json: [{ id: 1, name: "C", slug: "c", visibility: "public", heartbeat_window: "24h", updated_at: "2026-10-25T00:00:00Z", created_at: "2026-10-25T00:00:00Z", title: null }] }));
  await page.route("**/api/v1/status-pages/1/preview?*", (route) => route.fulfill({ json: { summary: { counts: { operational: 1284221, degraded: 803455, down: 640120, maintenance: 0, unknown: 0 } } } }));
  await page.goto("/monitoring#status-pages");
  const centre = owner(page, "status-pages.services").locator(".dash-donut-pct");
  await expect(centre).toBeVisible();
  await expect(centre).toHaveText("2.7M");
  expect(await centre.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(80);
  await expect(page.locator(".dash-stat", { hasText: "Monitored services" })).toContainText("2,727,796");
});

/** Ring text must be complete, inside the hole and clear of the other lines. */
const ringProblems = (chart: Locator) => chart.evaluate((el) => {
  const ring = el.querySelector(".nm-personal-ring, .nm-donut-ring")!, svg = ring.querySelector("svg")!.getBoundingClientRect(), found: string[] = [];
  const hole = svg.width * 0.35 - 2, cx = svg.x + svg.width / 2, cy = svg.y + svg.height / 2;
  const lines = [...ring.querySelectorAll(":is(strong, small, span)")].filter((node) => !node.childElementCount).map((node) => { const range = document.createRange(); range.selectNodeContents(node); return { node, r: range.getBoundingClientRect() }; });
  lines.forEach(({ node, r }, i) => {
    if (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflow !== "visible") found.push(`${node.textContent} is cut off`);
    const trim = r.height * 0.2, below = r.top >= svg.bottom - 1;
    if (!below && [r.left, r.right].some((x) => [r.top + trim, r.bottom - trim].some((y) => Math.hypot(x - cx, y - cy) > hole))) found.push(`${node.textContent} touches the ring`);
    lines.slice(i + 1).forEach(({ node: other, r: o }) => { if (r.left < o.right && o.left < r.right && r.top + trim < o.bottom - trim && o.top + trim < r.bottom - trim) found.push(`${node.textContent} overlaps ${other.textContent}`); });
  });
  return found;
});

for (const theme of THEMES) {
  test(`ring text is never cut off for any Values choice in ${theme}`, async ({ page }) => {
    const views: Record<string, unknown> = {};
    const list = statuses({ online: 78, offline: 3, unknown: 5 }).map((d, i) => ({ ...d, device_type: i < 60 ? "access_point" : "uninterruptible_power_supply" }));
    await boot(page, { theme, list, views });
    for (const [id, url, category] of [["overview.health-ring", "/overview#charts", null], ["overview.health-ring", "/overview#charts", "Online"], ["inventory.device-types", "/inventory", "Access_point"], ["inventory.device-types", "/inventory", "uninterruptible_power_supply"]] as const) {
      for (const values of ["value", "percent", "both"]) {
        delete views["overview.health-ring"];
        views[id] = pie({ type: "ring", values, category });
        for (const width of [1440, 390]) {
          if (width === 390 && url === "/inventory") continue;
          await page.setViewportSize({ width, height: 1000 });
          await page.goto(url.replace("#", `?${category}-${values}-${width}#`));
          await expect(owner(page, id).locator(".nm-personal-ring strong, .nm-donut-ring .dash-donut-pct")).toBeVisible();
          await expect.poll(() => ringProblems(owner(page, id)), { message: `${id} ${category} ${values} at ${width}px` }).toEqual([]);
        }
      }
    }
  });
}

test("a ring value with a unit clears the ring on a phone", async ({ page }) => {
  await boot(page, { views: { "admin.system.storage": pie({ type: "ring", values: "both" }) } });
  const size = (n: number) => ({ exists: true, bytes: n, wal_bytes: 0, shm_bytes: 0, total_bytes: n });
  const cache = { cached: true, age_seconds: 4, hits: 1, misses: 1 };
  await page.route("**/api/v1/system/diagnostics", (route) => route.fulfill({ json: { generated_at: "2026-10-24T09:41:00Z", database: { main: size(51300000), firewall: size(212600000) }, monitoring: { last_checked_at: null, device_status_counts: {}, cache: { ttl_seconds: 30, fleet_summary: cache, device_summaries: cache } }, syslog: { total_events: 1, retention_last_run_at: null, retention_last_deleted: 0, retention_last_error: null, last_event_received_at: null }, process: { pid: 1 } } }));
  await page.route("**/api/v1/admin/settings", (route) => route.fulfill({ json: { app_name: "NetMap", login_message: "", announcement: "", support_email: "", support_url: "", live_ping_enabled: true, monitor_interval_seconds: 120, idle_timeout_minutes: 15, ip_reservation_reminder_channels: [], backup_schedule_enabled: true, backup_schedule_interval_hours: 24, backup_retention_count: 7 } }));
  await page.route("**/api/v1/syslog/status", (route) => route.fulfill({ json: { enabled: true, udp_enabled: true, tcp_enabled: true, tls_enabled: false, udp_port: 1514, tcp_port: 1514, tls_port: 6514, retention_days: 7, allowlist_enabled: false, total_events: 1, retention_last_run_at: null, retention_last_deleted: 0, retention_last_error: null, last_event_received_at: null, received_packets: 1, stored_events: 1, dropped_unparsed: 0, denied_senders: 0 } }));
  await page.setViewportSize({ width: 390, height: 1000 });
  await page.goto("/admin#system");
  const chart = owner(page, "admin.system.storage");
  await expect(chart.locator(".nm-personal-ring strong")).toHaveText("263.9 MB");
  await expect.poll(() => ringProblems(chart)).toEqual([]);
});

test("a pie on its own uses a list instead of cutting off long names or values", async ({ page }) => {
  const views: Record<string, unknown> = { "overview.device-types": pie({ values: "both" }) };
  await boot(page, { list: devices({ uninterruptible_power_supply_for_the_server_room: 3, switch: 2 }), views });
  await page.goto("/overview#charts");
  const chart = owner(page, "overview.device-types");
  await expect(chart.locator(".nm-chart-legend li")).toHaveCount(2);
  await expect(chart.locator(".nm-pie text").filter({ hasText: "…" })).toHaveCount(0);
});

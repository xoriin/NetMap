import { expect, test, type Page } from "@playwright/test";
import { mockDevice, setupCoreMocks, setupInventoryMocks, setupTopologyMocks } from "./helpers/api-mocks";

const device = mockDevice({ id: 1, hostname: "bitwarden", ip_address: "10.30.20.6", topology_group: "Servers", snmp_profile_id: 1 });
const latest = Date.UTC(2026, 11, 27, 6, 41, 12);
type Row = [src: string | null, dst: string | null, port: number | null, protocol: string | null, action: string | null, relation: string, secondsAgo: number];
const rows: Row[] = [
  ["10.30.10.11", "10.30.20.6", 443, "tcp", "pass", "destination", 0],
  ["10.30.10.11", "10.30.20.6", 443, "tcp", "pass", "destination", 5],
  ["10.30.10.11", "10.30.20.6", 443, "tcp", "pass", "destination", 9],
  ["10.30.20.6", "1.1.1.1", 53, "udp", "pass", "source", 60],
  ["10.30.10.11", "10.30.20.6", 443, "tcp", "pass", "destination", 70],
  ["45.148.10.77", "10.30.20.6", 22, "tcp", "drop", "destination", 90],
  ["2001:db8:1234:5678:9abc:def0:1234:5678", "10.30.20.6", null, "icmp", "reject", "destination", 120],
  [null, "10.30.20.6", null, null, null, "destination", 2 * 86_400],
];
const summary = (list: Row[], counts = { blocked_count: 23, passed_count: 4680, total_count: 4710 }) => ({
  device_id: 1, window_hours: 24, ...counts, last_seen_event_time: list.length ? new Date(latest).toISOString() : null,
  events: list.map(([src_ip, dst_ip, dst_port, protocol, action, relation, ago], index) => ({
    id: index + 1, received_at: new Date(latest - ago * 1000).toISOString(), event_time: null, src_ip, dst_ip, src_port: 51000 + index, dst_port, protocol, action, relation,
    interface: "vlan20", direction: "in", rule_id: null, reason: "match",
  })),
});

async function open(page: Page, { where = "topology", theme = "dark", width = 1600, body = summary(rows) as object } = {}) {
  await page.clock.setFixedTime(new Date(latest + 60_000));
  await page.addInitScript((mode) => localStorage.setItem("netmap.theme", mode), theme);
  await page.setViewportSize({ width, height: 1000 });
  await setupCoreMocks(page);
  await setupInventoryMocks(page, [device]);
  await setupTopologyMocks(page, [device], []);
  await page.route("**/api/v1/tools/snmp/profiles", (route) => route.fulfill({ json: [{ id: 1, name: "Core", version: "v2c", community: null, port: 161, timeout_seconds: 2, retries: 1 }] }));
  await page.route("**/api/v1/topology/devices/*/security-events?*", (route) => route.fulfill({ json: body }));
  if (where === "topology") {
    await page.goto("/topology#full");
    await page.locator(".topology-overlay-node").first().dispatchEvent("click");
  } else {
    await page.goto("/inventory#devices");
    await page.locator(width > 760 ? '[aria-label="Open bitwarden details"]' : ".phone-device").click();
  }
  if (where !== "topology" && width <= 760) await page.getByRole("link", { name: "Firewall activity" }).click();
  else await page.locator(".device-detail-tab", { hasText: "Activity" }).click();
}
const events = (page: Page) => page.locator(".device-security-panel .nm-event-list li");

test("events name the other device, what happened and how often in a row", async ({ page }) => {
  await open(page);
  await expect(events(page)).toHaveCount(6);
  await expect(events(page).nth(0)).toContainText("10.30.10.11");
  await expect(events(page).nth(0)).toContainText("×3");
  await expect(events(page).nth(0)).toContainText("Passed · Incoming · TCP 443");
  await expect(events(page).nth(1)).toContainText("1.1.1.1");
  await expect(events(page).nth(1)).toContainText("Passed · Outgoing · UDP 53");
  await expect(events(page).nth(2)).not.toContainText("×");
  await expect(events(page).nth(3)).toContainText("Blocked · Incoming · TCP 22");
  await expect(events(page).nth(3).locator(".dash-status-dot--offline")).toHaveCount(1);
  await expect(events(page).nth(4)).toContainText("Blocked · Incoming · ICMP");
  await expect(events(page).nth(5)).toContainText("Unknown address");
});

test("times show the date only when the event is not from today", async ({ page }) => {
  await open(page);
  const [today, older] = await page.evaluate(([a, b]) => [
    new Date(a).toLocaleTimeString([], { timeStyle: "medium" }),
    new Date(b).toLocaleDateString([], { dateStyle: "short" }),
  ], [latest, latest - 2 * 86_400_000]);
  await expect(events(page).nth(0).locator("time")).toHaveText(today);
  await expect(events(page).nth(5).locator("time")).toContainText(older);
});

test("the summary adds up and shows events that were neither passed nor blocked", async ({ page }) => {
  await open(page);
  const panel = page.locator(".device-security-panel");
  await expect(panel).toContainText("4,710 events");
  await expect(panel).toContainText("Last 24 hours");
  await expect(panel.locator(".nm-chart-legend")).toHaveText(/Passed\s*4,680.*Blocked\s*23.*Other\s*7/);
});

test("a device with no events says so once", async ({ page }) => {
  await open(page, { body: summary([], { blocked_count: 0, passed_count: 0, total_count: 0 }) });
  await expect(page.locator(".device-security-panel")).toHaveText("No events in the last 24 hours.");
});

for (const where of ["topology", "inventory"]) for (const theme of ["light", "dark"]) for (const width of [1600, 390]) {
  test(`the Activity tab is readable and inset in ${where}, ${theme}, ${width}px`, async ({ page }) => {
    await open(page, { where, theme, width });
    await expect(events(page)).toHaveCount(6);
    const found = await page.locator(".device-security-panel").evaluate((panel) => {
      const rgb = (color: string) => {
        const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        context.fillStyle = color; context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const light = (color: number[]) => color.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      let back: Element | null = panel;
      while (back && rgb(getComputedStyle(back).backgroundColor)[3] < 255) back = back.parentElement;
      const behind = light(rgb(getComputedStyle(back!).backgroundColor));
      const ratio = (el: Element) => { const own = light(rgb(getComputedStyle(el).color)); return (Math.max(own, behind) + 0.05) / (Math.min(own, behind) + 0.05); };
      const outer = panel.closest(".details-panel, aside, [role=complementary], .phone-card")!.getBoundingClientRect();
      const texts = [...panel.querySelectorAll("strong, small, time, h4, .nm-chart-legend li, .nm-chart-legend strong")];
      return {
        contrast: Math.min(...texts.map(ratio)),
        insets: [...panel.querySelectorAll(".nm-event-list li, .device-activity-summary > *, h4")].flatMap((el) => { const style = getComputedStyle(el); const box = el.getBoundingClientRect(); return [box.left + parseFloat(style.paddingLeft) - outer.left, outer.right - box.right + parseFloat(style.paddingRight)]; }),
        overlaps: [...panel.querySelectorAll(".nm-event-list li")].filter((row) => {
          const range = document.createRange(); range.selectNodeContents(row.querySelector("strong")!);
          return range.getBoundingClientRect().right > row.querySelector("time")!.getBoundingClientRect().left;
        }).length,
        spills: panel.scrollWidth > panel.clientWidth,
      };
    });
    expect(found.contrast).toBeGreaterThanOrEqual(4.5);
    expect(Math.min(...found.insets)).toBeGreaterThanOrEqual(12);
    expect(Math.max(...found.insets)).toBeLessThanOrEqual(26);
    expect(found.overlaps).toBe(0);
    expect(found.spills).toBe(false);
  });
}

test("SNMP preview changes use the same rows", async ({ page }) => {
  await open(page);
  await page.route("**/api/v1/topology/devices/1/snmp/arp-enrichment", (route) => route.fulfill({
    json: { source_device_id: 1, source_profile_id: 1, changes: [{ device_id: 1, ip_address: "10.30.20.6", field: "mac_address", current: null, suggested: "aa:bb:cc:dd:ee:ff" }] },
  }));
  await page.locator(".device-detail-tab", { hasText: "Details" }).click();
  await page.getByRole("button", { name: "SNMP ARP preview" }).click();
  await expect(events(page)).toContainText("10.30.20.6");
  await expect(events(page)).toContainText("empty → aa:bb:cc:dd:ee:ff");
});

for (const [where, width] of [["topology", 1600], ["inventory", 1600], ["inventory", 390]] as const) {
  test(`the event list lines up with the summary above it in ${where} at ${width}px`, async ({ page }) => {
    await open(page, { where, width });
    await expect(events(page)).toHaveCount(6);
    const edges = await page.locator(".device-security-panel").evaluate((panel) => {
      const inner = (selector: string) => {
        const node = panel.querySelector(selector)!;
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return [Math.round(box.left + parseFloat(style.paddingLeft)), Math.round(box.right - parseFloat(style.paddingRight))];
      };
      return { summary: inner(".device-activity-summary"), list: inner(".nm-event-list") };
    });
    expect(edges.list).toEqual(edges.summary);
  });
}

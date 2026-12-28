import { expect, test, type Page } from "@playwright/test";
import { mockDevice, mockMonitoringDevice, setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

const names = ["Core Switch", "Mail", "Office AP"];
const devices = names.map((display_name, index) => mockDevice({ id: index + 1, display_name, hostname: `host-${index}`, ip_address: `10.30.1.1${index}`, device_type: "server", tags: index === 1 ? ["production", "mail"] : [] }));
const monitored = [
  mockMonitoringDevice({ device_id: 1, display_name: "Core Switch", ip_address: "10.30.1.10", device_type: "server" }),
  mockMonitoringDevice({ device_id: 2, display_name: "Mail", ip_address: "10.30.1.11", device_type: "server", status: "offline", health_status: "unhealthy", compliance_24h: 0.91 }),
  mockMonitoringDevice({ device_id: 3, display_name: "Office AP", ip_address: "10.30.1.12", device_type: "server", status: "offline", expected_status: "offline" }),
];
const endpoint = { enabled: true, last_status: "online", last_checked_at: "2026-10-22T00:35:47Z", uptime_24h: 99.8, uptime_7d: 99.9, avg_response_time_24h: 45, heartbeat: Array(30).fill("online") };
const endpoints = [
  { ...endpoint, id: 1, name: "Google", url: "https://www.google.com/" },
  { ...endpoint, id: 2, name: "Shop", url: "https://shop.example/", last_status: "offline", uptime_24h: 91, tags: ["production"] },
  { ...endpoint, id: 3, name: "Old site", url: "https://old.example/", enabled: false },
];

async function boot(page: Page, theme = "slate", width = 1600) {
  await page.addInitScript((name) => {
    localStorage.setItem("netmap.theme", name === "light" ? "light" : "dark");
    if (name !== "light") localStorage.setItem("netmap.dark_style", name);
  }, theme);
  await page.setViewportSize({ width, height: 1000 });
  await setupCoreMocks(page);
  await setupInventoryMocks(page, devices);
  await setupTopologyMocks(page, devices, []);
  await setupMonitoringMocks(page, monitored);
  await page.route("**/api/v1/tools/snmp/profiles", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/monitors", (route) => route.fulfill({ json: endpoints }));
}

const tables = {
  Inventory: { path: "/inventory", header: ".inventory-table-header", row: ".inventory-row", name: ".inventory-row-device", mono: ".inventory-row > .nm-ip" },
  Devices: { path: "/monitoring#devices", header: ".mon-table--fleet thead tr", row: ".mon-table--fleet tbody tr", name: ".mon-row-name", mono: ".mon-table--fleet td .nm-ip" },
  Endpoints: { path: "/monitoring#endpoints", header: ".monitors-table thead tr", row: ".monitors-table tbody tr", name: ".mon-row-name", mono: ".monitors-table td .nm-ip" },
};

async function look(page: Page, table: (typeof tables)[keyof typeof tables]) {
  await page.goto(table.path);
  await expect(page.locator(table.row)).toHaveCount(3);
  await page.mouse.move(0, 0);
  return page.evaluate(({ header, row, name, mono }) => {
    const first = (selector: string) => document.querySelector<HTMLElement>(selector)!;
    const text = (element: HTMLElement) => { const { color, fontFamily, fontSize, fontWeight } = getComputedStyle(element); return { color, fontFamily, fontSize, fontWeight }; };
    const cell = first(row).tagName === "TR" ? first(`${row} td:nth-child(2)`) : first(row);
    const head = first(header).tagName === "TR" ? first(`${header} th:nth-child(2)`) : first(header);
    const pill = first(`${row} .status-pill`);
    return {
      headerHeight: Math.round(first(header).getBoundingClientRect().height),
      headerBackground: getComputedStyle(head).backgroundColor,
      rowHeights: [...document.querySelectorAll(row)].map((item) => Math.round(item.getBoundingClientRect().height)),
      background: getComputedStyle(cell).backgroundColor,
      name: text(first(name)),
      address: text(first(mono)),
      pill: pill && { ...text(pill), height: Math.round(pill.getBoundingClientRect().height), background: getComputedStyle(pill).backgroundColor },
      dot: Math.round(first(`${name} .status-dot`).getBoundingClientRect().width),
    };
  }, table);
}

for (const theme of ["light", "slate", "zinc"]) for (const kind of ["Devices", "Endpoints"] as const) {
  test(`Monitoring's ${kind} rows look like Inventory's in ${theme}`, async ({ page }) => {
    await boot(page, theme);
    const inventory = await look(page, tables.Inventory);
    const monitoring = await look(page, tables[kind]);
    expect(monitoring).toEqual(inventory);
  });
}

for (const kind of ["Devices", "Endpoints"] as const) for (const width of [1280, 1600]) {
  test(`${kind} headings and values start at the same edge at ${width}px`, async ({ page }) => {
    await boot(page, "slate", width);
    await page.goto(tables[kind].path);
    await expect(page.locator(tables[kind].row)).toHaveCount(3);
    const offsets = await page.locator(tables[kind].row).first().evaluate((row) => {
      const start = (element: Element) => { const range = document.createRange(); range.selectNodeContents(element); return range.getBoundingClientRect().left - element.getBoundingClientRect().left; };
      const heads = [...row.closest("table")!.querySelectorAll("thead th")];
      return [...row.children].map((cell, index) => ({ head: heads[index].textContent!.trim(), align: getComputedStyle(cell).textAlign, delta: Math.abs(start(heads[index]) - start(cell)) })).filter(({ head }) => head);
    });
    for (const { head, align, delta } of offsets) {
      expect([head, align]).toEqual([head, expect.stringMatching(/left|start/)]);
      expect([head, delta <= 1.5]).toEqual([head, true]);
    }
  });
}

test("Devices shows the state in words and the heartbeat in its own column", async ({ page }) => {
  await boot(page);
  await page.goto("/monitoring#devices");
  await expect(page.locator(".mon-table--fleet thead th")).toHaveText(["", "Device", "IP", "Type", "Status", "Heartbeat", "24 h", "7 d", "Latency", "Services", "Checked"]);
  const row = (name: string) => page.locator(".mon-row", { hasText: name });
  await expect(row("Core Switch").locator(".status-pill")).toHaveText("online");
  await expect(row("Mail").locator(".status-pill")).toHaveText("offline");
  await expect(row("Mail").locator(".status-pill")).toHaveClass(/offline/);
  await expect(row("Office AP").locator(".status-pill")).toHaveText("expected offline");
  await expect(row("Office AP").locator(".status-pill")).toHaveClass(/online/);
  await expect(row("Mail").locator("td").nth(5).locator(".heartbeat-bar--sm")).toBeVisible();
  await expect(row("Mail").locator(".mon-row-tags")).toContainText("production, mail");
  const status = page.locator(".mon-table--fleet th", { hasText: "Status" });
  await status.getByRole("button").click();
  await expect(status).toHaveAttribute("aria-sort", "ascending");
  await status.getByRole("button").click();
  await expect(page.locator(".mon-row .status-pill").first()).toHaveText("offline");
});

test("Endpoints shows the state in words", async ({ page }) => {
  await boot(page);
  await page.goto("/monitoring#endpoints");
  await expect(page.locator(".monitors-table thead th")).toHaveText(["", "Name", "URL", "Status", "Heartbeat", "24 h", "7 d", "Latency", "Certificate", "Checked", ""]);
  const row = (name: string) => page.locator(".monitors-table tbody tr", { hasText: name });
  await expect(row("Google").locator(".status-pill")).toHaveText("online");
  await expect(row("Shop").locator(".status-pill")).toHaveText("offline");
  await expect(row("Old site").locator(".status-pill")).toHaveText("paused");
});

for (const kind of ["Devices", "Endpoints"] as const) {
  test(`the ${kind} toolbar has filters on the left and search on the right`, async ({ page }) => {
    await boot(page);
    await page.goto(tables[kind].path);
    await expect(page.locator(tables[kind].row)).toHaveCount(3);
    const header = page.locator(kind === "Devices" ? ".mon-device-window-header" : ".monitors-table-toolbar");
    const [box, search, filter, button] = await Promise.all([header, header.locator(".nm-search").first(), header.locator(".mon-filter-picker, .nm-select").first(), header.locator(".nm-btn--primary")].map(async (item) => (await item.boundingBox())!));
    expect(filter.x).toBeLessThan(box.x + 300);
    expect(filter.x).toBeLessThan(search.x);
    expect(search.x).toBeLessThan(button.x);
    expect(button.x + button.width).toBeGreaterThan(box.x + box.width - 24);
  });

  test(`a column width saved for the old ${kind} table does not break the new one`, async ({ page }) => {
    await boot(page);
    await page.addInitScript(() => localStorage.setItem("netmap.mon_col_widths_v9", JSON.stringify([380, 140, 100, 100, 100, 100, 100])));
    await page.goto(tables[kind].path);
    await expect(page.locator(tables[kind].row)).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  test(`${kind} rows become cards on a phone with nothing cut off`, async ({ page }) => {
    await boot(page, "slate", 390);
    await page.goto(tables[kind].path);
    const rows = page.locator(tables[kind].row);
    await expect(rows).toHaveCount(3);
    const wide = await rows.evaluateAll((list) => list.flatMap((row) => [...row.querySelectorAll("*")].filter((item) => item.getBoundingClientRect().right > row.getBoundingClientRect().right + 1).map((item) => item.className)));
    expect(wide).toEqual([]);
    await expect(rows.first().locator(".heartbeat-bar--sm")).toBeVisible();
    await expect(rows.first().locator(".status-pill")).toBeVisible();
    await expect(rows.first().locator(".nm-ip")).toBeVisible();
    const [name, beat] = [(await rows.first().locator(".mon-row-name").boundingBox())!, (await rows.first().locator(".heartbeat-bar--sm").boundingBox())!];
    expect(beat.y).toBeGreaterThan(name.y + name.height - 1);
    expect(beat.width).toBeGreaterThan(280);
    const last = (await rows.first().locator(".heartbeat-beat").last().boundingBox())!;
    expect(last.x + last.width).toBeGreaterThan(beat.x + beat.width - 4);
  });
}

test("the Filters button only shows where the filters are folded away", async ({ page }) => {
  await boot(page);
  await page.goto("/monitoring#devices");
  await expect(page.locator(".mon-row")).toHaveCount(3);
  await expect(page.locator(".mon-device-window-header .nm-phone-filters-btn")).toBeHidden();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.locator(".mon-device-window-header .nm-phone-filters-btn")).toBeVisible();
});

test("dragging a Devices divider changes only that column", async ({ page }) => {
  await boot(page);
  await page.goto("/monitoring#devices");
  await expect(page.locator(".mon-row")).toHaveCount(3);
  const heads = page.locator(".mon-table--fleet thead th");
  const widths = () => heads.evaluateAll((list) => list.map((item) => Math.round(item.getBoundingClientRect().width)));
  const before = await widths();
  const handle = (await heads.nth(2).locator(".mon-col-resize-handle").boundingBox())!;
  await page.mouse.move(handle.x + 3, handle.y + 10);
  await page.mouse.down();
  await page.mouse.move(handle.x + 43, handle.y + 10, { steps: 4 });
  await page.mouse.up();
  const after = await widths();
  expect(Math.abs(after[2] - before[2] - 40)).toBeLessThanOrEqual(2);
  for (const index of [1, 3, 4, 5, 6, 7, 8, 9, 10]) expect(Math.abs(after[index] - before[index])).toBeLessThanOrEqual(1);
  await heads.nth(2).locator(".mon-col-resize-handle").dblclick();
  await expect.poll(widths).toEqual(before);
});

for (const kind of ["Devices", "Endpoints"] as const) {
  test(`${kind} fits a 1600px window with no label cut short`, async ({ page }) => {
    await boot(page);
    await page.goto(tables[kind].path);
    await expect(page.locator(tables[kind].row)).toHaveCount(3);
    const table = page.locator(kind === "Devices" ? ".mon-table--fleet" : ".monitors-table");
    expect(await table.evaluate((node: HTMLElement) => node.offsetWidth - node.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
    const cut = await table.evaluate((node) => [...node.querySelectorAll<HTMLElement>(".status-pill-text, .mon-cell-checked, .mon-cell-day, .mon-cell-latency, .mon-cell-actions")].filter((item) => item.scrollWidth > item.clientWidth).map((item) => item.textContent));
    expect(cut).toEqual([]);
  });
}

for (const kind of ["Devices", "Endpoints"] as const) for (const width of [1600, 1920]) {
  test(`${kind} readings stay small and heartbeat bars stay 7px at ${width}px`, async ({ page }) => {
    await boot(page, "slate", width);
    await page.goto(tables[kind].path);
    const row = page.locator(tables[kind].row).first();
    await expect(row).toBeVisible();
    for (const cell of ["day", "week", "latency", "checked"]) await expect(row.locator(`.mon-cell-${cell}`)).toHaveCSS("font-size", "12px");
    if (kind === "Devices") await expect(row.locator(".mon-port-badge").first()).toHaveCSS("font-size", "10px");
    const beats = await row.locator(".heartbeat-beat").evaluateAll((list) => list.map((beat) => Math.round(beat.getBoundingClientRect().width * 10) / 10));
    expect(new Set(beats)).toEqual(new Set([7]));
  });
}

for (const theme of ["light", "slate", "zinc"]) {
  test(`Monitoring's filter boxes use Inventory's colours in ${theme}`, async ({ page }) => {
    await boot(page, theme);
    const colours = async (path: string, box: string) => {
      await page.goto(path);
      await expect(page.locator(box).first()).toBeVisible();
      await page.mouse.move(0, 0);
      return page.locator(box).first().evaluate((node) => { const { backgroundColor, borderTopColor, color } = getComputedStyle(node); return { backgroundColor, borderTopColor, color }; });
    };
    const inventory = await colours("/inventory", ".inv-toolbar-controls .nm-swatch-trigger");
    expect(await colours("/monitoring#devices", ".mon-device-window-header .nm-swatch-trigger")).toEqual(inventory);
  });
}

for (const theme of ["light", "slate", "zinc"]) for (const kind of ["Devices", "Endpoints"] as const) {
  test(`the ${kind} Tags menu reads like the other filter menus and is never cut off in ${theme}`, async ({ page }) => {
    await boot(page, theme);
    await page.goto(tables[kind].path);
    const filter = page.locator(".mon-tag-filter");
    await filter.getByRole("button").first().click();
    const menu = filter.locator(".nm-menu-panel");
    await menu.getByLabel("production").check();
    await expect(page.locator(tables[kind].row)).toHaveCount(1);
    for (const text of [menu.locator("strong"), menu.locator("label span").first()]) await expect(text).toHaveCSS("font-size", "12px");
    const clear = menu.getByRole("button", { name: "Clear tags" });
    expect(await clear.evaluate((node) => { const box = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(box.x + box.width / 2, box.bottom - 3)); })).toBe(true);
    await clear.click();
    await expect(page.locator(tables[kind].row)).toHaveCount(3);
  });
}

import { expect, test, type Page, type Request } from "@playwright/test";
import { mockUser, setupCoreMocks, setupTopologyMocks } from "./helpers/api-mocks";

const LEVELS = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] as const;

type Entry = {
  id: number;
  timestamp: string;
  level: string;
  logger: string;
  source: string;
  message: string;
  exception: string | null;
};

function iso(secondsAgo: number) {
  return new Date(Date.now() - secondsAgo * 1000).toISOString().replace(/\.\d+Z$/, ".000Z");
}

function entry(row: Partial<Entry> & Pick<Entry, "id" | "message">): Entry {
  return {
    timestamp: iso(row.id),
    level: "INFO",
    logger: "app.api.v1.app_logs",
    source: "api",
    exception: null,
    ...row,
  };
}

function pageOf(rows: Entry[], extra: Record<string, unknown> = {}) {
  const ids = rows.map((row) => row.id);
  const latest = ids.length ? Math.max(...ids) : 0;
  const oldest = ids.length ? Math.min(...ids) : null;
  return {
    entries: rows,
    order: "desc",
    count: rows.length,
    has_more: false,
    next_since_id: latest,
    next_before_id: null,
    oldest_id: oldest,
    latest_id: latest || null,
    capacity: 5000,
    dropped: 0,
    wrapped: false,
    gap: false,
    sources: ["api", "monitors"],
    loggers: ["app.api.v1.app_logs", "app.services.monitors"],
    levels: [...LEVELS],
    ...extra,
  };
}

function query(request: Request) {
  return new URL(request.url()).searchParams;
}

async function boot(page: Page, user?: Record<string, unknown>) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    localStorage.setItem("netmap.theme", "dark");
    localStorage.setItem("netmap.dark_style", "slate");
  });
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  await page.route("**/api/v1/auth/users", (route) => route.fulfill({ json: [] }));
  if (user) await page.route("**/api/v1/auth/me", (route) => route.fulfill({ json: user }));
  await page.setViewportSize({ width: 1440, height: 1000 });
}

async function openLogs(page: Page) {
  await boot(page);
  await page.goto("/admin#logs");
  await expect(page.getByRole("heading", { name: "Logs", exact: true })).toBeVisible();
}

test("Logs is an Admin section and no longer a tool", async ({ page }) => {
  await serve(page, MIXED);
  await boot(page);
  await page.goto("/admin#credentials");
  await page.locator(".sidebar-admin-link", { hasText: /^Logs$/ }).click();
  await expect(page).toHaveURL(/\/admin#logs$/);
  await expect(page.locator(".log-row")).toHaveCount(5);
  await page.goto("/tools");
  await expect(page.getByRole("tab", { name: "DNS Lookup", exact: true })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Logs", exact: true })).toHaveCount(0);
});

for (const [allowed, permissions] of [[true, ["diagnostics_view"]], [false, ["backup_manage"]]] as const) {
  test(`Admin ${allowed ? "shows" : "hides"} Logs for a user with only ${permissions[0]}`, async ({ page }) => {
    let requests = 0;
    await page.route("**/api/v1/tools/logs**", (route) => { requests += 1; return route.fulfill({ json: pageOf(MIXED, { next_since_id: 5 }) }); });
    await boot(page, { ...mockUser, role: "NetworkAdmin", permissions: [...permissions] });
    await page.goto("/admin#logs");
    await expect(page.locator(".sidebar-admin-link", { hasText: /^System$/ })).toBeVisible();
    await expect(page.locator(".sidebar-admin-link", { hasText: /^Logs$/ })).toHaveCount(allowed ? 1 : 0);
    await expect(page.locator(".log-row")).toHaveCount(allowed ? 5 : 0);
    if (!allowed) expect(requests).toBe(0);
  });
}

test("the log uses the full page width", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  await expect(page.locator(".log-row")).toHaveCount(5);
  const [panel, content] = await page.locator(".admin-logs-panel").evaluate((el) => [el.getBoundingClientRect().width, el.closest(".admin-purpose-content")!.getBoundingClientRect().width]);
  expect(content - panel).toBeLessThanOrEqual(1);
});

test("losing access explains itself and stops asking for entries", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/v1/tools/logs**", (route) => {
    requests += 1;
    return route.fulfill({ status: 403, json: { detail: "System diagnostics access" } });
  });
  await boot(page);
  await page.goto("/admin#logs");
  await expect(page.getByRole("alert")).toHaveText("You no longer have permission to view logs.");
  const before = requests;
  await page.waitForTimeout(3500);
  expect(requests).toBe(before);
});

test("filters are passed as query params", async ({ page }) => {
  const requests: URLSearchParams[] = [];
  const first = entry({ id: 2, message: "listener started", source: "api" });
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    requests.push(query(route.request()));
    return route.fulfill({ json: pageOf([first]) });
  });
  await openLogs(page);
  await expect(page.getByText("listener started")).toBeVisible();
  const toolbar = page.locator(".logs-toolbar");
  await toolbar.getByRole("combobox", { name: "Level", exact: true }).selectOption("WARNING");
  await toolbar.getByRole("combobox", { name: "Source", exact: true }).selectOption("api");
  await toolbar.getByLabel("Text", { exact: true }).fill("timeout");
  await toolbar.getByRole("button", { name: "Any time", exact: true }).click();
  await toolbar.getByLabel("Since", { exact: true }).fill("2026-11-20T10:00");
  await toolbar.getByLabel("Until", { exact: true }).fill("2026-11-20T11:00");
  const hasFilters = (params: URLSearchParams) =>
    params.get("level") === "WARNING"
    && params.get("source") === "api"
    && params.get("q") === "timeout"
    && (params.get("since") ?? "").endsWith("Z")
    && (params.get("until") ?? "").endsWith("Z");
  await expect.poll(() => requests.some(hasFilters)).toBe(true);
  const matched = requests.find(hasFilters)!;
  expect(matched.has("since_id")).toBe(false);
  expect(matched.has("before_id")).toBe(false);
  expect(new Date(matched.get("since")!).toISOString()).toBe(matched.get("since"));
  expect(new Date(matched.get("until")!).toISOString()).toBe(matched.get("until"));
});

test("polling appends new entries with since_id", async ({ page }) => {
  const seen: string[] = [];
  const first = [entry({ id: 2, message: "first line" }), entry({ id: 1, message: "older line" })];
  const newer = [entry({ id: 3, message: "fresh line", level: "WARNING", source: "monitors" })];
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const params = query(route.request());
    const sinceId = params.get("since_id");
    seen.push(sinceId ?? "initial");
    if (sinceId === "2") return route.fulfill({ json: pageOf(newer, { next_since_id: 3, latest_id: 3 }) });
    return route.fulfill({ json: pageOf(first, { next_since_id: 2, latest_id: 2, oldest_id: 1 }) });
  });
  await openLogs(page);
  await expect(page.getByText("first line")).toBeVisible();
  await expect(page.getByText("fresh line")).toBeVisible({ timeout: 8000 });
  expect(seen).toContain("2");
});

test("has_more on a poll refetches immediately", async ({ page }) => {
  const polls: { sinceId: string; at: number }[] = [];
  const started = Date.now();
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const sinceId = query(route.request()).get("since_id");
    if (!sinceId) {
      return route.fulfill({ json: pageOf([entry({ id: 2, message: "seed" })], { next_since_id: 2 }) });
    }
    polls.push({ sinceId, at: Date.now() - started });
    if (sinceId === "2") {
      return route.fulfill({
        json: pageOf([entry({ id: 3, message: "batch one" })], { has_more: true, next_since_id: 3, latest_id: 4 }),
      });
    }
    return route.fulfill({ json: pageOf([entry({ id: 4, message: "batch two" })], { next_since_id: 4, latest_id: 4 }) });
  });
  await openLogs(page);
  await expect(page.getByText("seed")).toBeVisible();
  await expect(page.getByText("batch two")).toBeVisible({ timeout: 8000 });
  const first = polls.find((item) => item.sinceId === "2");
  const second = polls.find((item) => item.sinceId === "3");
  expect(first).toBeTruthy();
  expect(second).toBeTruthy();
  expect(second!.at - first!.at).toBeLessThan(1500);
});

test("a gap response shows the dropped-entries notice", async ({ page }) => {
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const sinceId = query(route.request()).get("since_id");
    if (sinceId) {
      return route.fulfill({
        json: pageOf([entry({ id: 10, message: "after wrap" })], { gap: true, dropped: 8, wrapped: true, next_since_id: 10, latest_id: 10 }),
      });
    }
    return route.fulfill({ json: pageOf([entry({ id: 2, message: "before wrap" })], { next_since_id: 2 }) });
  });
  await openLogs(page);
  await expect(page.getByText("before wrap")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText("Some entries were dropped", { timeout: 8000 });
});

test("Load older requests before_id", async ({ page }) => {
  const seen: string[] = [];
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const params = query(route.request());
    const beforeId = params.get("before_id");
    seen.push(beforeId ?? "initial");
    if (beforeId === "4") {
      return route.fulfill({
        json: pageOf([
          entry({ id: 3, message: "older three" }),
          entry({ id: 2, message: "older two" }),
        ], { has_more: false, next_before_id: null, next_since_id: 5, latest_id: 5, oldest_id: 2 }),
      });
    }
    return route.fulfill({
      json: pageOf([
        entry({ id: 5, message: "newest five" }),
        entry({ id: 4, message: "newer four" }),
      ], { has_more: true, next_before_id: 4, next_since_id: 5, latest_id: 5, oldest_id: 2 }),
    });
  });
  await openLogs(page);
  await expect(page.getByText("newest five")).toBeVisible();
  await page.getByRole("button", { name: "Load older", exact: true }).click();
  await expect(page.getByText("older two")).toBeVisible();
  expect(seen).toContain("4");
});

test("pause stops polling", async ({ page }) => {
  let sinceRequests = 0;
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (query(route.request()).has("since_id")) sinceRequests += 1;
    return route.fulfill({ json: pageOf([entry({ id: 1, message: "steady" })], { next_since_id: 1 }) });
  });
  await openLogs(page);
  await expect(page.getByText("steady")).toBeVisible();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(page.getByRole("button", { name: "Resume", exact: true })).toBeVisible();
  const atPause = sinceRequests;
  await page.waitForTimeout(4000);
  expect(sinceRequests).toBe(atPause);
});

test("an exception row expands to show the traceback", async ({ page }) => {
  const traceback = "Traceback (most recent call last):\n  File \"app.py\", line 1, in <module>\nRuntimeError: probe failed";
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    return route.fulfill({
      json: pageOf([
        entry({ id: 2, message: "probe failed", level: "ERROR", exception: traceback }),
        entry({ id: 1, message: "listener started" }),
      ], { next_since_id: 2 }),
    });
  });
  await openLogs(page);
  const toggle = page.locator(".log-row", { hasText: "probe failed" }).getByRole("button");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".log-trace")).toHaveCount(0);
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".log-trace")).toContainText("RuntimeError: probe failed");
  await toggle.click();
  await expect(page.locator(".log-trace")).toHaveCount(0);
});

const LONG = `Endpoint check for https://inventory.warehouse.example.net/api/v2/health?${"component=database&".repeat(14)} returned 503 END-OF-MESSAGE`;
const MIXED = [
  entry({ id: 5, message: "Endpoint is up", source: "monitors", logger: "app.services.monitors" }),
  entry({ id: 4, message: LONG, level: "WARNING", source: "a_very_long_source_name_here" }),
  entry({ id: 3, message: "Alert delivery failed", level: "ERROR", source: "notifications", exception: "Traceback\nTimeoutError: slow" }),
  entry({ id: 2, message: "", level: "CRITICAL", source: "root", logger: "root" }),
  entry({ id: 1, message: "Checkpointed", level: "DEBUG", source: "database" }),
];

async function serve(page: Page, rows: Entry[], extra: Record<string, unknown> = {}) {
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const polling = query(route.request()).has("since_id");
    return route.fulfill({ json: pageOf(polling ? [] : rows, { next_since_id: 5, ...extra }) });
  });
}

test("log rows line up under Time, Level, Source and Message", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  await expect(page.locator(".log-row")).toHaveCount(5);
  await expect(page.locator(".logs-table thead th")).toHaveText(["Time", "Level", "Source", "Message"]);
  const lefts = await page.locator(".logs-table").evaluate((table) =>
    [...table.querySelectorAll("thead tr, tr.log-row")].map((row) => [...row.children].map((cell) => Math.round(cell.getBoundingClientRect().left))));
  for (const row of lefts) expect(row).toEqual(lefts[0]);
  expect(new Set(lefts[0]).size).toBe(4);
});

test("log levels are labelled, with an icon from Warning up", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  await expect(page.locator(".log-row .nm-pill")).toHaveText(["Info", "Warning", "Error", "Critical", "Debug"]);
  const icons = await page.locator(".log-row .nm-pill").evaluateAll((pills) => pills.map((pill) => pill.querySelectorAll("svg").length));
  expect(icons).toEqual([0, 1, 1, 1, 0]);
});

test("a long log message is shortened until its row is opened", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  const row = page.locator(".log-row", { hasText: "Endpoint check for" });
  expect((await row.boundingBox())!.height).toBeLessThan(70);
  await row.locator(".log-text").click();
  const detail = page.locator(".log-detail");
  await expect(detail).toContainText("END-OF-MESSAGE");
  await expect(detail).toContainText("app.api.v1.app_logs");
});

for (const width of [1440, 1024]) {
  test(`log filters stay on one row above the entries at ${width}px`, async ({ page }) => {
    await serve(page, MIXED, { has_more: true, next_before_id: 1 });
    await openLogs(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.getByRole("combobox", { name: "Level", exact: true }).selectOption("WARNING");
    await expect(page.getByRole("button", { name: "Clear filters", exact: true })).toBeVisible();
    await expect(page.locator(".log-row").first()).toBeVisible();
    const box = async (selector: string) => (await page.locator(selector).first().boundingBox())!;
    expect((await box(".logs-toolbar")).height).toBeLessThan(64);
    expect((await box(".log-row")).y - (await box(".admin-logs-panel")).y).toBeLessThan(180);
    const older = (await page.getByRole("button", { name: "Load older", exact: true }).boundingBox())!;
    const last = (await page.locator(".log-row").last().boundingBox())!;
    expect(older.y).toBeGreaterThan(last.y + last.height - 1);
    await page.getByRole("button", { name: "Clear filters", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Level", exact: true })).toHaveValue("");
  });
}

test("the log time menu is not cut off when the list is empty", async ({ page }) => {
  await serve(page, []);
  await openLogs(page);
  await expect(page.getByText("No log entries match the current filters.")).toBeVisible();
  await page.getByRole("button", { name: "Any time", exact: true }).click();
  const reachable = await page.getByLabel("Until", { exact: true }).evaluate((input) => {
    const box = input.getBoundingClientRect();
    return document.elementFromPoint(box.left + 20, box.bottom - 4) === input;
  });
  expect(reachable).toBe(true);
});

test("logs become cards on a phone, with every filter behind Filters", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator(".logs-table thead")).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Level", exact: true })).toBeHidden();
  await page.locator(".logs-toolbar").getByRole("button", { name: /^Filters/ }).click();
  for (const name of ["Level", "Source", "Since", "Until"]) await expect(page.getByLabel(name, { exact: true })).toBeVisible();
  const fits = await page.locator(".admin-logs-panel").evaluate((card) => {
    const right = card.getBoundingClientRect().right;
    const parts = [...card.querySelectorAll(".log-row, .logs-toolbar *, .logs-foot")].filter((item) => item.getClientRects().length);
    return document.documentElement.scrollWidth <= window.innerWidth && parts.length > 0 && parts.every((item) => item.getBoundingClientRect().right <= right + 1);
  });
  expect(fits).toBe(true);
});

test("the log title, Live and Pause share one row on a phone", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const middle = async (selector: string) => { const b = (await page.locator(selector).boundingBox())!; return b.y + b.height / 2; };
  await expect.poll(async () => Math.abs(await middle(".admin-logs-panel h2") - await middle(".logs-header-actions .nm-btn"))).toBeLessThanOrEqual(2);
});

test("a failed log refresh clears once refreshing works again", async ({ page }) => {
  let polls = 0;
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (!query(route.request()).has("since_id")) return route.fulfill({ json: pageOf([entry({ id: 1, message: "steady" })]) });
    polls += 1;
    if (polls === 1) return route.fulfill({ status: 500, json: { detail: "Refresh broke" } });
    return route.fulfill({ json: pageOf([], { next_since_id: 1 }) });
  });
  await openLogs(page);
  await expect(page.getByText("Refresh broke")).toBeVisible({ timeout: 8000 });
  await expect(page.getByText("Refresh broke")).toHaveCount(0, { timeout: 8000 });
  await expect(page.getByText("steady")).toBeVisible();
});

test("logs load by themselves after a failed first request", async ({ page }) => {
  let broken = true;
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (broken) return route.fulfill({ status: 500, json: { detail: "First load broke" } });
    return route.fulfill({ json: pageOf([entry({ id: 1, message: "recovered" })]) });
  });
  await openLogs(page);
  await expect(page.getByText("First load broke")).toBeVisible();
  await page.waitForLoadState("networkidle");
  broken = false;
  await expect(page.getByText("recovered")).toBeVisible({ timeout: 8000 });
  await expect(page.getByText("First load broke")).toHaveCount(0);
});

test("placeholder rows show while logs load", async ({ page }) => {
  await page.route("**/api/v1/tools/logs**", () => {});
  await openLogs(page);
  await expect(page.locator(".admin-logs-panel").getByRole("status", { name: "Loading" })).toBeVisible();
});

test("redrawing the page does not reload the log", async ({ page }) => {
  let loads = 0;
  await page.route("**/api/v1/tools/logs**", (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const polling = query(route.request()).has("since_id");
    if (!polling) loads += 1;
    return route.fulfill({ json: pageOf(polling ? [] : [entry({ id: 1, message: "steady" })], { next_since_id: 1 }) });
  });
  await openLogs(page);
  await expect(page.getByText("steady")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const before = loads;
  await page.getByRole("button", { name: "Light mode", exact: true }).click();
  await expect(page.locator("body")).not.toHaveClass(/theme-dark/);
  await page.waitForTimeout(500);
  expect(loads).toBe(before);
});

test("level pills stay compact and level with the time", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  await expect(page.locator(".log-row")).toHaveCount(5);
  const rows = await page.locator(".log-row").evaluateAll((items) => items.map((row) => {
    const pill = row.querySelector(".nm-pill")!.getBoundingClientRect();
    const time = row.querySelector("time")!.getBoundingClientRect();
    return { height: pill.height, offset: Math.abs(pill.top + pill.height / 2 - (time.top + time.height / 2)) };
  }));
  for (const row of rows) {
    expect(row.height).toBeLessThanOrEqual(24);
    expect(row.offset).toBeLessThanOrEqual(1.5);
  }
});

test("an opened log card on a phone has no patches behind its text", async ({ page }) => {
  await serve(page, MIXED);
  await openLogs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator(".log-row").first().getByRole("button").click();
  await page.mouse.move(0, 0);
  await expect(page.locator(".log-row.is-open")).toHaveCount(1);
  const fills = await page.locator(".log-row.is-open > td").evaluateAll((cells) => cells.map((cell) => getComputedStyle(cell).backgroundColor));
  expect(new Set(fills)).toEqual(new Set(["rgba(0, 0, 0, 0)"]));
});

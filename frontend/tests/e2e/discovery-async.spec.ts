import { expect, test, type Page } from "@playwright/test";
import { setupCoreMocks, setupInventoryMocks, setupMonitoringMocks, setupTopologyMocks } from "./helpers/api-mocks";

// The page clock starts here; scan timestamps are relative to it (with explicit offsets, as the API sends them).
const START = new Date("2026-10-26T10:00:00Z");
const at = (seconds: number) => new Date(START.getTime() + seconds * 1_000).toISOString().replace("Z", "+00:00");

const hosts = [
  { ip_address: "192.168.50.10", hostname: "nas-01", mac_address: null, vendor: null, os: null, status: "up", open_ports: [], existing_device_id: null, import_status: "new", proposed_updates: [] },
  { ip_address: "192.168.50.11", hostname: null, mac_address: null, vendor: null, os: null, status: "up", open_ports: [], existing_device_id: null, import_status: "new", proposed_updates: [] },
];

function scanRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 41, schedule_id: null, target: "192.168.50.0/24", scan_type: "ping", status: "queued",
    host_count: 254, result_count: 0, results: [], error: null,
    created_at: at(0), started_at: null, completed_at: null, progress: null,
    ...overrides,
  };
}

type ScanMock = { posts: number; gets: string[] };

/** POST answers with `post`; each GET answers with the next record in `polls` (the last one repeats). */
async function mockScans(page: Page, post: { status: number; json: unknown }, polls: Array<Record<string, unknown>>) {
  const calls: ScanMock = { posts: 0, gets: [] };
  await page.route(url => url.pathname.startsWith("/api/v1/discovery/scans"), route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === "POST" && pathname === "/api/v1/discovery/scans") {
      calls.posts += 1;
      return route.fulfill(post);
    }
    if (request.method() === "GET" && /^\/api\/v1\/discovery\/scans\/\d+$/.test(pathname)) {
      calls.gets.push(pathname);
      return route.fulfill({ json: polls[Math.min(calls.gets.length - 1, polls.length - 1)] });
    }
    return route.fallback();
  });
  return calls;
}

async function openScanModal(page: Page) {
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  await setupInventoryMocks(page);
  await setupMonitoringMocks(page);
  await page.clock.install({ time: START });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/inventory#devices");
  await page.getByRole("button", { name: "More ways to add" }).click();
  await page.getByRole("menuitem", { name: "Scan the network" }).click();
  const dialog = page.getByRole("dialog", { name: "Discover devices" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Target").fill("192.168.50.0/24");
  return dialog;
}

async function nextPoll(page: Page, calls: ScanMock, ms = 3_000) {
  const before = calls.gets.length;
  await page.clock.fastForward(ms);
  await expect.poll(() => calls.gets.length).toBeGreaterThan(before);
}

test("an async scan is polled from queued through running to completed", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [
    scanRecord({ status: "running", started_at: at(1), progress: { done: 10, total: 254 } }),
    scanRecord({ status: "completed", started_at: at(1), completed_at: at(6), result_count: 2, results: hosts, progress: { done: 254, total: 254 } }),
  ]);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();

  const status = dialog.getByRole("status");
  await expect(status).toContainText("Scan queued");
  await expect(dialog.getByRole("button", { name: "Scanning..." })).toBeDisabled();
  expect(calls.gets).toEqual([]);

  await nextPoll(page, calls);
  await expect(status).toContainText("Scanning network");
  await expect(status).toContainText("You can close this window; the scan keeps running.");
  await expect(status.locator(".scan-progress-detail")).toContainText(/10 of 254 addresses scanned · 0:0\d elapsed/);

  await nextPoll(page, calls);
  await expect(status).toHaveCount(0);
  await expect(dialog.locator(".scan-summary")).toContainText("254 addresses scanned · Ping sweep, ports not scanned · Completed");
  await expect(dialog.locator(".scan-row input[type=checkbox]:checked")).toHaveCount(2);
  await expect(dialog.getByRole("button", { name: "Start scan" })).toBeEnabled();
  expect(calls.gets).toEqual(["/api/v1/discovery/scans/41", "/api/v1/discovery/scans/41"]);

  // Polling stopped at the terminal status.
  await page.clock.fastForward(10_000);
  await page.waitForTimeout(200);
  expect(calls.gets).toHaveLength(2);
  expect(errors).toEqual([]);
});

test("polling backs off from 3 to 5 seconds after a minute", async ({ page }) => {
  const calls = await mockScans(page, { status: 202, json: scanRecord({ status: "running", started_at: at(0) }) }, [
    scanRecord({ status: "running", started_at: at(0), progress: { done: 20, total: 254 } }),
  ]);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await nextPoll(page, calls);
  await nextPoll(page, calls, 61_000);
  await expect(dialog.getByRole("status")).toContainText(/1:0\d elapsed/);
  const count = calls.gets.length;
  await page.clock.fastForward(3_500);
  await page.waitForTimeout(200);
  expect(calls.gets).toHaveLength(count);
  await nextPoll(page, calls, 2_000);
  expect(calls.gets).toHaveLength(count + 1);
});

test("a failed async scan shows its error", async ({ page }) => {
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [
    scanRecord({ status: "failed", started_at: at(1), completed_at: at(2), error: "Nmap discovery failed: exit status 1" }),
  ]);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await expect(dialog.getByRole("status")).toContainText("Scan queued");
  await nextPoll(page, calls);
  await expect(dialog.locator(".form-error")).toHaveText("Nmap discovery failed: exit status 1");
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Start scan" })).toBeEnabled();
});

test("a 409 attaches to the scan that is already running", async ({ page }) => {
  const calls = await mockScans(page, { status: 409, json: { detail: "A manual discovery scan is already running", scan_id: 77 } }, [
    scanRecord({ id: 77, target: "10.0.0.0/24", scan_type: "basic_ports", status: "running", started_at: at(-30), progress: { done: 100, total: 254 } }),
    scanRecord({ id: 77, target: "10.0.0.0/24", scan_type: "basic_ports", status: "completed", started_at: at(-30), completed_at: at(3), result_count: 2, results: hosts }),
  ]);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  const status = dialog.getByRole("status");
  await expect(status).toContainText("A scan of 10.0.0.0/24 was already running, so this shows its progress instead of starting another.");
  await expect(status).toContainText("Running basic port detection.");
  await expect(status).toContainText(/100 of 254 addresses scanned · 0:3\d elapsed/);
  await expect(dialog.locator(".form-error")).toHaveCount(0);
  await nextPoll(page, calls);
  await expect(dialog.locator(".scan-summary")).toContainText("Basic port detection · Completed");
  expect(calls.posts).toBe(1);
  expect(new Set(calls.gets)).toEqual(new Set(["/api/v1/discovery/scans/77"]));
});

test("closing the modal stops polling", async ({ page }) => {
  const warnings: string[] = [];
  page.on("console", message => { if (message.type() === "error" || message.type() === "warning") warnings.push(message.text()); });
  page.on("pageerror", error => warnings.push(error.message));
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [scanRecord({ status: "running", started_at: at(1) })]);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await nextPoll(page, calls);
  await expect(dialog.getByRole("status")).toContainText("Scanning network");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  const count = calls.gets.length;
  for (let i = 0; i < 3; i += 1) await page.clock.fastForward(5_000);
  await page.waitForTimeout(300);
  expect(calls.gets).toHaveLength(count);
  expect(warnings).toEqual([]);
});

async function reopenScanModal(page: Page) {
  await page.getByRole("button", { name: "More ways to add" }).click();
  await page.getByRole("menuitem", { name: "Scan the network" }).click();
  return page.getByRole("dialog", { name: "Discover devices" });
}

test("reopening the window returns to the running scan", async ({ page }) => {
  const running = scanRecord({ status: "running", started_at: at(0), progress: { done: 40, total: 254 } });
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [
    running, running,
    scanRecord({ status: "completed", started_at: at(0), completed_at: at(9), result_count: 2, results: hosts }),
  ]);
  let dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await nextPoll(page, calls);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  dialog = await reopenScanModal(page);
  await expect(dialog.getByRole("status")).toContainText("40 of 254 addresses scanned");
  await expect(dialog.getByLabel("Target")).toHaveValue("192.168.50.0/24");
  await expect(dialog.getByRole("button", { name: "Stop scan" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Scanning..." })).toBeDisabled();
  await nextPoll(page, calls);
  await expect(dialog.locator(".scan-row")).toHaveCount(2);
  expect(calls.posts).toBe(1);
});

async function finishScanWhileClosed(page: Page, results: Array<Record<string, unknown>> = hosts) {
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [
    scanRecord({ status: "completed", started_at: at(0), completed_at: at(9), result_count: results.length, results }),
  ]);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await expect(dialog.getByRole("status")).toContainText("Scan queued");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await reopenScanModal(page);
  await expect(dialog.locator(".scan-row")).toHaveCount(results.length);
  return { calls, dialog, warning: page.getByRole("dialog", { name: "Close without importing?" }) };
}

test("closing unimported results asks first, and closing anyway discards them", async ({ page }) => {
  const { dialog, warning } = await finishScanWhileClosed(page);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(warning).toContainText("2 hosts have not been imported. These results will disappear when you close this window.");
  await warning.getByRole("button", { name: "Keep results" }).click();
  await expect(warning).toHaveCount(0);
  await expect(dialog.locator(".scan-row")).toHaveCount(2);

  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await warning.getByRole("button", { name: "Close anyway" }).click();
  await expect(dialog).toHaveCount(0);
  await reopenScanModal(page);
  await expect(dialog.getByLabel("Target")).toHaveValue("");
  await expect(dialog.locator(".scan-results")).toHaveCount(0);
});

test("Escape opens the warning, then closes only the warning", async ({ page }) => {
  const { dialog, warning } = await finishScanWhileClosed(page);
  await page.keyboard.press("Escape");
  await expect(warning).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(warning.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(warning).toHaveCount(0);
  await expect(dialog.locator(".scan-row")).toHaveCount(2);
});

test("unimported results survive a page reload", async ({ page }) => {
  const { dialog } = await finishScanWhileClosed(page);
  await page.reload();
  await reopenScanModal(page);
  await expect(dialog.locator(".scan-row")).toHaveCount(2);
});

test("results with nothing to import close without a warning", async ({ page }) => {
  const { dialog, warning } = await finishScanWhileClosed(page, [{ ...hosts[0], import_status: "existing", existing_device_id: 1 }]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(warning).toHaveCount(0);
});

test("importing the results closes the window without a warning", async ({ page }) => {
  const { dialog, warning } = await finishScanWhileClosed(page);
  await page.route("**/api/v1/discovery/import", route => route.fulfill({ json: { created: 2, updated: 0, skipped: 0 } }));
  await dialog.getByRole("button", { name: "Import selected" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(warning).toHaveCount(0);
  await reopenScanModal(page);
  await expect(dialog.locator(".scan-results")).toHaveCount(0);
});

test("opening the window finds a manual scan started elsewhere, not a scheduled one", async ({ page }) => {
  const manual = scanRecord({ id: 77, target: "10.0.0.0/16", scan_type: "basic_ports", status: "running", started_at: at(0) });
  await mockScans(page, { status: 202, json: scanRecord() }, [manual]);
  await setupCoreMocks(page);
  await setupTopologyMocks(page);
  await setupInventoryMocks(page);
  await setupMonitoringMocks(page);
  await page.route("**/api/v1/discovery/scans", route => route.fulfill({ json: [
    scanRecord({ id: 78, schedule_id: 3, target: "172.16.0.0/24", status: "running", started_at: at(0) }), manual,
  ] }));
  await page.goto("/inventory#devices");
  const dialog = await reopenScanModal(page);
  await expect(dialog.getByRole("status")).toContainText("Running basic port detection.");
  await expect(dialog.getByLabel("Target")).toHaveValue("10.0.0.0/16");
  await expect(dialog.getByLabel("Scan type")).toHaveValue("basic_ports");
});

test("the group chosen for a scan is kept when the window is reopened", async ({ page }) => {
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [scanRecord({ status: "running", started_at: at(0) })]);
  let dialog = await openScanModal(page);
  await page.route("**/api/v1/topology/groups*", route => route.fulfill({ json: [{ id: 5, name: "Lab", display_name: null, ip_range: null, gateway: null }] }));
  await dialog.getByRole("button", { name: "Cancel" }).click();
  dialog = await reopenScanModal(page);
  await dialog.getByLabel("Target").fill("192.168.50.0/24");
  await dialog.getByLabel("Assign to VLAN / group").selectOption("5");
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await nextPoll(page, calls);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  dialog = await reopenScanModal(page);
  await expect(dialog.getByRole("button", { name: "Stop scan" })).toBeVisible();
  await expect(dialog.getByLabel("Assign to VLAN / group")).toHaveValue("5");
});

test("the synchronous scan response still works without polling", async ({ page }) => {
  // Today's backend: 201 with a finished scan and no started_at/progress fields.
  const legacy = { id: 9, schedule_id: null, target: "192.168.50.0/24", scan_type: "ping", status: "completed", host_count: 254, result_count: 2, results: hosts, error: null, created_at: at(0), completed_at: at(4) };
  const calls = await mockScans(page, { status: 201, json: legacy }, []);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await expect(dialog.locator(".scan-summary")).toContainText("254 addresses scanned · Ping sweep, ports not scanned · Completed");
  await expect(dialog.locator(".scan-row input[type=checkbox]:checked")).toHaveCount(2);
  await page.clock.fastForward(10_000);
  await page.waitForTimeout(200);
  expect(calls.gets).toEqual([]);
});

test("scan results keep the column header inside the table, lined up with the rows", async ({ page }) => {
  const detailed = [
    { ...hosts[0], vendor: "Synology", mac_address: "00:11:32:aa:bb:cc", import_status: "changed", proposed_updates: ["hostname"] },
    hosts[1],
  ];
  await mockScans(page, { status: 201, json: scanRecord({ status: "completed", completed_at: at(3), result_count: 2, results: detailed }) }, []);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();

  const table = dialog.locator(".scan-table");
  await expect(table.locator("> .scan-table-header")).toHaveCount(1);
  const header = await table.locator(".scan-table-header > span").nth(2).boundingBox();
  const cell = await table.locator(".scan-row").first().locator("> span").nth(1).boundingBox();
  expect(Math.abs((header?.x ?? 0) - (cell?.x ?? 99))).toBeLessThanOrEqual(1);
  await expect(table.locator(".scan-row").nth(1)).toContainText("—");
  await expect(table.locator(".scan-row").first()).toContainText("Synology00:11:32:aa:bb:cc");
  await expect(dialog.locator(".scan-summary-counts")).toHaveText("1 new · 1 to update · 0 known");
});

async function mockCancel(page: Page, reply: { status: number; json: unknown }) {
  const cancels: string[] = [];
  await page.route(url => /^\/api\/v1\/discovery\/scans\/\d+\/cancel$/.test(url.pathname), route => {
    expect(route.request().method()).toBe("POST");
    cancels.push(new URL(route.request().url()).pathname);
    return route.fulfill(reply);
  });
  return cancels;
}

test("Stop scan cancels a running scan and says so without an error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const running = scanRecord({ status: "running", started_at: at(1), progress: { done: 10, total: 254 } });
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [
    running,
    scanRecord({ status: "cancelled", started_at: at(1), completed_at: at(5), error: "Scan cancelled", progress: { done: 10, total: 254 } }),
  ]);
  const cancels = await mockCancel(page, { status: 202, json: running });
  const dialog = await openScanModal(page);
  const stop = dialog.getByRole("button", { name: "Stop scan" });
  await expect(stop).toHaveCount(0);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await expect(stop).toBeVisible();
  await expect(stop).toHaveClass(/nm-btn--danger/);

  await nextPoll(page, calls);
  await stop.click();
  await expect(dialog.getByRole("button", { name: "Stopping..." })).toBeDisabled();
  expect(cancels).toEqual(["/api/v1/discovery/scans/41/cancel"]);

  await nextPoll(page, calls);
  await expect(dialog.locator(".nm-alert--info")).toHaveText("Scan of 192.168.50.0/24 cancelled.");
  await expect(dialog.locator(".form-error")).toHaveCount(0);
  await expect(dialog.locator(".scan-results")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /^(Stop scan|Stopping\.\.\.)$/ })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Start scan" })).toBeEnabled();
  expect(errors).toEqual([]);
});

test("a queued scan can be stopped before it starts", async ({ page }) => {
  const cancelled = scanRecord({ status: "cancelled", completed_at: at(1), error: "Scan cancelled" });
  const calls = await mockScans(page, { status: 202, json: scanRecord() }, [cancelled]);
  await mockCancel(page, { status: 202, json: cancelled });
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await expect(dialog.getByRole("status")).toContainText("Scan queued");
  await dialog.getByRole("button", { name: "Stop scan" }).click();
  await nextPoll(page, calls);
  await expect(dialog.locator(".nm-alert--info")).toHaveText("Scan of 192.168.50.0/24 cancelled.");
  await expect(dialog.getByRole("button", { name: "Start scan" })).toBeEnabled();
});

test("a scan that finishes before Stop arrives shows its results", async ({ page }) => {
  const calls = await mockScans(page, { status: 202, json: scanRecord({ status: "running", started_at: at(0) }) }, [
    scanRecord({ status: "completed", started_at: at(0), completed_at: at(4), result_count: 2, results: hosts, progress: { done: 254, total: 254 } }),
  ]);
  await mockCancel(page, { status: 409, json: { detail: "Scan has already finished" } });
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await dialog.getByRole("button", { name: "Stop scan" }).click();
  await nextPoll(page, calls);
  await expect(dialog.locator(".form-error")).toHaveCount(0);
  await expect(dialog.locator(".scan-row")).toHaveCount(2);
});

test("a failed Stop request reports the error and can be retried", async ({ page }) => {
  await mockScans(page, { status: 202, json: scanRecord({ status: "running", started_at: at(0) }) }, [
    scanRecord({ status: "running", started_at: at(0) }),
  ]);
  await mockCancel(page, { status: 403, json: { detail: "Discovery management is not permitted for your role" } });
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await dialog.getByRole("button", { name: "Stop scan" }).click();
  await expect(dialog.locator(".form-error")).toContainText("Discovery management is not permitted for your role");
  await expect(dialog.getByRole("button", { name: "Stop scan" })).toBeEnabled();
});

test("a timed-out port scan shows the hosts it found and which were not fully checked", async ({ page }) => {
  const error = "Scan timed out after 7m for 254 hosts; try a smaller range or raise DISCOVERY_SCAN_TIMEOUT_SECONDS";
  await mockScans(page, { status: 202, json: scanRecord({ scan_type: "basic_ports" }) }, [
    scanRecord({ scan_type: "basic_ports", status: "failed", error, started_at: at(1), completed_at: at(6), result_count: 2,
      results: [{ ...hosts[0], open_ports: [22] }, { ...hosts[1], ports_timed_out: true }] }),
  ]);
  const dialog = await openScanModal(page);
  await dialog.getByRole("button", { name: "Start scan" }).click();
  await page.clock.fastForward(3_000);
  await expect(dialog.getByText(error)).toBeVisible();
  await expect(dialog.getByText("Open 22")).toBeVisible();
  await expect(dialog.getByText("Port check timed out")).toBeVisible();
  await expect(dialog.getByText("No open ports")).toHaveCount(0);
});

import { expect, test, type BrowserContext, type TestInfo } from "@playwright/test";

/** Last-resort failure for requests that escaped the scenario's explicit mocks. */
export class ApiMockGuard {
  private readonly contexts = new WeakSet<BrowserContext>();
  private readonly unexpected = new Set<string>();

  constructor(private readonly onUnexpected?: (description: string) => void) {}

  private record(description: string) {
    if (this.unexpected.has(description)) return;
    this.unexpected.add(description);
    this.onUnexpected?.(description);
  }

  async install(context: BrowserContext) {
    if (this.contexts.has(context)) return;
    this.contexts.add(context);
    // Page routes take precedence over context routes, including mocks added
    // after setupCoreMocks. The guard never fabricates a successful response.
    await context.route(url => url.pathname.startsWith("/api/"), async route => {
      const request = route.request();
      const url = new URL(request.url());
      const description = `${request.method()} ${url.pathname}${url.search}`;
      this.record(description);
      await route.fulfill({ status: 501, json: { detail: `Unmocked API request: ${description}` } });
    });
    await context.routeWebSocket(url => url.pathname.startsWith("/api/"), async socket => {
      const url = new URL(socket.url());
      this.record(`WEBSOCKET ${url.pathname}${url.search}`);
      await socket.close({ code: 1008, reason: "Unmocked API WebSocket" });
    });
  }

  assertComplete() {
    expect([...this.unexpected].sort(), "Unexpected API requests: add explicit endpoint mocks").toEqual([]);
  }
}

const guards = new WeakMap<TestInfo, ApiMockGuard>();

// A module-level afterEach would only cover the first spec file a worker loads.
function failTest(info: TestInfo, description: string) {
  if (currentTest() !== info) return;
  expect.soft([description], "Unexpected API request: add an explicit endpoint mock").toEqual([]);
}

function currentTest() {
  try {
    return test.info();
  } catch {
    return null;
  }
}

export async function guardApiRequests(context: BrowserContext) {
  const info = test.info();
  let guard = guards.get(info);
  if (!guard) {
    guard = new ApiMockGuard(description => failTest(info, description));
    guards.set(info, guard);
  }
  await guard.install(context);
}

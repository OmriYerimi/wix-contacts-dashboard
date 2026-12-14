import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { createWixClient } from "../server/wixClient.js";
import { createMockWix, DEMO_CONTACTS } from "../mock/wix-mock-server.js";

export const TEST_KEY = "test-api-key-1234567890-SECRET";
export const TEST_SITE = "11111111-2222-4333-8444-555555555555";

// Starts a mock Wix API and the dashboard in front of it, both on random free ports.
export async function startStack({ seed = DEMO_CONTACTS, dashboardPassword = "", searchLagMs = 0, apiKey = TEST_KEY } = {}) {
  const mock = createMockWix({ apiKey: TEST_KEY, siteId: TEST_SITE, seed, searchLagMs });
  const mockUrl = await mock.listen();

  const config = loadConfig({ WIX_API_KEY: apiKey, WIX_SITE_ID: TEST_SITE, WIX_API_BASE_URL: mockUrl, DASHBOARD_PASSWORD: dashboardPassword });
  const wix = createWixClient({ apiKey: config.apiKey, siteId: config.siteId, baseUrl: config.apiBaseUrl, maxRetries: 2 });
  const server = createApp({ wix, config }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    mock,
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await mock.close();
    },
  };
}

// A tiny JSON helper around fetch.
export async function api(stack, path, { method = "GET", body, headers = {} } = {}) {
  const response = await fetch(stack.url + path, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: response.status, json, text, headers: response.headers };
}

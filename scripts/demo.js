// `npm run demo`: runs the real dashboard against a local mock of the Wix API with fictional contacts.
// No Wix account, API key or network access is needed. The dashboard code path is identical to live mode:
// it still sends the Authorization and wix-site-id headers, it just sends them to the mock.

import { createApp } from "../server/app.js";
import { loadConfig } from "../server/config.js";
import { createWixClient } from "../server/wixClient.js";
import { createMockWix, DEMO_CONTACTS } from "../mock/wix-mock-server.js";

const DEMO_KEY = "demo-api-key-not-a-secret";
const DEMO_SITE = "00000000-0000-4000-8000-000000000000";

const mock = createMockWix({ apiKey: DEMO_KEY, siteId: DEMO_SITE, seed: DEMO_CONTACTS });
const mockUrl = await mock.listen(Number(process.env.MOCK_PORT) || 0);

const config = {
  ...loadConfig({ WIX_API_KEY: DEMO_KEY, WIX_SITE_ID: DEMO_SITE, WIX_API_BASE_URL: mockUrl, PORT: process.env.PORT, HOST: process.env.HOST }),
  demo: true,
};
const wix = createWixClient({ apiKey: config.apiKey, siteId: config.siteId, baseUrl: config.apiBaseUrl });

createApp({ wix, config }).listen(config.port, config.host, () => {
  console.log(`Demo dashboard running at http://${config.host}:${config.port}`);
  console.log(`It is using a local mock of the Wix Contacts API (${mockUrl}) with ${DEMO_CONTACTS.length} fictional contacts.`);
  console.log("Press Ctrl+C to stop.");
});

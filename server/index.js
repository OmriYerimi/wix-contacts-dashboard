import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createWixClient } from "./wixClient.js";

// Load .env if it exists. Variables already set in the environment win.
try {
  process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const config = loadConfig();

if (config.missing.length) {
  console.error(`\nMissing setting${config.missing.length > 1 ? "s" : ""}: ${config.missing.join(", ")}`);
  console.error("Copy .env.example to .env and fill it in (see README.md, step 2).");
  console.error("Want to look around first? Run `npm run demo` (no Wix account needed).\n");
  process.exit(1);
}

const wix = createWixClient({ apiKey: config.apiKey, siteId: config.siteId, baseUrl: config.apiBaseUrl });
const app = createApp({ wix, config });

app.listen(config.port, config.host, () => {
  const where = `http://${config.host === "0.0.0.0" ? "localhost" : config.host}:${config.port}`;
  console.log(`Contacts dashboard running at ${where}`);
  console.log(`Connected to Wix site ${config.siteId} using an API key (the key stays on this server).`);
  if (config.host !== "127.0.0.1" && config.host !== "localhost" && !config.dashboardPassword) {
    console.warn("Warning: the dashboard is reachable from other machines and DASHBOARD_PASSWORD is not set.");
  }
});

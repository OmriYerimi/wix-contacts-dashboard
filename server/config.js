// Reads and validates the settings the server needs. Nothing here ever logs or returns the API key.

export function loadConfig(env = process.env) {
  const apiKey = (env.WIX_API_KEY ?? "").trim();
  const siteId = (env.WIX_SITE_ID ?? "").trim();

  const missing = [];
  if (!apiKey) missing.push("WIX_API_KEY");
  if (!siteId) missing.push("WIX_SITE_ID");

  return {
    apiKey,
    siteId,
    missing,
    // Overridable so tests and the demo can point at a local mock instead of the real Wix API.
    apiBaseUrl: (env.WIX_API_BASE_URL ?? "https://www.wixapis.com").replace(/\/+$/, ""),
    port: Number.parseInt(env.PORT ?? "", 10) || 3000,
    host: env.HOST || "127.0.0.1",
    dashboardPassword: env.DASHBOARD_PASSWORD ?? "",
    demo: false,
  };
}

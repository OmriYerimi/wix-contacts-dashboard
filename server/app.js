// The dashboard's own HTTP API. The browser talks to these routes; only this server talks to Wix,
// so the API key stays on the server.
//
//   GET    /api/contacts?search=&cursor=&limit=   list or search, paged with a cursor
//   GET    /api/contacts/:id                      one contact with its details
//   POST   /api/contacts                          add a contact
//   PATCH  /api/contacts/:id                      edit a contact (needs the current revision)
//   DELETE /api/contacts/:id                      delete a contact

import { createHash, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { WixApiError } from "./wixClient.js";
import { isGuid, parseCreateInput, parseUpdateInput, toWixContact } from "./validation.js";

const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));
const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100; // Wix allows up to 100 per page.

class HttpError extends Error {
  constructor(status, code, message, fieldViolations = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldViolations = fieldViolations;
  }
}

const sha256 = (value) => createHash("sha256").update(value).digest();

function basicAuth(password) {
  const expected = sha256(password);
  return (req, res, next) => {
    const header = req.headers.authorization ?? "";
    if (header.startsWith("Basic ")) {
      const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
      const supplied = decoded.slice(decoded.indexOf(":") + 1);
      if (timingSafeEqual(sha256(supplied), expected)) return next();
    }
    res.set("WWW-Authenticate", 'Basic realm="Contacts dashboard", charset="UTF-8"');
    res.status(401).type("text/plain").send("Authentication required.");
  };
}

function securityHeaders(req, res, next) {
  res.set({
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
  });
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  next();
}

// Blocks state-changing requests that come from another website (a basic CSRF guard).
function sameOriginOnly(req, res, next) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin) {
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {
      /* falls through to the rejection below */
    }
    if (host !== req.headers.host) {
      return next(new HttpError(403, "CROSS_ORIGIN_BLOCKED", "Requests from other origins are not allowed."));
    }
  }
  if ((req.method === "POST" || req.method === "PATCH") && !req.is("application/json")) {
    return next(new HttpError(415, "JSON_REQUIRED", "Send the request body as application/json."));
  }
  next();
}

function requireGuid(req, _res, next) {
  if (!isGuid(req.params.id)) return next(new HttpError(400, "INVALID_ID", "That is not a valid contact id."));
  next();
}

function pageSize(raw) {
  const n = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(n, MAX_PAGE_SIZE);
}

export function createApp({ wix, config }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  if (config.dashboardPassword) app.use(basicAuth(config.dashboardPassword));

  app.use("/api", sameOriginOnly, express.json({ limit: "20kb" }));

  // Safe to expose: it says what the dashboard is connected to, never the key itself.
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      mode: config.demo ? "demo" : "live",
      siteId: config.demo ? "demo-site" : config.siteId,
      authMethod: "API key (kept on the server)",
    });
  });

  app.get("/api/contacts", async (req, res) => {
    const limit = pageSize(req.query.limit);
    const cursor = typeof req.query.cursor === "string" && req.query.cursor ? req.query.cursor : undefined;
    const text = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
    // The browser keeps sending the same search text while it pages, so the cursor always goes
    // to the same endpoint that issued it (the client then sends the cursor alone, as Wix requires).
    const page = text
      ? await wix.searchContacts({ text, limit, cursor })
      : await wix.listContacts({ limit, cursor });
    res.json(page);
  });

  app.get("/api/contacts/:id", requireGuid, async (req, res) => {
    res.json({ contact: await wix.getContact(req.params.id) });
  });

  app.post("/api/contacts", async (req, res) => {
    const parsed = parseCreateInput(req.body);
    if (parsed.errors) throw new HttpError(400, "VALIDATION_FAILED", "Please fix the highlighted fields.", parsed.errors);
    const contact = await wix.createContact(toWixContact(parsed.fields));
    res.status(201).json({ contact });
  });

  app.patch("/api/contacts/:id", requireGuid, async (req, res) => {
    const parsed = parseUpdateInput(req.body);
    if (parsed.errors) throw new HttpError(400, "VALIDATION_FAILED", "Please fix the highlighted fields.", parsed.errors);
    const contact = await wix.updateContact(req.params.id, parsed.revision, toWixContact(parsed.fields));
    res.json({ contact });
  });

  app.delete("/api/contacts/:id", requireGuid, async (req, res) => {
    await wix.deleteContact(req.params.id);
    res.status(204).end();
  });

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "NOT_FOUND", "No such API route.")));
  app.use(express.static(PUBLIC_DIR, { extensions: ["html"] }));

  // One place that turns every failure into the same JSON shape: { error: { status, code, message, fieldViolations } }.
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    let status = err.status ?? 500;
    let code = err.code ?? "INTERNAL_ERROR";
    let message = err.message;
    let fieldViolations = err.fieldViolations ?? [];

    if (err instanceof WixApiError) {
      fieldViolations = err.fieldViolations.map((v) => ({ field: v.field, message: v.description }));
      if (err.status === 401 || err.status === 403) {
        // Not the browser's fault, so don't answer 401/403 (the page would look like it needs a login).
        status = 502;
        code = "WIX_AUTH_FAILED";
        message = "Wix rejected the API key. Check WIX_API_KEY, that the key has the Manage Contacts permission, and that it can access WIX_SITE_ID.";
      } else if (err.status === 404) {
        message = "That contact no longer exists.";
      } else if (err.code === "DUPLICATE_CONTACT_EXISTS") {
        message = "A contact with this email address or phone number already exists.";
      } else if (err.code === "INVALID_REVISION") {
        message = "Someone changed this contact after you opened it. The latest version has been loaded.";
      } else if (err.status >= 500) {
        status = 502;
      }
    } else if (err.type === "entity.parse.failed") {
      status = 400;
      code = "INVALID_JSON";
      message = "The request body is not valid JSON.";
    } else if (err.type === "entity.too.large") {
      status = 413;
      code = "BODY_TOO_LARGE";
      message = "The request body is too large.";
    } else if (!(err instanceof HttpError)) {
      console.error("Unexpected error:", err);
      status = 500;
      code = "INTERNAL_ERROR";
      message = "Something went wrong on the server.";
    }
    res.status(status).json({ error: { status, code, message, fieldViolations } });
  });

  return app;
}

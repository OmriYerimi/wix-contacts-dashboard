// A small in-memory stand-in for the Wix Contacts v5 API.
//
// It exists so the dashboard can be run (npm run demo) and tested (npm test) without a Wix account.
// Its behaviour copies what was verified against the real API on a test site:
//   - API key in the Authorization header + wix-site-id header
//   - create -> revision "1"; update needs the current revision (409 INVALID_REVISION otherwise)
//   - duplicate email/phone -> 409 DUPLICATE_CONTACT_EXISTS; bad email -> 400 with fieldViolations
//   - PATCH merges leaf fields and `null` clears a field
//   - a cursor can't be combined with sort/filter (400 INVALID_CURSOR)
//   - Query is sorted by createdDate ascending; Search is free text and can lag (searchLagMs)
// The exact wording of the 401/403 answers is approximated, not copied from Wix.

import { randomUUID } from "node:crypto";
import http from "node:http";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function wixError(status, message, applicationCode, extra = {}) {
  return { status, body: { message, details: { applicationError: applicationCode ? { code: applicationCode, description: message } : undefined, ...extra } } };
}

const notFound = (id) => wixError(404, "Entity not found", "NOT_FOUND", { applicationError: { code: "NOT_FOUND", data: { notFound: { entityId: id } } } });

export function createMockWix({ apiKey, siteId, seed = [], searchLagMs = 0 } = {}) {
  const contacts = new Map();
  const requests = []; // every request is recorded so tests can assert on headers and bodies
  let clock = Date.parse("2026-01-05T09:00:00.000Z");
  let failNextReads = 0;

  const view = (c) => structuredClone(c.data);

  function add(input) {
    const id = randomUUID();
    clock += 60_000;
    const iso = new Date(clock).toISOString();
    const record = {
      visibleAt: Date.now() + searchLagMs,
      data: { id, revision: "1", createdDate: iso, updatedDate: iso, ...structuredClone(input) },
    };
    contacts.set(id, record);
    return record;
  }

  const hasIdentifier = (d) => Boolean(d.name?.first || d.name?.last || d.email?.email || d.phone?.phone);

  function findDuplicate(d, exceptId) {
    for (const { data } of contacts.values()) {
      if (data.id === exceptId) continue;
      if (d.email?.email && data.email?.email?.toLowerCase() === d.email.email.toLowerCase()) return data;
      if (d.phone?.phone && data.phone?.phone === d.phone.phone) return data;
    }
    return null;
  }

  function validate(d) {
    const violations = [];
    if (d.email?.email && !EMAIL.test(d.email.email)) {
      violations.push({ field: "contact.email.email", description: "is not a valid email address", violatedRule: "FORMAT" });
    }
    return violations.length
      ? wixError(400, "contact is invalid", undefined, { validationError: { fieldViolations: violations } })
      : null;
  }

  function mergeInto(target, patch) {
    for (const [key, value] of Object.entries(patch)) {
      if (["id", "revision", "createdDate", "updatedDate"].includes(key)) continue;
      if (value === null) {
        delete target[key];
      } else if (typeof value === "object" && !Array.isArray(value)) {
        target[key] = { ...(target[key] ?? {}) };
        for (const [sub, subValue] of Object.entries(value)) {
          if (subValue === null) delete target[key][sub];
          else target[key][sub] = subValue;
        }
        if (Object.keys(target[key]).length === 0) delete target[key];
      } else {
        target[key] = value;
      }
    }
  }

  function page(items, cursorPaging) {
    const limit = Math.min(cursorPaging?.limit ?? 50, 100);
    const offset = cursorPaging?.cursor ? Number.parseInt(Buffer.from(cursorPaging.cursor, "base64").toString("utf8"), 10) : 0;
    const slice = items.slice(offset, offset + limit);
    const hasNext = offset + limit < items.length;
    return {
      contacts: slice.map(view),
      pagingMetadata: {
        count: slice.length,
        cursors: hasNext ? { next: Buffer.from(String(offset + limit)).toString("base64") } : {},
        hasNext,
      },
    };
  }

  function handle(req, url, body) {
    const path = url.pathname;
    const base = "/contacts/v5";

    if (req.headers.authorization !== apiKey) return wixError(401, "Unauthorized: invalid API key", "UNAUTHENTICATED");
    if (req.headers["wix-site-id"] !== siteId) return wixError(403, "The API key can't access this site", "PERMISSION_DENIED");

    const idMatch = path.match(new RegExp(`^${base}/contacts/([0-9a-f-]{36})$`));

    if (req.method === "POST" && path === `${base}/contacts`) {
      const input = body?.contact ?? {};
      if (!hasIdentifier(input)) return wixError(400, "contact is invalid", undefined, { validationError: { fieldViolations: [{ field: "contact.info", description: "must have a name, email or phone", violatedRule: "REQUIRED_FIELD" }] } });
      const invalid = validate(input);
      if (invalid) return invalid;
      const dup = findDuplicate(input);
      if (dup && !body?.allowDuplicates) {
        return wixError(409, "Duplicate contact already exists.", "DUPLICATE_CONTACT_EXISTS", { applicationError: { code: "DUPLICATE_CONTACT_EXISTS", description: "Duplicate contact already exists.", data: { matchingContactId: dup.id } } });
      }
      return { status: 200, body: { contact: view(add(input)) } };
    }

    if (req.method === "GET" && idMatch) {
      const record = contacts.get(idMatch[1]);
      return record ? { status: 200, body: { contact: view(record) } } : notFound(idMatch[1]);
    }

    if (req.method === "PATCH" && idMatch) {
      const record = contacts.get(idMatch[1]);
      if (!record) return notFound(idMatch[1]);
      const patch = body?.contact ?? {};
      if (String(patch.revision) !== record.data.revision) {
        return wixError(409, "Outdated revision for entity id", "INVALID_REVISION", { applicationError: { code: "INVALID_REVISION", data: { revisionViolation: { entityId: record.data.id } } } });
      }
      const next = structuredClone(record.data);
      mergeInto(next, patch);
      if (!hasIdentifier(next)) return wixError(400, "contact is invalid", undefined, { validationError: { fieldViolations: [{ field: "contact", description: "at least one of name, email or phone must remain", violatedRule: "REQUIRED_FIELD" }] } });
      const invalid = validate(next);
      if (invalid) return invalid;
      const dup = findDuplicate(next, next.id);
      if (dup) return wixError(409, "Duplicate contact already exists.", "DUPLICATE_CONTACT_EXISTS");
      clock += 60_000;
      next.revision = String(Number(next.revision) + 1);
      next.updatedDate = new Date(clock).toISOString();
      record.data = next;
      return { status: 200, body: { contact: view(record) } };
    }

    if (req.method === "DELETE" && idMatch) {
      return contacts.delete(idMatch[1]) ? { status: 200, body: {} } : notFound(idMatch[1]);
    }

    if (req.method === "POST" && path === `${base}/contacts/query`) {
      if (failNextReads > 0) { failNextReads -= 1; return wixError(503, "Service unavailable", "UNAVAILABLE"); }
      const q = body?.query ?? {};
      if (q.cursorPaging?.cursor && (q.sort || q.filter)) {
        return wixError(400, "Invalid cursor. Sort or filter can not be specified together with cursor", "INVALID_CURSOR");
      }
      let items = [...contacts.values()].map((r) => r.data).sort((a, b) => a.createdDate.localeCompare(b.createdDate));
      const eq = q.filter?.["email.email"]?.$eq;
      if (eq) items = items.filter((c) => c.email?.email === eq);
      return { status: 200, body: page(items.map((data) => ({ data })), q.cursorPaging) };
    }

    if (req.method === "POST" && path === `${base}/contacts/search`) {
      const s = body?.search ?? {};
      if (s.cursorPaging?.cursor && (s.sort || s.filter || s.search)) {
        return wixError(400, "Invalid cursor. Sort, filter or search can not be specified together with cursor", "INVALID_CURSOR");
      }
      const now = Date.now();
      let records = [...contacts.values()].filter((r) => r.visibleAt <= now);
      const expression = (s.search?.expression ?? "").toLowerCase();
      if (expression) {
        const terms = expression.split(/\s+/).filter(Boolean);
        records = records.filter((r) => {
          const d = r.data;
          const haystack = [d.name?.first, d.name?.last, d.email?.email, d.phone?.phone, d.company?.name].filter(Boolean).join(" ").toLowerCase();
          return terms.every((t) => haystack.includes(t));
        });
      }
      // Without a cursor the caller's sort applies (newest first); with a cursor it keeps the order it started with.
      records.sort((a, b) => b.data.createdDate.localeCompare(a.data.createdDate));
      const out = page(records, s.cursorPaging);
      out.pagingMetadata.total = records.length;
      return { status: 200, body: out };
    }

    return wixError(404, `No mock route for ${req.method} ${path}`, "NOT_FOUND");
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url, "http://mock");
      let body;
      const text = Buffer.concat(chunks).toString("utf8");
      if (text) {
        try { body = JSON.parse(text); } catch { body = undefined; }
      }
      requests.push({ method: req.method, path: url.pathname, headers: { ...req.headers }, body });
      const { status, body: payload } = handle(req, url, body);
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });

  for (const item of seed) add(item);

  return {
    server,
    requests,
    contacts,
    failNextReads: (n) => { failNextReads = n; },
    listen: (port = 0, host = "127.0.0.1") =>
      new Promise((resolve) => server.listen(port, host, () => resolve(`http://${host}:${server.address().port}`))),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}

// Fictional people for the demo and the tests. Every email uses the reserved example.com domain.
export const DEMO_CONTACTS = [
  { name: { first: "Maya", last: "Cohen" }, email: { email: "maya.cohen@example.com" }, phone: { phone: "+972 50 555 0101" }, company: { name: "Northwind Studio", jobTitle: "Design Lead" } },
  { name: { first: "Daniel", last: "Levi" }, email: { email: "daniel.levi@example.com" }, phone: { phone: "+972 52 555 0102" }, company: { name: "Bluebird Cafe", jobTitle: "Owner" } },
  { name: { first: "Noa", last: "Mizrahi" }, email: { email: "noa.mizrahi@example.com" }, company: { name: "Orchard Fitness", jobTitle: "Head Coach" } },
  { name: { first: "Tomer", last: "Bar" }, email: { email: "tomer.bar@example.com" }, phone: { phone: "+972 54 555 0104" } },
  { name: { first: "Lior", last: "Katz" }, email: { email: "lior.katz@example.com" }, company: { name: "Katz & Sons", jobTitle: "Accountant" } },
  { name: { first: "Shira", last: "Peretz" }, email: { email: "shira.peretz@example.com" }, phone: { phone: "+972 53 555 0106" }, company: { name: "Peretz Photography", jobTitle: "Photographer" } },
  { name: { first: "Amit", last: "Shapiro" }, email: { email: "amit.shapiro@example.com" }, company: { name: "Harbor Legal", jobTitle: "Paralegal" } },
  { name: { first: "Yael", last: "Friedman" }, email: { email: "yael.friedman@example.com" }, phone: { phone: "+972 58 555 0108" } },
];

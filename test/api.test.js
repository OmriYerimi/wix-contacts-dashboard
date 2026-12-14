import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createWixClient } from "../server/wixClient.js";
import { api, startStack, TEST_KEY, TEST_SITE } from "../test-support/helpers.js";

describe("dashboard API in front of a mock Wix Contacts API", () => {
  let stack;
  before(async () => {
    stack = await startStack();
  });
  after(async () => {
    await stack.close();
  });

  test("health says what it is connected to and never contains the key", async () => {
    const res = await api(stack, "/api/health");
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.mode, "live");
    assert.equal(res.json.siteId, TEST_SITE);
    assert.ok(!res.text.includes(TEST_KEY));
  });

  test("lists contacts oldest first and sends the API key and site id to Wix as headers", async () => {
    const res = await api(stack, "/api/contacts?limit=3");
    assert.equal(res.status, 200);
    assert.equal(res.json.contacts.length, 3);
    assert.equal(res.json.contacts[0].fullName, "Maya Cohen");
    assert.ok(res.json.nextCursor, "there are more than 3 contacts, so a cursor is expected");

    const call = stack.mock.requests.findLast((r) => r.path === "/contacts/v5/contacts/query");
    assert.equal(call.headers.authorization, TEST_KEY);
    assert.equal(call.headers["wix-site-id"], TEST_SITE);
    assert.deepEqual(call.body.query.sort, [{ fieldName: "createdDate", order: "ASC" }]);
  });

  test("pages through every contact with the cursor and never repeats sort next to a cursor", async () => {
    const seen = new Set();
    let cursor = "";
    let pages = 0;
    do {
      const res = await api(stack, `/api/contacts?limit=3${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      assert.equal(res.status, 200, res.text);
      res.json.contacts.forEach((c) => seen.add(c.id));
      cursor = res.json.nextCursor ?? "";
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(seen.size, 8);
    assert.equal(pages, 3);
  });

  test("searches by part of a name, an email or a company, newest first", async () => {
    const byName = await api(stack, "/api/contacts?search=maya");
    assert.deepEqual(byName.json.contacts.map((c) => c.fullName), ["Maya Cohen"]);

    const byCompany = await api(stack, "/api/contacts?search=bluebird");
    assert.deepEqual(byCompany.json.contacts.map((c) => c.fullName), ["Daniel Levi"]);

    const byEmail = await api(stack, "/api/contacts?search=shapiro@example");
    assert.deepEqual(byEmail.json.contacts.map((c) => c.fullName), ["Amit Shapiro"]);

    const none = await api(stack, "/api/contacts?search=zzzzz");
    assert.equal(none.json.contacts.length, 0);

    const all = await api(stack, "/api/contacts?search=example.com&limit=100");
    assert.equal(all.json.contacts[0].fullName, "Yael Friedman", "search returns the newest contact first");
  });

  test("pages through search results with a cursor", async () => {
    const first = await api(stack, "/api/contacts?search=example.com&limit=5");
    assert.equal(first.json.contacts.length, 5);
    assert.ok(first.json.nextCursor);
    const second = await api(stack, `/api/contacts?search=example.com&limit=5&cursor=${encodeURIComponent(first.json.nextCursor)}`);
    assert.equal(second.status, 200, second.text);
    assert.equal(second.json.contacts.length, 3);
    assert.equal(second.json.nextCursor, null);
  });

  test("full lifecycle: add, read details, edit, clear a field, delete", async () => {
    const created = await api(stack, "/api/contacts", {
      method: "POST",
      body: { firstName: "  Rina  ", lastName: "Alon", email: "rina.alon@example.com", phone: "+972 50 555 0199", company: "Alon Labs", jobTitle: "CTO" },
    });
    assert.equal(created.status, 201, created.text);
    const { contact } = created.json;
    assert.equal(contact.firstName, "Rina", "values are trimmed");
    assert.equal(contact.revision, "1");

    const sent = stack.mock.requests.findLast((r) => r.method === "POST" && r.path === "/contacts/v5/contacts");
    assert.deepEqual(sent.body.contact, {
      name: { first: "Rina", last: "Alon" },
      email: { email: "rina.alon@example.com" },
      phone: { phone: "+972 50 555 0199" },
      company: { name: "Alon Labs", jobTitle: "CTO" },
    });

    const details = await api(stack, `/api/contacts/${contact.id}`);
    assert.equal(details.status, 200);
    assert.equal(details.json.contact.company, "Alon Labs");

    const edited = await api(stack, `/api/contacts/${contact.id}`, {
      method: "PATCH",
      body: { revision: contact.revision, jobTitle: "VP Engineering", phone: "" },
    });
    assert.equal(edited.status, 200, edited.text);
    assert.equal(edited.json.contact.jobTitle, "VP Engineering");
    assert.equal(edited.json.contact.phone, "", "an empty value clears the field");
    assert.equal(edited.json.contact.lastName, "Alon", "fields that were not sent are untouched");
    assert.equal(edited.json.contact.revision, "2");

    const patchSent = stack.mock.requests.findLast((r) => r.method === "PATCH");
    assert.deepEqual(patchSent.body.contact, { id: contact.id, revision: "1", phone: null, company: { jobTitle: "VP Engineering" } });

    const removed = await api(stack, `/api/contacts/${contact.id}`, { method: "DELETE" });
    assert.equal(removed.status, 204);

    const gone = await api(stack, `/api/contacts/${contact.id}`);
    assert.equal(gone.status, 404);
    assert.equal(gone.json.error.code, "NOT_FOUND");
  });

  test("a stale revision is refused with 409 INVALID_REVISION", async () => {
    const { json } = await api(stack, "/api/contacts", { method: "POST", body: { firstName: "Revision", email: "revision@example.com" } });
    const id = json.contact.id;
    const ok = await api(stack, `/api/contacts/${id}`, { method: "PATCH", body: { revision: "1", firstName: "Revision2" } });
    assert.equal(ok.status, 200);
    const stale = await api(stack, `/api/contacts/${id}`, { method: "PATCH", body: { revision: "1", firstName: "Lost update" } });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error.code, "INVALID_REVISION");
    const current = await api(stack, `/api/contacts/${id}`);
    assert.equal(current.json.contact.firstName, "Revision2", "the stale write did not overwrite anything");
  });

  test("a duplicate email is refused with 409 DUPLICATE_CONTACT_EXISTS", async () => {
    const res = await api(stack, "/api/contacts", { method: "POST", body: { firstName: "Copy", email: "MAYA.COHEN@example.com" } });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, "DUPLICATE_CONTACT_EXISTS");
  });

  test("invalid input is rejected before Wix is called", async () => {
    const before = stack.mock.requests.length;
    const cases = [
      [{ }, "firstName"],
      [{ email: "not-an-email" }, "email"],
      [{ firstName: "x".repeat(1001) }, "firstName"],
      [{ firstName: 42 }, "firstName"],
    ];
    for (const [body, field] of cases) {
      const res = await api(stack, "/api/contacts", { method: "POST", body });
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.json.error.code, "VALIDATION_FAILED");
      assert.ok(res.json.error.fieldViolations.some((v) => v.field === field), `expected a violation on ${field}`);
    }
    assert.equal(stack.mock.requests.length, before, "no request reached Wix");
  });

  test("Wix field violations are passed through with the form field names", async () => {
    // Removing the only identifier the contact has: the local check can't know that, so Wix's own 400 must come through.
    const { json } = await api(stack, "/api/contacts", { method: "POST", body: { phone: "+972 50 555 0777" } });
    const res = await api(stack, `/api/contacts/${json.contact.id}`, { method: "PATCH", body: { revision: "1", phone: "" } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, "INVALID_ARGUMENT");
    assert.ok(res.json.error.fieldViolations.length > 0);
  });

  test("update needs a revision and at least one change", async () => {
    const { json } = await api(stack, "/api/contacts?search=maya");
    const id = json.contacts[0].id;
    const noRevision = await api(stack, `/api/contacts/${id}`, { method: "PATCH", body: { firstName: "X" } });
    assert.equal(noRevision.status, 400);
    const nothing = await api(stack, `/api/contacts/${id}`, { method: "PATCH", body: { revision: "1" } });
    assert.equal(nothing.status, 400);
  });

  test("ids that are not GUIDs never reach Wix", async () => {
    const before = stack.mock.requests.length;
    for (const bad of ["not-a-guid", "..%2F..%2Fsites", "1;DROP"]) {
      const res = await api(stack, `/api/contacts/${bad}`);
      assert.equal(res.status, 400, bad);
      assert.equal(res.json.error.code, "INVALID_ID");
    }
    assert.equal(stack.mock.requests.length, before);
  });

  test("requests from another origin and non-JSON writes are blocked", async () => {
    const cross = await api(stack, "/api/contacts", { method: "POST", body: { firstName: "Evil" }, headers: { Origin: "https://evil.example" } });
    assert.equal(cross.status, 403);
    assert.equal(cross.json.error.code, "CROSS_ORIGIN_BLOCKED");

    const form = await fetch(`${stack.url}/api/contacts`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "firstName=Evil" });
    assert.equal(form.status, 415);
  });

  test("malformed JSON is a clean 400", async () => {
    const res = await fetch(`${stack.url}/api/contacts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{oops" });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "INVALID_JSON");
  });

  test("the API key never appears in any response or header", async () => {
    const routes = ["/api/health", "/api/contacts", "/api/contacts?search=maya", "/api/contacts/not-a-guid", "/api/nope", "/index.html", "/app.js"];
    for (const route of routes) {
      const res = await api(stack, route);
      assert.ok(!res.text.includes(TEST_KEY), `${route} body leaks the key`);
      assert.ok(![...res.headers.values()].some((v) => v.includes(TEST_KEY)), `${route} headers leak the key`);
    }
  });

  test("the front end is served with a strict CSP and no key in its code", async () => {
    const res = await fetch(`${stack.url}/`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy"), /default-src 'self'/);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  });
});

describe("API key problems", () => {
  test("a rejected key becomes a clear 502 (not a login prompt) without echoing the key", async () => {
    const stack = await startStack({ apiKey: "wrong-key-should-be-rejected" });
    try {
      const res = await api(stack, "/api/contacts");
      assert.equal(res.status, 502);
      assert.equal(res.json.error.code, "WIX_AUTH_FAILED");
      assert.match(res.json.error.message, /Manage Contacts/);
      assert.ok(!res.text.includes("wrong-key-should-be-rejected"));
    } finally {
      await stack.close();
    }
  });

  test("the client refuses to start without a key or a site id", () => {
    assert.throws(() => createWixClient({ apiKey: "", siteId: "x" }), /apiKey and a siteId/);
    assert.throws(() => createWixClient({ apiKey: "x", siteId: "" }), /apiKey and a siteId/);
  });
});

describe("resilience", () => {
  test("reads are retried after a temporary 503", async () => {
    const stack = await startStack();
    try {
      stack.mock.failNextReads(2);
      const res = await api(stack, "/api/contacts?limit=2");
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.contacts.length, 2);
      const queries = stack.mock.requests.filter((r) => r.path === "/contacts/v5/contacts/query");
      assert.equal(queries.length, 3, "two failures and one success");
    } finally {
      await stack.close();
    }
  });

  test("when Wix stays down the dashboard answers 502 instead of hanging", async () => {
    const stack = await startStack();
    try {
      stack.mock.failNextReads(10);
      const res = await api(stack, "/api/contacts");
      assert.equal(res.status, 502);
    } finally {
      await stack.close();
    }
  });

  test("creates are never retried automatically", async () => {
    const stack = await startStack({ seed: [] });
    try {
      await api(stack, "/api/contacts", { method: "POST", body: { firstName: "Once", email: "once@example.com" } });
      const creates = stack.mock.requests.filter((r) => r.method === "POST" && r.path === "/contacts/v5/contacts");
      assert.equal(creates.length, 1);
    } finally {
      await stack.close();
    }
  });
});

describe("optional dashboard password", () => {
  test("blocks everything without the password and allows it with HTTP Basic auth", async () => {
    const stack = await startStack({ dashboardPassword: "s3cret-pass" });
    try {
      const anonymous = await api(stack, "/api/contacts");
      assert.equal(anonymous.status, 401);
      assert.match(anonymous.headers.get("www-authenticate"), /^Basic/);
      const page = await fetch(`${stack.url}/`);
      assert.equal(page.status, 401);

      const wrong = await api(stack, "/api/contacts", { headers: { Authorization: `Basic ${Buffer.from("me:nope").toString("base64")}` } });
      assert.equal(wrong.status, 401);

      const ok = await api(stack, "/api/contacts", { headers: { Authorization: `Basic ${Buffer.from("me:s3cret-pass").toString("base64")}` } });
      assert.equal(ok.status, 200);
    } finally {
      await stack.close();
    }
  });
});

describe("search index lag (as seen on the real API)", () => {
  test("a new contact is in the list immediately, and in search once the index catches up", async () => {
    const stack = await startStack({ seed: [], searchLagMs: 300 });
    try {
      const created = await api(stack, "/api/contacts", { method: "POST", body: { firstName: "Lagos", email: "lagos@example.com" } });
      assert.equal(created.status, 201);
      const list = await api(stack, "/api/contacts");
      assert.equal(list.json.contacts.length, 1, "Query is consistent right away");
      const early = await api(stack, "/api/contacts?search=lagos");
      assert.equal(early.json.contacts.length, 0, "Search lags, as documented in the README");
      await new Promise((resolve) => setTimeout(resolve, 400));
      const later = await api(stack, "/api/contacts?search=lagos");
      assert.equal(later.json.contacts.length, 1);
    } finally {
      await stack.close();
    }
  });
});

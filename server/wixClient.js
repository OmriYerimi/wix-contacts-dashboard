// A thin client for the Wix Contacts API (v5) that authenticates with an API key.
//
// How API-key authentication works (https://dev.wix.com/docs/go-headless/authentication/admin/make-rest-api-calls-with-an-api-key):
//   Authorization: <API_KEY>      the key itself, no "Bearer" prefix
//   wix-site-id:   <SITE_ID>      required for site-level calls such as Contacts
//
// This module is only ever imported by server code, so the key never reaches the browser.

import { toContactView } from "./mapper.js";

const CONTACTS = "/contacts/v5";

export class WixApiError extends Error {
  constructor({ status, code, message, fieldViolations = [] }) {
    super(message);
    this.name = "WixApiError";
    this.status = status; // HTTP status Wix answered with (or 504 when Wix could not be reached)
    this.code = code; // e.g. INVALID_REVISION, DUPLICATE_CONTACT_EXISTS, NOT_FOUND
    this.fieldViolations = fieldViolations;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backoff = (attempt) => 300 * 2 ** attempt;

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function toApiError(status, data) {
  const application = data?.details?.applicationError;
  const fieldViolations = (data?.details?.validationError?.fieldViolations ?? []).map((v) => ({
    field: v.field,
    description: v.description,
    rule: v.violatedRule,
  }));
  const fallbackCode = { 400: "INVALID_ARGUMENT", 401: "UNAUTHENTICATED", 403: "PERMISSION_DENIED", 404: "NOT_FOUND", 409: "CONFLICT", 429: "RESOURCE_EXHAUSTED" }[status] ?? "UNKNOWN";
  return new WixApiError({
    status,
    code: application?.code ?? fallbackCode,
    message: application?.description || data?.message || `Wix API answered with HTTP ${status}`,
    fieldViolations,
  });
}

export function createWixClient({
  apiKey,
  siteId,
  baseUrl = "https://www.wixapis.com",
  fetchImpl = globalThis.fetch,
  timeoutMs = 15_000,
  maxRetries = 2,
}) {
  if (!apiKey || !siteId) {
    throw new Error("createWixClient needs both an apiKey and a siteId");
  }

  // `safeToRetry` is only set for reads (GET, query, search): retrying a create or an update could repeat it.
  async function request(method, path, { body, safeToRetry = false } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      let response;
      try {
        response = await fetchImpl(baseUrl + path, {
          method,
          headers: {
            Authorization: apiKey,
            "wix-site-id": siteId,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        if (safeToRetry && attempt < maxRetries) {
          await sleep(backoff(attempt));
          continue;
        }
        throw new WixApiError({ status: 504, code: "WIX_UNREACHABLE", message: "Could not reach the Wix API. Check your network connection and try again." });
      }

      const text = await response.text();
      const data = text ? parseJson(text) : {};
      if (response.ok) return data;

      if (safeToRetry && (response.status === 429 || response.status >= 500) && attempt < maxRetries) {
        await sleep(backoff(attempt));
        continue;
      }
      throw toApiError(response.status, data);
    }
  }

  const toPage = (data) => ({
    contacts: (data.contacts ?? []).map(toContactView),
    nextCursor: data.pagingMetadata?.hasNext ? (data.pagingMetadata?.cursors?.next ?? null) : null,
    total: data.pagingMetadata?.total ?? null,
  });

  return {
    // Query Contacts: strongly consistent, but the only supported sort is createdDate ascending.
    // Wix rejects a request that sends a cursor together with sort or filter (400 INVALID_CURSOR),
    // so every page after the first sends the cursor alone.
    // https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/query-contacts
    async listContacts({ limit = 25, cursor } = {}) {
      const query = cursor
        ? { cursorPaging: { limit, cursor } }
        : { sort: [{ fieldName: "createdDate", order: "ASC" }], cursorPaging: { limit } };
      const data = await request("POST", `${CONTACTS}/contacts/query`, { body: { query }, safeToRetry: true });
      return toPage(data);
    },

    // Search Contacts: free-text search across name, email, phone and company, newest first.
    // Its index can lag a few seconds behind a create or update; Query (above) has no such lag.
    // https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/search-contacts
    async searchContacts({ text, limit = 25, cursor } = {}) {
      const search = cursor
        ? { cursorPaging: { limit, cursor } }
        : {
            search: { expression: text, mode: "AND", fuzzy: false },
            sort: [{ fieldName: "createdDate", order: "DESC" }],
            cursorPaging: { limit },
          };
      const data = await request("POST", `${CONTACTS}/contacts/search`, {
        body: { search, nameFormat: "BY_FIRST_NAME" },
        safeToRetry: true,
      });
      return toPage(data);
    },

    // Get Contact. https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/get-contact
    async getContact(id) {
      const data = await request("GET", `${CONTACTS}/contacts/${encodeURIComponent(id)}`, { safeToRetry: true });
      return toContactView(data.contact);
    },

    // Create Contact. By default Wix refuses a contact whose email or phone already exists (409).
    // https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/create-contact
    async createContact(contact) {
      const data = await request("POST", `${CONTACTS}/contacts`, { body: { contact } });
      return toContactView(data.contact);
    },

    // Update Contact. The current `revision` is mandatory: a stale one is rejected with 409 INVALID_REVISION,
    // which stops one editor from silently overwriting another. Only the fields you send are changed,
    // and `null` clears a field.
    // https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/update-contact
    async updateContact(id, revision, patch) {
      const data = await request("PATCH", `${CONTACTS}/contacts/${encodeURIComponent(id)}`, {
        body: { contact: { id, revision, ...patch } },
      });
      return toContactView(data.contact);
    },

    // Delete Contact. https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/delete-contact
    async deleteContact(id) {
      await request("DELETE", `${CONTACTS}/contacts/${encodeURIComponent(id)}`);
    },
  };
}

// `npm run live-check`: proves your API key works end to end against your real Wix site.
//
// It creates ONE throwaway contact (name "Live Check", an example.com email), reads it, edits it,
// finds it in the list and in search, deletes it, and confirms it is gone. It only ever touches the
// contact it created itself, and it deletes that contact even if a step fails.

import { fileURLToPath } from "node:url";
import { loadConfig } from "../server/config.js";
import { createWixClient, WixApiError } from "../server/wixClient.js";

try {
  process.loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const config = loadConfig();
if (config.missing.length) {
  console.error(`Missing ${config.missing.join(", ")}. Copy .env.example to .env and fill it in first.`);
  process.exit(1);
}

const wix = createWixClient({ apiKey: config.apiKey, siteId: config.siteId, baseUrl: config.apiBaseUrl });
const stamp = Date.now();
const email = `live-check+${stamp}@example.com`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
let created = null;

async function step(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`  PASS  ${name}${detail ? `  (${detail})` : ""}`);
    return true;
  } catch (error) {
    const reason = error instanceof WixApiError ? `${error.status} ${error.code}: ${error.message}` : error.message;
    results.push({ name, ok: false, detail: reason });
    console.log(`  FAIL  ${name}\n        ${reason}`);
    return false;
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

console.log(`\nChecking the Wix Contacts API with your API key on site ${config.siteId}\n`);

try {
  await step("Create contact", async () => {
    created = await wix.createContact({ name: { first: "Live", last: "Check" }, email: { email }, company: { name: "Dashboard live check" } });
    expect(created.id && created.revision === "1", "expected an id and revision 1");
    return `id ${created.id.slice(0, 8)}…, revision ${created.revision}`;
  });

  if (created) {
    await step("Get contact", async () => {
      const contact = await wix.getContact(created.id);
      expect(contact.email === email, "email does not match");
    });

    await step("Update contact (and clear a field)", async () => {
      const updated = await wix.updateContact(created.id, created.revision, { name: { last: "Edited" }, company: null });
      expect(updated.lastName === "Edited", "last name was not updated");
      expect(updated.company === "", "company was not cleared");
      expect(updated.revision === "2", "revision should be 2");
      created = updated;
    });

    await step("Stale revision is refused (409)", async () => {
      try {
        await wix.updateContact(created.id, "1", { name: { first: "Stale" } });
      } catch (error) {
        expect(error instanceof WixApiError && error.status === 409, `expected 409, got ${error.status ?? error.message}`);
        return error.code;
      }
      throw new Error("the stale update was accepted");
    });

    await step("Duplicate email is refused (409)", async () => {
      try {
        await wix.createContact({ email: { email } });
      } catch (error) {
        expect(error instanceof WixApiError && error.status === 409, `expected 409, got ${error.status ?? error.message}`);
        return error.code;
      }
      throw new Error("the duplicate was accepted");
    });

    await step("List contacts (Query, paged with a cursor)", async () => {
      let cursor;
      let pages = 0;
      let found = false;
      do {
        const page = await wix.listContacts({ limit: 100, cursor });
        found ||= page.contacts.some((c) => c.id === created.id);
        cursor = page.nextCursor ?? undefined;
        pages += 1;
      } while (cursor && !found && pages < 50);
      expect(found, "the new contact was not in the list");
      return `found after ${pages} page${pages === 1 ? "" : "s"}`;
    });

    await step("Search contacts (the index can lag a few seconds)", async () => {
      const started = Date.now();
      while (Date.now() - started < 20_000) {
        const page = await wix.searchContacts({ text: "live-check", limit: 25 });
        if (page.contacts.some((c) => c.id === created.id)) return `found after ${((Date.now() - started) / 1000).toFixed(1)}s`;
        await sleep(2000);
      }
      throw new Error("not found in search within 20 seconds");
    });
  }
} finally {
  if (created) {
    await step("Delete contact", async () => {
      await wix.deleteContact(created.id);
    });
    await step("Deleted contact is gone (404)", async () => {
      try {
        await wix.getContact(created.id);
      } catch (error) {
        expect(error instanceof WixApiError && error.status === 404, `expected 404, got ${error.status ?? error.message}`);
        return;
      }
      throw new Error("the contact still exists");
    });
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
if (failed.some((r) => /401|403|PERMISSION|UNAUTH/.test(r.detail ?? ""))) {
  console.log("\nHint: Wix refused the key. Check that it has the Manage Contacts permission, that it can access this site,");
  console.log("and that it was created in the same Wix account that owns the site.");
}
process.exit(failed.length ? 1 : 0);

# Wix Contacts dashboard (API key authentication)

A small, working dashboard to **add, edit, delete, search and inspect Wix contacts**, built on the [Wix Contacts API (v5)](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/introduction) and authenticated with a **Wix API key**.

It is the answer to a customer question: *"I need a dashboard where I can add, edit and delete contacts and manage their details, using API key authentication. What's the right way to structure it?"*

![Contacts list](docs/screenshots/01-contact-list.png)

## Run it in 60 seconds (no Wix account needed)

You need [Node.js](https://nodejs.org) 20.12 or newer.

```bash
npm install
npm run demo
```

Open <http://127.0.0.1:3000>. The demo runs the **real dashboard code** against a local mock of the Wix API with fictional contacts, so you can click through every feature. A yellow "Demo mode" badge is always visible so it can't be mistaken for live data.

```bash
npm test          # 28 automated tests (API, validation, security, resilience)
```

## Run it against your own Wix site (live)

**1. Create an API key** at <https://manage.wix.com/account/api-keys> (account owners and co-owners can; Wix asks for 2-step verification).
- Permissions: **Manage Contacts** (`SCOPE.DC-CONTACTS.MANAGE-CONTACTS`) and nothing else.
- Site access: choose **only the site** you want to use. Prefer a test site while trying this out.
- Copy the key when it is shown. Treat it like a password.

**2. Find your Site ID.** Open the site's dashboard; the ID is the part of the URL after `/dashboard/`.

**3. Configure.**

```bash
cp .env.example .env
# then edit .env and fill in WIX_API_KEY and WIX_SITE_ID
```

`.env` is git-ignored. The key lives only on the server.

**4. Check the key, then start.**

```bash
npm run live-check   # creates one throwaway contact, edits it, searches it, deletes it, confirms it's gone
npm start            # http://127.0.0.1:3000
```

`live-check` only ever touches the single contact it creates, and deletes it even if a step fails.

> Site-level calls only work with keys created in the Wix account that owns the site. If you get `502 WIX_AUTH_FAILED`, check the permission, the site access, and the account.

## How it is structured (and why)

```
Browser (public/)  ──►  Express server (server/)  ──►  Wix Contacts API v5
 no secrets             holds WIX_API_KEY               https://www.wixapis.com/contacts/v5
 plain HTML/JS          adds the two auth headers
```

**The API key never goes to the browser.** A key is a long-lived admin credential. Anyone who has it can read and change your contacts, so the browser talks only to this server, and only this server talks to Wix. Every call to Wix carries:

```
Authorization: <API key>        # the key itself, no "Bearer"
wix-site-id:   <site id>        # required for site-level APIs such as Contacts
```

([Make REST API calls with an API key](https://dev.wix.com/docs/go-headless/authentication/admin/make-rest-api-calls-with-an-api-key))

| Dashboard route | Wix method |
|---|---|
| `GET /api/contacts` | [Query Contacts](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/query-contacts) `POST /contacts/v5/contacts/query` |
| `GET /api/contacts?search=…` | [Search Contacts](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/search-contacts) `POST /contacts/v5/contacts/search` |
| `GET /api/contacts/:id` | [Get Contact](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/get-contact) `GET /contacts/v5/contacts/{id}` |
| `POST /api/contacts` | [Create Contact](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/create-contact) `POST /contacts/v5/contacts` |
| `PATCH /api/contacts/:id` | [Update Contact](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/update-contact) `PATCH /contacts/v5/contacts/{id}` |
| `DELETE /api/contacts/:id` | [Delete Contact](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/delete-contact) `DELETE /contacts/v5/contacts/{id}` |

Code map: `server/wixClient.js` is the only file that talks to Wix; `server/app.js` is the dashboard's own API; `server/validation.js` checks input and builds the Wix body; `public/` is the UI.

## Things worth knowing (all confirmed against a real Wix site)

These are the details that are easy to get wrong the first time.

- **Updates need the current `revision`.** Wix rejects a stale one with `409 INVALID_REVISION`, which stops two editors silently overwriting each other. The UI sends the revision it loaded, and on a conflict it reloads the latest contact and re-applies *only the fields the person changed*, so the other editor's change is kept.
- **Updates are partial.** Send only what changed. `null` clears a field (`{"phone": null}` removes the phone). The dashboard sends an emptied input as `null`.
- **A cursor can't be combined with `sort` or `filter`.** Page 1 sends the sort; every later page sends the cursor alone. Mixing them returns `400 INVALID_CURSOR`.
- **Query vs Search.** *Query* is consistent immediately but can only sort by `createdDate` ascending, so it drives the list. *Search* does free text and sorts newest first, but its index lags behind writes (on a test site a new contact was missing right after it was created and present within 3 seconds), so it drives only the search box. The UI says so, and updates the table from each write's response instead of re-reading.
- **Duplicates.** Creating a contact whose email or phone already exists returns `409 DUPLICATE_CONTACT_EXISTS`; pass `allowDuplicates: true` to override.
- **Use v5.** The Contacts v4 methods have a different shape; this project uses v5 throughout.
- **API keys are for your own servers**, not for apps published on the Wix App Market (those use OAuth), and not for front-end code.

## Errors

Every failure has the same shape: `{ "error": { "status", "code", "message", "fieldViolations": [{ "field", "message" }] } }`.

| Situation | Status | Code |
|---|---|---|
| Invalid input (caught before calling Wix) | 400 | `VALIDATION_FAILED` |
| Wix says a field is invalid | 400 | `INVALID_ARGUMENT` |
| Not a valid contact id | 400 | `INVALID_ID` |
| Contact not found | 404 | `NOT_FOUND` |
| Duplicate email or phone | 409 | `DUPLICATE_CONTACT_EXISTS` |
| Edited from a stale revision | 409 | `INVALID_REVISION` |
| Wix rejected the key (401/403) | 502 | `WIX_AUTH_FAILED` |
| Wix down or unreachable | 502 / 504 | `WIX_UNREACHABLE` |

A rejected key is returned as 502 on purpose: a 401 would make the page look as if the *user* needs to log in. Reads (get, query, search) retry up to twice on 429/5xx with backoff. Creates and updates are never retried automatically, so a retry can't create a duplicate.

## Security

- The API key is read from the environment, never logged, never sent to the browser. A test checks that it appears in no response body or header.
- Binds to `127.0.0.1` by default. If you expose it, set `DASHBOARD_PASSWORD` (HTTP Basic auth, constant-time comparison); the server warns if you bind to another address without one.
- Cross-origin writes are refused, writes must be `application/json`, and contact ids are checked to be GUIDs before they go into a Wix URL.
- Strict Content-Security-Policy (`default-src 'self'`), `nosniff`, no referrer. All contact data is inserted with `textContent`, never as HTML.
- Use one key per integration, limited to the Contacts permission and one site; rotate it if it may have leaked.

## Testing

```bash
npm test             # server + mock: 28 tests
npm run live-check   # your real key against your real site (needs .env)
```

The tests run the dashboard in front of `mock/wix-mock-server.js`, an in-memory stand-in that reproduces the behaviours listed above (it was written from calls made against a real Wix site). They cover the full add → read → edit → clear field → delete lifecycle, paging, search, revision conflicts, duplicates, validation, path-injection attempts, cross-origin writes, key leakage, retries, the optional password and the search-index lag.

Screenshots in `docs/screenshots/` come from a Playwright run of 13 UI checks against `npm run demo` (list, search, details, validation, add, duplicate, edit, concurrent-edit conflict, delete, mobile).

| Add | Conflict | Details |
|---|---|---|
| ![Add](docs/screenshots/05-add-contact-form.png) | ![Conflict](docs/screenshots/10-conflict-detected.png) | ![Details](docs/screenshots/03-contact-details.png) |

## Settings

| Variable | Required | Default | |
|---|---|---|---|
| `WIX_API_KEY` | yes | | API key with the Manage Contacts permission |
| `WIX_SITE_ID` | yes | | Site the key should act on |
| `PORT` | no | `3000` | |
| `HOST` | no | `127.0.0.1` | |
| `DASHBOARD_PASSWORD` | no | | Turns on HTTP Basic auth for the whole dashboard |
| `WIX_API_BASE_URL` | no | `https://www.wixapis.com` | For tests and the demo |

## Not included (natural next steps)

Editing addresses, tags and custom fields; bulk operations ([Bulk Create/Update/Delete](https://dev.wix.com/docs/api-reference/crm/members-contacts/contacts/contacts-v5/bulk-create-contacts)); CSV import/export; the contacts trash bin; user accounts for the dashboard itself (the password is a single shared one).

## Built with AI

Vibe-coded with Claude (Anthropic). The Wix endpoints, request bodies and auth headers were taken from the official Wix documentation and then verified with real calls on a Wix test site (create, read, update with revision, null-clearing, stale revision, duplicate, invalid email, delete, cursor rules, search-index lag). The automated tests and the UI run were written and run to prove the behaviour, and the UI run caught and fixed a real lost-update bug in the conflict flow.

## License

MIT

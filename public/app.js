// Dashboard UI. It only talks to this server's /api routes, never to Wix, and never holds the API key.
// All dynamic text is inserted with textContent, so contact data can't inject markup.

const PAGE_SIZE = 25;
const FIELDS = ["firstName", "lastName", "email", "phone", "company", "jobTitle"];
const $ = (id) => document.getElementById(id);

const state = {
  contacts: [],
  nextCursor: null,
  total: null,
  search: "",
  loading: false,
  requestId: 0, // lets a slow, outdated response be ignored
  justAddedId: null,
  detailsId: null,
  form: null, // { mode: "create" | "edit", baseline }
  mode: "live",
};

/* ---------- small DOM helpers ---------- */

const ICONS = {
  users: "M16 19v-1a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v1 M10 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M20 19v-1a4 4 0 0 0-3-3.9 M15.5 5.2a3 3 0 0 1 0 5.6",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M20 20l-3.5-3.5",
  plus: "M12 5v14 M5 12h14",
  pencil: "M4 20h4L19 9l-4-4L4 16v4z M13.5 6.5l4 4",
  trash: "M4 7h16 M10 11v6 M14 11v6 M6 7l1 12h10l1-12 M9 7V4h6v3",
  close: "M6 6l12 12 M18 6L6 18",
  copy: "M9 9h10v10H9z M5 15V5h10",
  check: "M5 12.5l4.5 4.5L19 7",
  alert: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 8v5 M12 16.5v.01",
};

function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child);
  }
  return node;
}

function setIcon(target, name, label) {
  target.replaceChildren(icon(name), ...(label ? [document.createTextNode(label)] : []));
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const formatDate = (iso, formatter = dateFormat) => (iso ? formatter.format(new Date(iso)) : "—");

function initials(contact) {
  const letters = [contact.firstName, contact.lastName].filter(Boolean).map((s) => Array.from(s)[0]);
  const text = letters.length ? letters.join("") : Array.from(contact.fullName)[0] ?? "?";
  return text.toUpperCase();
}

function avatarClass(contact) {
  let hash = 0;
  for (const ch of contact.id ?? contact.fullName) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `avatar av-${hash % 8}`;
}

function avatar(contact, large = false) {
  return el("div", { class: `${avatarClass(contact)}${large ? " avatar-lg" : ""}`, "aria-hidden": "true", text: initials(contact) });
}

/* ---------- API ---------- */

class ApiError extends Error {
  constructor(status, payload) {
    super(payload?.message ?? `Request failed (${status})`);
    this.status = status;
    this.code = payload?.code ?? "UNKNOWN";
    this.fieldViolations = payload?.fieldViolations ?? [];
  }
}

async function api(path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, { code: "NETWORK", message: "Can't reach the dashboard server. Is it still running?" });
  }
  if (response.status === 204) return null;
  let data = null;
  try {
    data = await response.json();
  } catch {
    /* non-JSON answer, handled below */
  }
  if (!response.ok) throw new ApiError(response.status, data?.error);
  return data;
}

/* ---------- feedback: toasts, notice banner ---------- */

function toast(message, kind = "ok") {
  const node = el("div", { class: "toast", "data-kind": kind, role: kind === "error" ? "alert" : "status" }, icon(kind === "error" ? "alert" : "check"), el("span", { text: message }));
  $("toasts").append(node);
  setTimeout(() => node.remove(), kind === "error" ? 7000 : 3800);
}

function showNotice(title, message, { kind = "error", retry } = {}) {
  const box = $("notice");
  box.dataset.kind = kind;
  box.replaceChildren(
    icon("alert"),
    el("div", {}, el("strong", { text: title }), el("span", { text: message })),
    retry ? el("button", { class: "btn", type: "button", text: "Try again", onclick: retry }) : null,
  );
  box.hidden = false;
}
const hideNotice = () => { $("notice").hidden = true; };

/* ---------- list ---------- */

function renderSkeleton() {
  const classes = ["", "", "col-phone", "col-company", "col-added", ""];
  const rows = Array.from({ length: 6 }, () =>
    el("tr", { class: "skeleton" }, ...classes.map((cls) => el("td", { class: cls }, el("div", { class: "bar" })))),
  );
  $("rows").replaceChildren(...rows);
  $("empty").hidden = true;
}

function renderRows() {
  const tbody = $("rows");
  const count = $("count");
  const empty = $("empty");

  if (state.contacts.length === 0) {
    tbody.replaceChildren();
    empty.hidden = false;
    if (state.search) {
      empty.replaceChildren(
        el("h3", { text: "No contacts match your search" }),
        el("p", { text: `Nothing found for “${state.search}”. A contact that was added a moment ago can take a few seconds to show up in search.` }),
      );
    } else {
      empty.replaceChildren(
        el("h3", { text: "No contacts yet" }),
        el("p", { text: "Add your first contact to see it here." }),
        el("button", { class: "btn btn-primary", type: "button", onclick: () => openForm() }, icon("plus"), "Add contact"),
      );
    }
    count.textContent = "";
  } else {
    empty.hidden = true;
    tbody.replaceChildren(...state.contacts.map(renderRow));
    const shown = state.contacts.length;
    count.textContent = state.total !== null ? `Showing ${shown} of ${state.total}` : `${shown} contact${shown === 1 ? "" : "s"} loaded${state.nextCursor ? "…" : ""}`;
  }

  const more = $("load-more");
  more.hidden = !state.nextCursor;
  more.disabled = state.loading;
  more.textContent = state.loading ? "Loading…" : "Load more";
  $("search-hint").hidden = !state.search;
}

function renderRow(contact) {
  const open = () => openDetails(contact.id);
  const label = contact.fullName;
  const nameCell = el(
    "td",
    {},
    el(
      "div",
      { class: "name-cell" },
      avatar(contact),
      el(
        "div",
        { class: "name-text" },
        el("button", { class: "name-link", type: "button", onclick: (event) => { event.stopPropagation(); open(); }, "aria-label": `View details for ${label}` }, el("strong", { dir: "auto", text: contact.fullName })),
        contact.jobTitle ? el("span", { dir: "auto", text: contact.jobTitle }) : null,
      ),
    ),
  );
  const actions = el(
    "td",
    { class: "col-actions" },
    el(
      "div",
      { class: "row-actions" },
      el("button", { class: "icon-btn", type: "button", "aria-label": `Edit ${label}`, title: "Edit", onclick: (event) => { event.stopPropagation(); openForm(contact); } }, icon("pencil")),
      el("button", { class: "icon-btn danger", type: "button", "aria-label": `Delete ${label}`, title: "Delete", onclick: (event) => { event.stopPropagation(); askDelete(contact); } }, icon("trash")),
    ),
  );
  return el(
    "tr",
    { class: contact.id === state.justAddedId ? "is-new" : "", onclick: open },
    nameCell,
    el("td", { class: contact.email ? "" : "cell-muted", text: contact.email || "—" }),
    el("td", { class: `col-phone ${contact.phone ? "" : "cell-muted"}`, text: contact.phone || "—" }),
    el("td", { class: `col-company ${contact.company ? "" : "cell-muted"}`, dir: "auto", text: contact.company || "—" }),
    el("td", { class: "col-added cell-muted", text: formatDate(contact.createdDate, shortDate) }),
    actions,
  );
}

function listUrl(cursor) {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (state.search) params.set("search", state.search);
  if (cursor) params.set("cursor", cursor);
  return `/api/contacts?${params}`;
}

async function loadFirstPage() {
  const requestId = ++state.requestId;
  state.loading = true;
  hideNotice();
  renderSkeleton();
  try {
    const page = await api(listUrl());
    if (requestId !== state.requestId) return;
    state.contacts = page.contacts;
    state.nextCursor = page.nextCursor;
    state.total = page.total;
  } catch (error) {
    if (requestId !== state.requestId) return;
    state.contacts = [];
    state.nextCursor = null;
    state.total = null;
    reportLoadError(error);
  } finally {
    if (requestId === state.requestId) {
      state.loading = false;
      renderRows();
    }
  }
}

async function loadMore() {
  if (!state.nextCursor || state.loading) return;
  const requestId = state.requestId;
  state.loading = true;
  renderRows();
  try {
    const page = await api(listUrl(state.nextCursor));
    if (requestId !== state.requestId) return;
    const known = new Set(state.contacts.map((c) => c.id));
    state.contacts.push(...page.contacts.filter((c) => !known.has(c.id))); // skips a contact we already show (e.g. one just added)
    state.nextCursor = page.nextCursor;
  } catch (error) {
    toast(error.message, "error");
  } finally {
    state.loading = false;
    renderRows();
  }
}

function reportLoadError(error) {
  const title = error.code === "WIX_AUTH_FAILED" ? "Wix rejected the API key" : "Couldn't load contacts";
  showNotice(title, error.message, { retry: loadFirstPage });
}

/* ---------- details drawer ---------- */

function kvRow(term, value, { mono = false, copy = false } = {}) {
  const content = mono ? el("code", { text: value }) : document.createTextNode(value || "—");
  const dd = el("dd", { dir: mono ? "ltr" : "auto" });
  if (copy && value) {
    dd.append(
      el(
        "div",
        { class: "copy-row" },
        content,
        el("button", { class: "icon-btn", type: "button", "aria-label": `Copy ${term}`, title: "Copy", onclick: async () => {
          try {
            await navigator.clipboard.writeText(value);
            toast(`${term} copied`);
          } catch {
            toast("Couldn't copy. Select the text and copy it instead.", "error");
          }
        } }, icon("copy")),
      ),
    );
  } else {
    dd.append(content);
  }
  return [el("dt", { text: term }), dd];
}

function renderDetails(contact) {
  $("details-avatar").className = `${avatarClass(contact)} avatar-lg`;
  $("details-avatar").textContent = initials(contact);
  $("details-title").textContent = contact.fullName;
  $("details-subtitle").textContent = [contact.jobTitle, contact.company].filter(Boolean).join(" · ");

  const subscription = contact.emailSubscription ? contact.emailSubscription.replaceAll("_", " ").toLowerCase() : "";
  const body = $("details-body");
  const sections = [
    el("div", { class: "section" }, el("h3", { text: "Contact" }), el("dl", { class: "kv" },
      ...kvRow("Email", contact.email), ...kvRow("Phone", contact.phone), ...kvRow("Company", contact.company), ...kvRow("Job title", contact.jobTitle))),
  ];
  if (contact.additionalEmails.length || contact.additionalPhones.length || contact.addresses.length) {
    sections.push(el("div", { class: "section" }, el("h3", { text: "More details (read-only here)" }), el("dl", { class: "kv" },
      ...(contact.additionalEmails.length ? kvRow("Other emails", contact.additionalEmails.join(", ")) : []),
      ...(contact.additionalPhones.length ? kvRow("Other phones", contact.additionalPhones.join(", ")) : []),
      ...contact.addresses.flatMap((address, index) => kvRow(index === 0 ? "Addresses" : "", address)))));
  }
  sections.push(
    el("div", { class: "section" }, el("h3", { text: "Activity" }), el("dl", { class: "kv" },
      ...kvRow("Added", formatDate(contact.createdDate)), ...kvRow("Last updated", formatDate(contact.updatedDate)),
      ...kvRow("Email marketing", subscription), ...kvRow("Site member", contact.isSiteMember ? "Yes" : "No"))),
    el("div", { class: "section" }, el("h3", { text: "Technical" }), el("dl", { class: "kv" },
      ...kvRow("Contact ID", contact.id, { mono: true, copy: true }), ...kvRow("Revision", contact.revision, { mono: true }))),
  );
  body.replaceChildren(...sections);
}

async function openDetails(id) {
  const known = state.contacts.find((c) => c.id === id);
  state.detailsId = id;
  if (known) renderDetails(known);
  const dialog = $("details");
  if (!dialog.open) dialog.showModal();
  try {
    const { contact } = await api(`/api/contacts/${id}`); // always show what Wix has right now
    if (state.detailsId !== id) return;
    replaceInList(contact);
    renderDetails(contact);
  } catch (error) {
    if (error.status === 404) {
      $("details").close();
      removeFromList(id);
      toast("That contact no longer exists.", "error");
    } else if (!known) {
      $("details").close();
      toast(error.message, "error");
    }
  }
}

function currentDetailsContact() {
  return state.contacts.find((c) => c.id === state.detailsId);
}

/* ---------- list mutations (keep the table in sync without a reload) ---------- */

function replaceInList(contact) {
  const index = state.contacts.findIndex((c) => c.id === contact.id);
  if (index !== -1) state.contacts[index] = contact;
  renderRows();
}

function removeFromList(id) {
  state.contacts = state.contacts.filter((c) => c.id !== id);
  if (state.total !== null) state.total = Math.max(0, state.total - 1);
  renderRows();
}

/* ---------- add / edit form ---------- */

const form = () => $("contact-form");

function setFieldError(name, message) {
  const input = form().elements[name];
  const holder = form().querySelector(`[data-error-for="${name}"]`);
  if (!input || !holder) return false;
  holder.textContent = message ?? "";
  if (message) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
  return true;
}

function clearErrors() {
  FIELDS.forEach((name) => setFieldError(name, ""));
  const banner = $("form-banner");
  banner.hidden = true;
  banner.textContent = "";
}

function showBanner(message, kind = "error") {
  const banner = $("form-banner");
  banner.dataset.kind = kind;
  banner.textContent = message;
  banner.hidden = false;
}

// Wix reports violations as "contact.email.email", "contact.name.first", ...; map them back to our form fields.
function fieldForViolation(field) {
  if (FIELDS.includes(field)) return field;
  const map = [["email", "email"], ["phone", "phone"], ["name.first", "firstName"], ["name.last", "lastName"], ["company.name", "company"], ["company.jobTitle", "jobTitle"]];
  return map.find(([suffix]) => field?.endsWith(suffix))?.[1] ?? null;
}

function applyViolations(error) {
  let first = null;
  const leftovers = [];
  for (const violation of error.fieldViolations) {
    const name = fieldForViolation(violation.field);
    if (name && setFieldError(name, violation.message)) first ??= name;
    else leftovers.push(violation.message);
  }
  if (!first || leftovers.length) showBanner(leftovers.join(" ") || error.message);
  if (first) form().elements[first].focus();
}

function fillForm(contact) {
  FIELDS.forEach((name) => { form().elements[name].value = contact ? contact[name] : ""; });
}

function openForm(contact) {
  clearErrors();
  state.form = contact ? { mode: "edit", baseline: contact } : { mode: "create", baseline: null };
  $("form-title").textContent = contact ? `Edit ${contact.fullName}` : "Add contact";
  $("form-submit").textContent = contact ? "Save changes" : "Add contact";
  $("form-submit").disabled = false;
  fillForm(contact);
  if ($("details").open) $("details").close();
  $("form-dialog").showModal();
  form().elements.firstName.focus();
}

function readForm() {
  const values = {};
  FIELDS.forEach((name) => { values[name] = form().elements[name].value.trim(); });
  return values;
}

// On edit, only the fields the person actually changed are sent. An emptied field is sent as "" and clears it in Wix.
function changesFrom(baseline, values) {
  return Object.fromEntries(FIELDS.filter((name) => values[name] !== (baseline[name] ?? "")).map((name) => [name, values[name]]));
}

async function submitForm(event) {
  event.preventDefault();
  if (!state.form) return;
  clearErrors();
  const values = readForm();
  const submit = $("form-submit");
  const { mode, baseline } = state.form;

  let request;
  if (mode === "create") {
    if (!(values.firstName || values.lastName || values.email || values.phone)) {
      setFieldError("firstName", "Add at least a name, an email address or a phone number.");
      form().elements.firstName.focus();
      return;
    }
    request = () => api("/api/contacts", { method: "POST", body: values });
  } else {
    const changes = changesFrom(baseline, values);
    if (Object.keys(changes).length === 0) {
      $("form-dialog").close();
      toast("No changes to save.", "ok");
      return;
    }
    request = () => api(`/api/contacts/${baseline.id}`, { method: "PATCH", body: { revision: baseline.revision, ...changes } });
  }

  submit.disabled = true;
  try {
    const { contact } = await request();
    $("form-dialog").close();
    if (mode === "create") {
      state.justAddedId = contact.id;
      state.contacts = [contact, ...state.contacts.filter((c) => c.id !== contact.id)];
      if (state.total !== null) state.total += 1;
      renderRows();
      toast(`Added ${contact.fullName}`);
    } else {
      replaceInList(contact);
      toast(`Saved ${contact.fullName}`);
    }
  } catch (error) {
    await handleSaveError(error, mode, baseline);
  } finally {
    submit.disabled = false;
  }
}

async function handleSaveError(error, mode, baseline) {
  if (error.status === 400 || error.code === "DUPLICATE_CONTACT_EXISTS") {
    if (error.code === "DUPLICATE_CONTACT_EXISTS") {
      setFieldError("email", "A contact with this email address or phone number already exists.");
      showBanner(error.message);
    } else {
      applyViolations(error);
    }
    return;
  }
  if (error.code === "INVALID_REVISION" && baseline) {
    // Someone else saved first. Load the latest version and let the person review before saving again.
    try {
      const mine = changesFrom(baseline, readForm()); // what this person actually changed
      const { contact } = await api(`/api/contacts/${baseline.id}`);
      state.form = { mode, baseline: contact };
      replaceInList(contact);
      fillForm(contact); // everything they didn't touch now shows the latest values from Wix...
      for (const [name, value] of Object.entries(mine)) form().elements[name].value = value; // ...with their own edits on top
      showBanner("This contact was changed somewhere else after you opened it. The latest version has been loaded and your edits are still applied on top. Review the fields and save again.", "info");
    } catch (loadError) {
      showBanner(loadError.message);
    }
    return;
  }
  if (error.status === 404 && baseline) {
    $("form-dialog").close();
    removeFromList(baseline.id);
    toast("That contact no longer exists.", "error");
    return;
  }
  showBanner(error.message);
}

/* ---------- delete ---------- */

let pendingDelete = null;

function askDelete(contact) {
  pendingDelete = contact;
  $("confirm-text").textContent = `${contact.fullName}${contact.email ? ` (${contact.email})` : ""} will be removed from your Wix contacts.`;
  $("confirm-delete").disabled = false;
  if ($("details").open) $("details").close();
  $("confirm-dialog").showModal();
  $("confirm-cancel").focus();
}

async function confirmDelete() {
  if (!pendingDelete) return;
  const contact = pendingDelete;
  const button = $("confirm-delete");
  button.disabled = true;
  try {
    await api(`/api/contacts/${contact.id}`, { method: "DELETE" });
    $("confirm-dialog").close();
    removeFromList(contact.id);
    toast(`Deleted ${contact.fullName}`);
  } catch (error) {
    if (error.status === 404) {
      $("confirm-dialog").close();
      removeFromList(contact.id);
      toast("That contact was already deleted.", "error");
    } else {
      toast(error.message, "error");
      button.disabled = false;
    }
  }
}

/* ---------- connection status ---------- */

async function loadHealth() {
  const pill = $("connection");
  try {
    const health = await api("/api/health");
    state.mode = health.mode;
    if (health.mode === "demo") {
      pill.className = "pill pill-warn";
      pill.textContent = "Demo mode · mock Wix API, fictional contacts";
    } else {
      pill.className = "pill pill-ok";
      pill.textContent = `Connected · site ${health.siteId.slice(0, 8)}…`;
    }
    pill.title = `Authentication: ${health.authMethod}`;
  } catch {
    pill.className = "pill pill-bad";
    pill.textContent = "Server not reachable";
  }
}

/* ---------- wiring ---------- */

function debounce(fn, ms) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}

function init() {
  $("brand-mark").append(icon("users"));
  $("search-icon").append(icon("search"));
  setIcon($("add-button"), "plus", "Add contact");
  setIcon($("details-edit"), "pencil", "Edit");
  setIcon($("details-delete"), "trash", "Delete");
  ["details-close", "form-close"].forEach((id) => $(id).append(icon("close")));

  $("add-button").addEventListener("click", () => openForm());
  $("load-more").addEventListener("click", loadMore);
  $("contact-form").addEventListener("submit", submitForm);
  $("confirm-delete").addEventListener("click", confirmDelete);
  $("details-edit").addEventListener("click", () => { const c = currentDetailsContact(); if (c) openForm(c); });
  $("details-delete").addEventListener("click", () => { const c = currentDetailsContact(); if (c) askDelete(c); });

  document.querySelectorAll("dialog").forEach((dialog) => {
    dialog.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => dialog.close()));
    // A click on the backdrop (the dialog element itself) closes it.
    dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  });
  $("details").addEventListener("close", () => { state.detailsId = null; });

  const runSearch = debounce(() => {
    const value = $("search").value.trim();
    if (value === state.search) return;
    state.search = value;
    loadFirstPage();
  }, 350);
  $("search").addEventListener("input", runSearch);

  loadHealth();
  loadFirstPage();
}

init();

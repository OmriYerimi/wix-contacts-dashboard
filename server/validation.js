// Validates what the browser sends and turns it into the body Wix expects.
// Limits come from the Contacts v5 schema (name 1000, email 320, phone 50, company 1000).

export const FIELD_LIMITS = {
  firstName: 1000,
  lastName: 1000,
  email: 320,
  phone: 50,
  company: 1000,
  jobTitle: 1000,
};

const FIELDS = Object.keys(FIELD_LIMITS);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REVISION_PATTERN = /^\d{1,18}$/;

export const isGuid = (value) => typeof value === "string" && GUID_PATTERN.test(value);

function checkField(name, raw, errors) {
  if (raw === null) return null; // null means "clear this field"
  if (typeof raw !== "string") {
    errors.push({ field: name, message: "Must be text." });
    return undefined;
  }
  const value = raw.trim();
  if (value.length > FIELD_LIMITS[name]) {
    errors.push({ field: name, message: `Must be at most ${FIELD_LIMITS[name]} characters.` });
    return undefined;
  }
  if (name === "email" && value && !EMAIL_PATTERN.test(value)) {
    errors.push({ field: name, message: "Enter a valid email address." });
    return undefined;
  }
  return value === "" ? null : value;
}

// Create: unknown keys are ignored, empty fields are dropped, and at least one identifier is required.
export function parseCreateInput(body) {
  const errors = [];
  const fields = {};
  for (const name of FIELDS) {
    if (body?.[name] === undefined) continue;
    const value = checkField(name, body[name], errors);
    if (value) fields[name] = value;
  }
  if (!errors.length && !(fields.firstName || fields.lastName || fields.email || fields.phone)) {
    errors.push({ field: "firstName", message: "Add at least a name, an email address or a phone number." });
  }
  return errors.length ? { errors } : { fields };
}

// Update: only the keys that are present are changed. An empty string or null clears that field.
export function parseUpdateInput(body) {
  const errors = [];
  const fields = {};
  const revision = body?.revision;
  if (typeof revision !== "string" || !REVISION_PATTERN.test(revision)) {
    errors.push({ field: "revision", message: "The contact's current revision is required." });
  }
  for (const name of FIELDS) {
    if (body?.[name] === undefined) continue;
    const value = checkField(name, body[name], errors);
    if (value !== undefined) fields[name] = value;
  }
  if (!errors.length && Object.keys(fields).length === 0) {
    errors.push({ field: "form", message: "Nothing to update." });
  }
  return errors.length ? { errors } : { fields, revision };
}

// Maps the flat fields onto the nested Wix contact shape.
// For an update, a `null` leaf clears that value; Wix merges everything else.
export function toWixContact(fields) {
  const contact = {};
  const group = (keys, build) => {
    const present = keys.filter((k) => k in fields);
    if (present.length) build(present);
  };

  group(["firstName", "lastName"], (present) => {
    contact.name = {};
    if (present.includes("firstName")) contact.name.first = fields.firstName;
    if (present.includes("lastName")) contact.name.last = fields.lastName;
  });
  if ("email" in fields) contact.email = fields.email === null ? null : { email: fields.email };
  if ("phone" in fields) contact.phone = fields.phone === null ? null : { phone: fields.phone };
  group(["company", "jobTitle"], (present) => {
    contact.company = {};
    if (present.includes("company")) contact.company.name = fields.company;
    if (present.includes("jobTitle")) contact.company.jobTitle = fields.jobTitle;
  });
  return contact;
}

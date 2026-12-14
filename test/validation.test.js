import assert from "node:assert/strict";
import { test } from "node:test";
import { toContactView } from "../server/mapper.js";
import { isGuid, parseCreateInput, parseUpdateInput, toWixContact } from "../server/validation.js";

test("create: trims, drops empty values and needs one identifier", () => {
  assert.deepEqual(parseCreateInput({ firstName: " Ann ", lastName: "", email: "ann@example.com" }), {
    fields: { firstName: "Ann", email: "ann@example.com" },
  });
  assert.ok(parseCreateInput({ company: "Only a company" }).errors, "a company alone is not enough");
  assert.ok(parseCreateInput({ email: "bad" }).errors);
});

test("update: needs a numeric revision and distinguishes 'clear' from 'leave alone'", () => {
  assert.ok(parseUpdateInput({ firstName: "A" }).errors, "revision missing");
  assert.ok(parseUpdateInput({ revision: 3, firstName: "A" }).errors, "revision must be a string");
  assert.ok(parseUpdateInput({ revision: "abc", firstName: "A" }).errors);

  const parsed = parseUpdateInput({ revision: "4", firstName: "Bo", phone: "", email: null });
  assert.deepEqual(parsed, { revision: "4", fields: { firstName: "Bo", phone: null, email: null } });
});

test("toWixContact builds the nested Wix shape and uses null to clear", () => {
  assert.deepEqual(
    toWixContact({ firstName: "Bo", lastName: null, email: "bo@example.com", phone: null, company: "Acme", jobTitle: null }),
    { name: { first: "Bo", last: null }, email: { email: "bo@example.com" }, phone: null, company: { name: "Acme", jobTitle: null } },
  );
  assert.deepEqual(toWixContact({}), {});
});

test("isGuid", () => {
  assert.equal(isGuid("83cc60c8-6674-4ac3-986b-78598af7bbbf"), true);
  assert.equal(isGuid("83cc60c8-6674-4ac3-986b-78598af7bbb"), false);
  assert.equal(isGuid("../x"), false);
  assert.equal(isGuid(undefined), false);
});

test("toContactView flattens a Wix contact and tolerates missing parts", () => {
  const view = toContactView({
    id: "id1",
    revision: 7,
    name: { first: "Ann" },
    email: { email: "ann@example.com", subscriptionStatus: { status: "SUBSCRIBED" } },
    addresses: [{ tag: "HOME", address: { addressLine: "1 Main St", city: "Haifa" } }],
    memberInfo: { memberId: "m1" },
  });
  assert.equal(view.revision, "7");
  assert.equal(view.fullName, "Ann");
  assert.equal(view.emailSubscription, "SUBSCRIBED");
  assert.equal(view.isSiteMember, true);
  assert.deepEqual(view.addresses, ["HOME: 1 Main St, Haifa"]);
  assert.equal(toContactView({ id: "x", phone: { phone: "123" } }).fullName, "123");
  assert.equal(toContactView({ id: "x" }).fullName, "(no name)");
});

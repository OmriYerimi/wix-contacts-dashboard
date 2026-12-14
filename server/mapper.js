// Converts a Wix Contact (v5) into the flat shape the dashboard UI uses.
// Wix returns nested objects (name.first, email.email, company.jobTitle, ...); the UI wants simple strings.

function formatAddress(entry) {
  const a = entry?.address ?? {};
  const text = a.formattedAddress || [a.addressLine, a.city, a.postalCode, a.country].filter(Boolean).join(", ");
  return [entry?.tag, text].filter(Boolean).join(": ");
}

export function toContactView(contact = {}) {
  const firstName = contact.name?.first ?? "";
  const lastName = contact.name?.last ?? "";
  const email = contact.email?.email ?? "";
  const phone = contact.phone?.phone ?? "";

  return {
    id: contact.id,
    // `revision` is an int64 and arrives as a string. Keep it a string and send it back unchanged.
    revision: contact.revision === undefined ? "" : String(contact.revision),
    firstName,
    lastName,
    fullName: [firstName, lastName].filter(Boolean).join(" ") || email || phone || "(no name)",
    email,
    phone,
    company: contact.company?.name ?? "",
    jobTitle: contact.company?.jobTitle ?? "",
    createdDate: contact.createdDate ?? null,
    updatedDate: contact.updatedDate ?? null,
    // Read-only details that help when managing a contact:
    emailSubscription: contact.email?.subscriptionStatus?.status ?? null,
    isSiteMember: Boolean(contact.memberInfo?.memberId),
    additionalEmails: (contact.additionalEmails ?? []).map((e) => e.email).filter(Boolean),
    additionalPhones: (contact.additionalPhones ?? []).map((p) => p.phone).filter(Boolean),
    addresses: (contact.addresses ?? []).map(formatAddress).filter(Boolean),
  };
}

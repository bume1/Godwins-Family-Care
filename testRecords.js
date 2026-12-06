'use strict';
// ============================================================================
// testRecords.js — test patients and test staff that live in the real app
// (owner, 2026-12-05).
//
// Training videos and SOP screenshots need a patient and a provider that can
// be walked through the whole care loop on the live app without touching a
// real chart. A record is a TEST record when its name starts with "TEST " in
// capitals, or when `isTestRecord` is set on it. The name is the switch on
// purpose: anyone looking at the screen can see it is a test, and nobody has
// to remember to tick a box.
//
// What a test record can never do:
//   - a test patient or their family is never texted, and is emailed only at
//     a plus address of a Super Admin's own inbox (owner, 2026-12-05: "I want
//     to see real emails"), e.g. admin+vinings@example.com. Mail sent there
//     lands in that admin's inbox, so the whole loop can be watched and no
//     real person can ever receive a test patient's mail;
//   - a test patient's order is faxed only to GFC's own fax line;
//   - a test patient's visit is never submitted for payment (No Charge only).
// Everything else (charts, notes, orders, results, OpenEMR) works as normal,
// which is the point: the walk-through shows the real screens.
// ============================================================================

const TEST_NAME = /^TEST\s/;

const isTestRecord = (rec) => !!(rec && (rec.isTestRecord === true || TEST_NAME.test(String(rec.name || ''))));

const digits = (v) => String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');

// A test patient's fax may go only to one of GFC's own numbers.
const testFaxRefusal = (client, toFax, ownFaxes) => {
  if (!isTestRecord(client)) return null;
  const to = digits(toFax);
  const own = (ownFaxes || []).map(digits).filter(d => d.length === 10);
  if (to && own.includes(to)) return null;
  return {
    status: 409, code: 'TEST_PATIENT_FAX',
    error: `This is a test patient, so its orders can be faxed only to GFC's own fax line${own.length ? ` (${own[0].replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3')})` : ''}. Change the destination to that number to test faxing.`
  };
};

// The address without its "+tag": "a+b@x.com" -> "a@x.com". Null when the
// address carries no tag.
const plusBase = (addr) => {
  const m = /^([^@+\s]+)\+[^@\s]+@([^@\s]+)$/.exec(String(addr || '').trim().toLowerCase());
  return m ? `${m[1]}@${m[2]}` : null;
};
// A test patient's mail may go out only to a plus address of an active Super
// Admin's own email, or of an inbox the server names in TEST_EMAIL_INBOXES
// (comma-separated). The setting exists because the owner's test inbox is a
// personal Gmail that is not her login (owner 2026-12-05); it lives in the
// server environment so no personal address is written into the code.
const testInboxesFromEnv = (raw) => String(raw == null ? (process.env.TEST_EMAIL_INBOXES || '') : raw)
  .split(',').map(s => s.trim().toLowerCase()).filter(s => /^[^@+\s]+@[^@\s]+$/.test(s));
const testEmailAllowed = (addr, admins, extraInboxes) => {
  const base = plusBase(addr);
  if (!base) return false;
  const extra = Array.isArray(extraInboxes) ? extraInboxes.map(s => String(s).trim().toLowerCase()) : testInboxesFromEnv();
  if (extra.includes(base)) return true;
  return (admins || []).some(a => a && a.accountStatus !== 'inactive' && String(a.email || '').trim().toLowerCase() === base);
};

const TEST_BILLING_REFUSAL = Object.freeze({
  status: 409, code: 'TEST_PATIENT_NO_BILLING',
  error: 'This is a test patient. Its visits are never billed: mark the visit No Charge.'
});

// A test patient's prescription must never land in a real prescriber's
// iPrescribe queue or inbox under their NPI (found 2026-12-06: a TEST Rx was
// queued to the practice licence holder and emailed her). When a TEST staff
// member enters it, they are the prescriber of record; otherwise the practice
// licence holder stands, unless that holder is a real person, in which case
// nobody is, and the entry is refused by the normal "no licence holder" rule.
const testLicenseHolder = (client, actor, holder) => {
  if (!isTestRecord(client)) return holder;
  if (actor && isTestRecord(actor)) return actor;
  return holder && isTestRecord(holder) ? holder : (actor && actor.role === 'admin' ? actor : null);
};

module.exports = { testLicenseHolder, isTestRecord, testFaxRefusal, testEmailAllowed, testInboxesFromEnv, plusBase, TEST_BILLING_REFUSAL, TEST_NAME };

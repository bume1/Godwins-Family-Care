// ============================================================================
// patientBilling.js — patient statements and Stripe payment (owner,
// 2026-10-12: "bill copays and then home care hour payments, so both").
// Pure rules only; the routes live in server.js.
//
// TWO KINDS OF STATEMENT
//   copay      A FIXED dollar amount the office sets per patient (the plan's
//              stated copay, e.g. some Medicare Advantage plans). Created when
//              billing submits a signed visit. The app NEVER works a copay out
//              from a charge: for Medicare the patient's share is 20% of the
//              allowed amount and only the insurer's payment report knows it
//              (GFC_Billing_Segment_App_Integration_Spec.md §6). No fixed
//              copay set means nothing is collected at the visit.
//   home_care  Completed, clocked caregiver visits in a date range × the
//              client's agreed hourly rate, with the agreed daily minimum
//              applied per day. Created as a DRAFT for staff to check.
//   cost_share The patient's share after insurance, read from the payer's
//              payment report (835): its PR adjustments (deductible,
//              coinsurance, copay) and the claim's patient responsibility
//              (CLP05). Created as a DRAFT when the report is read; billing
//              checks it and sends it. A fixed copay already billed for the
//              same visit is credited so the patient is never billed twice.
//
// STRIPE NEVER SEES PHI. Being a patient of a care provider is itself health
// information, so Stripe gets the invoice number, an amount in cents and our
// own internal invoice id, and nothing else: no name, no email from us, no
// dates of service, no description of care. `stripeSafe()` is the one door
// every payload passes through and it refuses anything else (build-enforced).
// ============================================================================
const crypto = require('crypto');

const KINDS = Object.freeze(['copay', 'home_care', 'cost_share']);
const STATUSES = Object.freeze(['draft', 'open', 'paid', 'void']);
// What a line says on the patient's own statement. Neutral on purpose.
const LINE_LABEL = Object.freeze({ copay: 'Visit copay', home_care: 'Home care services', cost_share: 'Your share after insurance' });
// The 835's patient-responsibility reasons (CARC, group PR), in plain words.
const SHARE_LINE = Object.freeze({ 1: 'Deductible', 2: 'Coinsurance', 3: 'Copay' });
const COPAY_CREDIT_LABEL = 'Copay already billed for this visit';
// No 0/O, 1/I/L, 2/Z, 5/S, 8/B: read off paper and typed back in.
const REF_ALPHABET = '34679ACDEFGHJKMNPQRTUVWXY';
const MAX_CENTS = 5000000; // $50,000: a sanity ceiling, not a policy

const toCents = (dollars) => {
  const n = Number(String(dollars == null ? '' : dollars).replace(/[$,\s]/g, ''));
  if (!isFinite(n) || n < 0) return null;
  const c = Math.round(n * 100);
  return c <= MAX_CENTS ? c : null;
};
// A credit line is negative: "-$20.00", never "$-20.00".
const fmtUsd = (cents) => `${Number(cents) < 0 ? '-' : ''}$${(Math.abs(Number(cents || 0)) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;

function invoiceNumber(rand = crypto.randomBytes(8)) {
  let s = '';
  for (let i = 0; i < 6; i++) s += REF_ALPHABET[rand[i] % REF_ALPHABET.length];
  return `GFC-INV-${s}`;
}

// The office's billing settings for one client: a fixed copay or none.
function normalizeCopaySetting(body) {
  const b = body || {};
  if (b.copay === null || b.copay === '' || b.copay === undefined || b.copay === 0 || b.copay === '0') return { value: { copayCents: null } };
  const c = toCents(b.copay);
  if (c == null || c === 0) return { error: 'Enter the copay as a dollar amount, or leave it blank for none.', code: 'BILLING_COPAY_INVALID' };
  return { value: { copayCents: c } };
}

/**
 * Home care lines from completed time logs. One line per day in Georgia:
 * the day's clocked hours, raised to the daily minimum when below it.
 * `localDate(iso)` gives Georgia's YYYY-MM-DD (injected; gfc-time in the app).
 */
function homeCareLines(timeLogs, { clientId, from, to, hourlyRate, dailyMinimumHours, localDate }) {
  const rateCents = toCents(hourlyRate);
  if (!rateCents) return { error: 'This client has no agreed hourly rate on file. Set it on their Rate card first.', code: 'BILLING_NO_RATE' };
  const minHours = Number(dailyMinimumHours) > 0 ? Number(dailyMinimumHours) : 0;
  const byDay = new Map();
  for (const l of timeLogs || []) {
    if (!l || String(l.client_id) !== String(clientId) || !l.clock_out_at || !(l.total_minutes > 0)) continue;
    const d = localDate(l.clock_in_at);
    if (!d || d < from || d > to) continue;
    byDay.set(d, (byDay.get(d) || 0) + Number(l.total_minutes));
  }
  // Money is figured from MINUTES, never from rounded hours (owner,
  // 2026-11-08): 292 minutes at $30 is $146.00, not 4.87 x 30 = $146.10.
  const minMins = Math.round(minHours * 60);
  const lines = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, mins]) => {
    const billed = Math.max(mins, minMins);
    return {
      date, description: LINE_LABEL.home_care,
      hours: Math.round((billed / 60) * 100) / 100, actualHours: Math.round((mins / 60) * 100) / 100,
      minutes: billed, minimumApplied: billed > mins,
      rateCents, amountCents: Math.round((billed * rateCents) / 60)
    };
  });
  return { lines };
}

function buildInvoice({ id, number, clientId, kind, lines, at, by, status, encounterUuid }) {
  if (!KINDS.includes(kind)) throw new Error(`unknown invoice kind ${kind}`);
  const totalCents = lines.reduce((a, l) => a + (Number(l.amountCents) || 0), 0);
  return {
    id, number, clientId, kind, lines, totalCents,
    status: status || 'draft',
    encounterUuid: encounterUuid || null,
    createdAt: at, createdBy: by ? { id: by.id, name: by.name || null } : null,
    sentAt: status === 'open' ? at : null,
    payments: []
  };
}

// ---- The patient's share from the payer's payment report -----------------
// The latest 835 on the claim decides it; a reversal (status 22) with no
// newer report means nothing is owed until the payer re-sends one. The total
// is CLP05 as the payer stated it. The lines name its parts when the PR
// adjustments add up to it; otherwise one line carries the whole amount, so
// the statement never shows parts that disagree with the total.
function costShareFromClaim(claim, invoices) {
  const eras = ((claim && claim.events) || []).filter(e => e && e.source === '835')
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const era = eras[eras.length - 1];
  if (!era) return null;
  if (era.statusCode === '22') return { reversed: true, lines: [], totalCents: 0, fileId: era.fileId };
  const total = Math.max(0, Math.round(Number(era.patientRespCents) || 0));
  const date = (claim.serviceDate || String(era.paymentDate || era.at || '').slice(0, 10)) || null;
  const byReason = new Map();
  for (const a of era.adjustments || []) {
    if (!a || a.group !== 'PR' || !(Number(a.amountCents) > 0)) continue;
    const key = SHARE_LINE[Number(a.reason)] || LINE_LABEL.cost_share;
    byReason.set(key, (byReason.get(key) || 0) + Math.round(Number(a.amountCents)));
  }
  const prSum = [...byReason.values()].reduce((x, y) => x + y, 0);
  let lines = prSum === total && total > 0
    ? [...byReason.entries()].map(([description, amountCents]) => ({ date, description, amountCents }))
    : (total > 0 ? [{ date, description: LINE_LABEL.cost_share, amountCents: total }] : []);
  // A fixed copay already billed for this visit is part of what the payer
  // counts as the patient's share, so it is credited, never billed twice.
  const copays = (invoices || []).filter(i => i && i.kind === 'copay' && claim.encounterUuid && i.encounterUuid === claim.encounterUuid && (i.status === 'open' || i.status === 'paid'));
  const copayCents = copays.reduce((x, i) => x + (Number(i.totalCents) || 0), 0);
  let overbilledCents = 0;
  if (copayCents > 0 && total > 0) {
    const credit = Math.min(copayCents, total);
    overbilledCents = copayCents - credit;
    lines = [...lines, { date, description: COPAY_CREDIT_LABEL, amountCents: -credit }];
  } else if (copayCents > 0) overbilledCents = copayCents;
  const totalCents = lines.reduce((x, l) => x + l.amountCents, 0);
  return { reversed: false, lines, totalCents, patientRespCents: total, copayCreditCents: Math.min(copayCents, total), overbilledCents, fileId: era.fileId, payerName: era.payerName || null };
}

const sameLines = (a, b) => JSON.stringify((a || []).map(l => [l.date, l.description, l.amountCents])) === JSON.stringify((b || []).map(l => [l.date, l.description, l.amountCents]));

/**
 * What to do with a claim's patient-share statement after a payment report
 * is read. Returns { action, ... }:
 *   create   no statement yet and the patient owes something
 *   update   a DRAFT exists and the amount or its parts changed
 *   void     a DRAFT exists and nothing is owed now (reversed, zero, or QMB)
 *   blocked  QMB: never billed, no statement
 *   changed_after_send  an already SENT or PAID statement no longer matches;
 *            it is left exactly as it is and billing is told
 *   none     nothing to do
 */
function planCostShare({ claim, invoices, qmbBlocked }) {
  const existing = (invoices || []).find(i => i && i.kind === 'cost_share' && i.claimId === claim.id && i.status !== 'void');
  const share = costShareFromClaim(claim, invoices);
  if (!share) return { action: 'none' };
  const owes = share.totalCents > 0;
  if (qmbBlocked) {
    if (existing && existing.status === 'draft') return { action: 'void', invoice: existing, reason: 'Qualified Medicare Beneficiary: federal law prohibits billing this patient for Medicare cost sharing.' };
    return owes ? { action: 'blocked', share } : { action: 'none' };
  }
  if (!existing) return owes ? { action: 'create', share } : { action: 'none', share };
  if (existing.status === 'draft') {
    if (!owes) return { action: 'void', invoice: existing, reason: share.reversed ? 'The payer reversed this claim. A new statement is made when the corrected payment report arrives.' : 'The latest payment report shows nothing owed by the patient.' };
    if (sameLines(existing.lines, share.lines)) return { action: 'none', share };
    return { action: 'update', invoice: existing, share };
  }
  if (existing.totalCents !== share.totalCents) return { action: 'changed_after_send', invoice: existing, share };
  return { action: 'none', share };
}

// Status moves, one place. Paid and void are final.
function transition(inv, to, { at, by, reason, method, reference } = {}) {
  if (!inv) return { error: 'Invoice not found.', code: 'INVOICE_NOT_FOUND' };
  const who = by ? { id: by.id, name: by.name || null } : null;
  if (inv.status === 'paid' || inv.status === 'void') return { error: `This invoice is already ${inv.status}.`, code: 'INVOICE_FINAL' };
  if (to === 'open') {
    if (inv.status !== 'draft') return { error: 'Only a draft can be sent.', code: 'INVOICE_NOT_DRAFT' };
    if (!(inv.totalCents > 0)) return { error: 'This invoice has nothing to charge.', code: 'INVOICE_EMPTY' };
    return { inv: { ...inv, status: 'open', sentAt: at, sentBy: who } };
  }
  if (to === 'void') {
    // Owner rule (2026-11-27): a home care invoice can be voided at any point
    // until it is sent. Once it has gone to the carrier or family it stands,
    // and a mistake is corrected with a credit line on a later run.
    if (inv.status === 'open' && inv.kind === 'home_care') return { error: 'This invoice has been sent, so it cannot be voided. Correct it with a credit line on the next invoice run.', code: 'INVOICE_ALREADY_SENT' };
    const r = String(reason || '').trim().slice(0, 500);
    if (!r) return { error: 'Give a reason for voiding it.', code: 'INVOICE_VOID_REASON_REQUIRED' };
    return { inv: { ...inv, status: 'void', voidedAt: at, voidedBy: who, voidReason: r } };
  }
  if (to === 'paid') {
    if (inv.status !== 'open') return { error: 'Only a sent invoice can be paid.', code: 'INVOICE_NOT_OPEN' };
    const m = ['stripe', 'check', 'cash', 'other'].includes(method) ? method : null;
    if (!m) return { error: 'Say how it was paid.', code: 'INVOICE_PAYMENT_METHOD' };
    const payment = { at, method: m, amountCents: inv.totalCents, reference: reference ? String(reference).slice(0, 120) : null, recordedBy: who };
    return { inv: { ...inv, status: 'paid', paidAt: at, payments: [...(inv.payments || []), payment] } };
  }
  return { error: 'Unknown status.', code: 'INVOICE_BAD_STATUS' };
}

// What the patient's screen is given: their statement, never who on staff did what.
// An invoice billed to an LTC carrier is the carrier's to pay, not the patient's:
// it never appears on the portal and cannot be paid online.
const patientPays = (inv) => !!inv && inv.format !== 'carrier';

function publicInvoice(inv) {
  return {
    // The number printed on the invoice (carrier style) when there is one.
    // Stripe still only ever sees inv.number (GFC-INV-XXXXXX).
    id: inv.id, number: inv.displayNumber || inv.number, kind: inv.kind, status: inv.status,
    totalCents: inv.totalCents, total: fmtUsd(inv.totalCents),
    lines: (inv.lines || []).map(l => ({ date: l.date, description: l.description, hours: l.hours != null ? l.hours : null, minimumApplied: !!l.minimumApplied, amount: fmtUsd(l.amountCents) })),
    sentAt: inv.sentAt || null, paidAt: inv.paidAt || null,
    paidBy: inv.status === 'paid' && inv.payments && inv.payments.length ? inv.payments[inv.payments.length - 1].method : null
  };
}

// ---- Stripe: the only door ------------------------------------------------
const STRIPE_SAFE_KEYS = Object.freeze(['mode', 'line_items[0][price_data][currency]', 'line_items[0][price_data][unit_amount]',
  'line_items[0][price_data][product_data][name]', 'line_items[0][quantity]', 'success_url', 'cancel_url',
  'client_reference_id', 'metadata[invoice_id]', 'payment_intent_data[description]', 'payment_intent_data[metadata][invoice_id]', 'submit_type']);
const SAFE_NAME = /^Godwins Family Care · Invoice GFC-INV-[3-9A-Y]{6}$/;
const UUIDISH = /^[0-9a-f-]{8,64}$/i;

// Build the Checkout Session form for one invoice. Everything Stripe sees.
function checkoutForm(inv, { successUrl, cancelUrl }) {
  const name = `Godwins Family Care · Invoice ${inv.number}`;
  return stripeSafe({
    mode: 'payment',
    submit_type: 'pay',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(inv.totalCents),
    'line_items[0][price_data][product_data][name]': name,
    'line_items[0][quantity]': '1',
    success_url: successUrl,
    cancel_url: cancelUrl,
    client_reference_id: inv.id,
    'metadata[invoice_id]': inv.id,
    'payment_intent_data[description]': name,
    'payment_intent_data[metadata][invoice_id]': inv.id
  });
}

// Refuses any field outside the allow-list, any name that is not the neutral
// invoice line, any id that is not one of ours, and any URL that is not our
// own billing page. A payload that fails this is never sent.
function stripeSafe(form) {
  for (const [k, v] of Object.entries(form)) {
    if (!STRIPE_SAFE_KEYS.includes(k)) throw new Error(`stripeSafe: field ${k} is not allowed to reach Stripe`);
    const s = String(v);
    if (/product_data\]\[name\]$|\[description\]$/.test(k) && !SAFE_NAME.test(s)) throw new Error(`stripeSafe: ${k} must be the neutral invoice line`);
    if (/invoice_id\]$|^client_reference_id$/.test(k) && !UUIDISH.test(s)) throw new Error(`stripeSafe: ${k} must be an internal id`);
    if (/_url$/.test(k) && !/^https?:\/\/[^\s?#]+\/portal(\/[a-z0-9-]+)?\?billing=(paid|cancelled)$/.test(s)) throw new Error(`stripeSafe: ${k} must be the portal billing page`);
    if (/unit_amount\]$/.test(k) && !/^\d{1,9}$/.test(s)) throw new Error('stripeSafe: amount must be whole cents');
  }
  return form;
}

// Stripe signs each webhook: "t=<ts>,v1=<hex hmac of `${t}.${rawBody}`>".
function verifyStripeSignature(rawBody, header, secret, { toleranceSec = 300, now = Date.now() } = {}) {
  if (!secret || !header || !rawBody) return false;
  const parts = Object.fromEntries(String(header).split(',').map(p => p.split('=')).filter(p => p.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const t = Number(parts.t);
  const sigs = String(header).split(',').filter(p => p.trim().startsWith('v1=')).map(p => p.trim().slice(3));
  if (!t || !sigs.length || Math.abs(now / 1000 - t) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody}`).digest('hex');
  return sigs.some(s => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

function stripeStatus() {
  const key = String(process.env.STRIPE_SECRET_KEY || '').trim();
  const hook = String(process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  const blockers = [];
  if (!/^(sk|rk)_(test|live)_/.test(key)) blockers.push('STRIPE_SECRET_KEY is not set');
  if (!/^whsec_/.test(hook)) blockers.push('STRIPE_WEBHOOK_SECRET is not set');
  return { configured: !blockers.length, live: /_live_/.test(key), blockers };
}

module.exports = {
  patientPays,
  KINDS, STATUSES, LINE_LABEL, SHARE_LINE, COPAY_CREDIT_LABEL, costShareFromClaim, planCostShare, toCents, fmtUsd, invoiceNumber, normalizeCopaySetting, homeCareLines,
  buildInvoice, transition, publicInvoice, checkoutForm, stripeSafe, verifyStripeSignature, stripeStatus, STRIPE_SAFE_KEYS
};

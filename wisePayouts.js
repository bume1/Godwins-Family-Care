'use strict';
// ============================================================================
// wisePayouts.js — paying an approved contractor invoice from GFC's Wise
// Business balance (owner, 2026-12-02)
//
// WHY WISE AND NOT REMITLY. Both accounts exist (Remitly paid Kate in 2026).
// Remitly offers no public payouts API, so it can only ever be a manual send.
// Wise Business has one, it costs nothing extra, it pays U.S. bank accounts by
// ACH as well as accounts abroad, and a U.S. business profile is one of the few
// where the API may FUND a transfer from the balance (docs.wise.com, "Payouts
// for SMBs", read 2026-12-02). So one connection covers both of the owner's
// asks: U.S. direct deposit and international.
//
// TWO CLICKS, NEVER ONE, AND NEVER A JOB. Prepare builds the quote, the
// recipient and an UNFUNDED transfer and shows the fee and what lands. Nothing
// moves. Send funds that transfer from the balance, and only the Super Admin
// (or someone given payroll in full) can press it. No automation calls either
// (build-enforced in the test).
//
// IDEMPOTENT. customerTransactionId is minted and STORED before the transfer
// call, so a retry after a timeout reuses it and Wise does not create a second
// transfer.
//
// AN INTERNATIONAL WIRE STAYS MANUAL. The app holds the SWIFT and IBAN, but
// Wise needs route-specific fields per country that the pay setup does not
// collect, so a wire is still sent by hand and recorded with Mark Paid.
// ============================================================================
const crypto = require('crypto');

const HOSTS = { live: 'https://api.wise.com', sandbox: 'https://api.sandbox.transferwise.tech' };

// What each Wise transfer state means to the office.
const STATES = Object.freeze({
  incoming_payment_waiting: { label: 'Waiting for funds', final: false, ok: null },
  incoming_payment_initiated: { label: 'Funding started', final: false, ok: null },
  processing: { label: 'Wise is processing it', final: false, ok: null },
  funds_converted: { label: 'Funds converted', final: false, ok: null },
  outgoing_payment_sent: { label: 'Sent to their bank', final: true, ok: true },
  cancelled: { label: 'Cancelled (never funded)', final: true, ok: false },
  funds_refunded: { label: 'Refunded to GFC', final: true, ok: false },
  bounced_back: { label: 'Bounced back by their bank', final: false, ok: false },
  charged_back: { label: 'Charged back', final: true, ok: false },
  unknown: { label: 'Unknown', final: false, ok: null }
});
const stateLabel = (s) => (STATES[s] || STATES.unknown).label;
const isFailed = (s) => !!STATES[s] && STATES[s].ok === false;

class WiseError extends Error {
  constructor(message, code, status, detail) { super(message); this.code = code; this.status = status; this.detail = detail; }
}

/** Who the money goes to, from the pay setup (pure). Never returns a full number to a caller other than Wise. */
function recipientFor({ payMethod, holderName, routing, account, address, currency = 'USD', profileId }) {
  const pm = payMethod || {};
  const name = String(holderName || '').replace(/[^A-Za-z0-9 _()'*,.\-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (name.split(' ').filter(x => x.length > 1).length < 2) return { error: 'Wise needs their first and last name. Ask them to fill in Legal name and mailing address in Pay Setup.', code: 'WISE_NAME' };
  if (pm.method === 'direct_deposit') {
    if (!routing || !account) return { error: 'Their bank numbers could not be read.', code: 'WISE_BANK_UNREADABLE' };
    if (currency !== 'USD') return { error: 'A U.S. bank account is paid in dollars.', code: 'WISE_CURRENCY' };
    const a = address || {};
    if (!a.line1 || !a.city || !a.state || !a.zip) return { error: 'Wise needs their mailing address for a U.S. bank payment. Ask them to fill in Legal name and mailing address in Pay Setup.', code: 'WISE_ADDRESS' };
    return { value: {
      currency: 'USD', type: 'aba', profile: profileId, accountHolderName: name, ownedByCustomer: false,
      details: { legalType: 'PRIVATE', abartn: String(routing), accountNumber: String(account), accountType: pm.accountType === 'savings' ? 'SAVINGS' : 'CHECKING',
        address: { country: 'US', state: a.state, city: a.city, postCode: a.zip, firstLine: [a.line1, a.line2].filter(Boolean).join(', ') } }
    } };
  }
  if (pm.method === 'wise') {
    if (!pm.wiseEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(pm.wiseEmail)) return { error: 'Their Wise email is missing. Ask them to add it in Pay Setup.', code: 'WISE_EMAIL' };
    return { value: { currency, type: 'email', profile: profileId, accountHolderName: name, details: { email: pm.wiseEmail } } };
  }
  if (pm.method === 'intl_wire') return { error: 'An international wire is sent by hand. Send it, then use Mark Paid.', code: 'WISE_WIRE_MANUAL' };
  if (pm.method === 'remitly') return { error: 'They are paid through Remitly. Send it in Remitly, then record the receipt number.', code: 'WISE_REMITLY_MANUAL' };
  if (pm.method === 'check') return { error: 'They are paid by paper check.', code: 'WISE_CHECK' };
  return { error: 'They have not chosen how to be paid.', code: 'WISE_NO_METHOD' };
}

/** A short payment reference their bank statement can show (pure). */
const referenceFor = (inv) => `GFC ${String((inv && inv.invoiceNo) || '').replace(/[^A-Za-z0-9-]/g, '')}`.slice(0, 18).trim();

function createWise({ token, sandbox = false, fetchImpl } = {}) {
  const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  const host = sandbox ? HOSTS.sandbox : HOSTS.live;
  async function call(method, path, body) {
    if (!token) throw new WiseError('Wise is not connected. Add the API token in Payroll → Connections.', 'WISE_NO_TOKEN');
    const r = await f(`${host}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    let b = null; try { b = await r.json(); } catch (e) { b = null; }
    if (r.status === 401) throw new WiseError('Wise refused the API token. Check it in Payroll → Connections.', 'WISE_TOKEN_REFUSED', 401);
    if (!r.ok) {
      const errs = b && (b.errors || (b.error ? [{ message: b.error_description || b.error }] : null));
      const msg = errs && errs.length ? errs.map(e => e.message || e.code).filter(Boolean).join('; ') : (b && b.message) || `HTTP ${r.status}`;
      throw new WiseError(`Wise said: ${msg}`, 'WISE_ERROR', r.status, b);
    }
    return b;
  }
  return {
    host,
    profiles: () => call('GET', '/v2/profiles'),
    /** GFC's business profile id (the only one payouts come from). */
    async businessProfile() {
      const list = await call('GET', '/v2/profiles');
      const biz = (list || []).find(p => p && String(p.type).toUpperCase() === 'BUSINESS');
      if (!biz) throw new WiseError('No Wise Business profile on this token.', 'WISE_NO_BUSINESS');
      return { id: biz.id, name: (biz.details && biz.details.name) || biz.businessName || biz.fullName || null };
    },
    balances: (profileId) => call('GET', `/v4/profiles/${profileId}/balances?types=STANDARD`),
    quote: (profileId, { targetCurrency, targetAmount }) => call('POST', `/v3/profiles/${profileId}/quotes`, { sourceCurrency: 'USD', targetCurrency, targetAmount, preferredPayIn: 'BALANCE' }),
    recipient: (body) => call('POST', '/v1/accounts', body),
    transfer: ({ targetAccount, quoteUuid, customerTransactionId, reference }) => call('POST', '/v1/transfers', { targetAccount, quoteUuid, customerTransactionId, details: { reference } }),
    fund: (profileId, transferId) => call('POST', `/v3/profiles/${profileId}/transfers/${transferId}/payments`, { type: 'BALANCE' }),
    getTransfer: (transferId) => call('GET', `/v1/transfers/${transferId}`),
    cancel: (transferId) => call('PUT', `/v1/transfers/${transferId}/cancel`)
  };
}

/** The fee Wise quoted for paying from the balance, in cents (pure). */
function quoteFigures(q) {
  const opt = ((q && q.paymentOptions) || []).find(o => o && o.payIn === 'BALANCE' && !o.disabled) || ((q && q.paymentOptions) || []).find(o => o && !o.disabled) || {};
  const fee = opt.fee && (opt.fee.total !== undefined ? opt.fee.total : null);
  const toC = (n) => (n === null || n === undefined || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 100));
  return { sourceCents: toC(opt.sourceAmount !== undefined ? opt.sourceAmount : q && q.sourceAmount), targetCents: toC(opt.targetAmount !== undefined ? opt.targetAmount : q && q.targetAmount), feeCents: toC(fee), rate: q && q.rate ? Number(q.rate) : null, payOut: opt.payOut || null, disabledReason: opt.disabled ? (opt.disabledReason && opt.disabledReason.message) || 'unavailable' : null };
}

const newTxnId = () => crypto.randomUUID();

module.exports = { createWise, recipientFor, referenceFor, quoteFigures, stateLabel, isFailed, STATES, WiseError, HOSTS, newTxnId };

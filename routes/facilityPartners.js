// ============================================================================
// FACILITY PARTNERS (owner, 2026-12-10). The rules are in facilityPartners.js.
// ============================================================================
// The office (Payroll → Facility Partners):
//   GET    /api/payroll/admin/facility-partners                   partners, months, invoices
//   POST   /api/payroll/admin/facility-partners                   add a partner        (full payroll)
//   PUT    /api/payroll/admin/facility-partners/:id               edit rate, mode, site (full payroll)
//   POST   /api/payroll/admin/facility-partners/:id/link          create the private link, shown once (full payroll)
//   DELETE /api/payroll/admin/facility-partners/:id/link          turn the link off    (full payroll)
//   POST   /api/payroll/admin/facility-partners/:id/link/email    email the link to the partner (full payroll)
//   POST   /api/payroll/admin/facility-partners/:id/days          add or remove a visit day by hand
//   POST   /api/payroll/admin/facility-partners/:id/build/:month  build (or rebuild) a month's invoice
//   POST   /api/payroll/admin/facility-partners/:id/bank/confirm  confirm changed bank details (full payroll)
//   POST   /api/payroll/admin/facility-partners/:id/reveal        one full number, logged (full payroll)
//   POST   /api/payroll/admin/facility-invoices/:id/adjust        add an adjustment line to a built invoice
//   POST   /api/payroll/admin/facility-invoices/:id/:action       approve | reject | pay (pay: full payroll)
//   GET    /api/payroll/facility-invoices/:id/file                the partner's uploaded file
//   GET    /api/payroll/facility-invoices/:id/statement.pdf       the invoice / statement as a PDF
// The partner, through the private link (/facility#<token>, sent as the
// X-Facility-Link header so it never sits in a server log):
//   GET    /api/facility-portal                    their page
//   PUT    /api/facility-portal/bank               direct deposit details
//   PUT    /api/facility-portal/w9                 W-9
//   POST   /api/facility-portal/invoices           upload their own invoice
//   GET    /api/facility-portal/invoices/:id/statement.pdf
// ============================================================================
'use strict';

const express = require('express');
const fp = require('../facilityPartners');

const PARTNERS = 'facility_partners';
const INVOICES = 'facility_invoices';
const FILE_MAX = 10 * 1024 * 1024;

module.exports = function facilityPartnerRoutes(deps) {
  const { db, authenticateToken, requirePayrollPreparer, requirePayrollRunner, logActivity, uuidv4,
    localDate, practiceToday, sendEmail, officeEmail, getAppBaseUrl, drive, crypto: pc, sites, makePdf } = deps;
  const router = express.Router();
  const rows = async (k) => (await db.get(k)) || [];
  const nowIso = () => new Date().toISOString();
  const today = () => practiceToday();
  const lastFullMonth = () => { const t = today(); const y = +t.slice(0, 4), m = +t.slice(5, 7); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; };
  const who = (req) => (req.user && (req.user.name || req.user.email)) || 'Office';
  const isFullPayroll = (u) => !!deps.hasFullPayroll && deps.hasFullPayroll(u);

  // ---- Days and statements -------------------------------------------------------
  const sources = async () => ({ checkins: await rows('veteran_checkins'), roster: await rows('veteran_roster') });
  const daysFor = (partner, month, src) => fp.visitDays({ partner, checkins: src.checkins, roster: src.roster, localDate, month });
  // Every month from the start month through this one, newest first.
  const monthsFor = (partner) => fp.monthsBetween(partner.startMonth, fp.monthOf(today())).reverse();

  // Build or refresh a month's GFC-built invoice. A submitted one is rebuilt
  // in place (its office adjustment lines are kept); one already approved,
  // paid or returned is never touched. A month with no visit days gets none.
  // Only Build Invoice brings back a month the office set aside; the monthly
  // run, a rate change and a day change pass keepSetAside and leave it alone.
  async function buildMonth(partner, month, src, by, { keepSetAside = false } = {}) {
    const all = await rows(INVOICES);
    const open = all.find(x => x.partnerId === partner.id && x.month === month && x.status !== 'rejected');
    if (open && (open.source !== 'auto' || open.status !== 'submitted')) return { invoice: open, changed: false };
    if (!open && keepSetAside && all.some(x => x.partnerId === partner.id && x.month === month && x.status === 'rejected' && (x.history || []).some(h => h.action === 'reject'))) return { invoice: null, changed: false };
    const v = daysFor(partner, month, src);
    const st = fp.monthStatement(partner, month, v.days);
    if (!st.dayCount && !open) return { invoice: null, changed: false };
    const adjustments = open ? (open.adjustments || []) : [];
    const totalCents = st.totalCents + adjustments.reduce((a, l) => a + l.amountCents, 0);
    const body = { days: v.days.map(d => d.date), dayCount: st.dayCount, dayRateCents: st.dayRateCents, rateLabel: st.rateLabel, lines: st.lines, adjustments, totalCents };
    if (open) {
      const same = JSON.stringify(open.days) === JSON.stringify(body.days) && open.totalCents === totalCents && open.rateLabel === body.rateLabel;
      if (same) return { invoice: open, changed: false };
      if (!st.dayCount) { // every day removed: the draft goes away, with a trace
        Object.assign(open, { status: 'rejected', reviewNote: 'No visit days left in this month.', history: [...(open.history || []), { at: nowIso(), action: 'withdrawn', by }] });
      } else Object.assign(open, body, { history: [...(open.history || []), { at: nowIso(), action: 'rebuilt', by }] });
      await db.set(INVOICES, all);
      return { invoice: open, changed: true };
    }
    const inv = { id: uuidv4(), partnerId: partner.id, partnerName: partner.name, month, source: 'auto', invoiceNo: `GFC-${partner.id.slice(0, 4).toUpperCase()}-${month}`, ...body, status: 'submitted', submittedAt: nowIso(), history: [{ at: nowIso(), action: 'built', by }] };
    all.push(inv);
    await db.set(INVOICES, all);
    return { invoice: inv, changed: true, created: true };
  }

  // The monthly run: for each partner GFC invoices itself, every month that
  // has ended gets its invoice built once it has a visit day. Safe to run as
  // often as you like. The office hears about each new one.
  async function sweep(by = 'Monthly invoice run') {
    const partners = (await rows(PARTNERS)).filter(p => p.active && p.invoiceMode === 'auto');
    if (!partners.length) return { built: 0 };
    const src = await sources(); const last = lastFullMonth(); let built = 0;
    for (const p of partners) {
      for (const m of fp.monthsBetween(p.startMonth, last)) {
        const r = await buildMonth(p, m, src, by, { keepSetAside: true });
        if (r.created) {
          built++;
          await logActivity(null, by, 'facility_invoice_built', 'facility_invoice', r.invoice.id, { partnerId: p.id, month: m, totalCents: r.invoice.totalCents });
          tellOffice(`${p.name}: ${fp.monthLabel(m)} invoice ready to approve`, `GFC built ${p.name}'s ${fp.monthLabel(m)} invoice from ${r.invoice.dayCount} visit day${r.invoice.dayCount === 1 ? '' : 's'}: ${fp.usd(r.invoice.totalCents)}. Review and approve it in Payroll → Facility Partners.`);
        }
      }
    }
    return { built };
  }

  const tellOffice = (subject, text) => {
    if (!sendEmail || !officeEmail) return;
    Promise.resolve(sendEmail(officeEmail, subject, text, {})).catch(e => console.error('Facility partner office email failed:', e.message));
  };

  // What the office sees for one partner.
  async function officeView(p, src, invoices) {
    const months = monthsFor(p).map(m => {
      const v = daysFor(p, m, src);
      const st = fp.monthStatement(p, m, v.days);
      const inv = invoices.filter(x => x.partnerId === p.id && x.month === m).sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
      const current = inv.find(x => x.status !== 'rejected');
      return { month: m, monthLabel: st.monthLabel, rateLabel: st.rateLabel, dayRateCents: st.dayRateCents, days: v.days, removed: v.removed, possible: v.possible, totalCents: (current || st).totalCents, ended: m <= lastFullMonth(), invoiceIds: inv.map(x => x.id), daysChanged: fp.daysChangedSince(current, v.days) };
    });
    return {
      id: p.id, name: p.name, contactName: p.contactName, email: p.email, phone: p.phone, site: p.site, siteLabel: sites[p.site] || null, spaceLabel: p.spaceLabel,
      rateType: p.rateType, rateCents: p.rateCents, invoiceMode: p.invoiceMode, startMonth: p.startMonth, agreementNote: p.agreementNote, active: p.active,
      bank: fp.bankView(p.bank), w9: fp.w9View(p.w9), missingForPay: fp.missingForPay(p),
      link: p.link ? { createdAt: p.link.createdAt, expiresAt: p.link.expiresAt, revokedAt: p.link.revokedAt || null, live: fp.linkLive(p.link, nowIso()), lastUsedAt: p.link.lastUsedAt || null, emailedAt: p.link.emailedAt || null } : null,
      rateHistory: p.rateHistory || [], months
    };
  }

  // ---- Office ------------------------------------------------------------------
  router.get('/api/payroll/admin/facility-partners', authenticateToken, requirePayrollPreparer, async (req, res) => {
    try {
      await sweep(`${who(req)} (opened Facility Partners)`);
      const [partners, invoices, src] = await Promise.all([rows(PARTNERS), rows(INVOICES), sources()]);
      const views = [];
      for (const p of partners.sort((a, b) => a.name.localeCompare(b.name))) views.push(await officeView(p, src, invoices));
      const canPay = isFullPayroll(req.user);
      const recent = new Date(Date.now() - 120 * 86400000).toISOString();
      const list = invoices.filter(x => x.status === 'submitted' || x.status === 'approved' || (x.status === 'paid' && String(x.paidAt) >= recent) || (x.status === 'rejected' && String(x.reviewedAt || x.submittedAt) >= recent))
        .sort((a, b) => String(b.month).localeCompare(String(a.month)) || String(b.submittedAt).localeCompare(String(a.submittedAt)))
        .map(x => { const p = partners.find(y => y.id === x.partnerId); return { ...x, expectedCents: x.source === 'upload' && p ? fp.monthStatement(p, x.month, daysFor(p, x.month, src).days).totalCents : null, missingForPay: p ? fp.missingForPay(p) : [] }; });
      res.json({ partners: views, invoices: list, canPay, canManage: canPay, rateTypes: fp.RATE_TYPES, invoiceModes: fp.INVOICE_MODES, payMethods: fp.PAY_METHODS, sites, encryptionReady: pc.configured() });
    } catch (e) { console.error('Facility partners list error:', e); res.status(500).json({ error: 'Server error' }); }
  });

  router.post('/api/payroll/admin/facility-partners', authenticateToken, requirePayrollRunner, async (req, res) => {
    const n = fp.normalizePartner(req.body || {}, { sites });
    if (n.error) return res.status(400).json(n);
    const all = await rows(PARTNERS);
    if (all.some(p => p.name.toLowerCase() === n.value.name.toLowerCase())) return res.status(409).json({ error: 'A partner with that name is already set up.', code: 'FP_DUPLICATE' });
    const p = { id: uuidv4(), ...n.value, dayAdjustments: [], rateHistory: [{ at: nowIso(), by: who(req), rateType: n.value.rateType, rateCents: n.value.rateCents }], createdAt: nowIso(), createdBy: who(req) };
    all.push(p);
    await db.set(PARTNERS, all);
    await logActivity(req.user.id, who(req), 'facility_partner_added', 'facility_partner', p.id, { name: p.name });
    res.json({ partner: await officeView(p, await sources(), await rows(INVOICES)) });
  });

  router.put('/api/payroll/admin/facility-partners/:id', authenticateToken, requirePayrollRunner, async (req, res) => {
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Partner not found.' });
    const n = fp.normalizePartner({ ...p, rateAmount: (p.rateCents / 100).toFixed(2), ...(req.body || {}) }, { sites });
    if (n.error) return res.status(400).json(n);
    if (all.some(x => x.id !== p.id && x.name.toLowerCase() === n.value.name.toLowerCase())) return res.status(409).json({ error: 'A partner with that name is already set up.', code: 'FP_DUPLICATE' });
    const rateChanged = n.value.rateType !== p.rateType || n.value.rateCents !== p.rateCents;
    Object.assign(p, n.value, { updatedAt: nowIso(), updatedBy: who(req) });
    if (rateChanged) p.rateHistory = [...(p.rateHistory || []), { at: nowIso(), by: who(req), rateType: p.rateType, rateCents: p.rateCents }];
    await db.set(PARTNERS, all);
    await logActivity(req.user.id, who(req), 'facility_partner_updated', 'facility_partner', p.id, { rateChanged });
    // A rate change refreshes invoices not yet approved; approved and paid
    // ones keep the rate they were approved at.
    if (rateChanged && p.invoiceMode === 'auto') { const src = await sources(); for (const m of fp.monthsBetween(p.startMonth, lastFullMonth())) await buildMonth(p, m, src, who(req), { keepSetAside: true }); }
    res.json({ partner: await officeView(p, await sources(), await rows(INVOICES)) });
  });

  // The private link: created here and shown ONCE. Creating a new one turns
  // the old one off.
  router.post('/api/payroll/admin/facility-partners/:id/link', authenticateToken, requirePayrollRunner, async (req, res) => {
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Partner not found.' });
    const token = fp.newLinkToken();
    p.link = { hash: fp.hashToken(token), createdAt: nowIso(), createdBy: who(req), expiresAt: new Date(Date.now() + fp.LINK_DAYS * 86400000).toISOString() };
    await db.set(PARTNERS, all);
    await logActivity(req.user.id, who(req), 'facility_partner_link_created', 'facility_partner', p.id, {});
    res.json({ url: `${await getAppBaseUrl()}/facility#${token}`, expiresAt: p.link.expiresAt });
  });
  router.delete('/api/payroll/admin/facility-partners/:id/link', authenticateToken, requirePayrollRunner, async (req, res) => {
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.params.id);
    if (!p || !p.link) return res.status(404).json({ error: 'No link to turn off.' });
    p.link.revokedAt = nowIso(); p.link.revokedBy = who(req);
    await db.set(PARTNERS, all);
    await logActivity(req.user.id, who(req), 'facility_partner_link_revoked', 'facility_partner', p.id, {});
    res.json({ ok: true });
  });
  // Emailing the link needs the link itself, which is never stored, so the
  // page sends back the one it was just shown.
  router.post('/api/payroll/admin/facility-partners/:id/link/email', authenticateToken, requirePayrollRunner, async (req, res) => {
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Partner not found.' });
    if (!p.email) return res.status(400).json({ error: 'Add the partner\'s email first.', code: 'FP_NO_EMAIL' });
    const url = String((req.body || {}).url || '');
    const token = url.split('#')[1] || '';
    if (!p.link || !fp.linkLive(p.link, nowIso()) || fp.hashToken(token) !== p.link.hash) return res.status(409).json({ error: 'That link is not this partner\'s current link. Create a new one.', code: 'FP_LINK_STALE' });
    const first = (p.contactName || p.name).split(' ')[0];
    const text = `Hi ${first},\n\nHere is your private Godwins Family Care partner page: ${url}\n\nUse it to enter your direct deposit and W-9 details, see the visit days we counted and the amount for each month, and see when each payment was sent. Please keep this link private.\n\nThank you,\nGodwins Family Care`;
    const htmlBody = `<p>Hi ${esc(first)},</p><p>Here is your private Godwins Family Care partner page.</p><p><a href="${esc(url)}" style="display:inline-block;background:#033D50;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Open Your Partner Page</a></p><p>Use it to enter your direct deposit and W-9 details, see the visit days we counted and the amount for each month, and see when each payment was sent. Please keep this link private.</p><p>Thank you,<br>Godwins Family Care</p>`;
    try { await sendEmail(p.email, 'Your Godwins Family Care partner page', text, { htmlBody }); }
    catch (e) { console.error('Facility link email failed:', e.message); return res.status(502).json({ error: 'The email could not be sent. Copy the link and send it yourself.', code: 'FP_EMAIL_FAILED' }); }
    p.link.emailedAt = nowIso(); p.link.emailedTo = p.email;
    await db.set(PARTNERS, all);
    await logActivity(req.user.id, who(req), 'facility_partner_link_emailed', 'facility_partner', p.id, {});
    res.json({ ok: true, emailedTo: p.email });
  });

  router.post('/api/payroll/admin/facility-partners/:id/days', authenticateToken, requirePayrollPreparer, async (req, res) => {
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Partner not found.' });
    const n = fp.normalizeDayAdjustment(req.body || {}, { today: today() });
    if (n.error) return res.status(400).json(n);
    if (fp.monthOf(n.value.date) < p.startMonth) return res.status(400).json({ error: `That date is before ${fp.monthLabel(p.startMonth)}, the first month GFC owes for.`, code: 'FP_DAY_BEFORE_START' });
    const locked = (await rows(INVOICES)).find(x => x.partnerId === p.id && x.month === fp.monthOf(n.value.date) && (x.status === 'approved' || x.status === 'paid'));
    if (locked) return res.status(409).json({ error: `${fp.monthLabel(locked.month)} is already ${locked.status}. Record a change to it as an adjustment on next month's invoice.`, code: 'FP_MONTH_LOCKED' });
    p.dayAdjustments = [...(p.dayAdjustments || []), { ...n.value, at: nowIso(), by: who(req) }];
    await db.set(PARTNERS, all);
    await logActivity(req.user.id, who(req), `facility_day_${n.value.action === 'add' ? 'added' : 'removed'}`, 'facility_partner', p.id, { date: n.value.date });
    const month = fp.monthOf(n.value.date);
    if (p.invoiceMode === 'auto' && month <= lastFullMonth()) await buildMonth(p, month, await sources(), who(req), { keepSetAside: true });
    res.json({ partner: await officeView(p, await sources(), await rows(INVOICES)) });
  });

  router.post('/api/payroll/admin/facility-partners/:id/build/:month', authenticateToken, requirePayrollPreparer, async (req, res) => {
    const p = (await rows(PARTNERS)).find(x => x.id === req.params.id);
    if (!p) return res.status(404).json({ error: 'Partner not found.' });
    const month = req.params.month;
    if (!fp.isMonth(month) || month < p.startMonth || month > lastFullMonth()) return res.status(400).json({ error: 'A month is invoiced once it has ended. Pick a month from the start month through last month.', code: 'FP_BUILD_MONTH' });
    const r = await buildMonth(p, month, await sources(), who(req));
    if (!r.invoice) return res.status(409).json({ error: 'No visit days that month, so there is nothing to invoice.', code: 'FP_NO_DAYS' });
    if (r.invoice.source !== 'auto' || (r.invoice.status !== 'submitted' && !r.changed)) return res.status(409).json({ error: `${fp.monthLabel(month)} already has an invoice that is ${fp.STATUS_LABELS[r.invoice.status].toLowerCase()}.`, code: 'FP_ALREADY_INVOICED' });
    if (r.created) await logActivity(req.user.id, who(req), 'facility_invoice_built', 'facility_invoice', r.invoice.id, { partnerId: p.id, month, totalCents: r.invoice.totalCents });
    res.json({ invoice: r.invoice });
  });

  router.post('/api/payroll/admin/facility-partners/:id/bank/confirm', authenticateToken, requirePayrollRunner, async (req, res) => {
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.params.id);
    if (!p || !p.bank) return res.status(404).json({ error: 'No bank details on file.' });
    const note = String((req.body || {}).note || '').trim().slice(0, 300);
    if (!note) return res.status(400).json({ error: 'Say how you confirmed it (for example, called them at the number on file and they read back the last four).', code: 'FP_CONFIRM_NOTE' });
    Object.assign(p.bank, { needsConfirm: false, confirmedAt: nowIso(), confirmedBy: who(req), confirmNote: note });
    await db.set(PARTNERS, all);
    await logActivity(req.user.id, who(req), 'facility_partner_bank_confirmed', 'facility_partner', p.id, {});
    res.json({ ok: true });
  });

  router.post('/api/payroll/admin/facility-partners/:id/reveal', authenticateToken, requirePayrollRunner, async (req, res) => {
    try {
      const p = (await rows(PARTNERS)).find(x => x.id === req.params.id);
      const field = String((req.body || {}).field || '');
      const sealed = !p ? null : field === 'routing' ? p.bank && p.bank.routingEnc : field === 'account' ? p.bank && p.bank.accountEnc : field === 'tin' ? p.w9 && p.w9.tinEnc : undefined;
      if (sealed === undefined) return res.status(400).json({ error: 'Reveal routing, account or tin.', code: 'REVEAL_FIELD' });
      if (!sealed) return res.status(404).json({ error: 'Nothing on file.', code: 'REVEAL_NONE' });
      const value = pc.open(sealed);
      await logActivity(req.user.id, who(req), 'facility_partner_secret_revealed', 'facility_partner', p.id, { field });
      res.set('Cache-Control', 'no-store').json({ value });
    } catch (e) {
      if (e.code === 'PAYROLL_KEY_MISSING') return res.status(503).json({ error: e.message, code: e.code });
      res.status(500).json({ error: 'That value could not be read.' });
    }
  });

  router.post('/api/payroll/admin/facility-invoices/:id/adjust', authenticateToken, requirePayrollPreparer, async (req, res) => {
    const all = await rows(INVOICES);
    const inv = all.find(x => x.id === req.params.id);
    if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
    if (inv.source !== 'auto' || inv.status !== 'submitted') return res.status(409).json({ error: 'Only a GFC-built invoice waiting for approval can be adjusted.', code: 'FP_ADJ_STATE' });
    const n = fp.normalizeAdjustment(req.body || {});
    if (n.error) return res.status(400).json(n);
    inv.adjustments = [...(inv.adjustments || []), { ...n.value, at: nowIso(), by: who(req) }];
    inv.totalCents = inv.lines.reduce((a, l) => a + l.amountCents, 0) + inv.adjustments.reduce((a, l) => a + l.amountCents, 0);
    if (inv.totalCents <= 0) return res.status(400).json({ error: 'That would bring the invoice to zero or below.', code: 'FP_ADJ_TOTAL' });
    inv.history = [...(inv.history || []), { at: nowIso(), action: 'adjusted', by: who(req) }];
    await db.set(INVOICES, all);
    await logActivity(req.user.id, who(req), 'facility_invoice_adjusted', 'facility_invoice', inv.id, { amountCents: n.value.amountCents });
    res.json({ invoice: inv });
  });

  router.post('/api/payroll/admin/facility-invoices/:id/:action', authenticateToken,
    (req, res, next) => (req.params.action === 'pay' ? requirePayrollRunner(req, res, next) : requirePayrollPreparer(req, res, next)), async (req, res) => {
      const all = await rows(INVOICES);
      const inv = all.find(x => x.id === req.params.id);
      if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
      const partners = await rows(PARTNERS);
      const p = partners.find(x => x.id === inv.partnerId);
      const b = req.body || {}, act = req.params.action;
      if (act === 'approve') {
        if (inv.status !== 'submitted') return res.status(409).json({ error: 'Only an invoice waiting for review can be approved.', code: 'FP_STATE' });
        Object.assign(inv, { status: 'approved', reviewedAt: nowIso(), reviewedBy: who(req) });
      } else if (act === 'reject') {
        if (inv.status !== 'submitted') return res.status(409).json({ error: 'Only an invoice waiting for review can be returned.', code: 'FP_STATE' });
        const note = String(b.note || '').trim().slice(0, 500);
        if (!note) return res.status(400).json({ error: 'Say what to fix, so they can send a corrected one.', code: 'FP_REJECT_NOTE' });
        Object.assign(inv, { status: 'rejected', reviewedAt: nowIso(), reviewedBy: who(req), reviewNote: note });
      } else if (act === 'pay') {
        if (inv.status !== 'approved') return res.status(409).json({ error: 'Approve it first.', code: 'FP_STATE' });
        const method = String(b.method || 'pnc');
        if (!fp.PAY_METHODS[method]) return res.status(400).json({ error: `Use one of: ${Object.keys(fp.PAY_METHODS).join(', ')}.`, code: 'FP_PAY_METHOD' });
        const missing = p ? fp.missingForPay(p, method) : ['the partner record'];
        if (missing.length) return res.status(409).json({ error: `Before paying by ${fp.PAID_BY[method]}, GFC needs: ${missing.join(', ')}.`, code: 'FP_MISSING_FOR_PAY' });
        const conf = String(b.confirmation || '').trim().slice(0, 80);
        if (!conf) return res.status(400).json({ error: 'Paste the confirmation or receipt number.', code: 'FP_CONFIRMATION' });
        Object.assign(inv, { status: 'paid', paidAt: nowIso(), paidBy: who(req), paidVia: method, paymentConfirmation: conf });
      } else return res.status(404).json({ error: 'Unknown action.' });
      inv.history = [...(inv.history || []), { at: nowIso(), action: act, by: who(req) }];
      await db.set(INVOICES, all);
      await logActivity(req.user.id, who(req), `facility_invoice_${act === 'pay' ? 'paid' : act === 'reject' ? 'returned' : 'approved'}`, 'facility_invoice', inv.id, { totalCents: inv.totalCents });
      // The partner hears when they are paid (with the reference number) and
      // when their uploaded invoice is returned.
      if (p && p.email && (act === 'pay' || (act === 'reject' && inv.source === 'upload'))) {
        const first = (p.contactName || p.name).split(' ')[0];
        const subject = act === 'pay' ? `Payment sent: ${fp.monthLabel(inv.month)}` : `Your ${fp.monthLabel(inv.month)} invoice needs a correction`;
        const text = act === 'pay'
          ? `Hi ${first},\n\nGodwins Family Care sent ${fp.usd(inv.totalCents)} for ${fp.monthLabel(inv.month)}${inv.dayCount ? ` (${inv.dayCount} visit day${inv.dayCount === 1 ? '' : 's'})` : ''} by ${fp.PAID_BY[inv.paidVia]}${p.bank && inv.paidVia === 'pnc' ? ` to the account ending ${p.bank.accountLast4}` : ''}. Reference: ${inv.paymentConfirmation}.\n\nYour partner page has the statement for your records.\n\nThank you,\nGodwins Family Care`
          : `Hi ${first},\n\nWe could not approve your ${fp.monthLabel(inv.month)} invoice yet: ${inv.reviewNote}\n\nPlease upload a corrected invoice on your partner page.\n\nThank you,\nGodwins Family Care`;
        Promise.resolve(sendEmail(p.email, subject, text, {})).catch(e => console.error('Facility partner email failed:', e.message));
      }
      res.json({ invoice: inv });
    });

  // ---- Files and statements ---------------------------------------------------------
  const sendFile = async (res, inv) => {
    if (!inv.attachment || !inv.attachment.driveFileId) return res.status(404).json({ error: 'No file on this invoice.' });
    const buf = await drive.downloadFileBuffer(inv.attachment.driveFileId);
    res.setHeader('Content-Type', inv.attachment.type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${String(inv.attachment.name || 'invoice').replace(/[^\w.\- ]/g, '_')}"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.end(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
  };
  router.get('/api/payroll/facility-invoices/:id/file', authenticateToken, requirePayrollPreparer, async (req, res) => {
    try {
      const inv = (await rows(INVOICES)).find(x => x.id === req.params.id);
      if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
      await logActivity(req.user.id, who(req), 'facility_invoice_file_opened', 'facility_invoice', inv.id, {});
      return await sendFile(res, inv);
    } catch (e) { console.error('Facility invoice file error:', e.message); res.status(502).json({ error: 'That file could not be opened right now.' }); }
  });
  const sendStatement = async (res, inv, partner) => {
    const buf = await makePdf(inv, partner);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="GFC statement ${inv.month}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(buf);
  };
  router.get('/api/payroll/facility-invoices/:id/statement.pdf', authenticateToken, requirePayrollPreparer, async (req, res) => {
    const inv = (await rows(INVOICES)).find(x => x.id === req.params.id);
    if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
    const p = (await rows(PARTNERS)).find(x => x.id === inv.partnerId);
    try { await sendStatement(res, inv, p); } catch (e) { console.error('Statement PDF error:', e); res.status(500).json({ error: 'The statement could not be made.' }); }
  });

  // ---- The partner's page (private link) ------------------------------------------
  const requireLink = async (req, res, next) => {
    try {
      const token = String(req.get('X-Facility-Link') || '').trim();
      if (!token || token.length < 30) return res.status(401).json({ error: 'This link is not valid. Ask Godwins Family Care for a new one.', code: 'FP_LINK_INVALID' });
      const hash = fp.hashToken(token);
      const all = await rows(PARTNERS);
      const p = all.find(x => x.link && x.link.hash === hash);
      if (!p || !p.active || !fp.linkLive(p.link, nowIso())) return res.status(401).json({ error: 'This link has expired or was replaced. Ask Godwins Family Care for a new one.', code: 'FP_LINK_INVALID' });
      // At most one write a minute for "last used", so reading the page does not churn the store.
      if (!p.link.lastUsedAt || Date.now() - Date.parse(p.link.lastUsedAt) > 60000) { p.link.lastUsedAt = nowIso(); await db.set(PARTNERS, all); }
      req.partner = p; req.partnerActor = `facility:${p.id}`;
      if (deps.audit) deps.audit.bindUser({ id: `facility:${p.id}`, name: `${p.name} (partner link)`, role: 'facility_partner' }, null);
      res.set('Cache-Control', 'no-store');
      next();
    } catch (e) { console.error('Facility link check failed:', e.message); res.status(500).json({ error: 'Server error' }); }
  };
  const partnerPage = async (p) => {
    const [invoices, src] = await Promise.all([rows(INVOICES), sources()]);
    const mine = invoices.filter(x => x.partnerId === p.id);
    const months = monthsFor(p).map(m => {
      const v = daysFor(p, m, src);
      const st = fp.monthStatement(p, m, v.days);
      const inv = mine.filter(x => x.month === m && x.status !== 'rejected').map(fp.invoiceForPartner)[0] || null;
      return { month: m, monthLabel: st.monthLabel, rateLabel: st.rateLabel, days: v.days.map(d => d.date), dayCount: st.dayCount, totalCents: inv ? inv.totalCents : st.totalCents, ended: m <= lastFullMonth(), invoice: inv };
    });
    const returned = mine.filter(x => x.status === 'rejected' && x.source === 'upload').map(fp.invoiceForPartner);
    return { name: p.name, contactName: p.contactName, spaceLabel: p.spaceLabel, invoiceMode: p.invoiceMode, rateLabel: fp.rateLabel(p, fp.monthOf(today())), bank: fp.bankView(p.bank), w9: fp.w9View(p.w9), months, returned, accountTypes: fp.ACCOUNT_TYPES, taxClasses: fp.TAX_CLASSES };
  };
  router.get('/api/facility-portal', requireLink, async (req, res) => {
    try { res.json(await partnerPage(req.partner)); } catch (e) { console.error('Facility portal error:', e); res.status(500).json({ error: 'Server error' }); }
  });
  router.put('/api/facility-portal/bank', requireLink, async (req, res) => {
    if (!pc.configured()) return res.status(503).json({ error: 'Bank details cannot be saved right now. Please try again later.', code: 'PAYROLL_KEY_MISSING' });
    const n = fp.normalizeBank(req.body || {}, { seal: (v) => pc.seal(v) });
    if (n.error) return res.status(400).json(n);
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.partner.id);
    const changed = fp.bankChangeNeedsConfirm(p.bank, n.value);
    p.bank = { ...n.value, updatedAt: nowIso(), needsConfirm: changed || !!(p.bank && p.bank.needsConfirm && p.bank.fingerprint === n.value.fingerprint), confirmedAt: changed ? null : (p.bank && p.bank.confirmedAt) || null };
    await db.set(PARTNERS, all);
    await logActivity(req.partnerActor, `${p.name} (partner link)`, changed ? 'facility_partner_bank_changed' : 'facility_partner_bank_saved', 'facility_partner', p.id, {});
    tellOffice(changed ? `${p.name} CHANGED their bank details` : `${p.name} entered their bank details`, changed
      ? `${p.name} replaced their direct deposit details on their partner page (new account ending ${p.bank.accountLast4}). Payment is on hold until someone with full payroll access calls them at a number already on file, confirms the change, and clicks Confirm Bank Change in Payroll → Facility Partners.`
      : `${p.name} entered direct deposit details on their partner page (${p.bank.bankName}, account ending ${p.bank.accountLast4}). See Payroll → Facility Partners.`);
    res.json({ bank: fp.bankView(p.bank) });
  });
  router.put('/api/facility-portal/w9', requireLink, async (req, res) => {
    if (!pc.configured()) return res.status(503).json({ error: 'Tax details cannot be saved right now. Please try again later.', code: 'PAYROLL_KEY_MISSING' });
    const n = fp.normalizeW9(req.body || {}, { seal: (v) => pc.seal(v) });
    if (n.error) return res.status(400).json(n);
    const all = await rows(PARTNERS);
    const p = all.find(x => x.id === req.partner.id);
    p.w9 = { ...n.value, signedAt: nowIso() };
    await db.set(PARTNERS, all);
    await logActivity(req.partnerActor, `${p.name} (partner link)`, 'facility_partner_w9_signed', 'facility_partner', p.id, {});
    res.json({ w9: fp.w9View(p.w9) });
  });
  router.post('/api/facility-portal/invoices', requireLink, async (req, res) => {
    const p = req.partner;
    if (p.invoiceMode !== 'upload') return res.status(409).json({ error: 'Godwins Family Care prepares your monthly statement, so there is nothing to upload.', code: 'FP_NOT_UPLOAD' });
    const b = req.body || {};
    const n = fp.normalizeUploadedInvoice(b, { today: today() });
    if (n.error) return res.status(400).json(n);
    if (n.value.month < p.startMonth) return res.status(400).json({ error: `Invoices start from ${fp.monthLabel(p.startMonth)}.`, code: 'FP_INV_BEFORE_START' });
    const all = await rows(INVOICES);
    const clash = all.find(x => x.partnerId === p.id && x.month === n.value.month && x.status !== 'rejected');
    if (clash) return res.status(409).json({ error: `There is already a ${fp.monthLabel(n.value.month)} invoice (${fp.STATUS_LABELS[clash.status].toLowerCase()}).`, code: 'FP_INV_DUPLICATE' });
    const a = b.attachment || {};
    const buf = a.dataBase64 ? Buffer.from(String(a.dataBase64), 'base64') : null;
    if (!buf || !buf.length) return res.status(400).json({ error: 'Attach your invoice (PDF).', code: 'FP_INV_FILE' });
    if (buf.length > FILE_MAX) return res.status(400).json({ error: 'The file is over 10 MB.', code: 'FP_INV_FILE_SIZE' });
    if (buf.slice(0, 4).toString('latin1') !== '%PDF') return res.status(400).json({ error: 'Upload the invoice as a PDF.', code: 'FP_INV_FILE_TYPE' });
    const name = String(a.name || 'invoice.pdf').replace(/[\\/]/g, '_').slice(0, 120);
    let attachment;
    try {
      const stored = await drive.uploadStaffDocumentFile('GFC Facility Partner Documents', p.name, `Invoice ${n.value.invoiceNo} (${n.value.month}) - ${name}`, buf, 'application/pdf');
      attachment = { name, type: 'application/pdf', bytes: buf.length, driveFileId: (stored && (stored.fileId || stored.id)) || null };
    } catch (e) { console.error('Facility invoice upload failed:', e.message); return res.status(502).json({ error: 'Your file could not be saved. Please try again in a few minutes.', code: 'FP_INV_NOT_STORED' }); }
    const src = await sources();
    const st = fp.monthStatement(p, n.value.month, daysFor(p, n.value.month, src).days);
    const inv = { id: uuidv4(), partnerId: p.id, partnerName: p.name, source: 'upload', ...n.value, dayCount: st.dayCount, days: st.lines.map(l => l.date), attachment, status: 'submitted', submittedAt: nowIso(), history: [{ at: nowIso(), action: 'uploaded', by: `${p.name} (partner link)` }] };
    all.push(inv);
    await db.set(INVOICES, all);
    await logActivity(req.partnerActor, `${p.name} (partner link)`, 'facility_invoice_uploaded', 'facility_invoice', inv.id, { month: inv.month, totalCents: inv.totalCents });
    tellOffice(`${p.name} sent their ${fp.monthLabel(inv.month)} invoice`, `${p.name} uploaded invoice ${inv.invoiceNo} for ${fp.monthLabel(inv.month)}: ${fp.usd(inv.totalCents)}. GFC's visit days that month come to ${fp.usd(st.totalCents)}. Review it in Payroll → Facility Partners.`);
    res.json({ invoice: fp.invoiceForPartner(inv) });
  });
  router.get('/api/facility-portal/invoices/:id/statement.pdf', requireLink, async (req, res) => {
    const inv = (await rows(INVOICES)).find(x => x.id === req.params.id && x.partnerId === req.partner.id && x.source === 'auto');
    if (!inv) return res.status(404).json({ error: 'Statement not found.' });
    try { await sendStatement(res, inv, req.partner); } catch (e) { console.error('Statement PDF error:', e); res.status(500).json({ error: 'The statement could not be made.' }); }
  });

  router.sweep = sweep;
  return router;
};

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

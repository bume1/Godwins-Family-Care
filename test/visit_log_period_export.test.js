'use strict';
// Caregiver visit logs for a pay period, as one PDF and one spreadsheet
// (owner, 2026-12-07): "export all of the visit logs from the app for a
// certain pay period ... pdf & spreadsheet in the caregiver oversight area.
// Right now the logs are visible day by day."
//
// Driven through the shipped router. The spreadsheet is unzipped and its XML
// read back; the PDF's text is extracted and read back.
const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const exp = require('../caregiverVisitLogExport');

const ADMIN = { id: 'a1', name: 'Office Admin', role: 'admin', accountType: 'admin' };
const MANAGER = { id: 'm1', name: 'Morgan Manager', role: 'user', accountType: 'manager', isManager: true };
const CG = { id: 'cg1', name: 'Cara Giver', role: 'vendor', accountType: 'caregiver', licenseLevel: 'cna' };
const CG2 = { id: 'cg2', name: 'Dee Aide', role: 'vendor', accountType: 'caregiver', licenseLevel: 'pca' };
const CLIENT = { id: 'c1', name: 'TEST Ada Bell', role: 'client' };
const CLIENT2 = { id: 'c2', name: 'TEST Bo Other', role: 'client' };

const log = (id, over) => ({
  id, client_id: 'c1', caregiver_id: 'cg1', caregiver_name: 'Cara Giver', license_level: 'cna',
  visit_type: 'Personal care', status: 'submitted', immutable: true, ...over
});

function seed() {
  return {
    caregiver_visit_logs: [
      log('before', { visit_date: '2026-11-04', submitted_at: '2026-11-04T20:00:00Z' }),
      log('first', {
        visit_date: '2026-11-05', submitted_at: '2026-11-05T19:30:00Z', shift_id: 's1',
        tasks: { presence_confirmed: { done: true, note: '' }, walking: { done: false, note: 'Client declined, tired' } },
        measurements: { pulse: '72' }, patient_condition: ['alert'], satisfaction: 'satisfied',
        narratives: { recommendedChanges: '=SUM(A1) keep as text' }
      }),
      log('second', { visit_date: '2026-11-20', submitted_at: '2026-11-20T18:00:00Z', client_id: 'c2', caregiver_id: 'cg2', caregiver_name: 'Dee Aide', status: 'pending_review' }),
      // Filed late at night Eastern: the UTC instant is the next day, the
      // visit date is what counts.
      log('last', { visit_date: '2026-12-04', submitted_at: '2026-12-05T03:30:00Z' }),
      log('after', { visit_date: '2026-12-05', submitted_at: '2026-12-05T18:00:00Z' })
    ],
    caregiver_visit_log_reviews: [{ id: 'rv1', visit_log_id: 'first', note: 'Reviewed, no concerns.', by_name: 'Rae Nurse', at: '2026-11-06T14:00:00Z' }],
    time_logs: [
      // 9:00 AM to 1:30 PM Eastern = 4.5 hours.
      { id: 't1', shift_id: 's1', caregiver_id: 'cg1', client_id: 'c1', clock_in_at: '2026-11-05T14:00:00Z', clock_out_at: '2026-11-05T18:30:00Z', total_minutes: 270 }
    ]
  };
}

async function mount(t, as, store = seed()) {
  const db = { get: async (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : null), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const activity = [];
  const app = express();
  app.use(express.json());
  app.use(require('../routes/caregiver')({
    db, config, logActivity: async (...a) => { activity.push(a); }, queueNotification: async () => {},
    getUsers: async () => [ADMIN, MANAGER, CG, CG2, CLIENT, CLIENT2], invalidateUsersCache: () => {},
    authenticateToken: (req, _res, next) => { req.user = as; next(); },
    uuidv4: () => 'x', drive: {}, detectFileType: () => null,
    pdfGenerator: require('../pdf-generator')
  }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = async (p) => {
    const r = await fetch(base + p);
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch (e) { /* binary */ }
    return { status: r.status, headers: r.headers, buf, json };
  };
  return { store, activity, get };
}

// Read one entry out of a zip built by zipWriter (no data descriptors).
function unzipEntry(buf, wanted) {
  let o = 0;
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const method = buf.readUInt16LE(o + 8);
    const size = buf.readUInt32LE(o + 18);
    const nameLen = buf.readUInt16LE(o + 26);
    const extra = buf.readUInt16LE(o + 28);
    const name = buf.slice(o + 30, o + 30 + nameLen).toString('utf8');
    const data = buf.slice(o + 30 + nameLen + extra, o + 30 + nameLen + extra + size);
    if (name === wanted) return (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    o += 30 + nameLen + extra + size;
  }
  return null;
}

async function pdfText(buf) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), disableWorker: true, verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    pages.push(c.items.map(x => x.str).join(' '));
  }
  return pages;
}

test('a pay period is the visit DATE, inclusive at both ends, oldest first', () => {
  const rows = exp.inPeriod(seed().caregiver_visit_logs, { from: '2026-11-05', to: '2026-12-04' });
  assert.deepStrictEqual(rows.map(r => r.id), ['first', 'second', 'last']);
  assert.deepStrictEqual(exp.inPeriod(seed().caregiver_visit_logs, { from: '2026-11-05', to: '2026-12-04', caregiverId: 'cg2' }).map(r => r.id), ['second']);
  assert.deepStrictEqual(exp.inPeriod(seed().caregiver_visit_logs, { from: '2026-11-05', to: '2026-12-04', status: 'pending_review' }).map(r => r.id), ['second']);
  assert.ok(exp.rangeError('', '2026-12-04'));
  assert.strictEqual(exp.rangeError('2026-12-04', '2026-11-05').code, 'DATE_RANGE_INVERTED');
});

test('the office screen reads a whole range, not the newest 200', async (t) => {
  const h = await mount(t, MANAGER);
  const r = await h.get('/api/caregiver/visit-logs?from=2026-11-05&to=2026-12-04');
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(r.json.visitLogs.map(v => v.id).sort(), ['first', 'last', 'second']);
  assert.strictEqual(r.json.total, 3);
  assert.strictEqual((await h.get('/api/caregiver/visit-logs?from=2026-12-04&to=2026-11-05')).status, 400);
  // Without dates it is the review queue it always was.
  assert.strictEqual((await h.get('/api/caregiver/visit-logs')).json.visitLogs.length, 5);
});

test('the spreadsheet: one row per visit, clock times from the shift, notes kept as text', async (t) => {
  const h = await mount(t, MANAGER);
  const r = await h.get('/api/caregiver/visit-logs/export.xlsx?from=2026-11-05&to=2026-12-04');
  assert.strictEqual(r.status, 200);
  assert.match(r.headers.get('content-type'), /spreadsheetml/);
  assert.match(r.headers.get('content-disposition'), /GFC_visit_logs_2026-11-05_to_2026-12-04\.xlsx/);
  const sheet = unzipEntry(r.buf, 'xl/worksheets/sheet1.xml');
  assert.ok(sheet, 'a real workbook with a sheet');
  assert.ok(unzipEntry(r.buf, '[Content_Types].xml'));
  const rows = sheet.match(/<row /g).length;
  assert.strictEqual(rows, 1 + 1 + 3 + 1, 'title row, header row, three visits, totals');
  assert.match(sheet, /<c r="A8" s="1" t="inlineStr"><is><t xml:space="preserve">Total<\/t><\/is><\/c><c r="H8" s="1"><v>4\.5<\/v><\/c>/, 'the hours column is totalled');
  assert.match(sheet, /<autoFilter ref="A3:T6"\/>/, 'the filter covers the visits, not the total');
  assert.match(sheet, /Caregiver Visit Logs · 11\/5\/2026 to 12\/4\/2026/);
  assert.match(sheet, /<c r="A4" s="3"><v>46331<\/v><\/c>/, 'the visit date is a real Excel date (Nov 5, 2026)');
  assert.match(sheet, /TEST Ada Bell/);
  assert.match(sheet, /9:00 AM/);
  assert.match(sheet, /1:30 PM/);
  assert.match(sheet, /<v>4\.5<\/v>/, 'hours are a NUMBER so the column sums');
  assert.match(sheet, /walking[^<]*: Client declined, tired/, 'a task not done keeps its reason');
  assert.match(sheet, /t="inlineStr"><is><t xml:space="preserve">Recommended changes to the care plan: =SUM\(A1\)/, 'a note that looks like a formula stays text');
  assert.match(sheet, /Rae Nurse/);
  assert.ok(!/12\/5\/2026, 1:00 PM|11\/4\/2026/.test(sheet), 'nothing outside the range');
  const a = h.activity.find(x => x[2] === 'caregiver_visit_logs_exported');
  assert.ok(a, 'the export is audited');
  assert.strictEqual(a[5].format, 'xlsx');
  assert.strictEqual(a[5].count, 3);
});

test('the PDF: every log on its own page, laid out like the logs sent to insurers', async (t) => {
  const h = await mount(t, ADMIN);
  const r = await h.get('/api/caregiver/visit-logs/export.pdf?from=2026-11-05&to=2026-12-04');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'application/pdf');
  const pages = await pdfText(r.buf);
  assert.strictEqual(pages.length, 3, `one page per log, no summary page, got ${pages.length}`);
  for (const pg of pages) {
    // The same branded header, sections and closing line on every page.
    assert.match(pg, /Godwins Family Care LLC/);
    assert.match(pg, /Caregiver Visit Log/);
    assert.match(pg, /The visit/);
    assert.match(pg, /A submitted visit log is never edited/);
    assert.ok(!/Page \d+ of \d+|Visit log \d+ of/.test(pg), 'each log stands alone, no running page count');
  }
  const all = pages.join('\n');
  // Clock times as "Time in / Time out ... ET" and hours with minutes.
  assert.match(all, /Time in[\s\S]*?AM ET/);
  assert.match(all, /Time out[\s\S]*?PM ET/);
  assert.match(all, /4\.50 hrs\s+\(4 hr 30 min\)/);
  // Order on the page: Visit date, then the clock, then Filed and Status.
  const first = pages.find(pg => /Time in/.test(pg));
  assert.ok(first.indexOf('Visit date') < first.indexOf('Time in') && first.indexOf('Time in') < first.indexOf('Filed'));
  assert.match(all, /Client declined, tired/);
  assert.match(all, /Reviewed, no concerns\./);
  assert.match(all, /TEST Bo Other/);
  assert.ok(!/Pay rate|geofence/i.test(all), 'nothing between the agency and its caregiver');
  assert.strictEqual(h.activity.find(x => x[2] === 'caregiver_visit_logs_exported')[5].format, 'pdf');
});

test('narrowed to one caregiver and a status, the file says so in its name and title', async (t) => {
  const h = await mount(t, MANAGER);
  const r = await h.get('/api/caregiver/visit-logs/export.xlsx?from=2026-11-05&to=2026-12-04&caregiverId=cg2&status=pending_review');
  assert.match(r.headers.get('content-disposition'), /_Dee_Aide\.xlsx/);
  const sheet = unzipEntry(r.buf, 'xl/worksheets/sheet1.xml');
  assert.match(sheet, /Dee Aide · Pending review/);
  assert.strictEqual(sheet.match(/<row /g).length, 4);
});

test('a caregiver cannot export, and no dates is refused, not "everything"', async (t) => {
  const cg = await mount(t, CG);
  assert.strictEqual((await cg.get('/api/caregiver/visit-logs/export.pdf?from=2026-11-05&to=2026-12-04')).status, 403);
  assert.strictEqual((await cg.get('/api/caregiver/visit-logs/export.xlsx?from=2026-11-05&to=2026-12-04')).status, 403);
  // A caregiver's own list ignores a range it was never offered.
  assert.deepStrictEqual((await cg.get('/api/caregiver/visit-logs?from=2026-11-05&to=2026-11-05')).json.visitLogs.length, 4);
  const m = await mount(t, MANAGER);
  const bad = await m.get('/api/caregiver/visit-logs/export.pdf');
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(bad.json.code, 'DATE_RANGE_REQUIRED');
  assert.strictEqual(m.activity.length, 0, 'nothing left the building, nothing audited');
});

test('an empty range still makes a valid file', async (t) => {
  const h = await mount(t, MANAGER);
  const x = await h.get('/api/caregiver/visit-logs/export.xlsx?from=2025-01-01&to=2025-01-31');
  assert.strictEqual(x.status, 200);
  assert.strictEqual(unzipEntry(x.buf, 'xl/worksheets/sheet1.xml').match(/<row /g).length, 2);
  const p = await h.get('/api/caregiver/visit-logs/export.pdf?from=2025-01-01&to=2025-01-31');
  assert.match((await pdfText(p.buf))[0], /No visit logs were filed in this range/);
});

test('the Visit logs tab offers the range, both downloads and the caregiver picker', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'public', 'caregivers.html'), 'utf8');
  assert.match(page, /'\/api\/caregiver\/visit-logs\/export\.pdf'/);
  assert.match(page, /'\/api\/caregiver\/visit-logs\/export\.xlsx'/);
  assert.match(page, /Download All as PDF/);
  assert.match(page, /Download Spreadsheet/);
  assert.match(page, /All caregivers/);
});

test('a single log downloads in the same layout, with its clock times', async (t) => {
  const h = await mount(t, ADMIN);
  const list = await h.get('/api/caregiver/visit-logs/export.pdf?from=2026-11-05&to=2026-11-05');
  const r = await h.get('/api/caregiver/visit-logs/first/note.pdf');
  assert.strictEqual(r.status, 200);
  const one = (await pdfText(r.buf)).join('\n');
  const fromPeriod = (await pdfText(list.buf)).find(pg => /Time in/.test(pg));
  assert.match(one, /Time in[\s\S]*?9:00 AM ET/);
  assert.match(one, /Time out[\s\S]*?1:30 PM ET/);
  assert.match(one, /4\.50 hrs\s+\(4 hr 30 min\)/);
  // The one-off download and the page in the period file say the same thing.
  const strip = s => s.replace(/\s+/g, ' ').trim();
  assert.strictEqual(strip(one), strip(fromPeriod));
});

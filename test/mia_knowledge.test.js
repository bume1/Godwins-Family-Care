// ============================================================
// Mia's library and memory (owner, 2026-12-02): she answers from GFC's own
// documents, read live from Drive, and remembers what each staff member asked.
// The rules these pin are written at the top of miaKnowledge.js.
// Run: npm test
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const mk = require('../miaKnowledge');
const desk = require('../miaDesk');
const createMiaDeskRoutes = require('../routes/miaDesk');

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const html = (s) => Buffer.from(`<html><body>${s}</body></html>`);

// A fake Drive that serves every source as HTML, except the ones given.
function fakeDrive(bodies, { fail = new Set(), versions = {} } = {}) {
  const calls = { download: 0, export: 0 };
  return {
    calls,
    getFileFingerprint: async (id) => {
      if (fail.has(id)) throw new Error('File not found');
      return { mimeType: bodies[id] ? 'text/html' : 'text/html', md5Checksum: `${id}:${versions[id] || 1}` };
    },
    downloadFileBuffer: async (id) => { calls.download++; return bodies[id] || html('<p>Nothing here.</p>'); },
    exportFileBuffer: async (id) => { calls.export++; return bodies[id] || html('<p>Nothing here.</p>'); }
  };
}

test('the source list: the Training Library documents plus the current Drive extras, retired ones out', () => {
  const keys = mk.sourceList().map(s => s.key);
  assert.ok(keys.includes('ADMIN_MANUAL'));
  for (const k of ['ADMIN_SOPS_SET8', 'ADMIN_SOPS_SET10', 'SOP_SCH_01', 'SOP_INC_01', 'SOP_RPT_01', 'SOP_PAY_07', 'EMPLOYEE_HANDBOOK', 'CODE_OF_CONDUCT', 'REGULATORY_REFERENCE']) {
    assert.ok(keys.includes(k), `${k} must be in Mia's library`);
  }
  assert.ok(!keys.includes('ADMIN_SOPS_SET3'), 'Set 3 is superseded');
  assert.ok(!keys.includes('GUSTO_RECORDS_GUIDE'), 'retired');
  const ids = mk.sourceList().map(s => s.driveFileId);
  assert.equal(new Set(ids).size, ids.length, 'no document read twice');
  assert.ok(ids.every(Boolean));
});

test('chunk: passages carry their nearest heading, and long sections split with a "continued" marker', () => {
  const lines = ['3.2 Clock-in Rules', 'Clock in when you arrive at the home.', 'x '.repeat(700), 'More text.', 'STAFF SCHEDULE', 'Availability goes in Scheduling.'];
  const out = mk.chunk(lines, { key: 'K', title: 'Doc' });
  assert.equal(out[0].heading, '3.2 Clock-in Rules');
  assert.ok(out.some(p => /continued/.test(p.text) && p.heading === '3.2 Clock-in Rules'));
  assert.equal(out[out.length - 1].heading, 'STAFF SCHEDULE');
  assert.equal(mk.isHeading('Clock in when you arrive.'), false, 'a sentence is not a heading');
});

test('search: finds the passage that answers, and a word in the heading counts more', () => {
  const passages = [
    { document: 'A', heading: 'Incident Reporting', text: 'Report an incident within 24 hours in the app.' },
    { document: 'B', heading: 'Payroll', text: 'Pay runs every other Friday. Incident is mentioned once.' },
    { document: 'C', heading: 'Scheduling', text: 'Availability is entered in Scheduling, never Payroll.' }
  ];
  const idx = mk.buildIndex(passages);
  assert.equal(mk.search(idx, 'how do I report an incident')[0].heading, 'Incident Reporting');
  assert.equal(mk.search(idx, 'where does availability go')[0].heading, 'Scheduling');
  assert.deepEqual(mk.search(idx, 'the and of'), [], 'stop words alone find nothing');
  assert.deepEqual(mk.search(mk.buildIndex([]), 'anything'), []);
  // Same words in the body; only the heading differs, so the heading decides.
  const tie = mk.buildIndex([
    { document: 'X', heading: 'General', text: 'Mileage is logged weekly with receipts attached here.' },
    { document: 'X', heading: 'Mileage', text: 'Mileage is logged weekly with receipts attached here.' }
  ]);
  assert.equal(mk.search(tie, 'mileage')[0].heading, 'Mileage');
  // Everyday words reach the document's words.
  const plain = mk.buildIndex([
    { document: 'S', heading: 'Notify by phone', text: 'Staff injury goes to the Clinical Director immediately.' },
    { document: 'S', heading: 'Purpose', text: 'Every patient matters and every visit is documented.' }
  ]);
  assert.equal(mk.search(plain, 'who do I tell if I am hurt')[0].heading, 'Notify by phone');
  assert.ok(mk.SAY_ALSO.tell.includes('notify'));
  // A passage that answers more of the question beats one that repeats one word.
  const cover = mk.buildIndex([
    { document: 'D', heading: 'Mileage Mileage', text: 'Mileage mileage mileage mileage mileage mileage mileage.' },
    { document: 'D', heading: 'Deadlines', text: 'Submit mileage by Friday noon with receipts.' },
    { document: 'D', heading: 'Other', text: 'Unrelated words here about parking.' }
  ]);
  assert.equal(mk.search(cover, 'mileage friday noon receipts')[0].heading, 'Deadlines');
});

test('scrub: phone numbers and long digit runs never reach Nuance', () => {
  const t = mk.scrub('Call (404) 913-6705 or 404.913.6705 or +1 404 913 6705. Account 123456789. Step 3 of 12.');
  assert.doesNotMatch(t, /913|6705|123456789/);
  assert.match(t, /Step 3 of 12/, 'ordinary small numbers stay');
  const a = mk.answerFor(mk.buildIndex([{ document: 'D', heading: 'Contacts', text: 'Office line 404-913-6705 for reporting.' }]), 'office line reporting');
  assert.equal(a.found, true);
  assert.doesNotMatch(JSON.stringify(a), /913/);
});

test('createKnowledge: reads every document, names the unreadable ones, and rebuilds only what changed', async () => {
  const srcs = mk.sourceList();
  const target = srcs.find(s => s.key === 'SOP_INC_01');
  const bodies = { [target.driveFileId]: html('<h2>SOP-INC-01 Reporting an Incident</h2><p>Report every fall in the app within 24 hours.</p>') };
  const broken = srcs.find(s => s.key === 'SOP_RPT_01').driveFileId;
  const versions = {};
  const drive = fakeDrive(bodies, { fail: new Set([broken]), versions });
  const k = mk.createKnowledge({ drive, now: () => 't' });
  const st = await k.refresh();
  assert.equal(st.unreadable.length, 1);
  assert.equal(st.unreadable[0].key, 'SOP_RPT_01', 'an unreadable document is named, never treated as empty');
  assert.equal(st.documents.length, srcs.length - 1);
  const a = await k.ask('how do I report a fall');
  assert.equal(a.found, true);
  assert.equal(a.passages[0].document, target.title);

  const before = drive.calls.download;
  await k.refresh();
  assert.equal(drive.calls.download, before, 'nothing re-read when no checksum changed');
  versions[target.driveFileId] = 2;
  bodies[target.driveFileId] = html('<h2>SOP-INC-01 Reporting an Incident</h2><p>Report every fall within 12 hours now.</p>');
  await k.refresh();
  assert.equal(drive.calls.download, before + 1, 'only the changed document is re-read');
  assert.match((await k.ask('report a fall')).passages[0].text, /12 hours/);
});

test('createKnowledge: a Google Doc is exported, a PDF is read through its text layer', async () => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('Liaison visits are logged the same day.', { x: 50, y: 700, size: 12, font });
  const pdfBytes = Buffer.from(await pdf.save());
  const liaison = mk.sourceList().find(s => s.key === 'LIAISON_PLAYBOOK');
  const reg = mk.sourceList().find(s => s.key === 'REGULATORY_REFERENCE');
  const drive = {
    getFileFingerprint: async (id) => ({ mimeType: id === liaison.driveFileId ? 'application/pdf' : id === reg.driveFileId ? 'application/vnd.google-apps.document' : 'text/html', md5Checksum: id }),
    downloadFileBuffer: async (id) => (id === liaison.driveFileId ? pdfBytes : html('<p>x</p>')),
    exportFileBuffer: async (id, type) => { assert.equal(type, 'text/html'); return html('<h2>HIPAA Minimum Necessary</h2><p>Share only what the job needs.</p>'); }
  };
  const k = mk.createKnowledge({ drive });
  const st = await k.refresh();
  assert.equal(st.unreadable.length, 0, JSON.stringify(st.unreadable));
  assert.equal((await k.ask('when are liaison visits logged')).passages[0].document, liaison.title);
  assert.equal((await k.ask('minimum necessary')).passages[0].document, reg.title);
});

test('memory: a note that looks like a patient detail is refused; the prompt carries the newest few', () => {
  for (const bad of ['Mrs Jones DOB 01/02/1940', 'call 404-555-1212', 'MRN 1234567', 'her medication list']) {
    assert.ok(mk.cleanNote({ topic: 'x', note: bad }).error, `${bad} must be refused`);
  }
  const ok = mk.cleanNote({ topic: 'Clock-in', note: 'Practised clocking in twice' });
  assert.equal(ok.error, undefined);
  let all = {};
  for (let i = 0; i < mk.MEMORY_PER_PERSON + 5; i++) all = mk.addMemory(all, 'u1', { kind: 'asked', topic: `T${i}` }, `2026-12-0${(i % 9) + 1}`);
  assert.equal(all.u1.length, mk.MEMORY_PER_PERSON, 'capped per person');
  const p = mk.memoryForPrompt(all.u1);
  assert.equal((p.match(/asked about/g) || []).length, mk.MEMORY_IN_PROMPT);
  assert.match(p, /T44/);
  assert.doesNotMatch(p, /u1/, 'no ids in the prompt');
  assert.equal(mk.memoryForPrompt([]), '');
});

test('Mia is given the look-up and memory tools, and told to answer only from the documents', () => {
  const body = desk.miaTokenBody({ endUserId: 'gfc_x', memory: 'What you remember: asked about clock-in.' });
  const names = JSON.stringify(body);
  for (const t of ['look_up_gfc', 'remember_for_next_time', 'send_to_desk']) assert.match(names, new RegExp(t));
  assert.match(names, /asked about clock-in/);
  assert.match(desk.MIA_PROMPT, /answer only from what comes back/);
  assert.match(desk.MIA_PROMPT, /never guess/i);
});

// ---- the routes, over real HTTP ---------------------------------------------
const USERS = [
  { id: 'owner', name: 'Bianca Ume', role: 'admin', accountType: 'admin' },
  { id: 'rn', name: 'Nina Nurse', role: 'user', accountType: 'rn' },
  { id: 'fam', name: 'Family Member', role: 'family' }
];
async function serve(knowledge) {
  const store = new Map();
  const db = { get: async (k) => (store.has(k) ? JSON.parse(JSON.stringify(store.get(k))) : null), set: async (k, v) => { store.set(k, JSON.parse(JSON.stringify(v))); } };
  const router = createMiaDeskRoutes({ db, env: {}, knowledge, uuidv4: () => 'x', logActivity: async () => {}, getUsers: async () => USERS,
    getAppBaseUrl: async () => '', authenticateToken: (req, res, next) => { req.user = USERS.find(u => u.id === req.headers['x-user']); return req.user ? next() : res.status(401).end(); } });
  const app = express(); app.use(express.json()); app.use(router);
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const req = async (method, p, who, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { method, headers: { 'Content-Type': 'application/json', 'x-user': who }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  return { req, store, close: () => server.close() };
}

test('routes: look-up answers staff, remembers the question, and fails plainly when Drive is down', async () => {
  let down = false;
  const knowledge = {
    ask: async (q) => { if (down) throw new Error('drive'); return mk.answerFor(mk.buildIndex([{ document: 'SOP', heading: 'Clock-in', text: 'Clock in at the door. Office 404-913-6705.' }]), q); },
    refresh: async () => ({}), status: () => ({ builtAt: 't', documents: [], unreadable: [] })
  };
  const h = await serve(knowledge);
  try {
    assert.equal((await h.req('GET', '/api/my/desk/mia/knowledge?q=clock', 'fam')).status, 403, 'staff only');
    assert.equal((await h.req('GET', '/api/my/desk/mia/knowledge', 'rn')).status, 400);
    assert.ok((await h.req('GET', '/api/my/desk/mia/knowledge', 'owner')).body.status, 'admin sees library status');
    const a = await h.req('GET', '/api/my/desk/mia/knowledge?q=how%20do%20I%20clock%20in', 'rn');
    assert.equal(a.status, 200);
    assert.equal(a.body.found, true);
    assert.doesNotMatch(JSON.stringify(a.body), /913/);
    const mem = await h.req('GET', '/api/my/desk/mia/memory', 'rn');
    assert.equal(mem.body.memory[0].kind, 'asked');
    assert.match(mem.body.memory[0].topic, /clock in/);
    await h.req('GET', '/api/my/desk/mia/knowledge?q=Mrs%20Jones%20DOB%2001/02/1940', 'rn');
    assert.equal((await h.req('GET', '/api/my/desk/mia/memory', 'rn')).body.memory.length, 1, 'a patient-looking question is not remembered');
    down = true;
    const d = await h.req('GET', '/api/my/desk/mia/knowledge?q=clock', 'rn');
    assert.equal(d.status, 502);
    assert.equal(d.body.code, 'MIA_LIBRARY_UNAVAILABLE');
  } finally { h.close(); }
});

test('routes: memory notes are saved per person and a patient detail is refused', async () => {
  const h = await serve({ ask: async () => ({ found: false, passages: [] }), refresh: async () => ({}), status: () => ({}) });
  try {
    const bad = await h.req('POST', '/api/my/desk/mia/memory', 'rn', { topic: 'Visit', note: 'patient DOB 3/4/1950' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, 'MIA_NOTE_REFUSED');
    const ok = await h.req('POST', '/api/my/desk/mia/memory', 'rn', { topic: 'Incident reporting', note: 'Walked through it; got 3 of 3' });
    assert.ok(ok.status < 300);
    assert.equal((await h.req('GET', '/api/my/desk/mia/memory', 'owner')).body.memory.length, 0, 'each person has their own');
    assert.equal((await h.req('GET', '/api/my/desk/mia/memory', 'rn')).body.memory[0].note, 'Walked through it; got 3 of 3');
    assert.equal((await h.req('POST', '/api/my/desk/mia/memory', 'fam', { topic: 'x' })).status, 403);
  } finally { h.close(); }
});

test('mia_memory is registered as PHI', () => {
  const reg = require('fs').readFileSync(require('path').join(__dirname, '..', 'dataMigration.js'), 'utf8');
  assert.match(reg, /key: 'mia_memory', phi: true/);
});

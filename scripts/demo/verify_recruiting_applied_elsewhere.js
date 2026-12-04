// End-to-end check + SOP screenshots: a candidate the office added who
// applied on our earlier GFC form, by email or on a job board (owner,
// 2026-12-04). Boots the REAL app on an in-memory store with made-up people.
// TEST DATA ONLY. Drive and the sheet are in-memory fakes.
// Run: node scripts/demo/verify_recruiting_applied_elsewhere.js <outDir>
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const OUT = process.argv[2] || path.join(__dirname, 'out-recruiting-applied');
fs.mkdirSync(OUT, { recursive: true });

const env = require('./demo_env');
const stored = new Map();
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 60>>stream\nBT /F1 18 Tf 72 720 Td (Test Applicant - Application) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
// The recruiting folders, as Drive would answer for them.
const DRIVE = {
  'testAppFile00000000000000001': { name: 'Jordan Ellis Application.pdf', mimeType: 'application/pdf', parents: ['13pwknPs3a21zYYYkmoa_pzthEIl4yFk9'], buf: PDF },
  'testResume000000000000000001': { name: 'Jordan Ellis Resume.pdf', mimeType: 'application/pdf', parents: ['1Fo9xc2qTeoJEYDJGDi8OybhN2c0SzkWk'], buf: PDF },
  'testPayroll00000000000000001': { name: 'W-9.pdf', mimeType: 'application/pdf', parents: ['someOtherFolder'], buf: PDF },
  someOtherFolder: { name: 'Payroll', mimeType: 'application/vnd.google-apps.folder', parents: [] }
};
const drive = require('../../googledrive');
drive.getFileInfo = async (id) => { const f = DRIVE[id]; if (!f) throw new Error('File not found'); return { id, name: f.name, mimeType: f.mimeType, parents: f.parents, trashed: false }; };
drive.downloadFileBuffer = async (id) => { if (DRIVE[id]) return DRIVE[id].buf; const f = stored.get(id); if (!f) throw new Error('missing'); return f.buf; };
drive.uploadJobApplicationFile = async (folder, name, buf, mime) => { const id = 'stored-' + (stored.size + 1); stored.set(id, { folder, name, buf, mime }); return { fileId: id, fileName: name }; };
const HEAD = ['Name', 'Start Readiness', 'Credentials', 'Role / Track', 'Email', 'Phone', 'Location', 'Source', 'Status / Disposition', 'Notes', 'Resume / application', 'Stage', 'Next step', 'Next step date', 'Owner'];
const TABS = { Caregivers: [HEAD.slice()], 'Clinical & Liaison': [HEAD.slice()] };
const tabOf = (range) => TABS[range.split('!')[0].replace(/^'|'$/g, '')];
drive.getSheetsClient = async () => ({ spreadsheets: { values: {
  get: async (o) => ({ data: { values: tabOf(o.range) } }),
  append: async (o) => { tabOf(o.range).push(o.requestBody.values[0].slice()); return {}; },
  update: async () => ({})
} } });
process.env.RECRUITING_SHEET_PACE_MS = '200';

const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
function localFor(url) {
  const map = [
    [/react-dom@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react-dom/umd', m[1])],
    [/react@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react/umd', m[1])],
    [/@babel\/standalone@7[^/]*\/(.*)$/, m => path.join(PK, '@babel/standalone', m[1])],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, m => path.join(PK, '@tabler/icons-webfont', m[1])]
  ];
  if (new URL(url).host === 'cdn.tailwindcss.com') return path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const bare = url.split('?')[0];
  for (const [re, f] of map) { const m = bare.match(re); if (m) return f(m); }
  return null;
}
let checks = 0; const ok = (c, l) => { assert.ok(c, l); checks++; console.log('  ok', l); };

(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  env.settleUsers();
  const us = STORE.get('users'); for (const u of us) u.welcomeDone = true; STORE.set('users', us);

  console.log('API');
  const add = await call('POST', '/api/recruiting/applications', a.token, { firstName: 'Jordan', lastName: 'Ellis', role: 'caregiver', email: 'jordan.ellis@example.com', cell: '(470) 555-0199', city: 'Kennesaw', state: 'GA', source: 'Email', firstContact: '2026-09-24', stage: 'reviewing' });
  ok(add.status === 200, 'office adds a candidate with no record of how they applied');
  const id = add.body.application.id;
  ok(add.body.application.flags.some(f => /have not filled in our application form/.test(f.text)), 'before: flagged as not having applied');
  const bad = await call('POST', `/api/recruiting/applications/${id}/applied-elsewhere`, a.token, { appliedVia: 'gfc_form', appliedOn: '2026-09-24', driveUrl: 'https://drive.google.com/file/d/testPayroll00000000000000001/view' });
  ok(bad.status === 400 && bad.body.code === 'DRIVE_FILE_OUTSIDE', 'a Drive file outside the recruiting folders is refused');
  ok(!STORE.get('job_applications').find(r => r.id === id).appliedElsewhere, 'and nothing is saved on a refusal');
  // A second candidate who applied on a job board, for the list picture.
  const add2 = await call('POST', '/api/recruiting/applications', a.token, { firstName: 'Casey', lastName: 'Morgan', role: 'caregiver', email: 'casey.morgan@example.com', source: 'Indeed', appliedVia: 'job_board', appliedOn: '2026-11-20' });
  ok(add2.status === 200 && add2.body.application.appliedElsewhere.via === 'job_board', 'how they applied can be set when adding');

  console.log('BROWSER');
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  await ctx.route(/^https?:\/\/(?!localhost)/, r => {
    const url = r.request().url();
    if (url.includes('fonts.g')) return r.fulfill({ status: 200, body: '', contentType: 'text/css' });
    const f = localFor(url);
    if (!f || !fs.existsSync(f)) return r.abort();
    r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
  });
  await ctx.addInitScript((t) => { localStorage.setItem('unified_token', t); localStorage.setItem('admin_token', t); }, a.token);
  const pg = await ctx.newPage();
  const errors = []; pg.on('pageerror', e => errors.push(e.message));
  const shot = async (name, loc) => { await pg.waitForTimeout(400); await (loc || pg).screenshot({ path: path.join(OUT, name + '.png') }); console.log('SHOT', name); };
  await pg.goto(BASE + '/recruiting#' + encodeURIComponent(id), { waitUntil: 'domcontentloaded' });
  await pg.waitForSelector('text=Their application', { timeout: 15000 });
  const appSection = pg.locator('.block:has(h3:text-is("Their application"))');
  ok(await appSection.locator('text=Not recorded yet').count() === 1, 'the page says how they applied is not recorded yet');
  await shot('10-application-not-recorded', appSection);

  await appSection.locator('button:has-text("Record How They Applied")').click();
  await appSection.locator('select').selectOption('gfc_form');
  await appSection.locator('input[type=date]').fill('2026-09-24');
  await appSection.locator('input[placeholder^="https://drive.google.com"]').fill('https://drive.google.com/file/d/testAppFile00000000000000001/view?usp=drive_link');
  await shot('11-record-how-they-applied', appSection);
  await appSection.locator('button:has-text("Save")').click();
  await pg.waitForSelector('text=Open Application', { timeout: 10000 });
  ok(await pg.locator('.block:has(h3:text-is("Their application")) dd:has-text("Our earlier GFC application form")').count() === 1, 'the page shows they applied on our earlier form');
  const flagText = await pg.locator('.flags').innerText().catch(() => '');
  ok(!/have not filled in our application form/.test(flagText), 'after: the wrong "not applied" flag is gone');
  await shot('12-application-on-file', pg.locator('.block:has(h3:text-is("Their application"))'));

  const resumeSection = pg.locator('.block:has(h3:text-is("Resume"))');
  await resumeSection.locator('button:has-text("Attach Resume")').click();
  await resumeSection.locator('input[placeholder^="https://drive.google.com"]').fill('https://drive.google.com/file/d/testResume000000000000000001/view');
  await shot('13-attach-resume', resumeSection);
  await resumeSection.locator('button.btn:not(.ghost):has-text("Attach Resume")').click();
  await pg.waitForSelector('text=Open Resume', { timeout: 10000 });
  ok(await pg.locator('.block:has(h3:text-is("Resume")) button:has-text("Replace Resume")').count() === 1, 'the resume is attached and can be replaced');
  await shot('14-resume-attached', pg.locator('.block:has(h3:text-is("Resume"))'));
  ok(await pg.locator('.block:has(h3:text-is("Review flags"))').count() === 0 || !/look/.test(await pg.locator('.flags').innerHTML()), 'no review flags left to look at');
  await shot('15-candidate-top', pg.locator('.detail .card').first());

  const [popup] = await Promise.all([pg.waitForEvent('popup', { timeout: 5000 }).catch(() => null), pg.locator('button:has-text("Open Application")').click()]);
  ok(!!popup || !(await pg.locator('.err').count()), 'Open Application opens the stored copy');
  if (popup) await popup.close();

  // The list shows who has an application on file.
  await pg.locator('button.item:has-text("Jordan Ellis")').waitFor();
  ok(await pg.locator('button.item:has-text("Jordan Ellis") .pill:has-text("Application on file")').count() === 1, 'the list marks Jordan as having an application on file');
  ok(await pg.locator('button.item:has-text("Casey Morgan") .pill:has-text("Application on file")').count() === 0, 'a job board candidate is not marked as having our application');
  await shot('16-list-pills', pg.locator('#list'));

  // Add form carries the new fields.
  await pg.locator('#add-candidate').click();
  await pg.waitForSelector('text=How they applied');
  await shot('17-add-candidate-how-applied', pg.locator('.detail .card').first());

  const row = STORE.get('job_applications').find(r => r.id === id);
  ok(row.appliedElsewhere.file && stored.get(row.appliedElsewhere.file.fileId).folder.startsWith(row.ref), 'the application copy is filed in the candidate\'s own folder');
  ok(row.resume && row.resume.byName, 'the resume records who attached it');
  ok(row.notes.some(n => /Applied on our earlier GFC application form, Sep 24, 2026\. Application attached/.test(n.text)), 'a note records how they applied');
  ok(!errors.length, 'no script errors: ' + errors.join('; '));
  await browser.close();
  console.log(`\n${checks} checks passed. Screenshots in ${OUT}`);
  process.exit(0);
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });

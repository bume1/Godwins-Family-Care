// End-to-end check + SOP screenshots: caregiver applications from the website
// into the Recruiting queue, and the office working them (owner, 2026-12-03).
// Boots the REAL app on an in-memory store with made-up people. TEST DATA
// ONLY. Google Drive, Calendar, Sheets and email are replaced with in-memory
// fakes that record what they were asked to do, so the run can check them.
// Run: node scripts/demo/sop_recruiting.js <outDir>
const fs = require('fs'); const path = require('path'); const assert = require('assert');
const OUT = process.argv[2] || path.join(__dirname, 'out-recruiting');
fs.mkdirSync(OUT, { recursive: true });

// ---- fakes, installed before the server loads ---------------------------
// demo_env first: it sets the environment the app's modules read on load.
const env = require('./demo_env');
const sent = []; const files = new Map(); const sheetCalls = []; const calEvents = [];
const email = require('../../email');
email.sendEmail = async (to, subject, body, opts) => { sent.push({ to, subject, body }); return { success: true, transport: 'fake' }; };
const drive = require('../../googledrive');
drive.uploadJobApplicationFile = async (folder, name, buf, mime) => { const id = 'file-' + (files.size + 1); files.set(id, { folder, name, buf, mime }); return { fileId: id, fileName: name }; };
drive.downloadFileBuffer = async (id) => { const f = files.get(id); if (!f) throw new Error('missing'); return f.buf; };
const HEAD = ['Name', 'Start Readiness', 'Credentials', 'Role / Track', 'Email', 'Phone', 'Location', 'Source', 'Status / Disposition', 'Notes', 'Resume / application', 'Stage', 'Next step', 'Next step date', 'Owner'];
const sheetRows = [['Name', 'Start Readiness', 'Credentials', 'Role / Track', 'Email', 'Phone', 'Location', 'Source', 'Status / Disposition', 'Notes', 'Resume / application', 'Stage', 'Next step', 'Next step date', 'Owner']];
// One array per tab, found by the tab name in the range ('Caregivers'!A:O).
const clinRows = [HEAD.slice()];
const TABS = { Caregivers: sheetRows, 'Clinical & Liaison': clinRows };
const tabOf = (range) => { const t = range.split('!')[0].replace(/^'|'$/g, '').replace(/''/g, "'"); if (!TABS[t]) throw new Error('Unable to parse range: ' + range); return TABS[t]; };
drive.getSheetsClient = async () => ({ spreadsheets: { values: {
  get: async (o) => ({ data: { values: /!B:B$/.test(o.range) ? tabOf(o.range).map(r => [r[1]]) : tabOf(o.range) } }),
  append: async (o) => { sheetCalls.push(['append', o.requestBody.values[0], o.range]); tabOf(o.range).push(o.requestBody.values[0].slice()); return {}; },
  update: async (o) => { sheetCalls.push(['update', o.range, o.requestBody.values[0]]); const m = o.range.match(/!([A-Z])(\d+)/); const r = tabOf(o.range)[+m[2] - 1]; const start = m[1].charCodeAt(0) - 65; o.requestBody.values[0].forEach((v, i) => { r[start + i] = v; }); return {}; }
} } });
const cal = require('../../googleCalendar');
cal.setClientForTests({ events: {
  insert: async (o) => { calEvents.push(['insert', o.requestBody]); return { data: { id: 'evt-' + calEvents.length, hangoutLink: o.requestBody.conferenceData ? 'https://meet.google.com/abc-defg-hij' : undefined } }; },
  patch: async (o) => { calEvents.push(['patch', o.eventId, o.requestBody]); return { data: { id: o.eventId, hangoutLink: o.requestBody.conferenceData ? 'https://meet.google.com/abc-defg-hij' : undefined } }; },
  delete: async (o) => { calEvents.push(['delete', o.eventId]); return {}; }
} });

const plus = (n) => { const d = new Date(Date.now() + n * 86400000); return d.toLocaleDateString('en-CA', { timeZone: 'America/New_York' }); };
// A minimal real PDF, so the byte check passes.
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj 4 0 obj<</Length 88>>stream\nBT /F1 18 Tf 72 720 Td (Jordan Ellis - Resume) Tj 0 -28 Td /F1 12 Tf (CNA, 4 years home care) Tj ET\nendstream endobj 5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const RESUME = path.join(OUT, 'test-resume.pdf'); fs.writeFileSync(RESUME, PDF);


// The app's pages load React, Babel, Tailwind and icons from CDNs; serve them
// from local npm copies (CDN_PKGS) so the browser never reaches the internet.
process.env.RECRUITING_SHEET_PACE_MS = '1500';
const PK = path.join(process.env.CDN_PKGS || '/tmp/cdnpkgs', 'node_modules');
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
function localFor(url) {
  const u = new URL(url);
  const map = [
    [/react-dom@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react-dom/umd', m[1])],
    [/react@18[^/]*\/umd\/(.*)$/, m => path.join(PK, 'react/umd', m[1])],
    [/@babel\/standalone@7[^/]*\/(.*)$/, m => path.join(PK, '@babel/standalone', m[1])],
    [/@tabler\/icons-webfont@[^/]+\/(.*)$/, m => path.join(PK, '@tabler/icons-webfont', m[1])]
  ];
  if (u.host === 'cdn.tailwindcss.com') return fs.existsSync(path.join(PK, 'tw3/tailwindcss.js')) ? path.join(PK, 'tw3/tailwindcss.js') : path.join(PK, '@tailwindcss/browser/dist/index.global.js');
  const bare = url.split('?')[0];
  for (const [re, f] of map) { const m = bare.match(re); if (m) return f(m); }
  return null;
}

let checks = 0; const ok = (cond, label) => { assert.ok(cond, label); checks++; console.log('  ok', label); };

(async () => {
  const { call, login, BASE, STORE } = await env.boot();
  const a = await login('admin@godwinsfamilycarellc.com', 'gfcforever2026');
  for (const [name, em, accountType] of [['Riley Brooks', 'riley.brooks@example.com', 'coordinator'], ['Tasha Reed', 'tasha.reed@example.com', 'caregiver']]) {
    const r = await call('POST', '/api/users', a.token, { name, email: em, password: 'DemoPass!2026', accountType, sendWelcomeEmail: false, ...(accountType === 'caregiver' ? { licenseLevel: 'cna' } : {}) });
    if (r.status >= 300) throw new Error(`${em}: ${JSON.stringify(r.body)}`);
  }
  env.settleUsers();
  const us = STORE.get('users'); for (const u of us) u.welcomeDone = true; STORE.set('users', us);

  // ---- API checks first: the rules hold over real HTTP -------------------
  console.log('API');
  const opt = await call('GET', '/api/website/apply/options');
  ok(opt.status === 200 && opt.body.roles.length === 7, 'options are public and list all seven roles');
  const bad = await call('POST', '/api/website/apply', null, { role: 'caregiver', firstName: 'A' });
  ok(bad.status === 400 && bad.body.code === 'APPLY_INCOMPLETE', 'an incomplete application is refused with what is missing');
  const closed = await call('POST', '/api/website/apply', null, { role: 'nurse_practitioner' });
  ok(closed.status === 400 && closed.body.code === 'APPLY_ROLE_CLOSED', 'a role not open in the app is refused');
  const cg = await login('tasha.reed@example.com', 'DemoPass!2026');
  const denied = await call('GET', '/api/recruiting/applications', cg.token);
  ok(denied.status === 403 && denied.body.code === 'RECRUITING_ONLY', 'a caregiver cannot open the queue');
  const nobody = await call('GET', '/api/recruiting/applications');
  ok(nobody.status === 401 || nobody.status === 403, 'the queue needs a sign-in');

  // A second applicant straight over the API (no resume), used for the close path.
  const base = { firstName: 'Morgan', lastName: 'Lee', email: 'morgan.lee@example.com', cell: '(404) 555-0142', streetAddress: '12 Test Lane', city: 'Marietta', zip: '30060',
    adult: 'Yes', workEligible: 'Yes', essentialFunctions: 'Yes', reliableTransport: 'No', crimeViolence: 'No', crimeDishonesty: 'No', crimeSexual: 'No', crimeSubstances: 'No',
    bgConsent: true, certAck: true, sigName: 'Morgan Lee', positions: ['Certified Nursing Assistant (CNA)'], certType: 'None', role: 'caregiver', source: 'Indeed',
    dob: '1988-04-12', ssnLast4: '4321', citizenship: 'U.S. citizen', hasDriversLicense: 'No' };
  const m = await call('POST', '/api/website/apply', null, { ...base, sigName: 'Someone Else' });
  ok(m.status === 400 && m.body.code === 'APPLY_SIGNATURE_NAME', 'a signature that is not the applicant\'s own name is refused');
  const m2 = await call('POST', '/api/website/apply', null, base);
  ok(m2.status === 200 && /^APP-[A-Z0-9]{6}$/.test(m2.body.ref), 'a complete application is accepted with a reference');

  // ---- the website form in a real browser --------------------------------
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const mk = async (opts) => {
    const ctx = await browser.newContext({ deviceScaleFactor: 2, ...opts });
    await ctx.route(/^https?:\/\/(?!localhost)/, r => {
      const url = r.request().url();
      if (url.includes('fonts.g')) return r.fulfill({ status: 200, body: '', contentType: 'text/css' });
      const f = localFor(url);
      if (!f || !fs.existsSync(f)) return r.abort();
      r.fulfill({ status: 200, body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    });
    await ctx.addInitScript(() => { window.tailwind = window.tailwind || { config: {} }; });
    return ctx;
  };
  const shot = async (pg, name, sel, opts) => { await pg.waitForTimeout(500); const el = sel ? pg.locator(sel).first() : pg; await el.screenshot({ path: path.join(OUT, `${name}.png`), ...(opts || {}) }); console.log('SHOT', name); };

  console.log('WEBSITE');
  const site = await mk({ viewport: { width: 1280, height: 900 } });
  const sp = await site.newPage();
  const errors = []; sp.on('pageerror', e => errors.push(e.message));
  await sp.goto(BASE + '/site/careers/pca-experienced', { waitUntil: 'domcontentloaded' });
  ok(await sp.locator('#gfc-apply-fab').count() === 1, 'the Apply button is on the caregiver job page');
  ok((await sp.locator('#gfc-apply-fab').getAttribute('href')) === '/site/careers/apply?role=caregiver', 'and opens the application with the track chosen');
  ok(await sp.locator('main a:has-text("Apply for this role")').count() >= 1, 'the restored job page has its own Apply for this role button');
  // The sandbox has no copy of the old site's theme CSS, so the menu draws
  // unstyled; start the picture at the page's own content.
  await sp.evaluate(() => window.scrollTo(0, document.querySelector('main').getBoundingClientRect().top + window.scrollY));
  // The site's photos live in the WordPress media library, which this test
  // copy does not carry. Hide a photo that did not load rather than show a
  // broken-image box in a training figure.
  await sp.evaluate(() => document.querySelectorAll('img').forEach(i => { if (!i.complete || !i.naturalWidth) i.style.visibility = 'hidden'; }));
  await shot(sp, '01-job-page-apply-button', null);
  for (const p of ['/', '/about', '/services', '/careers', '/contact', '/careers/pca-student', '/careers/lpn', '/blog']) {
    await sp.goto(BASE + '/site' + (p === '/' ? '' : p), { waitUntil: 'domcontentloaded' });
    ok(await sp.locator('#gfc-apply-fab').count() === 1, `Apply button on ${p}`);
  }
  await sp.goto(BASE + '/site/careers/apply?role=caregiver', { waitUntil: 'domcontentloaded' });
  ok(await sp.locator('#gfc-apply-fab').count() === 0, 'no floating button on the application itself');
  ok(await sp.locator('#ssn, #citizen').count() === 0, 'the form never asks for a full SSN');
  await sp.waitForTimeout(800);
  ok(await sp.locator('#dob').isVisible() && await sp.locator('#ssnLast4').isVisible(), 'a caregiver is asked for onboarding details');
  ok(!(await sp.locator('#dlNumber').isVisible()), 'the licence number waits until they say they have one');
  await sp.locator('#gfc-app').scrollIntoViewIfNeeded();
  // Page 1
  await sp.click('#btn-next');
  ok(/Please complete/.test(await sp.textContent('#err-box')), 'Continue on an empty page says what is missing');
  await sp.fill('#firstName', 'Jordan'); await sp.fill('#lastName', 'Ellis'); await sp.fill('#email', 'jordan.ellis@example.com');
  await sp.fill('#cell', '(470) 555-0199'); await sp.fill('#streetAddress', '45 Sample Street'); await sp.fill('#city', 'Kennesaw'); await sp.fill('#zip', '30144');
  await sp.check('#smsOk');
  await sp.fill('#dob', '1994-06-15'); await sp.fill('#ssnLast4', '1234'); await sp.selectOption('#citizenship', 'U.S. citizen');
  await sp.selectOption('#hasDriversLicense', 'Yes'); await sp.fill('#dlNumber', 'TEST0001'); await sp.fill('#dlState', 'GA'); await sp.fill('#dlExpiration', plus(900));
  for (const id of ['adult', 'workEligible', 'essentialFunctions', 'reliableTransport']) await sp.selectOption('#' + id, 'Yes');
  await sp.selectOption('#source', 'Indeed');
  await shot(sp, '02-application-page-1', '#gfc-app');
  await sp.click('#btn-next');
  // Page 2
  for (const d of ['Monday', 'Tuesday', 'Wednesday', 'Saturday']) await sp.check(`input[name=daysAvailable][value="${d}"]`);
  await sp.fill('#hoursFrom', '07:00'); await sp.fill('#hoursTo', '19:00'); await sp.fill('#startDate', plus(14));
  await sp.check('input[name=positions][value="Certified Nursing Assistant (CNA)"]'); await sp.check('input[name=positions][value="Personal Care Assistant (PCA)"]');
  await sp.selectOption('#certType', 'CNA'); await sp.fill('#certNumber', 'TEST-123456'); await sp.fill('#certExpiration', plus(400));
  await sp.fill('#otherLicenses', 'CPR (American Heart Association), dementia care training');
  await sp.setInputFiles('#resume', RESUME);
  const nums = await sp.$$eval('.gfc-app .section', secs => secs.filter(x => x.offsetParent).map(x => (x.querySelector('.section-num') || {}).textContent).filter(Boolean));
  ok(nums.length > 1 && nums.every((t, i) => Number(t) === Number(nums[0]) + i), 'the visible sections are numbered with no gap: ' + nums.join(' '));
  await shot(sp, '03-application-page-2-resume', '#gfc-app');
  await sp.click('#btn-next');
  // Page 3
  const job = sp.locator('[data-job="1"]');
  await job.locator('[data-k=title]').fill('Certified Nursing Assistant'); await job.locator('[data-k=employer]').fill('Sample Home Care Co.');
  await job.locator('[data-k=from]').fill('03/2022'); await job.locator('[data-k=to]').fill('Present'); await job.locator('[data-k=hours]').fill('32');
  await job.locator('[data-k=mayContact]').selectOption('Yes'); await job.locator('[data-k=duties]').fill('Bathing, transfers, meal prep, dementia care');
  const r1 = sp.locator('[data-ref="1"]'); await r1.locator('[data-k=name]').fill('Pat Sample'); await r1.locator('[data-k=relationship]').fill('Former supervisor'); await r1.locator('[data-k=phone]').fill('(404) 555-0100');
  await sp.click('#btn-next');
  // Page 4
  for (const k of ['crimeViolence', 'crimeDishonesty', 'crimeSexual', 'crimeSubstances']) await sp.selectOption('#' + k, 'No');
  await sp.check('#bgConsent'); await sp.check('#certAck'); await sp.fill('#sigName', 'Jordan Ellis');
  await shot(sp, '04-application-page-4-sign', '#gfc-app');
  await sp.click('#btn-next');
  await sp.waitForSelector('#page-success.active', { timeout: 10000 });
  const refText = await sp.textContent('#success-ref');
  ok(/APP-[A-Z0-9]{6}/.test(refText), 'the applicant sees a reference number');
  await shot(sp, '05-application-received', '#gfc-app');
  ok(!errors.length, 'no script errors on the website pages: ' + errors.join('; '));

  // Phone layout of the form
  const phone = await mk({ ...require('playwright').devices['iPhone 13'] });
  const pp = await phone.newPage();
  await pp.goto(BASE + '/site/careers/apply?role=caregiver_student', { waitUntil: 'domcontentloaded' });
  await pp.waitForTimeout(800);
  ok(await pp.locator('input[name=role][value=caregiver_student]').isChecked(), '?role=caregiver_student preselects Student Caregiver');
  const sw = await pp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok(sw, 'the form fits a phone with no sideways scroll');
  await pp.locator('#gfc-app').scrollIntoViewIfNeeded();
  await shot(pp, '06-application-phone', null);

  // Server side of the browser submission
  const apps = STORE.get('job_applications');
  const jordan = apps.find(x => x.applicant.email === 'jordan.ellis@example.com');
  ok(jordan && jordan.resume && files.get(jordan.resume.fileId).buf.slice(0, 5).toString() === '%PDF-', 'the resume was filed in Drive with the application');
  ok(!('ssn' in jordan.applicant) && !('dob' in jordan.applicant), 'no SSN or date of birth stored');
  ok(sent.some(s => s.to === 'jordan.ellis@example.com' && /We have your application/.test(s.subject)), 'the applicant got a confirmation email');
  ok(sent.some(s => s.to === 'admin@godwinsfamilycarellc.com' && /New Caregiver/.test(s.subject)), 'the office got a new-application email');
  await new Promise(r => setTimeout(r, 500));
  ok(sheetCalls.filter(c => c[0] === 'append' && /^'Caregivers'!/.test(c[2])).length === 2, 'both applications were added to the Recruiting Pipeline sheet');
  ok(sheetRows.some(r => r[0] === 'Jordan Ellis' && r[11] === 'Sourced' && /App ref APP-/.test(r[9])), 'the sheet row uses the sheet\'s own Stage word');

  // ---- the office ---------------------------------------------------------
  console.log('OFFICE');
  const office = await mk({ viewport: { width: 1440, height: 1000 } });
  const op = await office.newPage();
  const oerr = []; op.on('pageerror', e => oerr.push(e.message));
  await op.goto(BASE + '/login'); await op.fill('input[autocomplete=username]', 'riley.brooks@example.com'); await op.fill('input[type=password]', 'DemoPass!2026'); await op.click('button[type=submit]'); await op.waitForTimeout(2500);
  await op.goto(BASE + '/login?hub=1'); await op.waitForTimeout(2000);
  ok(await op.locator('text=Recruiting').count() >= 1, 'the Recruiting tile shows on a care coordinator\'s Portal Hub');
  // The Portal Hub's own styling comes from a CDN build the sandbox cannot
  // reach, so the tile is checked here but not photographed.
  await op.goto(BASE + '/recruiting'); await op.waitForTimeout(1500);
  ok(await op.locator('.item').count() === 2, 'both applications are in the queue');
  await shot(op, '08-queue', null, { clip: { x: 0, y: 0, width: 1440, height: 760 } });
  await op.locator('.item', { hasText: 'Jordan Ellis' }).click(); await op.waitForTimeout(1200);
  await shot(op, '09-application-open', '#detail');
  ok(await op.locator('#detail', { hasText: 'XXX-XX-1234' }).count() === 1, 'the hiring team sees the onboarding details in the application');
  const jRow = STORE.get('job_applications').find(r => (r.applicant || {}).lastName === 'Ellis');
  ok(jRow && jRow.identity && jRow.identity.dlNumber === 'TEST0001' && !JSON.stringify(jRow.answers).includes('TEST0001') && !('ssnLast4' in jRow.answers), 'onboarding details are stored apart from the answers');
  const onb = op.locator('#detail .block', { hasText: 'For onboarding (private)' }).first();
  if (await onb.count()) { await onb.scrollIntoViewIfNeeded(); await shot(op, '09b-onboarding-private', '#detail .block:has-text("For onboarding (private)")'); } else ok(false, 'onboarding block shows');
  // Resume opens through the authenticated fetch
  const [popup] = await Promise.all([op.context().waitForEvent('page', { timeout: 5000 }).catch(() => null), op.click('button:has-text("Open Resume")')]);
  ok(!!popup, 'Open Resume opens the PDF in a new tab');
  if (popup) await popup.close();
  // Note
  await op.fill('textarea[placeholder^="Add a note"]', 'Strong home care background. Wants weekday days. Calling to book a screen.');
  await op.click('button:has-text("Add Note")'); await op.waitForTimeout(1200);
  ok(STORE.get('job_applications').find(x => x.id === jordan.id).stage === 'reviewing', 'a note on a new application moves it to Reviewing and assigns the writer');
  // Book a video screen
  await op.click('button:has-text("Book Screening Call")'); await op.waitForTimeout(400);
  const sub = op.locator('.sub').first();
  await sub.locator('input[type=date]').fill(plus(2)); await sub.locator('input[type=time]').fill('10:30');
  await sub.locator('select').nth(1).selectOption('video');
  await sub.locator('textarea').fill('Ask about weekend availability.');
  await shot(op, '10-book-screening', '#detail .card >> nth=0');
  await sub.locator('button:has-text("Book Screening Call")').click(); await op.waitForTimeout(1500);
  const j2 = STORE.get('job_applications').find(x => x.id === jordan.id);
  ok(j2.stage === 'screen_scheduled' && j2.screening.method === 'video', 'booking moves the stage to Screen scheduled');
  ok(calEvents.some(e => e[0] === 'insert' && e[1].attendees.some(x => x.email === 'jordan.ellis@example.com') && e[1].attendees.some(x => x.email === 'riley.brooks@example.com') && e[1].conferenceData), 'a calendar invite with a Meet link went to the applicant and the screener');
  ok(sent.some(s => s.to === 'jordan.ellis@example.com' && /screening call/i.test(s.subject) && /meet\.google\.com/.test(s.body)), 'the applicant was emailed the time and the Meet link');
  await shot(op, '11-screening-booked', '#detail .card >> nth=0');
  // Past time is refused
  const past = await call('POST', `/api/recruiting/applications/${jordan.id}/screening`, a.token, { date: plus(-1), time: '09:00', method: 'phone', interviewerId: j2.screening.interviewerId });
  ok(past.status === 400 && past.body.code === 'SCREEN_IN_PAST', 'a call in the past is refused');
  // Record the outcome
  await op.click('button:has-text("Record Call Outcome")'); await op.waitForTimeout(400);
  const of = op.locator('.sub').first();
  const tas = of.locator('textarea');
  await tas.nth(0).fill('Cared for her grandmother; wants a clinically supported agency.');
  await tas.nth(1).fill('4 years CNA in home care: bathing, Hoyer transfers, two dementia clients.');
  await tas.nth(2).fill('Mon to Wed and Sat, 7 AM to 7 PM. Lives in Kennesaw, will drive 25 minutes.');
  await tas.nth(3).fill('Active CNA; registry number TEST-123456 to verify.');
  await tas.nth(4).fill('Pause, explain, offer choices, try again later, document and tell the office.');
  await of.locator('select').nth(0).selectOption('advance'); await of.locator('select').nth(1).selectOption('4');
  await tas.nth(6).fill('Good fit for weekday dementia clients. Move to in-person interview and skills check.');
  await shot(op, '12-call-outcome', '#detail .card >> nth=0');
  await of.locator('button:has-text("Save Call Notes")').click(); await op.waitForTimeout(1500);
  const j3 = STORE.get('job_applications').find(x => x.id === jordan.id);
  ok(j3.stage === 'interview' && j3.screening.status === 'done' && j3.screening.rating === 4, 'the outcome moves the candidate to Interview and keeps the call notes');
  ok(await op.locator('#detail button:has-text("Book Screening Call")').count() === 0, 'after the call, booking another screen is not offered');
  ok(/Booked Sat, Dec|booked for [A-Z][a-z]{2}, [A-Z]/.test(await op.locator('#detail').textContent()), 'the history reads the call time in words');
  await shot(op, '13-after-call', '#detail');
  // Close the other application as not a fit, with a polite email
  await op.locator('.item', { hasText: 'Morgan Lee' }).click(); await op.waitForTimeout(1200);
  ok(await op.locator('.flags li', { hasText: 'No reliable transportation' }).count() === 1, 'review flags show for the second applicant');
  await op.click('button:has-text("Move or Close")'); await op.waitForTimeout(300);
  const sf = op.locator('.sub').first();
  await sf.locator('select').selectOption('not_a_fit');
  await sf.locator('button:has-text("Save Stage")').click(); await op.waitForTimeout(800);
  ok(/Please give a reason/.test(await sf.textContent()), 'closing without a reason is refused on screen');
  await sf.locator('textarea').fill('No transportation; our clients are spread across Cobb and Cherokee.');
  await sf.locator('input[type=checkbox]').check();
  ok(!/Please give a reason/.test(await sf.textContent()), 'the refusal clears once a reason is typed');
  await shot(op, '14-close-with-reason', '#detail .card >> nth=0');
  await sf.locator('button:has-text("Save Stage")').click(); await op.waitForTimeout(1500);
  const ml = STORE.get('job_applications').find(x => x.applicant.email === 'morgan.lee@example.com');
  ok(ml.stage === 'not_a_fit' && ml.history.slice(-1)[0].reason, 'closed as Not a fit with the reason kept');
  ok(sent.some(s => s.to === 'morgan.lee@example.com' && /Your application/.test(s.subject)), 'the polite decline went to the applicant');
  await op.click('#tabs button[data-view=closed]'); await op.waitForTimeout(500);
  ok(await op.locator('.item', { hasText: 'Morgan Lee' }).count() === 1, 'the closed application is under Closed');
  await new Promise(r => setTimeout(r, 600));
  ok(sheetRows.find(r => r[0] === 'Jordan Ellis')[11] === 'Interview', 'the sheet row followed Jordan to Interview');
  ok(sheetRows.find(r => r[0] === 'Morgan Lee')[11] === 'Not a fit', 'and Morgan to Not a fit');


  // ---- phase two: clinical and liaison roles (2026-12-04) -----------------
  console.log('PHASE 2');
  const p2 = await site.newPage();
  const e2 = []; p2.on('pageerror', e => e2.push(e.message));
  const CAREERS = { '/careers/nurse-practitioner': 'np_primary', '/careers/nurse-practitioner-behavioral': 'pmhnp', '/careers/lpn': 'lpn',
    '/careers/collaborating-physician': 'collaborating_physician', '/careers/community-care-liaison': 'liaison' };
  for (const [pg, role] of Object.entries(CAREERS)) {
    await p2.goto(BASE + '/site' + pg, { waitUntil: 'domcontentloaded' });
    ok((await p2.locator('#gfc-apply-fab').getAttribute('href')) === `/site/careers/apply?role=${role}`, `the Apply button on ${pg} opens the ${role} application`);
    ok(await p2.locator(`main a[href="/site/careers/apply?role=${role}"]`).count() >= 1, `${pg} has its own Apply link to the form`);
    ok(await p2.locator('a[href*="subject=Application"]').count() === 0, `${pg} no longer asks for an emailed application`);
  }
  // Each role's form shows its own questions and hides the rest.
  const vis = async (sel) => p2.locator(sel).first().isVisible();
  await p2.goto(BASE + '/site/careers/apply?role=liaison', { waitUntil: 'domcontentloaded' }); await p2.waitForTimeout(800);
  ok(await p2.locator('input[name=role][value=liaison]').isChecked(), '?role=liaison preselects the liaison');
  ok((await p2.textContent('#app-title')) === 'Community Care Liaison Application', 'the heading names the role');
  ok(!(await vis('#reliableTransport')) && !(await vis('#licenseType')) && !(await vis('#positions')), 'a liaison is not asked about transport, a licence or caregiver positions');
  await p2.goto(BASE + '/site/careers/apply?role=collaborating_physician', { waitUntil: 'domcontentloaded' }); await p2.waitForTimeout(800);
  ok(!(await vis('#reliableTransport')) && !(await vis('#days')), 'a physician is not asked about transport or a weekly shift pattern');
  ok((await p2.$$eval('#licenseType option', o => o.map(x => x.textContent))).join(',') === 'Select,MD,DO', 'a physician picks MD or DO');

  // An NP applies through the real form.
  await p2.goto(BASE + '/site/careers/apply?role=np_primary', { waitUntil: 'domcontentloaded' }); await p2.waitForTimeout(800);
  ok(await vis('#reliableTransport') && !(await vis('#positions')) && !(await vis('#certType')), 'the NP form asks about transport and no caregiver certification');
  await p2.locator('#gfc-app').scrollIntoViewIfNeeded();
  await p2.fill('#firstName', 'Avery'); await p2.fill('#lastName', 'Collins'); await p2.fill('#email', 'avery.collins@example.com');
  await p2.fill('#cell', '(678) 555-0177'); await p2.fill('#streetAddress', '210 Example Way'); await p2.fill('#city', 'Smyrna'); await p2.fill('#zip', '30080');
  for (const id of ['adult', 'workEligible', 'essentialFunctions', 'reliableTransport']) await p2.selectOption('#' + id, 'Yes');
  await p2.selectOption('#source', 'GFC website');
  await p2.click('#btn-next');
  await p2.click('#btn-next');
  ok(/license type/.test(await p2.textContent('#err-box')), 'Continue without the licence says what is missing');
  for (const d of ['Tuesday', 'Thursday']) await p2.check(`input[name=daysAvailable][value="${d}"]`);
  await p2.fill('#startDate', plus(30)); await p2.check('input[name=employmentTypes][value="Part-time"]'); await p2.fill('#weeklyHours', '20');
  await p2.selectOption('#payPreference', 'Either'); await p2.fill('#serviceArea', 'Cobb, Fulton and Cherokee');
  await p2.selectOption('#licenseType', 'FNP'); await p2.fill('#licenseNumber', 'TEST-NP-0042'); await p2.fill('#licenseExpiration', plus(500));
  await p2.fill('#npi', '1234567893'); await p2.selectOption('#dea', 'Yes, active'); await p2.fill('#boardCert', 'AANP');
  await p2.selectOption('#yearsExperience', '3 to 5 years'); await p2.selectOption('#bls', 'Yes'); await p2.selectOption('#licenseAction', 'No');
  await p2.selectOption('#homeVisits', 'Yes'); await p2.selectOption('#cpExams', 'No');
  await p2.setInputFiles('#resume', RESUME);
  const nums2 = await p2.$$eval('.gfc-app .section', secs => secs.filter(x => x.offsetParent).map(x => (x.querySelector('.section-num') || {}).textContent).filter(Boolean));
  ok(nums2.every((t, i) => Number(t) === Number(nums2[0]) + i), 'the NP form\'s visible sections are numbered with no gap: ' + nums2.join(' '));
  await shot(p2, '16-np-application-license', '#page-1');
  await p2.click('#btn-next');
  const nj = p2.locator('[data-job="1"]');
  await nj.locator('[data-k=title]').fill('Family Nurse Practitioner'); await nj.locator('[data-k=employer]').fill('Sample House Calls Group');
  await nj.locator('[data-k=from]').fill('06/2021'); await nj.locator('[data-k=to]').fill('Present');
  await p2.click('#btn-next');
  for (const k of ['crimeViolence', 'crimeDishonesty', 'crimeSexual', 'crimeSubstances']) await p2.selectOption('#' + k, 'No');
  await p2.check('#bgConsent'); await p2.check('#certAck'); await p2.fill('#sigName', 'Avery Collins');
  await p2.click('#btn-next');
  await p2.waitForSelector('#page-success.active', { timeout: 10000 });
  ok(/APP-[A-Z0-9]{6}/.test(await p2.textContent('#success-ref')), 'the NP sees a reference number');

  // A liaison applies through the real form.
  await p2.goto(BASE + '/site/careers/apply?role=liaison', { waitUntil: 'domcontentloaded' }); await p2.waitForTimeout(800);
  await p2.locator('#gfc-app').scrollIntoViewIfNeeded();
  await p2.fill('#firstName', 'Casey'); await p2.fill('#lastName', 'Nguyen'); await p2.fill('#email', 'casey.nguyen@example.com');
  await p2.fill('#cell', '(770) 555-0123'); await p2.fill('#streetAddress', '5 Test Court'); await p2.fill('#city', 'Savannah'); await p2.fill('#zip', '31401');
  for (const id of ['adult', 'workEligible', 'essentialFunctions']) await p2.selectOption('#' + id, 'Yes');
  await p2.click('#btn-next');
  await p2.check('input[name=employmentTypes][value="Part-time"]'); await p2.fill('#weeklyHours', '15');
  await p2.selectOption('#referralExperience', 'Yes');
  for (const t of ['Skilled nursing', 'Hospital discharge or case management']) await p2.check(`input[name=partnerTypes][value="${t}"]`);
  await p2.fill('#crmTools', 'HubSpot'); await p2.fill('#outreachSummary', 'Built a discharge-planner relationship at a test hospital over six months; it became our steadiest referral source.');
  await shot(p2, '17-liaison-application-outreach', '#page-1');
  await p2.click('#btn-next'); await p2.click('#btn-next');
  for (const k of ['crimeViolence', 'crimeDishonesty', 'crimeSexual', 'crimeSubstances']) await p2.selectOption('#' + k, 'No');
  await p2.check('#bgConsent'); await p2.check('#certAck'); await p2.fill('#sigName', 'Casey Nguyen');
  await p2.click('#btn-next');
  await p2.waitForSelector('#page-success.active', { timeout: 10000 });
  ok(!e2.length, 'no script errors on the phase two forms: ' + e2.join('; '));

  const all2 = STORE.get('job_applications');
  const avery = all2.find(x => x.applicant.email === 'avery.collins@example.com');
  const casey = all2.find(x => x.applicant.email === 'casey.nguyen@example.com');
  ok(avery.role === 'np_primary' && avery.answers.licenseType === 'FNP' && avery.answers.npi === '1234567893' && avery.answers.payPreference === 'Either', 'the NP\'s licence answers were stored');
  ok(!avery.answers.positions.length && !avery.answers.certType, 'and no caregiver answers');
  ok(casey.role === 'liaison' && casey.answers.partnerTypes.length === 2 && !('licenseNumber' in casey.answers) && casey.answers.reliableTransport === '', 'the liaison\'s outreach answers were stored, with no licence or transport answer');
  ok(sent.some(s => s.to === 'admin@godwinsfamilycarellc.com' && /Nurse Practitioner/.test(s.subject)), 'the office got a new NP application email');
  await new Promise(r => setTimeout(r, 600));
  ok(clinRows.some(r => r[0] === 'Avery Collins' && /FNP GA/.test(r[2]) && r[11] === 'Sourced') && clinRows.some(r => r[0] === 'Casey Nguyen'), 'both went to the Clinical & Liaison tab of the pipeline sheet');
  ok(!sheetRows.some(r => r[0] === 'Avery Collins'), 'and not to the Caregivers tab');

  // The office works the NP.
  await op.click('#tabs button[data-view=open]').catch(() => {}); await op.reload(); await op.waitForTimeout(1500);
  ok(await op.locator('#role-filter option').count() === 8, 'the queue has a role filter with every role');
  await op.selectOption('#role-filter', 'np_primary'); await op.waitForTimeout(400);
  ok(await op.locator('.item').count() === 1 && await op.locator('.item', { hasText: 'Avery Collins' }).count() === 1, 'filtering to Nurse Practitioner shows only Avery');
  await shot(op, '18-queue-role-filter', null, { clip: { x: 0, y: 0, width: 1440, height: 560 } });
  await op.locator('.item', { hasText: 'Avery Collins' }).click(); await op.waitForTimeout(1200);
  ok(/License and credentials/.test(await op.locator('#detail').textContent()) && /1234567893/.test(await op.locator('#detail').textContent()), 'the NP application shows her license, NPI and DEA');
  await shot(op, '19-np-application-open', '#detail');
  await op.click('button:has-text("Book Screening Call")'); await op.waitForTimeout(400);
  const s2 = op.locator('.sub').first();
  await s2.locator('input[type=date]').fill(plus(3)); await s2.locator('input[type=time]').fill('13:00');
  await s2.locator('select').nth(1).selectOption('video');
  await s2.locator('button:has-text("Book Screening Call")').click(); await op.waitForTimeout(1500);
  await op.click('button:has-text("Record Call Outcome")'); await op.waitForTimeout(400);
  const o2 = op.locator('.sub').first();
  ok(/NPA framework|DEA, NPI/.test(await o2.textContent()) && !/refuses a bath/.test(await o2.textContent()), 'the NP call uses the clinical screening questions, not the caregiver ones');
  const t2 = o2.locator('textarea');
  await t2.nth(0).fill('Wants a mix of house calls and C&P exams.'); await t2.nth(1).fill('Four years in house-call primary care.');
  await t2.nth(2).fill('GA FNP, NPI and DEA active; AANP certified.'); await t2.nth(3).fill('Tue and Thu, 20 hours, Cobb and Fulton. Open to 1099.');
  await t2.nth(4).fill('Check vitals and glucose, review new meds, call the collaborating physician, ED if unsafe.');
  await o2.locator('select').nth(0).selectOption('advance'); await o2.locator('select').nth(1).selectOption('5');
  await shot(op, '20-np-call-outcome', '#detail .card >> nth=0');
  await o2.locator('button:has-text("Save Call Notes")').click(); await op.waitForTimeout(1500);
  const av2 = STORE.get('job_applications').find(x => x.id === avery.id);
  ok(av2.stage === 'interview' && av2.screening.answers && av2.screening.answers.license, 'the NP moved to Interview with the license question answered');
  await new Promise(r => setTimeout(r, 600));
  ok(clinRows.find(r => r[0] === 'Avery Collins')[11] === 'Interview', 'her Clinical & Liaison sheet row followed her to Interview');
  await op.selectOption('#role-filter', ''); await op.waitForTimeout(300);

  // The office adds a candidate who applied on Indeed. The office already
  // typed her into the Caregivers tab, so the app takes that row over.
  console.log('ADD CANDIDATE');
  sheetRows.push(['Morgan Price', '', '', '', '', '', '', 'Indeed', 'Contacted', 'Texted 11/30, interested', '', '', '', '', '']);
  const before = sheetRows.length;
  await op.click('#add-candidate'); await op.waitForTimeout(500);
  const fld = (label) => op.locator('#detail div').filter({ has: op.locator(`label:text-is("${label}")`) }).last().locator('input, select, textarea').first();
  await fld('First name').fill('Morgan'); await fld('Last name').fill('Price');
  await fld('Role').selectOption('caregiver'); await fld('Credentials').fill('CNA, Georgia registry');
  await fld('Email').fill('morgan.price@example.com'); await fld('Cell phone').fill('470-555-0123');
  await fld('City').fill('Marietta'); await fld('Where they applied').selectOption('Indeed'); await fld('First contact').fill(plus(-4));
  await fld('Stage now').selectOption('interview'); await fld('Next step').fill('Interview on Google Meet'); await fld('Next step date').fill(plus(3));
  await fld('Note').fill('Applied on Indeed. Phone screen went well; booked a Meet interview.');
  await shot(op, '21-add-candidate', '#detail .card');
  await op.locator('#detail button:has-text("Add Candidate")').click(); await op.waitForTimeout(1800);
  const morgan = STORE.get('job_applications').find(x => x.applicant.email === 'morgan.price@example.com');
  ok(morgan && morgan.source === 'office' && morgan.stage === 'interview' && morgan.identity === null, 'the office-added candidate was stored at Interview with no identity fields');
  ok(/Added by the office/.test(await op.locator('#detail').textContent()) && /Interview on Google Meet/.test(await op.locator('#detail').textContent()), 'her record says she was added by the office and shows the typed next step');
  ok(!/Criminal history|Signature/.test(await op.locator('#detail').textContent()), 'and shows no empty form sections');
  await shot(op, '22-added-candidate-open', '#detail');
  await new Promise(r => setTimeout(r, 600));
  ok(sheetRows.length === before && /Texted 11\/30, interested \| App ref /.test(sheetRows.find(r => r[0] === 'Morgan Price')[9]) && sheetRows.find(r => r[0] === 'Morgan Price')[11] === 'Interview', 'the office\'s own sheet row was taken over, its note kept, not duplicated');
  await op.click('#add-candidate'); await op.waitForTimeout(400);
  await fld('First name').fill('Morgan'); await fld('Last name').fill('Price'); await fld('Role').selectOption('caregiver');
  await op.locator('#detail button:has-text("Add Candidate")').click(); await op.waitForTimeout(800);
  ok(/already in the pipeline/.test(await op.locator('#detail').textContent()), 'adding her twice is refused');

  // The sheet falls behind (Google refuses), then the office catches it up
  // with Update Sheet. An NP already on the hand-kept NP Priority tab is not
  // copied into Clinical & Liaison.
  console.log('UPDATE SHEET');
  const npTab = [['Rank', 'Name'], ['1', 'Dana Whitfield']];
  TABS['NP Priority'] = npTab;
  const realClient = drive.getSheetsClient;
  drive.getSheetsClient = async () => { throw new Error('unauthorized_client'); };
  const addVia = (body) => op.evaluate(async (b) => { const t = localStorage.unified_token || localStorage.admin_token; const r = await fetch('/api/recruiting/applications', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify(b) }); return r.status; }, body);
  ok(await addVia({ firstName: 'Dana', lastName: 'Whitfield', role: 'np_primary', credentials: 'FNP-C', city: 'Atlanta', state: 'GA', source: 'Indeed' }) === 200, 'an NP from the NP Priority tab is added while the sheet is refusing');
  ok(await addVia({ firstName: 'Casey', lastName: 'Lowe', role: 'caregiver', city: 'Smyrna', state: 'GA', source: 'Indeed' }) === 200, 'and a caregiver too');
  await new Promise(r => setTimeout(r, 600));
  const clinBefore = clinRows.length; const cgBefore = sheetRows.length;
  await op.reload(); await op.waitForTimeout(2000);
  const note = await op.locator('#sheet-note').textContent();
  ok(/2 candidates are not in the Recruiting Pipeline sheet yet/.test(note), 'the page says the sheet is behind: ' + note);
  await shot(op, '23-sheet-behind', '#sheet-note');
  drive.getSheetsClient = realClient;
  await op.locator('#sheet-note button:has-text("Update Sheet")').click(); await op.waitForTimeout(700);
  ok(/Updating the Recruiting Pipeline sheet: \d of 2 done/.test(await op.locator('#sheet-note').textContent()), 'the page shows the catch-up working');
  await shot(op, '24-sheet-updating', '#sheet-note');
  await op.waitForTimeout(9000);
  ok(!(await op.locator('#sheet-note').textContent()).trim(), 'after Update Sheet the note is gone');
  ok(sheetRows.length === cgBefore + 1 && sheetRows[sheetRows.length - 1][0] === 'Casey Lowe', 'the caregiver now has a row in Caregivers');
  ok(clinRows.length === clinBefore && npTab.length === 2, 'the NP was not copied into Clinical & Liaison and NP Priority was not touched');
  ok(STORE.get('job_applications').find(x => x.applicant.lastName === 'Whitfield').sheet.handKept === 'NP Priority', 'her record says she is on NP Priority');

  // Phone view of the queue
  const ph2 = await mk({ ...require('playwright').devices['iPhone 13'] });
  const qp = await ph2.newPage();
  await qp.goto(BASE + '/login'); await qp.fill('input[autocomplete=username]', 'riley.brooks@example.com'); await qp.fill('input[type=password]', 'DemoPass!2026'); await qp.click('button[type=submit]'); await qp.waitForTimeout(2500);
  await qp.goto(BASE + '/recruiting#' + jordan.id); await qp.waitForTimeout(2000);
  ok(await qp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'the queue fits a phone');
  await shot(qp, '15-phone-application', null);
  ok(!oerr.length, 'no script errors on the Recruiting page: ' + oerr.join('; '));

  await browser.close();
  console.log(`\n${checks} checks passed`);
  process.exit(0);
})().catch(e => { console.error('FAILED:', e && e.stack || e); process.exit(1); });

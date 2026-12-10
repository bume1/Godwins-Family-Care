// The "Share your experience" form on the public website (owner, 2026-11-29).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const fb = require('../websiteFeedback');
const website = require('../website');

const page = () => fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'feedback.html'), 'utf8');
const server = () => fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('a rating alone, or comments alone, is enough; who is required', () => {
  assert.strictEqual(fb.normalize({ who: 'patient', rating: '5' }).ok, true);
  assert.strictEqual(fb.normalize({ who: 'veteran', comments: 'Kind and on time.' }).ok, true);
  const none = fb.normalize({ who: 'patient' });
  assert.strictEqual(none.ok, false); assert.strictEqual(none.code, 'FEEDBACK_INCOMPLETE');
  assert.strictEqual(fb.normalize({ rating: 5 }).ok, false);
  assert.strictEqual(fb.normalize({ who: 'hacker', rating: 5 }).ok, false);
});

test('out-of-range ratings and unknown locations are dropped, not stored', () => {
  const r = fb.normalize({ who: 'patient', rating: '9', comments: 'x', location: 'mars' });
  assert.strictEqual(r.row.rating, null);
  assert.strictEqual(r.row.location, '');
});

test('asking for a follow-up needs a way to reach them', () => {
  assert.strictEqual(fb.normalize({ who: 'family', rating: 4, wantsContact: true }).ok, false);
  assert.strictEqual(fb.normalize({ who: 'family', rating: 4, wantsContact: true, phone: '912-555-0100' }).ok, true);
  assert.strictEqual(fb.normalize({ who: 'family', rating: 4, email: 'not-an-email' }).code, 'FEEDBACK_BAD_EMAIL');
});

test('the public name is never more than first name and last initial', () => {
  assert.strictEqual(fb.normalize({ who: 'patient', rating: 5, firstName: 'Ada', lastName: 'bell', publishOk: true, consentName: 'Ada Bell' }).row.displayName, 'Ada B.');
  assert.strictEqual(fb.normalize({ who: 'patient', rating: 5, firstName: 'Ada', lastName: 'Bell', nameAs: 'anonymous' }).row.displayName, 'Anonymous');
  assert.strictEqual(fb.normalize({ who: 'patient', rating: 5 }).row.displayName, 'Anonymous');
  assert.strictEqual(fb.normalize({ who: 'patient', rating: 5 }).row.publishOk, false, 'permission is opt-in');
});

test('NO REVIEW GATING: the Google link never depends on the rating', () => {
  // Google bans offering the review link only to happy reviewers.
  const src = server().match(/app\.post\('\/api\/website\/feedback'[\s\S]*?\n\}\);/)[0];
  assert.ok(src.includes('googleReviewUrl: googleUrl'));
  assert.ok(!/rating[^\n]*googleUrl|googleUrl[^\n]*rating/.test(src), 'the Google link must not be tied to the rating');
  assert.ok(!/rating\s*[<>]=?\s*\d/.test(src), 'no rating threshold in the route');
  const fbSrc = fs.readFileSync(path.join(__dirname, '..', 'websiteFeedback.js'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.ok(!/googleReviewUrl\([^)]*rating/.test(fbSrc));
  const js = page().match(/<script>\(function\(\)\{var f=document\.getElementById\('gfc-feedback'\)[\s\S]*?<\/script>/)[0];
  assert.ok(!/rating[^;]*googleReviewUrl|googleReviewUrl[^;]*rating/.test(js), 'the page must not hide the Google link by rating');
});

test('the Google link is only an https URL from settings', () => {
  assert.strictEqual(fb.googleReviewUrl({}), '');
  assert.strictEqual(fb.googleReviewUrl({ GOOGLE_REVIEW_URL: 'javascript:alert(1)' }), '');
  assert.strictEqual(fb.googleReviewUrl({ GOOGLE_REVIEW_URL: 'https://g.page/r/abc/review' }), 'https://g.page/r/abc/review');
});

test('the page posts to the app, has a veteran path, asks for no health details and carries no disclaimers', () => {
  const html = page();
  assert.strictEqual(website.PAGES['/feedback'], 'feedback.html');
  assert.strictEqual(website.PAGES['/feedback/veterans'], 'feedback.html');
  assert.ok(html.includes("fetch('/api/website/feedback'"));
  assert.ok(html.includes('value="veteran"'));
  // No disclaimer text on non-admin views (owner rule, 2026-12-05).
  assert.ok(!/not sent to the VA/.test(html));
  assert.ok(!/leave out medical details/i.test(html));
  assert.ok(!/call 911/i.test(html.replace(/<script[\s\S]*?<\/script>/g, '')));
  assert.ok(!html.includes('/api/website/contact'), 'the contact form script was swapped out');
  assert.ok(!/(date of birth|diagnos|ssn|social security|claim number)/i.test(html.replace(/<script[\s\S]*?<\/script>/g, '')));
});

test('short links reach the form', () => {
  assert.deepStrictEqual(website.resolveRedirect('/review'), { app: false, to: '/feedback' });
  assert.deepStrictEqual(website.resolveRedirect('/reviews/'), { app: false, to: '/feedback' });
  assert.deepStrictEqual(website.resolveRedirect('/veterans/feedback'), { app: false, to: '/feedback/veterans' });
});

test('the stored feedback is registered as PHI', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'dataMigration.js'), 'utf8');
  assert.match(src, /key: 'website_feedback', phi: true/);
});

// ---- Ready for a send to past patients (owner, 2026-12-08) -------------------

test('Buckhead is a location, on the page and in the rules', () => {
  assert.strictEqual(fb.LOCATIONS.buckhead, 'Atlanta (Buckhead)');
  assert.strictEqual(fb.normalize({ who: 'patient', rating: 5, location: 'buckhead' }).row.location, 'buckhead');
  assert.ok(page().includes('<option value="buckhead">Atlanta (Buckhead)</option>'));
  // Every option on the page is a location the server keeps.
  const opts = [...page().matchAll(/<option value="([a-z]+)">/g)].map(m => m[1]);
  for (const o of opts) assert.ok(Object.prototype.hasOwnProperty.call(fb.LOCATIONS, o), o);
});

test('the send tag is a short slug or nothing', () => {
  assert.strictEqual(fb.cleanSource('Dec-2026-Patients'), 'dec-2026-patients');
  assert.strictEqual(fb.cleanSource('<script>'), '');
  assert.strictEqual(fb.cleanSource('Ada Bell'), '', 'a name cannot ride in on the link');
  assert.strictEqual(fb.cleanSource('a'.repeat(80)).length, 40);
  assert.strictEqual(fb.normalize({ who: 'patient', rating: 5, src: 'dec-2026' }).row.src, 'dec-2026');
  assert.ok(/src:src\}/.test(page()), 'the page sends ?src= with the response');
});

test('a call-back request or 1 to 2 stars needs follow-up; nothing else does', () => {
  assert.strictEqual(fb.needsFollowUp({ rating: 1 }), true);
  assert.strictEqual(fb.needsFollowUp({ rating: 2 }), true);
  assert.strictEqual(fb.needsFollowUp({ rating: 3 }), false);
  assert.strictEqual(fb.needsFollowUp({ rating: null, comments: 'x' }), false);
  assert.strictEqual(fb.needsFollowUp({ rating: 5, wantsContact: true }), true);
  assert.strictEqual(fb.awaitingFollowUp({ rating: 1, status: 'reviewed' }), true, 'reviewing is not following up');
  assert.strictEqual(fb.awaitingFollowUp({ rating: 1, status: 'followed_up' }), false);
});

test('recording a follow-up needs a note; status must be known', () => {
  assert.strictEqual(fb.checkUpdate({ status: 'followed_up' }).code, 'FEEDBACK_NOTE_REQUIRED');
  assert.strictEqual(fb.checkUpdate({ status: 'followed_up', note: '   ' }).code, 'FEEDBACK_NOTE_REQUIRED');
  assert.strictEqual(fb.checkUpdate({ status: 'closed' }).code, 'FEEDBACK_BAD_STATUS');
  const ok = fb.checkUpdate({ status: 'followed_up', note: 'Called, apologized' }, { id: 'u1', name: 'Marjorie' }, new Date('2026-12-08T15:00:00Z'));
  assert.strictEqual(ok.ok, true);
  const row = fb.applyUpdate({ id: 'f1', rating: 1, status: 'new' }, ok.patch);
  assert.strictEqual(row.status, 'followed_up');
  assert.strictEqual(row.followUpNote, 'Called, apologized');
  assert.deepStrictEqual(row.history.map(h => h.by.name), ['Marjorie']);
  const again = fb.applyUpdate(row, fb.checkUpdate({ status: 'followed_up', note: 'Second call' }, { id: 'u2', name: 'Bianca' }).patch);
  assert.strictEqual(again.history.length, 2, 'history keeps every step');
});

test('the office list puts anything awaiting follow-up first, then newest', () => {
  const rows = [
    { id: 'a', at: '2026-12-01T10:00:00Z', rating: 5 },
    { id: 'b', at: '2026-12-02T10:00:00Z', rating: 4 },
    { id: 'c', at: '2026-11-30T10:00:00Z', rating: 1 },
    { id: 'd', at: '2026-12-03T10:00:00Z', rating: 2, status: 'followed_up' },
  ];
  assert.deepStrictEqual(fb.sortForOffice(rows).map(r => r.id), ['c', 'd', 'b', 'a']);
  const s = fb.summarize(rows.map(r => Object.assign({ src: r.id === 'a' ? 'dec-2026' : '' }, r)));
  assert.strictEqual(s.all.count, 4);
  assert.strictEqual(s.all.averageRating, 3);
  assert.strictEqual(s.all.awaitingFollowUp, 1);
  assert.deepStrictEqual(s.bySource.map(b => [b.src, b.count]), [['', 3], ['dec-2026', 1]]);
});

test('writes to the website form lists go one at a time', () => {
  const src = server();
  assert.ok(/let websiteFormChain = Promise\.resolve\(\)/.test(src));
  const post = src.match(/app\.post\('\/api\/website\/feedback'[\s\S]*?\n\}\);/)[0];
  assert.ok(/withWebsiteFormLock\(async \(\) => \{\s*const rows = \(await db\.get\('website_feedback'\)\)/.test(post), 'the feedback POST writes inside the lock');
  const contact = src.match(/app\.post\('\/api\/website\/contact'[\s\S]*?\n\}\);/)[0];
  assert.ok(/withWebsiteFormLock\(async \(\) => \{\s*const rows = \(await db\.get\('website_contact_messages'\)\)/.test(contact), 'the contact POST writes inside the lock');
  const put = src.match(/app\.put\('\/api\/gfc\/admin\/website-feedback\/:id'[\s\S]*?\n\}\);/)[0];
  assert.ok(/withWebsiteFormLock/.test(put), 'the office update writes inside the lock');
  // No other writer of these lists outside the lock.
  const writes = src.match(/db\.set\('website_feedback'/g) || [];
  assert.strictEqual(writes.length, 2);
});

test('concurrent submissions through the lock lose nothing', async () => {
  // The same chain the server uses, against a store whose read and write are
  // separated by a pause, which is when an unlocked write loses a row.
  let chain = Promise.resolve();
  const lock = (fn) => { const run = chain.then(fn, fn); chain = run.catch(() => {}); return run; };
  let stored = [];
  const get = async () => { await new Promise(r => setTimeout(r, 2)); return stored.slice(); };
  const set = async (v) => { await new Promise(r => setTimeout(r, 2)); stored = v; };
  await Promise.all(Array.from({ length: 40 }, (_, i) => lock(async () => { const rows = await get(); rows.push(i); await set(rows); })));
  assert.strictEqual(stored.length, 40);
  // And without it, rows are lost: the test can tell the two apart.
  stored = [];
  await Promise.all(Array.from({ length: 40 }, (_, i) => (async () => { const rows = await get(); rows.push(i); await set(rows); })()));
  assert.ok(stored.length < 40);
});

test('the office list is gated to the Clients module and audited', () => {
  const src = server();
  assert.ok(/app\.get\('\/api\/gfc\/admin\/website-feedback', authenticateToken, requireFeedbackStaff/.test(src));
  assert.ok(/app\.put\('\/api\/gfc\/admin\/website-feedback\/:id', authenticateToken, requireFeedbackStaff/.test(src));
  assert.ok(/hasModule\(req\.user, 'clients'\)/.test(src.match(/const requireFeedbackStaff[\s\S]*?\n\};/)[0]));
  assert.ok(/'website_feedback_list_viewed'/.test(src));
});

test('a flagged response says so in the office email and links to the list', () => {
  const post = server().match(/app\.post\('\/api\/website\/feedback'[\s\S]*?\n\}\);/)[0];
  assert.ok(/'Needs follow-up: '/.test(post));
  assert.ok(/appLinks\.PATHS\.FEEDBACK/.test(post));
  assert.strictEqual(require('../appLinks').PATHS.FEEDBACK, '/clients?tab=feedback');
  const fields = fb.officeFields(fb.normalize({ who: 'patient', rating: 1, src: 'dec-2026' }).row);
  assert.deepStrictEqual(fields.find(f => f.label === 'Needs follow-up').value, 'Yes');
  assert.deepStrictEqual(fields.find(f => f.label === 'Sent from').value, 'dec-2026');
});

test('the Clients page has a Feedback tab for the office, with no instructional text', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-enrollment.html'), 'utf8');
  assert.ok(html.includes("['feedback', 'Feedback']"));
  assert.ok(html.includes("{tab === 'feedback' && office && <FeedbackPanel />}"));
  const panel = html.match(/const FeedbackPanel = \(\) => \{[\s\S]*?\n    \};\n/)[0];
  assert.ok(!/<p className="text-sm text-gray-500/.test(panel), 'no explainer paragraph on a staff view');
  assert.ok(panel.includes("api.websiteFeedback()"));
});

test('seminar link: its own path and redirect, an attendee option, and no "where were you seen" for it', () => {
  const html = page();
  assert.strictEqual(website.PAGES['/feedback/seminar'], 'feedback.html');
  assert.deepStrictEqual(website.resolveRedirect('/seminar/feedback'), { app: false, to: '/feedback/seminar' });
  assert.strictEqual(fb.WHO.seminar, 'Seminar or event attendee');
  assert.ok(html.includes('value="seminar"'));
  const js = page().match(/<script>\(function\(\)\{var f=document\.getElementById\('gfc-feedback'\)[\s\S]*?<\/script>/)[0];
  assert.ok(/\\\/seminar\\\/\?\$/.test(js), 'the seminar path presets the attendee option');
  assert.ok(js.includes("where.hidden=sem"), 'the location question hides for a seminar attendee');
  assert.ok(js.includes("location:picked('who')==='seminar'?'':"), 'a seminar response never carries a visit location');
  const out = fb.normalize({ who: 'seminar', rating: 5, comments: 'Great talk', src: 'sanford-dec-2026' });
  assert.ok(out.ok);
  assert.strictEqual(out.row.who, 'seminar');
  assert.strictEqual(out.row.src, 'sanford-dec-2026');
});

// Staff bios on About and testimonials on Home, chosen in the Admin Hub
// (owner, 2026-12-10). The rules in websiteShowcase.js, the permission the
// feedback form now asks for, and the real routers over HTTP.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const sc = require('../websiteShowcase');
const fb = require('../websiteFeedback');
const website = require('../website');
const createRoutes = require('../routes/websiteShowcase');

const NOW = new Date('2026-12-10T12:00:00Z');
const signed = (over = {}) => Object.assign({
  id: 'r1', who: 'family', rating: 5, comments: 'They noticed her.\n\nThank you.', publishOk: true, displayName: 'Ada B.',
  publishConsent: sc.consentRecord('Ada Bell', '2026-12-01T00:00:00Z'),
}, over);

test('a veteran who gave permission can be shown, and never with a name', () => {
  const vet = signed({ who: 'veteran', displayName: 'Vic V.', publishConsent: undefined });
  assert.ok(sc.testimonialEligibility(vet, NOW).ok, 'the earlier checkbox is enough, since no name is shown');
  assert.strictEqual(sc.testimonialEligibility(signed({ who: 'veteran', publishOk: false }), NOW).code, 'NO_PERMISSION');
  const pub = sc.publicTestimonial(vet);
  assert.strictEqual(pub.name, 'Anonymous');
  assert.strictEqual(pub.who, 'Veteran');
  // An exam-program link tag is treated as a veteran whatever was picked.
  for (const src of ['ves', 'dec-ves-2026', 'mde4vets', 'loyal-source', 'va-exam']) {
    const p = sc.publicTestimonial(signed({ who: 'patient', src }));
    assert.strictEqual(p.name, 'Anonymous', src);
    assert.strictEqual(p.who, 'Veteran', src);
  }
  assert.strictEqual(sc.publicTestimonial(signed({ src: 'dec-2026-patients' })).name, 'Ada B.');
  const html = sc.renderTestimonialCards([pub]);
  assert.ok(!html.includes('Vic'), 'the veteran name never reaches the page');
});

test('the form takes permission from a veteran but always as Anonymous', () => {
  const out = fb.normalize({ who: 'veteran', rating: 5, comments: 'x', publishOk: true, nameAs: 'first_initial', firstName: 'Vic', lastName: 'Vale', consentName: 'Vic Vale' });
  assert.strictEqual(out.row.publishOk, true);
  assert.strictEqual(out.row.nameAs, 'anonymous');
  assert.strictEqual(out.row.displayName, 'Anonymous');
});

test('seminar feedback goes in the seminar section, not the family stories', () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'home.html'), 'utf8');
  assert.ok(home.includes('id="ltc-seminars"'));
  assert.ok(home.includes('/wp-content/gfc-seminars/ltc-seminar-flyers.webp'));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'website', 'static', 'wp-content', 'gfc-seminars', 'ltc-seminar-flyers.webp')));
  assert.ok(!/wellness exam/i.test(home.slice(home.indexOf('id="ltc-seminars"'), home.indexOf('id="how-it-works"'))));
  const sem = sc.publicTestimonial(signed({ id: 's1', who: 'seminar', comments: 'Very helpful session.', publishConsent: undefined }));
  const fam = sc.publicTestimonial(signed({ id: 'f1' }));
  const out = sc.decorateHome(home, [sem, fam]);
  const ltc = out.slice(out.indexOf('id="ltc-seminars"'), out.indexOf('id="how-it-works"'));
  const stories = out.slice(out.indexOf('<section class="stories"'));
  assert.ok(ltc.includes('data-testimonial="s1"') && !ltc.includes('data-testimonial="f1"'));
  assert.ok(stories.includes('data-testimonial="f1"') && !stories.includes('data-testimonial="s1"'));
  assert.ok(!sc.decorateHome(home, []).includes('class="ltcs-quotes"'), 'no empty quotes block');
});

test('patients and families need the signed permission; partners do not', () => {
  const old = signed({ publishConsent: undefined });
  assert.strictEqual(sc.testimonialEligibility(old, NOW).code, 'NEEDS_SIGNED_PERMISSION');
  assert.strictEqual(sc.testimonialEligibility(Object.assign({}, old, { who: 'patient' }), NOW).code, 'NEEDS_SIGNED_PERMISSION');
  assert.ok(sc.testimonialEligibility(Object.assign({}, old, { who: 'partner' }), NOW).ok);
  assert.ok(sc.testimonialEligibility(Object.assign({}, old, { who: 'seminar' }), NOW).ok);
  assert.ok(sc.testimonialEligibility(signed(), NOW).ok);
});

test('no permission, no words, withdrawn or expired: not shown', () => {
  assert.strictEqual(sc.testimonialEligibility(signed({ publishOk: false }), NOW).code, 'NO_PERMISSION');
  assert.strictEqual(sc.testimonialEligibility(signed({ comments: '  ' }), NOW).code, 'NO_COMMENTS');
  assert.strictEqual(sc.testimonialEligibility(signed({ consentWithdrawnAt: '2026-12-05' }), NOW).code, 'WITHDRAWN');
  assert.strictEqual(sc.testimonialEligibility(signed(), new Date('2029-12-02T00:00:00Z')).code, 'EXPIRED');
});

test('the permission needs a typed name and is stored with its exact words and a 3-year end', () => {
  assert.strictEqual(fb.normalize({ who: 'family', rating: 5, publishOk: true }).code, 'FEEDBACK_INCOMPLETE');
  assert.strictEqual(fb.normalize({ who: 'family', rating: 5, publishOk: true, consentName: 'Ada Bell' }).ok, true);
  const c = sc.consentRecord('Ada Bell', '2026-12-10T15:00:00.000Z');
  assert.strictEqual(c.version, 2);
  assert.strictEqual(c.expiresAt, '2029-12-10T15:00:00.000Z');
  assert.ok(/withdraw/.test(c.detail) && /does not depend/.test(c.detail) && /three years/.test(c.detail));
  const page = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'feedback.html'), 'utf8');
  assert.ok(page.includes(sc.CONSENT_TEXT.checkbox), 'the form shows the stored checkbox words');
  assert.ok(page.includes(sc.CONSENT_TEXT.detail), 'the form shows the stored detail words');
  assert.ok(page.includes('name="consentName"'));
});

test('a testimonial is quoted word for word, escaped, and a script cannot run', () => {
  const html = sc.renderTestimonialCards([sc.publicTestimonial(signed({ comments: 'Great <script>alert(1)</script> & kind' }))]);
  assert.ok(html.includes('Great &lt;script&gt;alert(1)&lt;/script&gt; &amp; kind'));
  assert.ok(!html.includes('<script>'));
  const two = sc.renderTestimonialCards([sc.publicTestimonial(signed())]);
  assert.ok(two.includes('<p>They noticed her.</p><p>Thank you.</p>'));
  assert.ok(two.includes('Family member'));
  const pub = sc.publicTestimonial(signed({ email: 'a@b.c', phone: '1', firstName: 'Ada', lastName: 'Bell' }));
  assert.deepStrictEqual(Object.keys(pub).sort(), ['id', 'name', 'quote', 'rating', 'seminar', 'who']);
});

test('home page: cards join the stories, and the Google link becomes the feedback form', () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'home.html'), 'utf8');
  const out = sc.injectTestimonials(home, [sc.publicTestimonial(signed())]);
  const s = out.indexOf('<section class="stories"'), e = out.indexOf('</section>', s);
  const sec = out.slice(s, e);
  assert.ok(sec.includes('data-testimonial="r1"'));
  assert.ok(sec.indexOf('data-testimonial="r1"') < sec.indexOf('stories-foot'));
  assert.ok(sec.includes('<strong>Florence</strong>'), 'the existing stories stay');
  assert.ok(!sec.includes('maps.app.goo.gl'), 'no link to the suspended Google profile');
  assert.ok(sec.includes('href="/feedback"'));
});

test('about page: the team goes after Leadership and before Values; leadership is recognised', () => {
  const about = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'about.html'), 'utf8');
  const out = sc.injectTeam(about, [{ publicId: 'abc123abc123abc123abc123', name: 'Kathryn Strickland', title: 'FNP-C', bio: 'Hi <b>there</b>', hasPhoto: true }]);
  const team = out.indexOf('id="our-team"');
  assert.ok(team > out.indexOf('ab-founders-section') && team < out.indexOf('<section class="ab-values"'));
  assert.ok(out.includes('/api/website/team-photo/abc123abc123abc123abc123'));
  assert.ok(out.includes('Hi &lt;b&gt;there&lt;/b&gt;'));
  assert.strictEqual(sc.injectTeam(about, []), about, 'no published bios, no section');
  const names = sc.leadershipNames(about);
  assert.strictEqual(names.length, 4);
  assert.ok(sc.isLeadership('Bianca Ume', names));
  assert.ok(sc.isLeadership('Bethel Godwins', names));
  assert.ok(sc.isLeadership('Dr. Dinesh Gandhi', names));
  assert.ok(!sc.isLeadership('Kathryn Strickland', names));
});

// ---- the routes, over HTTP, with a memory store --------------------------------
function harness() {
  const store = {
    staff_profiles: {
      u1: { title: 'Family Nurse Practitioner', bio: 'First bio.', headshotFileId: 'drive-1', headshotMime: 'image/png' },
      u2: { title: 'CEO', bio: 'Leader.' },
    },
    website_feedback: [
      signed({ id: 'f-ok' }),
      signed({ id: 'f-vet', who: 'veteran' }),
      signed({ id: 'f-old', publishConsent: undefined }),
      Object.assign(signed({ id: 'f-partner', who: 'partner' }), { publishConsent: undefined }),
      signed({ id: 'f-no', publishOk: false }),
    ],
  };
  const db = { get: async k => JSON.parse(JSON.stringify(store[k] === undefined ? null : store[k])), set: async (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const users = [
    { id: 'admin', role: 'admin', accountType: 'admin', name: 'Super Admin' },
    { id: 'u1', role: 'user', accountType: 'provider', name: 'Kathryn Strickland' },
    { id: 'u2', role: 'user', accountType: 'manager', name: 'Bianca Ume' },
    { id: 'mgr', role: 'user', accountType: 'manager', name: 'A Manager' },
  ];
  const authenticateToken = (req, res, next) => { req.user = users.find(u => u.id === req.headers['x-user']); return req.user ? next() : res.status(401).end(); };
  const router = createRoutes({
    db, logActivity: async () => {}, authenticateToken, getUsers: async () => users,
    drive: { downloadFileBuffer: async id => Buffer.from('PNG-' + id) },
    isSuperAdmin: u => u.role === 'admin',
  });
  const app = express();
  app.use(express.json());
  website.setSectionLoader(router.loadSections);
  app.use(website.siteHostRouter());
  app.use(router);
  return new Promise(r => { const s = app.listen(0, () => r({ s, store, router })); });
}
function call(server, method, p, { user, body, host } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({ port: server.address().port, path: p, method, headers: Object.assign({ host: host || 'app.test' }, user ? { 'x-user': user } : {}, data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {}) }, res => {
      let b = ''; res.on('data', c => { b += c; }); res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (e) { /* html */ } resolve({ status: res.statusCode, body: b, json: j, headers: res.headers }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

test('only the Super Admin manages the website', async () => {
  const { s } = await harness();
  try {
    assert.strictEqual((await call(s, 'GET', '/api/gfc/admin/website', { user: 'mgr' })).status, 403);
    assert.strictEqual((await call(s, 'PUT', '/api/gfc/admin/website/team/u1', { user: 'mgr', body: { published: true } })).status, 403);
    assert.strictEqual((await call(s, 'PUT', '/api/gfc/admin/website/testimonials/f-ok', { user: 'mgr', body: { published: true } })).status, 403);
    const r = await call(s, 'GET', '/api/gfc/admin/website', { user: 'admin' });
    assert.strictEqual(r.status, 200);
    const kat = r.json.team.find(m => m.id === 'u1');
    assert.strictEqual(kat.published, false);
    assert.strictEqual(r.json.team.find(m => m.id === 'u2').leadership, true);
    assert.ok(!r.json.testimonials.some(t => t.id === 'f-no'), 'no permission, not listed');
    const vet = r.json.testimonials.find(t => t.id === 'f-vet');
    assert.strictEqual(vet.eligible, true);
    assert.ok(/^Anonymous · Veteran$/.test(vet.shownAs), vet.shownAs);
  } finally { s.close(); }
});

test('publish a bio: a snapshot reaches the About page with its photo; a later edit waits', async () => {
  const { s, store, router } = await harness();
  try {
    let r = await call(s, 'PUT', '/api/gfc/admin/website/team/u2', { user: 'admin', body: { published: true } });
    assert.strictEqual(r.json.code, 'WEBSITE_ALREADY_LEADERSHIP');
    r = await call(s, 'PUT', '/api/gfc/admin/website/team/u1', { user: 'admin', body: { published: true } });
    assert.strictEqual(r.status, 200);
    const pid = store.staff_profiles.u1.website.publicId;
    assert.ok(/^[a-f0-9]{24}$/.test(pid));
    let page = await call(s, 'GET', '/about', { host: 'godwinsfamilycarellc.com' });
    assert.ok(page.body.includes('Kathryn Strickland') && page.body.includes('First bio.'));
    const photo = await call(s, 'GET', `/api/website/team-photo/${pid}`, { host: 'godwinsfamilycarellc.com' });
    assert.strictEqual(photo.status, 200);
    assert.strictEqual(photo.headers['content-type'], 'image/png');
    assert.strictEqual((await call(s, 'GET', '/api/website/team-photo/u1', { host: 'godwinsfamilycarellc.com' })).status, 404, 'never by user id');
    // The staff member edits; the public page keeps the published words.
    store.staff_profiles.u1.bio = 'Edited, not approved.';
    router.clearCache();
    page = await call(s, 'GET', '/about', { host: 'godwinsfamilycarellc.com' });
    assert.ok(page.body.includes('First bio.') && !page.body.includes('Edited, not approved.'));
    const list = await call(s, 'GET', '/api/gfc/admin/website', { user: 'admin' });
    assert.strictEqual(list.json.team.find(m => m.id === 'u1').changedSincePublished, true);
    await call(s, 'PUT', '/api/gfc/admin/website/team/u1', { user: 'admin', body: { published: true } });
    assert.strictEqual(store.staff_profiles.u1.website.publicId, pid, 'the photo address stays stable');
    page = await call(s, 'GET', '/about', { host: 'godwinsfamilycarellc.com' });
    assert.ok(page.body.includes('Edited, not approved.'));
    await call(s, 'PUT', '/api/gfc/admin/website/team/u1', { user: 'admin', body: { published: false } });
    page = await call(s, 'GET', '/about', { host: 'godwinsfamilycarellc.com' });
    assert.ok(!page.body.includes('id="our-team"'));
    assert.strictEqual((await call(s, 'GET', `/api/website/team-photo/${pid}`, { host: 'godwinsfamilycarellc.com' })).status, 404, 'removed, photo gone');
  } finally { s.close(); }
});

test('testimonials: only eligible ones can be shown, and they reach the Home page', async () => {
  const { s } = await harness();
  try {
    assert.strictEqual((await call(s, 'PUT', '/api/gfc/admin/website/testimonials/f-vet', { user: 'admin', body: { published: true } })).status, 200);
    assert.strictEqual((await call(s, 'PUT', '/api/gfc/admin/website/testimonials/f-old', { user: 'admin', body: { published: true } })).json.code, 'NEEDS_SIGNED_PERMISSION');
    assert.strictEqual((await call(s, 'PUT', '/api/gfc/admin/website/testimonials/f-ok', { user: 'admin', body: { published: true } })).status, 200);
    let home = await call(s, 'GET', '/', { host: 'godwinsfamilycarellc.com' });
    assert.ok(home.body.includes('data-testimonial="f-ok"'));
    assert.ok(home.body.includes('They noticed her.'));
    assert.ok(!home.body.includes('Ada Bell'), 'the signed name is never public');
    assert.ok(home.body.includes('data-testimonial="f-vet"') && home.body.includes('Veteran'));
    await call(s, 'PUT', '/api/gfc/admin/website/testimonials/f-ok', { user: 'admin', body: { published: false } });
    home = await call(s, 'GET', '/', { host: 'godwinsfamilycarellc.com' });
    assert.ok(!home.body.includes('data-testimonial="f-ok"'));
  } finally { s.close(); }
});

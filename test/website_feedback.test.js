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
  assert.strictEqual(fb.normalize({ who: 'patient', rating: 5, firstName: 'Ada', lastName: 'bell', publishOk: true }).row.displayName, 'Ada B.');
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

test('the page posts to the app, has a veteran path, and asks for no health details', () => {
  const html = page();
  assert.strictEqual(website.PAGES['/feedback'], 'feedback.html');
  assert.strictEqual(website.PAGES['/feedback/veterans'], 'feedback.html');
  assert.ok(html.includes("fetch('/api/website/feedback'"));
  assert.ok(html.includes('value="veteran"'));
  assert.ok(/not sent to the VA/.test(html));
  assert.ok(/leave out medical details/i.test(html));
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

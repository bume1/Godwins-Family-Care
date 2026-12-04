// The public website, served by the app (owner, 2026-11-29). These tests drive
// the real routers over HTTP and read the shipped page files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const website = require('../website');

const PAGES_DIR = path.join(__dirname, '..', 'website', 'pages');
const pageFiles = () => Object.values(website.PAGES).map(f => [f, fs.readFileSync(path.join(PAGES_DIR, f), 'utf8')]);

function serve() {
  const app = express();
  app.use(website.siteHostRouter());
  app.use(website.PREVIEW, website.previewRouter());
  app.post('/api/website/contact', (req, res) => res.json({ reached: 'contact' }));
  app.post('/api/website/feedback', (req, res) => res.json({ reached: 'feedback' }));
  app.get('/', (req, res) => res.send('APP LOGIN'));
  return new Promise(r => { const s = app.listen(0, () => r(s)); });
}
function get(server, p, host, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ port: server.address().port, path: p, method, headers: { host } }, res => {
      let body = ''; res.on('data', c => { body += c; }); res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
    });
    req.on('error', reject); req.end();
  });
}
const SITE = 'godwinsfamilycarellc.com';
const APP = 'app.godwinsfamilycarellc.com';

test('every page in the tree has a file', () => {
  for (const [p, f] of Object.entries(website.PAGES)) {
    assert.ok(fs.existsSync(path.join(PAGES_DIR, f)), `${p} -> ${f} missing`);
  }
  assert.ok(Object.keys(website.PAGES).length >= 19);
});

test('every link inside a page resolves to a page, a redirect, an anchor or the app', () => {
  const bad = [];
  for (const [f, html] of pageFiles()) {
    for (const m of html.matchAll(/<a\b[^>]*\bhref=(["'])(.*?)\1/gi)) {
      let href = m[2];
      if (/^(mailto:|tel:|#|javascript:|sms:)/i.test(href)) continue;
      if (/^https?:\/\//i.test(href)) {
        const u = new URL(href);
        if (u.hostname !== SITE && u.hostname !== 'www.' + SITE) continue; // another site, or the app
        href = u.pathname;
      }
      if (!href.startsWith('/')) continue;
      const p = href.split(/[?#]/)[0];
      if (p.startsWith('/wp-content/')) continue;
      const t = p.length > 1 ? p.replace(/\/+$/, '') : p;
      if (website.PAGES[t] || website.resolveRedirect(p)) continue;
      bad.push(`${f}: ${m[2]}`);
    }
  }
  assert.deepStrictEqual([...new Set(bad)], []);
});

test('nothing from WordPress, Cloudflare or the old numbers is left in a page', () => {
  for (const [f, html] of pageFiles()) {
    assert.ok(!/567-?5855|5675855/.test(html), `${f}: old phone`);
    assert.ok(!/godwinsfamilycarellc@gmail\.com/i.test(html), `${f}: gmail`);
    assert.ok(!/@godwinsfamilycare\.com/i.test(html), `${f}: domain typo`);
    assert.ok(!/cdn-cgi/i.test(html), `${f}: cloudflare`);
    assert.ok(!/back soon/i.test(html), `${f}: downtime notice`);
    assert.ok(!/cf-fonts|GTM-XXXXXXX|wp-emoji-settings/.test(html), `${f}: cloudflare fonts, placeholder tag manager or emoji loader`);
    assert.ok(!/(href|src|action)=["'][^"']*(xmlrpc\.php|\/wp-json)/i.test(html), `${f}: wp api link`);
  }
});

test('every page has real content, not just a title', () => {
  for (const [f, html] of pageFiles()) {
    const main = (html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/g, '').match(/<main[\s\S]*?<\/main>/) || [html.replace(/<header[\s\S]*?<\/header>|<footer[\s\S]*?<\/footer>/g, '')])[0];
    const text = main.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    assert.ok(text.length > 150, `${f}: only ${text.length} characters of content`);
    assert.ok(!/<\?php/.test(html), `${f}: PHP left in the page`);
  }
});

test('the contact page posts to the app', () => {
  const html = fs.readFileSync(path.join(PAGES_DIR, website.PAGES['/contact']), 'utf8');
  assert.ok(html.includes('/api/website/contact'));
});

test('on the website host: pages, redirects, gone paths, and everything else to the app', async () => {
  const s = await serve();
  try {
    let r = await get(s, '/', SITE);
    assert.strictEqual(r.status, 200); assert.ok(!r.body.includes('APP LOGIN'));
    r = await get(s, '/careers/lpn', 'www.' + SITE);
    assert.strictEqual(r.status, 200);
    r = await get(s, '/about/', SITE);
    assert.strictEqual(r.status, 301); assert.strictEqual(r.location, '/about');
    r = await get(s, '/lpn/?utm=x', SITE);
    assert.strictEqual(r.status, 301); assert.strictEqual(r.location, '/careers/lpn?utm=x');
    r = await get(s, '/assessment-and-intake-form/', SITE);
    assert.strictEqual(r.status, 301); assert.match(r.location, /^https:\/\/app\.godwinsfamilycarellc\.com\/assessment$/);
    r = await get(s, '/how-it-works/', SITE);
    assert.strictEqual(r.location, '/#how-it-works');
    r = await get(s, '/xmlrpc.php', SITE, 'POST');
    assert.strictEqual(r.status, 410);
    r = await get(s, '/portal', SITE);
    assert.strictEqual(r.status, 301); assert.strictEqual(r.location, 'https://app.godwinsfamilycarellc.com/portal');
    r = await get(s, '/api/website/contact', SITE, 'POST');
    assert.strictEqual(r.body, JSON.stringify({ reached: 'contact' }));
    r = await get(s, '/api/website/feedback', SITE, 'POST');
    assert.strictEqual(r.body, JSON.stringify({ reached: 'feedback' }));
    r = await get(s, '/feedback/veterans', SITE);
    assert.strictEqual(r.status, 200);
  } finally { s.close(); }
});

test('on the app host nothing changes, and the site is previewable under /site', async () => {
  const s = await serve();
  try {
    let r = await get(s, '/', APP);
    assert.strictEqual(r.body, 'APP LOGIN');
    r = await get(s, '/site/about', APP);
    assert.strictEqual(r.status, 200);
    assert.ok(r.body.includes('href="/site/'), 'links are prefixed in the preview');
    assert.ok(!/(href|src)="\/wp-content/.test(r.body), 'assets are prefixed in the preview');
    r = await get(s, '/site/lpn', APP);
    assert.strictEqual(r.status, 302); assert.strictEqual(r.location, '/site/careers/lpn');
    r = await get(s, '/site/nope', APP);
    assert.strictEqual(r.status, 404);
  } finally { s.close(); }
});

test('the preview never prefixes an API call', () => {
  const out = website.toPreview('<form action="/api/website/contact"></form><a href="/about">x</a>');
  assert.ok(out.includes('action="/api/website/contact"'));
  assert.ok(out.includes('href="/site/about"'));
});

test('the media fetch reads a manifest of upload paths only', () => {
  const lines = fs.readFileSync(path.join(__dirname, '..', 'website', 'media-manifest.txt'), 'utf8').split('\n').filter(Boolean);
  assert.ok(lines.length > 0);
  for (const l of lines) assert.match(l, /^\/wp-content\/uploads\/[^*\s]+$/);
});

test('every upload a page links to is in the media manifest', () => {
  // The fetch copies only what the manifest lists. A page linking an upload
  // the manifest leaves out breaks the day the domain moves (the Elementor
  // stylesheets were missed this way, 2026-11-29).
  const root = path.join(__dirname, '..', 'website');
  const listed = new Set(fs.readFileSync(path.join(root, 'media-manifest.txt'), 'utf8').split('\n').map(s => s.trim()));
  const missing = new Set();
  for (const f of fs.readdirSync(path.join(root, 'pages')).filter(n => n.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(root, 'pages', f), 'utf8');
    for (const m of html.matchAll(/\/wp-content\/uploads\/[^"' )?&*]+/g)) {
      const p = m[0].replace(/[.,]$/, '');
      if (!listed.has(p)) missing.add(p);
    }
  }
  assert.deepStrictEqual([...missing], []);
});

test('the website router is mounted before the app login at /', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const mount = src.indexOf('app.use(website.siteHostRouter())');
  const root = src.indexOf("app.get('/', (req, res) => {");
  assert.ok(mount > 0 && root > mount);
});

test('every team headshot the About page links to is committed in the repo', () => {
  // Team photos live in website/static/wp-content/gfc-team (committed), not in
  // uploads, which is fetched from the old site and would not have them.
  const html = fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'about.html'), 'utf8');
  const shots = [...html.matchAll(/\/wp-content\/gfc-team\/[a-z0-9-]+\.webp/g)].map(m => m[0]);
  assert.ok(shots.length >= 2, 'About page links the team headshots');
  for (const s of shots) assert.ok(fs.existsSync(path.join(__dirname, '..', 'website', 'static', s)), s + ' is missing');
  assert.doesNotMatch(html, /Headshot — pending photo/);
});

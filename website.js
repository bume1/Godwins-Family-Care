// ============================================================================
// website.js — the public website (godwinsfamilycarellc.com), served by the
// app instead of WordPress on Bluehost (owner, 2026-11-29).
//
// WHAT IS HERE. Every public page as it rendered on the live site the night
// it moved, rewritten so it no longer needs WordPress: links point at the new
// page tree, Cloudflare's email scrambling is decoded, the "we'll be back
// soon" notice is gone, and the site's CSS and JS are served from
// website/static at the same /wp-content and /wp-includes paths. Images,
// video and PDFs (website/static/wp-content/uploads) are fetched by
// scripts/fetch_website_media.js, which must run BEFORE the domain moves,
// because after the move the old copy is unreachable.
//
// WHERE IT ANSWERS.
//   - On the website host (godwinsfamilycarellc.com, www.): the site at the
//     root. Old WordPress links redirect (301) to their new place, and any
//     path that is not part of the site goes to the app host, so a stray
//     /portal or /login link still lands somewhere that works.
//   - On the app host: a preview of the whole site under /site, so it can be
//     checked before DNS changes. Nothing else on the app host changes.
//
// The page tree and the redirect map are declared once, below, and the test
// (test/website.test.js) checks every page link resolves.
// ============================================================================
const fs = require('fs');
const path = require('path');
const express = require('express');

const ROOT = path.join(__dirname, 'website');
const PAGES_DIR = path.join(ROOT, 'pages');
const STATIC_DIR = path.join(ROOT, 'static');
const LIVE_ORIGIN = 'https://godwinsfamilycarellc.com';
const PREVIEW = '/site';

const SITE_HOSTS = new Set(
  String(process.env.WEBSITE_HOSTS || 'godwinsfamilycarellc.com,www.godwinsfamilycarellc.com')
    .split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
);
const APP_ORIGIN = (process.env.APP_BASE_URL || 'https://app.godwinsfamilycarellc.com').replace(/\/+$/, '');

// new path -> file in website/pages
const PAGES = JSON.parse(fs.readFileSync(path.join(PAGES_DIR, 'index.json'), 'utf8'));

// Old WordPress paths -> where they live now. A value starting with "app:"
// goes to the app host. Keys are compared without a trailing slash.
const REDIRECTS = Object.freeze({
  '/business-development-reps': '/careers/community-care-liaison',
  '/collaborating-physician': '/careers/collaborating-physician',
  '/lpn': '/careers/lpn',
  '/nurse-practitioner-behavioral': '/careers/nurse-practitioner-behavioral',
  '/caregiver-application': '/careers/apply',
  '/career-fair': '/careers/career-fair',
  '/careers/pca-students': '/careers/pca-student',
  '/careers/pca-non-students': '/careers/pca-experienced',
  '/visit-request-form': '/visit-request',
  '/how-it-works': '/#how-it-works',
  '/the-homecare-industry-trends': '/blog',
  '/closing-the-caregiving-gap-why-were-investing-in-the-next-generation-of-caregivers': '/blog/closing-the-caregiving-gap-why-were-investing-in-the-next-generation-of-caregivers',
  '/home': '/',
  '/feed': '/blog',
  '/comments/feed': '/blog',
  '/wp-admin': '/',
  '/wp-login.php': '/',
  '/market-research': '/',
  // Into the app.
  '/assessment-and-intake-form': 'app:/assessment',
  '/free-assessment': 'app:/assessment',
  '/assessment': 'app:/assessment',
  '/sales-portal': 'app:/sales',
  '/command-center': 'app:/',
  '/godwins-family-care-visit-log': 'app:/caregiver',
  '/gfc-upload': '/contact',
  '/review': '/feedback',
  '/reviews': '/feedback',
  '/veterans/feedback': '/feedback/veterans',
  '/seminar/feedback': '/feedback/seminar',
});

// WordPress machinery nobody should be able to find any more.
const GONE = [/^\/xmlrpc\.php$/, /^\/wp-json(\/|$)/, /^\/wp-admin\//, /^\/wp-cron\.php$/];

const trimSlash = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/';

function hostOf(req) {
  return String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
}
const isSiteHost = (req) => SITE_HOSTS.has(hostOf(req));

function resolveRedirect(p) {
  const t = REDIRECTS[trimSlash(p)];
  if (!t) return null;
  return t.startsWith('app:') ? { app: true, to: t.slice(4) } : { app: false, to: t };
}

const cache = new Map();
function readPage(file) {
  if (process.env.NODE_ENV === 'production' && cache.has(file)) return cache.get(file);
  const html = fs.readFileSync(path.join(PAGES_DIR, file), 'utf8');
  cache.set(file, html);
  return html;
}

// In the preview every root-relative link and asset gets the /site prefix,
// except links that already point at the app.
function toPreview(html) {
  return html.replace(/(href|src|action|srcset|content)=(["'])\/(?!\/)/g, `$1=$2${PREVIEW}/`)
    .replace(/(,\s*)\/wp-content\//g, `$1${PREVIEW}/wp-content/`)
    .replace(/url\((['"]?)\/wp-content\//g, `url($1${PREVIEW}/wp-content/`)
    .replace(/\\\/wp-(content|includes)\\\//g, `\\${PREVIEW}\\/wp-$1\\/`)
    .replace(new RegExp(`(["'])${PREVIEW}/api/`, 'g'), '$1/api/');
}

function staticHandler(prefix, preview) {
  const serve = express.static(STATIC_DIR, { index: false, fallthrough: true, maxAge: process.env.NODE_ENV === 'production' ? '7d' : 0 });
  return (req, res, next) => {
    serve(req, res, () => {
      // A missing image on the PREVIEW falls back to the old site while it is
      // still up, so the preview is complete before the media fetch has run.
      // On the real site there is no fallback: the old site will be gone.
      if (preview && req.path.startsWith('/wp-content/uploads/')) {
        return res.redirect(302, LIVE_ORIGIN + req.path);
      }
      res.status(404).type('text').send('Not found');
    });
  };
}

// ---- The Apply button, on every page (owner, 2026-12-03) ----------------
// "Make sure the apply button is available throughout all the pages." Added
// as the page is served rather than edited into twenty page files, so a page
// restored or rebuilt later still gets it. Where it goes:
//   - a careers page: the application, with that role already chosen;
//   - every other page: the caregiver application.
// Every open role applies through the app (phase two, 2026-12-04), so no
// page points at an email address any more.
// The application page itself gets no button: it IS the application.
const APPLY_PATH = '/careers/apply';
const APPLY_FOR_PAGE = Object.freeze({
  '/careers/pca-student': `${APPLY_PATH}?role=caregiver_student`,
  '/careers/pca-experienced': `${APPLY_PATH}?role=caregiver`,
  '/careers/lpn': `${APPLY_PATH}?role=lpn`,
  '/careers/nurse-practitioner': `${APPLY_PATH}?role=np_primary`,
  '/careers/nurse-practitioner-behavioral': `${APPLY_PATH}?role=pmhnp`,
  '/careers/collaborating-physician': `${APPLY_PATH}?role=collaborating_physician`,
  '/careers/community-care-liaison': `${APPLY_PATH}?role=liaison`
});
function applyHrefFor(pagePath) {
  return APPLY_FOR_PAGE[pagePath] || APPLY_PATH;
}
const escAttr = (v) => String(v).replace(/&(?!amp;|#|[a-z]+;)/g, '&amp;').replace(/"/g, '&quot;');
function withApplyButton(html, pagePath) {
  if (pagePath === APPLY_PATH || html.includes('id="gfc-apply-fab"')) return html;
  const href = applyHrefFor(pagePath);
  const btn = `<a id="gfc-apply-fab" href="${escAttr(href)}" aria-label="Apply to work at Godwins Family Care" style="position:fixed;right:16px;bottom:16px;z-index:99999;display:inline-flex;align-items:center;gap:8px;padding:13px 22px;border-radius:999px;background:#033D50;color:#fff;font:600 15px/1 'DM Sans',system-ui,sans-serif;text-decoration:none;border:2px solid #C9A44A;box-shadow:0 10px 24px -8px rgba(3,61,80,.55)">Apply now<span aria-hidden="true" style="color:#C9A44A">&rarr;</span></a>`;
  const at = html.lastIndexOf('</body>');
  return at >= 0 ? html.slice(0, at) + btn + html.slice(at) : html + btn;
}

// ---- Sections that come from the app (owner, 2026-12-10) -------------------
// Staff bios on About and testimonials on Home are chosen in the Admin Hub
// (websiteShowcase.js). server.js sets the loader; a failed load serves the
// page as written rather than failing it.
const showcase = require('./websiteShowcase');
let sectionLoader = null;
function setSectionLoader(fn) { sectionLoader = typeof fn === 'function' ? fn : null; }

async function sendPage(res, file, preview, pagePath) {
  let html = withApplyButton(readPage(file), pagePath || '');
  if (sectionLoader && (pagePath === '/' || pagePath === '/about')) {
    try { html = showcase.decorate(html, pagePath, await sectionLoader()); } catch (e) { /* page as written */ }
  }
  if (preview) html = toPreview(html);
  res.set('Cache-Control', 'no-cache');
  res.type('html').send(html);
}

// Mounted FIRST, before the app's own "/" route.
function siteHostRouter() {
  const assets = staticHandler('', false);
  return (req, res, next) => {
    if (!isSiteHost(req)) return next();
    const p = req.path;
    // The site's own forms post here; let the app routes handle them.
    if (p === '/api/website/contact' || p === '/api/website/feedback' || p === '/api/website/apply' || p === '/api/website/apply/options') return next();
    if (p.startsWith('/api/website/team-photo/')) return next();
    if (p.startsWith('/wp-content/') || p.startsWith('/wp-includes/')) return assets(req, res, next);
    if (GONE.some(rx => rx.test(p))) return res.status(410).type('text').send('Gone');
    const file = PAGES[trimSlash(p)];
    if (file && (req.method === 'GET' || req.method === 'HEAD')) {
      if (p !== '/' && p.endsWith('/')) return res.redirect(301, trimSlash(p) + qs(req));
      return sendPage(res, file, false, trimSlash(p)).catch(next);
    }
    const r = resolveRedirect(p);
    if (r) return res.redirect(301, (r.app ? APP_ORIGIN : '') + r.to + (r.to.includes('#') ? '' : qs(req)));
    // Anything else belongs to the app.
    return res.redirect(301, APP_ORIGIN + req.originalUrl);
  };
}

function qs(req) {
  const i = req.originalUrl.indexOf('?');
  return i >= 0 ? req.originalUrl.slice(i) : '';
}

// /site/* on any host: a preview of the website.
function previewRouter() {
  const router = express.Router();
  const assets = staticHandler(PREVIEW, true);
  router.use((req, res, next) => {
    const p = req.path;
    if (p.startsWith('/wp-content/') || p.startsWith('/wp-includes/')) return assets(req, res, next);
    const file = PAGES[trimSlash(p)];
    if (file) return sendPage(res, file, true, trimSlash(p)).catch(next);
    const r = resolveRedirect(p);
    if (r) return res.redirect(302, r.app ? r.to : PREVIEW + (r.to === '/' ? '' : r.to));
    res.status(404).type('text').send('Not a website page');
  });
  return router;
}

module.exports = { setSectionLoader, withApplyButton, applyHrefFor, APPLY_PATH, siteHostRouter, previewRouter, PAGES, REDIRECTS, SITE_HOSTS, resolveRedirect, toPreview, isSiteHost, PREVIEW };

// ============================================================================
// routes/websiteShowcase.js — the Admin Hub's Website page (owner,
// 2026-12-10): which staff bios go on the About page, and which feedback
// responses are quoted on the Home page. The rules are in websiteShowcase.js.
//
// The Super Admin decides what is public. Publishing a bio takes a snapshot,
// so a later edit in My GFC waits for the Super Admin before it is public.
// A testimonial is shown or hidden, never edited.
// ============================================================================
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const showcase = require('../websiteShowcase');
const deactivated = require('../deactivated');
const staffPortal = require('./staffPortal');

const PROFILES = 'staff_profiles';
const FEEDBACK = 'website_feedback';
const MAX_TESTIMONIALS = 6;
const CACHE_MS = 60 * 1000;

module.exports = function createWebsiteShowcaseRoutes(deps) {
  const { db, logActivity, authenticateToken, getUsers, drive, isSuperAdmin, withFeedbackLock } = deps;
  const router = express.Router();
  const lock = withFeedbackLock || (async (fn) => fn());
  const requireSuperAdmin = (req, res, next) => (req.user && isSuperAdmin(req.user) ? next()
    : res.status(403).json({ error: 'The Super Admin decides what goes on the website.', code: 'WEBSITE_SUPER_ADMIN_ONLY' }));

  const aboutHtml = () => { try { return fs.readFileSync(path.join(__dirname, '..', 'website', 'pages', 'about.html'), 'utf8'); } catch (e) { return ''; } };
  const profiles = async () => (await db.get(PROFILES)) || {};
  const feedbackRows = async () => ((await db.get(FEEDBACK)) || []).filter(Boolean);

  // ---- what the public pages read (cached a minute; cleared on any change) ----
  let cache = null;
  const clearCache = () => { cache = null; };
  async function loadSections() {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
    const users = await getUsers();
    const byId = new Map(users.map(u => [String(u.id), u]));
    const all = await profiles();
    const team = Object.entries(all)
      .map(([id, p]) => ({ id, p, u: byId.get(String(id)) }))
      .filter(x => x.p && x.p.website && x.p.website.published && x.u && deactivated.isActive(x.u))
      .sort((a, b) => (a.p.website.order || 0) - (b.p.website.order || 0) || String(a.u.name || '').localeCompare(String(b.u.name || '')))
      .map(x => showcase.publicTeamMember({
        publicId: x.p.website.publicId, name: x.u.name || '',
        title: x.p.website.title, bio: x.p.website.bio, hasPhoto: !!x.p.website.headshotFileId,
      }));
    const now = new Date();
    const testimonials = (await feedbackRows())
      .filter(r => r.website && r.website.published && showcase.testimonialEligibility(r, now).ok)
      .sort((a, b) => String(b.website.publishedAt || '').localeCompare(String(a.website.publishedAt || '')))
      .slice(0, MAX_TESTIMONIALS)
      .map(showcase.publicTestimonial);
    const data = { team, testimonials };
    cache = { at: Date.now(), data };
    return data;
  }

  // ---- the public headshot -----------------------------------------------------
  // Only a PUBLISHED snapshot's photo, found by its own random id (never a
  // user id). Kept in memory once read so a page view is not a Drive call.
  const photoCache = new Map();
  router.get('/api/website/team-photo/:publicId', async (req, res) => {
    const want = String(req.params.publicId || '');
    if (!/^[a-f0-9]{16,64}$/.test(want)) return res.status(404).type('text').send('Not found');
    const hit = Object.values(await profiles()).find(p => p && p.website && p.website.published && p.website.publicId === want && p.website.headshotFileId);
    if (!hit) return res.status(404).type('text').send('Not found');
    const key = hit.website.headshotFileId;
    try {
      let buf = photoCache.get(key);
      if (!buf) { buf = await drive.downloadFileBuffer(key); photoCache.set(key, buf); }
      res.set('Content-Type', hit.website.headshotMime || 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=3600');
      res.set('X-Content-Type-Options', 'nosniff');
      return res.send(buf);
    } catch (e) {
      return res.status(404).type('text').send('Not found');
    }
  });

  // ---- the Admin Hub's Website page --------------------------------------------
  router.get('/api/gfc/admin/website', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const leaders = showcase.leadershipNames(aboutHtml());
      const all = await profiles();
      const team = (await getUsers())
        .filter(u => staffPortal.audienceOf(u) && deactivated.isActive(u))
        .map(u => {
          const p = all[u.id] || {};
          const w = p.website || null;
          const hasDraft = !!(String(p.bio || '').trim() || p.headshotFileId);
          const changed = !!(w && w.published && (
            (w.title || '') !== (p.title || '') || (w.bio || '') !== (p.bio || '') || (w.headshotFileId || null) !== (p.headshotFileId || null)));
          return {
            id: u.id, name: u.name || u.email || '',
            title: p.title || '', bio: p.bio || '', hasHeadshot: !!p.headshotFileId, updatedAt: p.updatedAt || null,
            leadership: showcase.isLeadership(u.name, leaders),
            published: !!(w && w.published), publishedAt: w ? w.publishedAt || null : null,
            publishedBy: w ? w.publishedBy || null : null, order: w ? w.order || 0 : 0,
            changedSincePublished: changed, hasDraft,
          };
        })
        .filter(m => m.hasDraft || m.published)
        .sort((a, b) => (b.published - a.published) || (a.order - b.order) || a.name.localeCompare(b.name));
      const now = new Date();
      const testimonials = (await feedbackRows())
        .filter(r => r.publishOk === true || (r.website && r.website.published))
        .map(r => {
          const elig = showcase.testimonialEligibility(r, now);
          return {
            id: r.id, at: r.at, who: r.who, rating: r.rating || null, comments: r.comments || '',
            displayName: r.displayName || 'Anonymous', src: r.src || '',
            shownAs: (() => { const p = showcase.publicTestimonial(r); return [p.name, p.who].filter(Boolean).join(' · '); })(),
            placement: showcase.publicTestimonial(r).seminar ? 'seminars' : 'stories',
            eligible: elig.ok, reason: elig.ok ? '' : elig.reason, reasonCode: elig.ok ? '' : elig.code,
            consentVersion: r.publishConsent && r.publishConsent.version ? r.publishConsent.version : 1,
            consentSignedName: r.publishConsent ? r.publishConsent.signedName || '' : '',
            consentExpiresAt: r.publishConsent ? r.publishConsent.expiresAt || null : null,
            published: !!(r.website && r.website.published), publishedAt: r.website ? r.website.publishedAt || null : null,
          };
        })
        .sort((a, b) => (b.published - a.published) || (b.eligible - a.eligible) || String(b.at || '').localeCompare(String(a.at || '')));
      await logActivity(req.user.id, req.user.name, 'website_showcase_viewed', 'website', null, {});
      res.json({ team, testimonials, leadership: leaders, maxTestimonials: MAX_TESTIMONIALS });
    } catch (e) {
      console.error('Website showcase list error:', e);
      res.status(500).json({ error: 'Could not load the website content.' });
    }
  });

  router.put('/api/gfc/admin/website/team/:userId', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      const u = (await getUsers()).find(x => String(x.id) === String(req.params.userId) && staffPortal.audienceOf(x));
      if (!u) return res.status(404).json({ error: 'No such staff member.', code: 'STAFF_UNKNOWN' });
      const all = await profiles();
      const p = all[u.id] || {};
      const prev = p.website || {};
      let website;
      if (b.published === true) {
        if (showcase.isLeadership(u.name, showcase.leadershipNames(aboutHtml()))) {
          return res.status(409).json({ error: `${u.name} is already in the Leadership section of the About page.`, code: 'WEBSITE_ALREADY_LEADERSHIP' });
        }
        if (!String(p.bio || '').trim()) return res.status(400).json({ error: 'There is no bio to publish yet.', code: 'WEBSITE_NO_BIO' });
        website = {
          published: true,
          publicId: prev.publicId || crypto.randomBytes(12).toString('hex'),
          title: p.title || '', bio: p.bio || '',
          headshotFileId: p.headshotFileId || null, headshotMime: p.headshotMime || null,
          order: Number.isInteger(b.order) ? b.order : (prev.order || 0),
          publishedAt: new Date().toISOString(),
          publishedBy: { id: req.user.id, name: req.user.name || req.user.email || '' },
        };
      } else if (b.published === false) {
        website = Object.assign({}, prev, { published: false, unpublishedAt: new Date().toISOString() });
      } else if (Number.isInteger(b.order)) {
        if (!prev.published) return res.status(400).json({ error: 'Publish the bio first.', code: 'WEBSITE_NOT_PUBLISHED' });
        website = Object.assign({}, prev, { order: b.order });
      } else {
        return res.status(400).json({ error: 'Nothing to change.', code: 'WEBSITE_NOTHING' });
      }
      all[u.id] = Object.assign({}, p, { website });
      await db.set(PROFILES, all);
      clearCache();
      await logActivity(req.user.id, req.user.name, website.published ? 'website_bio_published' : 'website_bio_unpublished', 'staff_profile', u.id, {});
      res.json({ ok: true, published: !!website.published });
    } catch (e) {
      console.error('Website team update error:', e);
      res.status(500).json({ error: 'Could not save. Please try again.' });
    }
  });

  router.put('/api/gfc/admin/website/testimonials/:id', authenticateToken, requireSuperAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      if (typeof b.published !== 'boolean') return res.status(400).json({ error: 'Choose show or hide.', code: 'WEBSITE_NOTHING' });
      let result = null;
      await lock(async () => {
        const rows = (await db.get(FEEDBACK)) || [];
        const i = rows.findIndex(r => r && r.id === req.params.id);
        if (i === -1) { result = { status: 404, body: { error: 'That response was not found.', code: 'FEEDBACK_NOT_FOUND' } }; return; }
        if (b.published) {
          const elig = showcase.testimonialEligibility(rows[i]);
          if (!elig.ok) { result = { status: 409, body: { error: elig.reason, code: elig.code } }; return; }
          const live = rows.filter(r => r && r.website && r.website.published && r.id !== rows[i].id && showcase.testimonialEligibility(r).ok).length;
          if (live >= MAX_TESTIMONIALS) { result = { status: 409, body: { error: `The website shows ${MAX_TESTIMONIALS} at a time. Hide one first.`, code: 'WEBSITE_TESTIMONIALS_FULL' } }; return; }
        }
        const who = { id: req.user.id, name: req.user.name || req.user.email || '' };
        rows[i] = Object.assign({}, rows[i], {
          website: b.published
            ? { published: true, publishedAt: new Date().toISOString(), publishedBy: who }
            : Object.assign({}, rows[i].website, { published: false, unpublishedAt: new Date().toISOString(), unpublishedBy: who }),
        });
        await db.set(FEEDBACK, rows);
        result = { status: 200, body: { ok: true, published: b.published } };
      });
      if (result.status === 200) {
        clearCache();
        await logActivity(req.user.id, req.user.name, b.published ? 'website_testimonial_published' : 'website_testimonial_hidden', 'website_feedback', req.params.id, {});
      }
      res.status(result.status).json(result.body);
    } catch (e) {
      console.error('Website testimonial update error:', e);
      res.status(500).json({ error: 'Could not save. Please try again.' });
    }
  });

  router.loadSections = loadSections;
  router.clearCache = clearCache;
  return router;
};

// ============================================================================
// websiteShowcase.js — staff bios and patient/family testimonials on the
// public website, chosen in the Admin Hub (owner, 2026-12-10).
//
// "How do we get the bios and headshots submitted to the app from staff
// members onto our About page? Same for feedback given thus far we can
// highlight on website while getting [the] Google review page up."
//
// WHAT THIS FILE DECIDES, and nothing else does:
//   - TEAM. A staff member's bio and headshot reach the About page only after
//     the Super Admin publishes them. Publishing takes a SNAPSHOT (title, bio,
//     photo). A later edit in My GFC changes nothing public until it is
//     published again, so the website never shows words nobody approved.
//   - TESTIMONIALS. Only what the person wrote, word for word. The office can
//     show or hide a response; it can never edit one.
//   - VETERANS (owner, 2026-12-10: "give the VA feedback as well, just keep
//     their name private"). A veteran's words may be shown once they ticked
//     the permission box, but never with a name: always "Anonymous", captioned
//     "Veteran". A response sent from a link tagged for the exam programs is
//     treated the same way whatever the person picked.
//   - SEMINARS. Seminar attendees' words go in the Long-Term Care Seminars
//     section of the Home page, not with the family stories.
//   - PERMISSION. A patient or family member's words identify them as someone
//     GFC cares for, so showing them needs a signed permission (version 2 of
//     the form: who, what, where, how long, how to withdraw, typed name). The
//     older one-line checkbox is enough for partners, seminar guests and
//     others, and not for patients or families. Version 2 permission lasts
//     three years from the day it was signed.
// ============================================================================

const CONSENT_VERSION = 2;
const CONSENT_YEARS = 3;

// Shown on the form next to the box, stored with each response that ticks it,
// so the exact words a person agreed to are on file.
const CONSENT_TEXT = Object.freeze({
  checkbox: 'I give Godwins Family Care permission to post my comments and star rating on its website and in its marketing materials, with my name shown the way I choose below.',
  detail: 'Posting my comments shows that I, or my family member, received care or services from Godwins Family Care. My care does not depend on this choice. I can withdraw this permission at any time by calling or emailing the office. It ends three years from today unless I withdraw it sooner. Once posted publicly, my comments may be seen or shared by others.',
  signature: 'Type your full name to sign',
});

const NEEDS_SIGNED_PERMISSION = new Set(['patient', 'family']);
const EXAM_SOURCE = /(^|-)(ves|mde4vets?|loyal|loyalsource|exam|va-exam|cp-exam)(-|$)/;

// A veteran's name is never shown on the website.
function isVeteranRow(row) {
  return !!row && (row.who === 'veteran' || EXAM_SOURCE.test(String(row.src || '')));
}

// Short caption labels for the public site.
const PUBLIC_WHO = Object.freeze({
  patient: 'Client',
  family: 'Family member',
  partner: 'Community partner',
  seminar: 'Seminar attendee',
  veteran: 'Veteran',
  other: '',
});

function addYears(iso, years) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d.toISOString();
}

// Is the consent on this response enough to show it? Returns
// { ok: true } or { ok: false, reason, code }.
function testimonialEligibility(row, now = new Date()) {
  if (!row) return { ok: false, reason: 'Not found.', code: 'NOT_FOUND' };
  if (!String(row.comments || '').trim()) return { ok: false, reason: 'Rating only. There are no words to quote.', code: 'NO_COMMENTS' };
  if (row.publishOk !== true) return { ok: false, reason: 'Did not give permission to share.', code: 'NO_PERMISSION' };
  if (row.consentWithdrawnAt) return { ok: false, reason: 'Permission was withdrawn.', code: 'WITHDRAWN' };
  const c = row.publishConsent || null;
  const version = c && Number.isInteger(c.version) ? c.version : 1;
  if (NEEDS_SIGNED_PERMISSION.has(row.who) && !isVeteranRow(row) && (version < CONSENT_VERSION || !c.signedName)) {
    return { ok: false, reason: 'Gave permission on the earlier checkbox. A patient or family member needs the signed permission before their words are shown.', code: 'NEEDS_SIGNED_PERMISSION' };
  }
  if (c && c.expiresAt && new Date(c.expiresAt) <= now) return { ok: false, reason: 'Permission has expired.', code: 'EXPIRED' };
  return { ok: true };
}

// The consent record stored with a new response that ticked the box.
function consentRecord(signedName, nowIso) {
  return {
    version: CONSENT_VERSION,
    checkbox: CONSENT_TEXT.checkbox,
    detail: CONSENT_TEXT.detail,
    signedName,
    signedAt: nowIso,
    expiresAt: addYears(nowIso, CONSENT_YEARS),
  };
}

// ---- public rendering --------------------------------------------------------
const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Plain text in, paragraphs out. Words are never changed.
function paragraphs(text) {
  return String(text || '').replace(/\r\n?/g, '\n').split(/\n\s*\n+/)
    .map(p => p.trim()).filter(Boolean)
    .map(p => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
}

const initialOf = (name) => {
  const m = String(name || '').match(/[A-Za-z]/);
  return m ? m[0].toUpperCase() : '';
};

function stars(rating) {
  if (!Number.isInteger(rating) || rating < 1) return '';
  const r = Math.min(5, rating);
  return `<div class="gfcw-stars" aria-label="${r} out of 5 stars">${'&#9733;'.repeat(r)}${'<span>&#9733;</span>'.repeat(5 - r)}</div>`;
}

// What the public page gets for one published testimonial. Only these fields
// ever leave the server.
function publicTestimonial(row) {
  const veteran = isVeteranRow(row);
  return {
    id: row.id,
    quote: String(row.comments || ''),
    name: veteran ? 'Anonymous' : (row.displayName || 'Anonymous'),
    who: veteran ? PUBLIC_WHO.veteran : (PUBLIC_WHO[row.who] || ''),
    seminar: !veteran && row.who === 'seminar',
    rating: Number.isInteger(row.rating) ? row.rating : null,
  };
}

function renderTestimonialCards(list) {
  return list.map(t => {
    const caption = [t.who].filter(Boolean).join(' · ');
    return `
    <figure class="story gfcw-story" data-testimonial="${esc(t.id)}">
      <div class="story-rule"></div>
      ${stars(t.rating)}
      <blockquote>${paragraphs(t.quote)}</blockquote>
      <figcaption>
        <span class="story-avatar"><span>${esc(initialOf(t.name) || 'A')}</span></span>
        <div>
          <strong>${esc(t.name)}</strong>
          ${caption ? `<span>${esc(caption)}</span>` : ''}
        </div>
      </figcaption>
    </figure>`;
  }).join('');
}

const STORY_STYLE = `<style id="gfcw-story-style">
.gfcw-stars{color:#C9A44A;font-size:15px;letter-spacing:2px;margin:-14px 0 14px}
.gfcw-stars span{color:#E1D9C9}
.gfcw-story blockquote p{font-size:18px}
.gfcw-story blockquote p+p{margin-top:10px}
@media (max-width:900px){.stories-grid{grid-template-columns:1fr}}
</style>`;

const STORIES_FOOT = `<div class="stories-foot">
    <span class="rule"></span>
    <p>Has Godwins Family Care cared for you or your family? <a href="/feedback">Share your experience</a></p>
    <span class="rule"></span>
  </div>`;

// Home page: published testimonials join the existing stories, and the old
// Google Reviews link (the profile is suspended) becomes a link to the form.
function injectTestimonials(html, list) {
  const open = html.indexOf('<section class="stories"');
  if (open < 0) return html;
  const close = html.indexOf('</section>', open);
  if (close < 0) return html;
  let section = html.slice(open, close);
  const foot = section.indexOf('<div class="stories-foot">');
  if (foot >= 0) {
    const beforeFoot = section.slice(0, foot);
    const gridEnd = beforeFoot.lastIndexOf('</div>');
    const cards = list && list.length ? renderTestimonialCards(list) : '';
    section = (gridEnd >= 0 ? beforeFoot.slice(0, gridEnd) + cards + '\n  ' + beforeFoot.slice(gridEnd) : beforeFoot) + STORIES_FOOT + '\n';
  }
  let out = html.slice(0, open) + section + html.slice(close);
  if (list && list.length && !out.includes('id="gfcw-story-style"')) {
    const head = out.indexOf('</head>');
    if (head >= 0) out = out.slice(0, head) + STORY_STYLE + out.slice(head);
  }
  return out;
}

// Home page: seminar attendees' words sit in the Long-Term Care Seminars
// section (marker <!--gfcw-seminar-quotes--> in home.html).
const SEMINAR_MARKER = '<!--gfcw-seminar-quotes-->';
function renderSeminarQuotes(list) {
  if (!list || !list.length) return '';
  return `<div class="ltcs-quotes">${list.map(t => `
    <figure class="ltcs-quote" data-testimonial="${esc(t.id)}">
      ${stars(t.rating)}
      <blockquote>${paragraphs(t.quote)}</blockquote>
      <figcaption><strong>${esc(t.name)}</strong>${t.who ? ` · ${esc(t.who)}` : ''}</figcaption>
    </figure>`).join('')}</div>`;
}
function injectSeminarQuotes(html, list) {
  if (!html.includes(SEMINAR_MARKER)) return html;
  return html.replace(SEMINAR_MARKER, renderSeminarQuotes(list));
}

function decorateHome(html, list) {
  const all = list || [];
  const seminar = all.filter(t => t.seminar);
  const stories = all.filter(t => !t.seminar);
  let out = injectTestimonials(html, stories);
  out = injectSeminarQuotes(out, seminar);
  if (seminar.length && !stories.length && !out.includes('id="gfcw-story-style"')) {
    const head = out.indexOf('</head>');
    if (head >= 0) out = out.slice(0, head) + STORY_STYLE + out.slice(head);
  }
  return out;
}

// What the public page gets for one published team member.
function publicTeamMember(m) {
  return {
    publicId: m.publicId,
    name: m.name,
    title: m.title || '',
    bio: m.bio || '',
    hasPhoto: !!m.hasPhoto,
  };
}

const TEAM_STYLE = `<style id="gfcw-team-style">
#our-team,#our-team *{box-sizing:border-box!important}
#our-team{background:#FAF7F2!important;padding:96px 24px!important;width:100%!important;max-width:100%!important;margin:0!important;overflow:hidden}
#our-team .gfcw-team-head{max-width:880px;margin:0 auto 56px!important;text-align:center}
#our-team .gfcw-eyebrow{display:inline-block;color:#C9A44A;font-size:13px;font-weight:600;letter-spacing:.18em;text-transform:uppercase}
#our-team .gfcw-team-head h2{font-family:"Cormorant Garamond",Georgia,serif!important;font-size:clamp(32px,4vw,48px)!important;line-height:1.15!important;font-weight:500!important;color:#033D50!important;margin:14px 0 0!important}
#our-team .gfcw-team-head h2 em{color:#C9A44A;font-style:italic}
#our-team .gfcw-team-grid{max-width:1200px;margin:0 auto!important;display:grid!important;grid-template-columns:repeat(auto-fit,minmax(300px,370px));justify-content:center;gap:28px}
#our-team .gfcw-member{background:#fff!important;border:1px solid #E1D9C9!important;border-radius:18px!important;padding:32px 30px!important;display:flex!important;flex-direction:column;align-items:center;text-align:center;margin:0!important}
#our-team .gfcw-member-photo{width:148px!important;height:148px!important;max-width:148px!important;border-radius:50%!important;object-fit:cover;border:3px solid #C9A44A!important;margin:0 0 20px!important;background:#F1ECE2;flex:0 0 auto}
#our-team .gfcw-member-initials{display:flex!important;align-items:center;justify-content:center;font-family:"Cormorant Garamond",Georgia,serif;font-size:48px;color:#033D50}
#our-team .gfcw-member-name{font-family:"Cormorant Garamond",Georgia,serif!important;font-size:26px!important;line-height:1.2!important;font-weight:600!important;color:#033D50!important;margin:0!important}
#our-team .gfcw-member-title{font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#9A7A2E;margin:6px 0 16px!important;font-weight:600}
#our-team .gfcw-member-bio{font-size:15px;line-height:1.65;color:#3B4A52;text-align:left;width:100%}
#our-team .gfcw-member-bio p{margin:0!important}
#our-team .gfcw-member-bio p+p{margin-top:10px!important}
@media (max-width:700px){#our-team{padding:64px 16px!important}#our-team .gfcw-team-grid{grid-template-columns:1fr}#our-team .gfcw-member{padding:26px 20px!important}}
</style>`;

function renderTeamSection(list) {
  const cards = list.map(m => {
    const photo = m.hasPhoto
      ? `<img class="gfcw-member-photo" src="/api/website/team-photo/${esc(m.publicId)}" alt="${esc(m.name)}">`
      : `<div class="gfcw-member-photo gfcw-member-initials" aria-hidden="true">${esc(initialOf(m.name))}</div>`;
    return `
    <article class="gfcw-member" data-member="${esc(m.publicId)}">
      ${photo}
      <h3 class="gfcw-member-name">${esc(m.name)}</h3>
      ${m.title ? `<div class="gfcw-member-title">${esc(m.title)}</div>` : ''}
      <div class="gfcw-member-bio">${paragraphs(m.bio)}</div>
    </article>`;
  }).join('');
  return `
<section class="gfcw-team" id="our-team" data-screen-label="Our Team">
  <div class="gfcw-team-head">
    <span class="gfcw-eyebrow">Our Team</span>
    <h2>The people who <em>show up for your family.</em></h2>
  </div>
  <div class="gfcw-team-grid">${cards}
  </div>
</section>
`;
}

// About page: the team goes after Leadership and before Values.
function injectTeam(html, list) {
  if (!list || !list.length) return html;
  let at = html.indexOf('<!-- ─── VALUES');
  if (at < 0) at = html.indexOf('<section class="ab-values"');
  if (at < 0) return html;
  let out = html.slice(0, at) + renderTeamSection(list) + '\n' + html.slice(at);
  const head = out.indexOf('</head>');
  if (head >= 0 && !out.includes('id="gfcw-team-style"')) out = out.slice(0, head) + TEAM_STYLE + out.slice(head);
  return out;
}

// The Leadership section is written by hand. A staff member already in it is
// not offered for the team list, or they would show twice.
function leadershipNames(aboutHtml) {
  const s = aboutHtml.indexOf('<section class="ab-founders-section"');
  if (s < 0) return [];
  const e = aboutHtml.indexOf('</section>', s);
  const block = aboutHtml.slice(s, e);
  const out = [];
  const rx = /<h3 class="ab-founder-name">([^<]+)<\/h3>/g;
  let m;
  while ((m = rx.exec(block))) out.push(m[1].trim());
  return out;
}
function isLeadership(name, names) {
  const parts = String(name || '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(p => p.length > 1 && !['dr', 'mr', 'mrs', 'ms', 'md'].includes(p));
  if (parts.length < 2) return false;
  const first = parts[0], last = parts[parts.length - 1];
  return names.some(n => { const l = n.toLowerCase(); return l.includes(first) && l.includes(last); });
}

// The public page's data, by page path. Returns html unchanged where nothing
// applies.
function decorate(html, pagePath, data) {
  if (!data) return html;
  if (pagePath === '/' ) return decorateHome(html, data.testimonials || []);
  if (pagePath === '/about') return injectTeam(html, data.team || []);
  return html;
}

module.exports = {
  CONSENT_VERSION, CONSENT_YEARS, CONSENT_TEXT, PUBLIC_WHO,
  testimonialEligibility, consentRecord, publicTestimonial, publicTeamMember,
  renderTestimonialCards, injectTestimonials, renderSeminarQuotes, injectSeminarQuotes, decorateHome, isVeteranRow, renderTeamSection, injectTeam,
  leadershipNames, isLeadership, decorate, paragraphs, esc,
};

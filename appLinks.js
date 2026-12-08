// ============================================================================
// GFC APP LINKS — the one place that answers "where does this person go?"
//
// Every link in every email is built from here. Before this module the answer
// was given in five places and three of them were wrong (owner report,
// 2026-09-16):
//
//   1. THE HOST WAS THE MARKETING SITE. `getAppBaseUrl()` fell back to
//      `https://godwinsfamilycarellc.com` — a lab-era default — so unless the
//      stored portal domain happened to be set, every CTA in every notice sent
//      the reader to the public website, which has no portal on it.
//   2. A SHIFT EMAIL DROPPED THE CAREGIVER ON THE HOME TAB. "Open the caregiver
//      app" is true and useless: the caregiver is being told about a SHIFT and
//      then has to go find it. It deep-links to the schedule now.
//   3. THE MESSAGE NOTICE SENT EVERYONE TO `/portal`. Messaging mounts on four
//      surfaces — portal, caregiver app, clinician workspace, admin hub — and
//      the notice goes to whoever is on the thread. A caregiver, a clinician
//      and an admin were all being sent to the CLIENT's portal.
//
// THE RULE: a path here must be one the server actually serves. That is not a
// convention, it is a test — `test/app_links.test.js` boots the app and
// requests every one of them. `/admin-hub` was a dead link in a live notice
// and nothing caught it, because "it looks like a path" is not evidence a
// route exists.
// ============================================================================

'use strict';

// Every destination an email may point at. Names, not literals, at the call
// sites: a path that moves gets corrected once, here.
const PATHS = Object.freeze({
  PORTAL: '/portal',                        // client + family
  PORTAL_MESSAGES: '/portal#messages',       // client + family, straight to the Messages tab (the portal reads the fragment)
  CAREGIVER_APP: '/caregiver',              // caregiver home
  CAREGIVER_SCHEDULE: '/caregiver#schedule',// their shifts — where a shift notice belongs
  CAREGIVER_MORE: '/caregiver#more',        // Logs & Messages (messages live here)
  CLINICAL: '/clinical',                    // clinician workspace + case-manager read
  CLINICAL_INBOX: '/clinical#inbox',        // straight to the clinical inbox (the page reads the fragment)
  CLINICAL_TASKS: '/clinical#queues',
  MY_ONBOARDING: '/my#onboarding',          // a staff member's OWN onboarding (a caregiver is redirected to /caregiver#onboarding, which resolves)
  STAFF_ONBOARDING: '/onboarding',
  RECRUITING: '/recruiting',                // the office's job-application queue (2026-12-03; the page reads #<application id>)          // the OFFICE's staff-onboarding screen. Not `/my`, which is the person's own.
  CLINICAL_VETERANS: '/clinical#veterans',
  IME_CASES: '/ime',                        // the IME record analyzer: an examiner's claim files  // a provider's IME veterans for today       // straight to Tasks → My To-Dos (`queues` is that view's key)
  SCHEDULING: '/scheduling',                // ADMIN shift board, not the caregiver's
  CAREGIVER_ADMIN: '/caregivers',           // admin supervision: escalations, reviews
  ADMIN: '/admin',                          // the admin hub. NOT `/admin-hub`, which 404s.
  ENROLLMENT: '/admin/enrollment',
  ASSESSMENTS: '/clients?tab=assessments',  // the free-assessment queue (2026-11-25)
  FEEDBACK: '/clients?tab=feedback',        // website feedback the office follows up on (2026-12-08)
  FREE_ASSESSMENT: '/assessment',           // the public free-assessment form
  MESSAGES: '/messages',                    // managers + care coordinators (owner, 2026-10-15)
  LOGIN: '/login',
  // Pay stubs, pay setup and tax forms live in My GFC's Hours & Pay section.
  // A caregiver's My GFC is the caregiver app (2026-11-08).
  OFFER: '/offer',                          // a new hire's offer letter; nothing else opens until it is signed (2026-11-19)
  STAFF_WELCOME: '/my#welcome',            // a staff member's welcome packet; login opens it until signed
  MY_GFC: '/my',                            // a staff member's own home (where a staff-filed incident's closing note is read)
  INCIDENT_LOG: '/incidents',               // the office's Incident Log (the page reads #<incident id>)
  INCIDENT_REPORT: '/incident-report',      // the staff incident / near-miss form (2026-11-30)
  MY_PAY: '/my#hours',
  MY_DOCUMENTS: '/my#documents',
  CAREGIVER_DOCUMENTS: '/caregiver#documents',
  // Office announcements (2026-11-10): My GFC for staff, the Feed for caregivers.
  MY_ANNOUNCEMENTS: '/my#announcements',
  CAREGIVER_FEED: '/caregiver#feed',
  CAREGIVER_PAY: '/caregiver#hours',
  PAYROLL_ADMIN: '/payroll',                // the owner's payroll screen
  // T1 C4: the one-tap video join link's PREFIX. The token is appended per
  // recipient (`videoJoinFor`), so this entry is the prefix and not a whole
  // path — which means the boot-time link sweep requests it with a bogus
  // token and expects the page to refuse, rather than expecting a 200.
  VIDEO_JOIN_PREFIX: '/v',
  // The video check-in link's PREFIX (2026-12-02, avatarCheckins.js). Same
  // shape as the join link: the token is appended per patient.
  VIDEO_CHECKIN_PREFIX: '/c'
});

const ROLES = { ADMIN: 'admin', CLIENT: 'client', FAMILY: 'family', VENDOR: 'vendor', CLINICAL: 'user', CASE_MANAGER: 'caseManager' };

// Is this person a caregiver? A `vendor` without a licence level is the
// lab-era vendor surface, not the caregiver app — Session 6's rule, reused
// rather than restated, so a link cannot disagree with the login destination.
const isCaregiver = (u) => !!(u && u.role === ROLES.VENDOR && u.licenseLevel);
const isClinical = (u) => !!(u && (u.role === ROLES.CLINICAL || u.hasClinicalAccess || u.clinicalRole === 'provider' ||
  u.clinicalRole === 'rn' || u.clinicalRole === 'lcsw' || u.clinicalRole === 'lmsw'));

// Where this person lands when they sign in. Mirrors `directDestination()` in
// public/login.html: an email that sends somebody somewhere their login would
// not is an email that sends them to a screen they cannot use.
function homeFor(user) {
  if (!user) return PATHS.LOGIN;
  if (user.role === ROLES.CLIENT || user.role === ROLES.FAMILY) return PATHS.PORTAL;
  if (isCaregiver(user)) return PATHS.CAREGIVER_APP;
  if (isClinical(user) || user.role === ROLES.CASE_MANAGER) return PATHS.CLINICAL;
  if (user.role === ROLES.ADMIN) return PATHS.ADMIN;
  return PATHS.LOGIN;
}

// The surface THIS person reads messages on. Messaging is one component
// mounted on four pages, so the notice has to resolve per recipient — the
// single `/portal` it used to send was right for two roles out of five.
function messagesFor(user) {
  if (!user) return PATHS.LOGIN;
  if (user.role === ROLES.CLIENT || user.role === ROLES.FAMILY) return PATHS.PORTAL;
  if (isCaregiver(user)) return PATHS.CAREGIVER_MORE;   // the More tab carries it
  if (isClinical(user) || user.role === ROLES.CASE_MANAGER) return PATHS.CLINICAL;
  if (user.role === ROLES.ADMIN) return PATHS.ADMIN;
  // A manager or care coordinator reads the office's messages on their own
  // page; the Admin Hub is the Super Admin's (owner, 2026-10-15).
  if (user.isManager) return PATHS.MESSAGES;
  return PATHS.LOGIN;
}

// Where THIS person reads their to-dos. Only the clinical team can hold one
// (`clinicalRoles.canManageTasks`), and they all read them on the same page,
// so this is a constant today — it exists as a resolver for the same reason
// `messagesFor` does: the destination belongs here, not at the call site.
const tasksFor = () => PATHS.CLINICAL_TASKS;

// Where a staff member reads their OWN onboarding. `/my` redirects a caregiver
// to `/caregiver#onboarding`, and both pages resolve that fragment and fall
// back to their home view, so one destination serves every account type.
const myOnboardingFor = () => PATHS.MY_ONBOARDING;

// Where the OFFICE works other people's onboarding. A separate destination on
// purpose: pointing an office notice at `/my` would send an admin to their own
// checklist to verify somebody else's licence.
const staffOnboardingFor = () => PATHS.STAFF_ONBOARDING;

// Where THIS person reads their pay stubs and tax forms.
const payFor = (user) => (isCaregiver(user) ? PATHS.CAREGIVER_PAY : PATHS.MY_PAY);
// Where a person signs a document the office sent them (2026-11-13).
const documentsFor = (user) => (isCaregiver(user) ? PATHS.CAREGIVER_DOCUMENTS : PATHS.MY_DOCUMENTS);
// Where a person reads an announcement: a caregiver's Feed, everyone else's My GFC.
const announcementsFor = (user) => (isCaregiver(user) ? PATHS.CAREGIVER_FEED : PATHS.MY_ANNOUNCEMENTS);

// A shift concerns a caregiver, so it points at their schedule — never the
// admin board at `/scheduling`, which they cannot open.
const shiftFor = () => PATHS.CAREGIVER_SCHEDULE;

// The one-tap video join link for one minted token. Here rather than built at
// the call site for the same reason every other destination is: a path that
// moves gets corrected once.
const videoJoinFor = (token) => `${PATHS.VIDEO_JOIN_PREFIX}/${encodeURIComponent(String(token || ''))}`;

// The path without its #fragment, which is what a server route matches.
const routeOf = (p) => String(p || '').split('#')[0].split('?')[0];

// The sweep requests each of these and expects the app to serve it. The video
// join PREFIX is not a servable path on its own (it needs a token), so it is
// excluded here and checked by its own assertion with a bogus token.
const videoCheckinFor = (token) => `${PATHS.VIDEO_CHECKIN_PREFIX}/${encodeURIComponent(String(token || ''))}`;
const ALL_PATHS = Object.freeze(Object.values(PATHS).filter(p => p !== PATHS.VIDEO_JOIN_PREFIX && p !== PATHS.VIDEO_CHECKIN_PREFIX));

module.exports = { PATHS, ALL_PATHS, homeFor, messagesFor, shiftFor, tasksFor, myOnboardingFor, staffOnboardingFor, payFor, documentsFor, announcementsFor, videoJoinFor, videoCheckinFor, routeOf, isCaregiver, isClinical };

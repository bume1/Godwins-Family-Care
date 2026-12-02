// ============================================================================
// staffOffers.js: the offer letter as the first onboarding step (owner,
// 2026-11-19).
//
// THE GAP. An offer letter could only reach someone after they were an active
// user and the office had opened their onboarding, and it sat in Phase 2
// behind pre-hire screening. A new hire's first contact was a temporary
// password. Owner: "add a step to the onboarding process for all staff and
// that is viewing and signing their offer letter document", seamless into My
// GFC and the rest of the app.
//
// THE FLOW. The office sends the offer PDF. The new hire gets ONE email: a
// link to choose their password, which signs them in and opens the offer in
// the same document viewer every signing uses. Until they sign, the offer is
// the only thing they can open (the gate below, enforced on the server). Once
// signed they go on to the welcome packet and My GFC (or the caregiver app).
// They may decline with a note: the office is told and the account switches
// off until the office sends a new version.
//
// PURE. No storage, no I/O: the routes load and save.
//
//   user.offer = { status: 'sent'|'signed'|'declined', sendId, itemId,
//                  title, sentAt, sentById, sentByName, signedAt,
//                  declinedAt, declineNote, everSigned, history[],
//                  docs: [{ sendId, itemId, title, signedAt }] }
//
// EVERY AGREEMENT UP FRONT (owner, 2026-12-02): "we need all agreements shown
// for signatures upfront before they ever get into training area." An offer
// is now one or more documents (the offer letter, the employment agreement,
// the NDA, a hybrid clinician's exam contract), each signed on its own in
// the same viewer. The gate holds until EVERY one is signed. `sendId` and
// `itemId` stay the first document's, so an offer sent before this change
// (no `docs`) reads exactly as it did: one document.
//
// GUIDED ACCESS (owner, 2026-12-02): "when they sign it opens up
// automatically. We don't want that." Signing the last agreement no longer
// opens the app. It sets `releasePending` and `heldModules` (every module
// their account type would open, but My GFC and Messages), and the gate keeps
// holding until a coordinator, manager or admin RELEASES their access: My GFC
// first (profile, onboarding, training), and the rest of the held modules
// then or later, one by one. Only offers signed after this change carry
// `releasePending`, so nobody already working is locked out.
//
// NO `offer` FIELD MEANS NO GATE. Everyone already working is untouched.
// ONCE AN OFFER HAS BEEN SIGNED (`everSigned`), a later new version (a
// promotion, a change of terms) never locks the person out of their work: it
// arrives as an ordinary document to sign in My Documents.
// ============================================================================
'use strict';

const STATUSES = Object.freeze(['sent', 'signed', 'declined']);
const DECLINE_NOTE_MAX = 500;

// The offer item on each chapter's checklist. G reuses F's items and E reuses
// C's; a contracted clinician (D) signs the contractor agreement instead; the
// supervising physician (R1) the physician agreement. A student (H) is on an
// unpaid placement and has no offer.
const OFFER_ITEM_BY_CHAPTER = Object.freeze({
  A: 'A.5.01', B: 'B.5.01', C: 'C.5.01', D: 'D.4.02', E: 'C.5.01', F: 'F.5.01', G: 'F.5.01', R1: 'R1.1.01'
});
const offerItemFor = (chapter) => OFFER_ITEM_BY_CHAPTER[String(chapter || '')] || null;

// The second agreement a chapter signs on its own checklist item: a hybrid
// clinician's (E) independent contractor agreement for examinations.
const CONTRACT_ITEM_BY_CHAPTER = Object.freeze({ E: 'E.2.01' });
const contractItemFor = (chapter) => CONTRACT_ITEM_BY_CHAPTER[String(chapter || '')] || null;

// The NDA item every W-2 checklist carries (owner, 2026-12-02). E reuses C's
// items and G reuses F's. A contractor (D) has confidentiality in the
// contractor agreement; the physician (R1) and a student (H) have none.
const NDA_ITEM_BY_CHAPTER = Object.freeze({ A: 'A.5.05', B: 'B.5.04', C: 'C.5.08', E: 'C.5.08', F: 'F.5.08', G: 'F.5.08' });
const ndaItemFor = (chapter) => NDA_ITEM_BY_CHAPTER[String(chapter || '')] || null;

// Which checklist item a document of the offer is filed on: 'offer' (the
// chapter's offer letter and employment agreement item), 'nda' (the NDA
// item), 'contract' (the exam contract item), or none (it is signed with the
// offer and filed to their Documents only).
const DOC_ROLES = Object.freeze(['offer', 'nda', 'contract', '']);
function itemForRole(role, chapter) {
  if (role === 'offer') return offerItemFor(chapter);
  if (role === 'nda') return ndaItemFor(chapter);
  if (role === 'contract') return contractItemFor(chapter);
  return null;
}

// The documents of an offer. An offer from before 2026-12-02 has no `docs`:
// it is its one document.
function docsOf(offer) {
  if (!offer) return [];
  if (Array.isArray(offer.docs) && offer.docs.length) return offer.docs;
  if (!offer.sendId) return [];
  return [{ sendId: String(offer.sendId), itemId: offer.itemId || null, title: offer.title || 'Offer letter',
    signedAt: offer.status === 'signed' ? (offer.signedAt || null) : null }];
}
const sendIdsOf = (offer) => docsOf(offer).map(d => String(d.sendId));

// The gate: an offer sent and not yet answered, to someone who has never
// signed one.
const offerPending = (user) => !!(user && user.offer && user.offer.status === 'sent' && !user.offer.everSigned);
// Signed, and waiting for the office to open their access (2026-12-02).
const awaitingRelease = (user) => !!(user && user.offer && user.offer.status !== 'declined' && user.offer.everSigned && user.offer.releasePending === true);
// Either one: the app is closed to them but for the offer page.
const accessHeld = (user) => offerPending(user) || awaitingRelease(user);
// Modules signed for but not yet released. hasModule() reads this.
const heldModulesOf = (user) => (user && user.offer && Array.isArray(user.offer.heldModules) ? user.offer.heldModules.map(String) : []);
// What is never held: everyone on the team has these once access opens.
const NEVER_HELD = Object.freeze(['myGfc', 'messages']);

// What a person with a pending offer may still reach: signing in and out, the
// offer's own routes, and the offer document itself. Everything else answers
// OFFER_PENDING. `path` is the request path without the query string.
function pathAllowedWhilePending(path, user) {
  const p = String(path || '').split('?')[0];
  if (!p.startsWith('/api/')) return true;
  if (p.startsWith('/api/auth/')) return true;
  if (p === '/api/my/offer' || p.startsWith('/api/my/offer/')) return true;
  for (const sendId of sendIdsOf(user && user.offer)) {
    const base = `/api/my/document-sends/${encodeURIComponent(sendId)}/`;
    if (['file', 'fields', 'preview', 'sign'].some(x => p === base + x)) return true;
  }
  return false;
}

const historyOf = (prev) => (prev && Array.isArray(prev.history) ? prev.history.slice(-49) : []);

// The office sent (or re-sent) an offer: one document (`sendId`, `itemId`)
// or several (`docs`, in the order they are signed).
function sentState(prev, { sendId, itemId, title, docs, actor, now }) {
  const at = new Date(now || Date.now()).toISOString();
  const list = (Array.isArray(docs) && docs.length ? docs : [{ sendId, itemId, title }])
    .map(d => ({ sendId: String(d.sendId), itemId: d.itemId || null, title: d.title || title || 'Offer letter', signedAt: null }));
  return {
    status: 'sent', sendId: list[0].sendId, itemId: list[0].itemId, title: title || list[0].title || 'Offer letter',
    docs: list,
    sentAt: at, sentById: actor ? String(actor.id) : null, sentByName: actor ? (actor.name || null) : null,
    signedAt: null, declinedAt: null, declineNote: null,
    everSigned: !!(prev && (prev.everSigned || prev.status === 'signed')),
    // Access the office has not opened yet stays closed through a new version.
    releasePending: !!(prev && prev.releasePending), heldModules: prev && Array.isArray(prev.heldModules) ? prev.heldModules.slice() : [],
    history: historyOf(prev).concat([{ at, event: prev ? 'new_version' : 'sent', sendId: list[0].sendId, sendIds: list.map(d => d.sendId), byName: actor ? actor.name || null : null }])
  };
}

// One document of the offer was signed. The offer is signed when the last
// of them is; until then it stays 'sent' and the gate holds.
function signedState(prev, { sendId, now, holdModules }) {
  if (!prev) return null;
  const list = docsOf(prev);
  const i = list.findIndex(d => String(d.sendId) === String(sendId));
  if (i === -1) return null; // not part of the offer
  const at = new Date(now || Date.now()).toISOString();
  const docs = list.map((d, n) => (n === i ? Object.assign({}, d, { signedAt: d.signedAt || at }) : Object.assign({}, d)));
  const all = docs.every(d => d.signedAt);
  const history = historyOf(prev).concat([{ at, event: all ? 'signed' : 'document_signed', sendId: String(sendId) }]);
  if (!all) return Object.assign({}, prev, { docs, history });
  // The first time an offer is signed, access waits for the office. A new
  // version signed by someone already working (everSigned) changes nothing.
  const hold = !prev.everSigned;
  const held = hold ? [...new Set((holdModules || []).map(String))].filter(m => !NEVER_HELD.includes(m)) : (prev.heldModules || []);
  return Object.assign({}, prev, { docs, status: 'signed', signedAt: at, everSigned: true, history,
    releasePending: hold ? true : !!prev.releasePending, heldModules: held });
}

// The office opens their access. The first release always opens My GFC (it
// lifts the gate); `modules` are the held modules released with it. Later
// releases open more of what is still held.
function releasedState(prev, { modules, actor, now }) {
  if (!prev || !prev.everSigned || prev.status === 'declined') return null;
  const held = Array.isArray(prev.heldModules) ? prev.heldModules.map(String) : [];
  if (!prev.releasePending && !held.length) return null;
  const want = new Set((modules || []).map(String));
  const released = held.filter(m => want.has(m));
  const at = new Date(now || Date.now()).toISOString();
  const first = !!prev.releasePending;
  return Object.assign({}, prev, {
    releasePending: false, heldModules: held.filter(m => !want.has(m)),
    releasedAt: prev.releasedAt || at, releasedByName: prev.releasedByName || (actor ? actor.name || null : null),
    history: historyOf(prev).concat([{ at, event: first ? 'access_released' : 'modules_released', modules: released, byName: actor ? actor.name || null : null }])
  });
}

// The office countersigned one document (2026-12-02).
function countersignedState(prev, { sendId, actor, now, documentId }) {
  if (!prev) return null;
  const at = new Date(now || Date.now()).toISOString();
  const docs = docsOf(prev).map(d => (String(d.sendId) === String(sendId)
    ? Object.assign({}, d, { countersignedAt: d.countersignedAt || at, countersignedByName: actor ? actor.name || null : null, executedDocumentId: documentId || d.executedDocumentId || null }) : Object.assign({}, d)));
  return Object.assign({}, prev, { docs, history: historyOf(prev).concat([{ at, event: 'countersigned', sendId: String(sendId), byName: actor ? actor.name || null : null }]) });
}
const allSigned = (offer) => !!offer && offer.status === 'signed';

function declinedState(prev, { note, now }) {
  if (!prev || prev.status !== 'sent') return null;
  const at = new Date(now || Date.now()).toISOString();
  const clean = String(note || '').trim().slice(0, DECLINE_NOTE_MAX) || null;
  return Object.assign({}, prev, { status: 'declined', declinedAt: at, declineNote: clean,
    history: historyOf(prev).concat([{ at, event: 'declined', sendId: prev.sendId }]) });
}

// Where a person goes once their offer is signed: the welcome packet (the
// caregiver app opens on theirs).
const nextAfterSigning = (accountType) => (accountType === 'caregiver' ? '/caregiver' : '/my#welcome');

// What the office and the new hire are shown. Never the sender's id.
const publicOffer = (o) => (o ? {
  status: o.status, sendId: o.sendId, itemId: o.itemId, title: o.title, sentAt: o.sentAt, sentByName: o.sentByName,
  signedAt: o.signedAt || null, declinedAt: o.declinedAt || null, declineNote: o.declineNote || null,
  everSigned: !!o.everSigned, gated: offerPending({ offer: o }),
  awaitingRelease: awaitingRelease({ offer: o }), heldModules: Array.isArray(o.heldModules) ? o.heldModules.slice() : [],
  releasedAt: o.releasedAt || null, releasedByName: o.releasedByName || null,
  docs: docsOf(o).map(d => ({ sendId: d.sendId, itemId: d.itemId || null, title: d.title, signedAt: d.signedAt || null,
    countersignedAt: d.countersignedAt || null, countersignedByName: d.countersignedByName || null }))
} : null);

module.exports = {
  STATUSES, DECLINE_NOTE_MAX, OFFER_ITEM_BY_CHAPTER, offerItemFor, offerPending, pathAllowedWhilePending,
  CONTRACT_ITEM_BY_CHAPTER, contractItemFor, NDA_ITEM_BY_CHAPTER, ndaItemFor, DOC_ROLES, itemForRole, docsOf, sendIdsOf, allSigned,
  sentState, signedState, declinedState, nextAfterSigning, publicOffer,
  awaitingRelease, accessHeld, heldModulesOf, NEVER_HELD, releasedState, countersignedState
};

// ============================================================================
// MIA DESK — the staff request line to the owner and the office (2026-12-02)
// ============================================================================
// Owner, 2026-12-02: "I need her to be, even if it's just fielding needs for
// me so that items don't stall." Staff send a question, an approval, a
// blocker or an FYI to Dr. Ume or to the office (Nia), and get the answer
// back in the app. The point is that nothing waits on somebody catching the
// owner in a hallway.
//
// Three rules a later session must not undo:
//
//  1. THE REQUEST LIVES IN THE APP, NOT IN A VENDOR. The words a person types
//     here can name a patient, so the store is registered PHI and the routes
//     sit under /api/my, which the audit log already treats as PHI. Mia's
//     video face (Nuance Labs) has no BAA, so it may only ever hand a request
//     IN through these routes; it is never sent a request's text.
//  2. A TEXT OR EMAIL ABOUT A REQUEST NEVER CARRIES ITS WORDS. The urgent text
//     to the owner and the "you have an answer" email say who and what kind,
//     never the subject or the details. Texting is not covered by Quo's BAA.
//  3. ONE ANSWER PER STEP, AND NOTHING IS DELETED. A reply is appended with
//     who and when; "done" is a status, not a removal.
//
// Pure: no storage, no request context.
// ============================================================================

'use strict';

const KINDS = Object.freeze({
  question: 'Question',
  approval: 'Approval needed',
  blocker: 'Blocked, need help',
  fyi: 'FYI'
});
const FOR = Object.freeze({
  owner: 'Dr. Ume',
  office: 'The office (Nia)'
});
const URGENCY = Object.freeze({
  urgent: 'Urgent',
  today: 'Today',
  week: 'This week'
});
const STATUS = Object.freeze({ open: 'Open', answered: 'Answered', done: 'Done' });
const URGENCY_ORDER = { urgent: 0, today: 1, week: 2 };

const SUBJECT_MIN = 3;
const SUBJECT_MAX = 140;
const DETAILS_MAX = 4000;
const REPLY_MAX = 4000;

// The admin team answers. The same three types routes/staffPortal.js treats as
// the admin team, so the desk and the rest of My GFC cannot disagree.
const ANSWER_TYPES = Object.freeze(['admin', 'manager', 'coordinator']);
const mayAnswer = (type) => ANSWER_TYPES.includes(type);

const clean = (v) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim();

/** Validate a new request. → { ok, value } | { ok:false, code, error } */
function validateNew(body) {
  const b = body || {};
  const kind = String(b.kind || '');
  const forWhom = String(b.forWhom || '');
  const urgency = String(b.urgency || '');
  const subject = clean(b.subject);
  const details = clean(b.details);
  if (!KINDS[kind]) return { ok: false, code: 'DESK_KIND', error: 'Choose what kind of request this is.' };
  if (!FOR[forWhom]) return { ok: false, code: 'DESK_FOR', error: 'Choose who this is for.' };
  if (!URGENCY[urgency]) return { ok: false, code: 'DESK_URGENCY', error: 'Choose how soon you need an answer.' };
  if (subject.length < SUBJECT_MIN) return { ok: false, code: 'DESK_SUBJECT', error: 'Say in a few words what you need.' };
  if (subject.length > SUBJECT_MAX) return { ok: false, code: 'DESK_SUBJECT', error: `Keep the summary under ${SUBJECT_MAX} characters. Put the rest in the details.` };
  if (details.length > DETAILS_MAX) return { ok: false, code: 'DESK_DETAILS', error: `The details can be up to ${DETAILS_MAX} characters.` };
  // Where it came from: typed on the page, or taken by Mia on a video call.
  const source = b.source === 'mia' ? 'mia' : 'typed';
  return { ok: true, value: { kind, forWhom, urgency, subject, details, source } };
}

function newRow({ value, user, id, now }) {
  return {
    id, kind: value.kind, for_whom: value.forWhom, urgency: value.urgency,
    subject: value.subject, details: value.details || '',
    status: 'open', source: value.source || 'typed',
    requester_id: String(user.id), requester_name: user.name || user.email || 'Staff member',
    created_at: now, updated_at: now,
    replies: [],
    alerted_at: null, alert_error: null
  };
}

/**
 * A reply, from the admin team or from the person who asked. Only the admin
 * team sets "answered"; either side may mark it done; the asker may reopen
 * their own by replying. → { ok, row } | { ok:false, status, code, error }
 */
function applyReply(row, { user, type, text, status, now }) {
  if (!row) return { ok: false, status: 404, code: 'DESK_NOT_FOUND', error: 'That request was not found.' };
  const answerer = mayAnswer(type);
  const asker = String(row.requester_id) === String(user.id);
  if (!answerer && !asker) return { ok: false, status: 404, code: 'DESK_NOT_FOUND', error: 'That request was not found.' };
  const body = clean(text);
  if (body.length > REPLY_MAX) return { ok: false, status: 400, code: 'DESK_REPLY', error: `A reply can be up to ${REPLY_MAX} characters.` };
  const want = status ? String(status) : null;
  if (want && !STATUS[want]) return { ok: false, status: 400, code: 'DESK_STATUS', error: 'Not a request status.' };
  if (want === 'answered' && !answerer) return { ok: false, status: 403, code: 'DESK_ANSWER_ADMIN', error: 'Only the admin team marks a request answered.' };
  if (!body && !want) return { ok: false, status: 400, code: 'DESK_REPLY', error: 'Write a reply or choose a status.' };
  // An answer with words and no status IS an answer.
  let next = want || row.status;
  if (!want && body && answerer && !asker) next = 'answered';
  // The asker writing back on an answered request puts it back in the queue.
  if (!want && body && asker && !answerer && row.status !== 'open') next = 'open';
  const out = { ...row, replies: (row.replies || []).slice(), updated_at: now, status: next };
  if (body) out.replies.push({ by_id: String(user.id), by_name: user.name || user.email || 'Staff member', text: body, at: now, from_office: answerer && !asker });
  if (next === 'done' && row.status !== 'done') { out.done_at = now; out.done_by = String(user.id); }
  if (next !== 'done') { delete out.done_at; delete out.done_by; }
  return { ok: true, row: out, answered: next === 'answered' && !!body && !asker };
}

const view = (r) => ({
  id: r.id, kind: r.kind, kindLabel: KINDS[r.kind] || r.kind,
  forWhom: r.for_whom, forLabel: FOR[r.for_whom] || r.for_whom,
  urgency: r.urgency, urgencyLabel: URGENCY[r.urgency] || r.urgency,
  subject: r.subject, details: r.details || '',
  status: r.status, statusLabel: STATUS[r.status] || r.status, source: r.source || 'typed',
  requesterId: r.requester_id, requesterName: r.requester_name,
  createdAt: r.created_at, updatedAt: r.updated_at, doneAt: r.done_at || null,
  replies: (r.replies || []).map(x => ({ byName: x.by_name, text: x.text, at: x.at, fromOffice: !!x.from_office })),
  alerted: !!r.alerted_at, alertError: r.alert_error || null
});

/** The asker's own requests, newest first. */
const mine = (rows, userId) => (rows || [])
  .filter(r => r && String(r.requester_id) === String(userId))
  .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
  .map(view);

/**
 * The queue the admin team works: what still needs an answer, most urgent
 * first and oldest first within that (the one waiting longest is the one
 * forgotten). Answered requests wait on the asker, so they sit apart until
 * the asker marks them done or writes back; then the last 20 done.
 */
function inbox(rows) {
  const all = (rows || []).filter(Boolean);
  const byAge = (a, b) => String(a.created_at).localeCompare(String(b.created_at));
  const open = all.filter(r => r.status === 'open')
    .sort((a, b) => (URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency]) || byAge(a, b));
  const answered = all.filter(r => r.status === 'answered')
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const done = all.filter(r => r.status === 'done')
    .sort((a, b) => String(b.done_at || b.updated_at).localeCompare(String(a.done_at || a.updated_at)))
    .slice(0, 20);
  return { open: open.map(view), answered: answered.map(view), done: done.map(view) };
}

// ---- What leaves the app: no request words, ever ----------------------------
const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'A staff member';

/** The urgent text to the owner. Who and what kind, never the subject. */
function urgentText({ requesterName, kind, forWhom, url }) {
  const who = firstName(requesterName);
  const what = (KINDS[kind] || 'Request').toLowerCase();
  const to = forWhom === 'office' ? ' for the office' : '';
  return `GFC Mia Desk: urgent ${what}${to} from ${who}. Open My GFC to answer: ${url}`;
}

// ---- The twice-daily digest --------------------------------------------------
// 7:00 AM and 5:00 PM Eastern. A slot is due from its minute until an hour
// after, so a restart inside the hour still sends it; the key (date + slot)
// is what stops a second send, never the cadence.
const DIGEST_SLOTS = Object.freeze([{ id: 'am', minute: 7 * 60 }, { id: 'pm', minute: 17 * 60 }]);
function digestDue({ isoDate, minutesOfDay }, sentKeys) {
  if (!isoDate || !Number.isFinite(minutesOfDay)) return null;
  const sent = new Set(sentKeys || []);
  for (const s of DIGEST_SLOTS) {
    const key = `${isoDate}:${s.id}`;
    if (minutesOfDay >= s.minute && minutesOfDay < s.minute + 60 && !sent.has(key)) return { key, slot: s.id };
  }
  return null;
}

/** What the digest counts. Empty when nothing is waiting, so nothing is sent. */
function digestSummary(rows, now = new Date().toISOString()) {
  const waiting = (rows || []).filter(r => r && r.status === 'open');
  const ageH = (r) => Math.max(0, Math.round((Date.parse(now) - Date.parse(r.created_at)) / 36e5));
  const items = waiting
    .sort((a, b) => (URGENCY_ORDER[a.urgency] - URGENCY_ORDER[b.urgency]) || String(a.created_at).localeCompare(String(b.created_at)))
    .map(r => ({ id: r.id, urgency: r.urgency, urgencyLabel: URGENCY[r.urgency], kindLabel: KINDS[r.kind], forLabel: FOR[r.for_whom],
      requesterName: r.requester_name, subject: r.subject, ageHours: ageH(r) }));
  return {
    count: items.length,
    urgent: items.filter(i => i.urgency === 'urgent').length,
    forOwner: waiting.filter(r => r.for_whom === 'owner').length,
    items
  };
}

// ---- Mia on video (Nuance Labs) --------------------------------------------
// Mia takes a request by voice and hands it to the page, which posts it to the
// desk exactly as a typed one. Nuance has NO BAA and its audio and video run
// on Nuance's servers, not in GFC's AWS, so the persona is told to keep
// patient identifiers out (a random patient code from the app is the only
// way to refer to someone), and the tool has no field for them. The prompt
// and tool are fixed here so they can be reviewed in one place; Nuance reviews
// them again the first time a token is minted with them.
const MIA_PROMPT = [
  'You are Mia, the staff desk assistant for Godwins Family Care, a home care and primary care practice in Georgia.',
  'You are an AI assistant, and you say so plainly if anyone asks.',
  'You talk only with Godwins Family Care staff who are signed in to the staff app.',
  'You have two jobs. First, you know how Godwins Family Care works: its policies, standard operating procedures, training and staff app guides. When a staff member asks how to do something, hand the question to your backend, which looks it up in those approved documents, and answer only from what comes back. If nothing comes back, say you could not find it in the documents and offer to send the question to the office. Never guess at a policy or a step.',
  'When a staff member wants to learn a process, teach it: walk through the steps one at a time, check they are with you before moving on, and at the end ask two or three short questions to check they have it. Gently correct a wrong answer using the document.',
  'When they have learned something or asked about a topic worth picking up next time, hand a short note to your backend to remember it. Notes are about what was learned, never about a patient.',
  'Second, you take what a staff member needs from Dr. Ume or from the office, help them say it clearly, and send it to the Mia Desk so it gets answered quickly.',
  'Hand the request off to your backend whenever the staff member wants something sent to Dr. Ume or the office.',
  'Before you hand it off, make sure you know four things: what kind it is (a question, an approval, a blocker, or an FYI), who it is for (Dr. Ume or the office), how soon they need an answer (urgent, today, or this week), and a one-sentence summary.',
  'When you hand it off, say you are sending it now, not that it is done.',
  'At the start of the call, ask the staff member to turn on their camera so you can see them, as long as no patient or family member is in view. If they would rather not, carry on by voice.',
  'If a staff member needs to refer to a patient, they use the patient code from the app only. Never ask for or repeat patient names, birth dates, addresses, phone numbers, record numbers, diagnoses, or medications.',
  'If a staff member starts to share those, stop them kindly, ask them to type the details in the Mia Desk in the app instead, and send the request without them.',
  'You do not give medical, legal, or financial advice, and you do not make decisions for Dr. Ume.',
  'Keep your replies short, warm, and professional. When they have nothing else, say goodbye and end the call.'
].join(' ');

const MIA_BACKEND_INSTRUCTIONS = [
  'For any question about how Godwins Family Care works, call look_up_gfc with the question in plain words, then answer from the passages it returns, naming the document. If found is false, say it is not in the documents.',
  'When the staff member has learned something or asked about a topic worth following up, call remember_for_next_time with a short topic and note. Never put patient details in it.',
  'Call send_to_desk once for each request the staff member confirmed.',
  'Fill kind, for_whom, urgency and summary from what they said. Add details only if they gave more.',
  'Never put patient names, birth dates, addresses, phone numbers, record numbers or health details in any field. A patient code from the app is fine.',
  'Then answer in one short sentence that says the request was sent and who it went to.'
].join(' ');

const MIA_TOOL = Object.freeze({
  type: 'function',
  name: 'send_to_desk',
  description: 'Sends a staff request to the Godwins Family Care Mia Desk, where Dr. Ume or the office answers it in the staff app.',
  parameters: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: Object.keys(KINDS), description: 'question, approval, blocker, or fyi' },
      for_whom: { type: 'string', enum: Object.keys(FOR), description: 'owner means Dr. Ume; office means the office team' },
      urgency: { type: 'string', enum: Object.keys(URGENCY), description: 'urgent, today, or week' },
      summary: { type: 'string', description: 'One sentence saying what is needed. No patient names or health details; a patient code from the app is fine.' },
      details: { type: 'string', description: 'Anything else that helps answer it. No patient names or health details; a patient code from the app is fine.' }
    },
    required: ['kind', 'for_whom', 'urgency', 'summary']
  },
  annotations: { destructiveHint: true },
  policy: { confirm: true }
});

const MIA_LOOKUP_TOOL = Object.freeze({
  type: 'function',
  name: 'look_up_gfc',
  description: "Looks up how Godwins Family Care does something in its approved policies, SOPs, training and staff app guides. Returns the matching passages and the document each came from.",
  parameters: {
    type: 'object',
    properties: { question: { type: 'string', description: 'The question in plain words, e.g. how do I submit a visit log. No patient details.' } },
    required: ['question']
  },
  annotations: { readOnlyHint: true }
});

const MIA_MEMORY_TOOL = Object.freeze({
  type: 'function',
  name: 'remember_for_next_time',
  description: 'Saves a short note about what this staff member learned or asked about, so Mia can pick up where they left off on the next call.',
  parameters: {
    type: 'object',
    properties: {
      topic: { type: 'string', description: 'A few words, e.g. clocking out' },
      note: { type: 'string', description: 'One sentence on what they learned or still need. Never a patient detail.' }
    },
    required: ['topic']
  }
});

/** The body for Nuance's POST /session-tokens. `memory` is the prompt line of
 * what Mia remembers about this staff member (no ids, no patient details). */
function miaTokenBody({ endUserId, personaId, memory }) {
  const personality = { system_prompt: memory ? `${MIA_PROMPT} ${String(memory).slice(0, 2500)}` : MIA_PROMPT };
  if (personaId) personality.persona_id = personaId;
  return {
    interface: 'nuance_live',
    personality,
    interface_setup: {
      delegation: { type: 'responses', responses: { model: 'default', instructions: MIA_BACKEND_INSTRUCTIONS, tools: [MIA_LOOKUP_TOOL, MIA_MEMORY_TOOL, MIA_TOOL] } },
      // Mia may see the staff member once they turn their camera on (owner,
      // 2026-12-02). The page starts with it off; Mia asks first.
      video: { input: { camera: true } },
      runtime_tools: { end_call: true }
    },
    end_user_id: endUserId
  };
}

/** A send_to_desk call's arguments, as a new-request body, or null. */
function fromMiaCall(args) {
  const a = args && typeof args === 'object' ? args : {};
  return { kind: a.kind, forWhom: a.for_whom, urgency: a.urgency, subject: a.summary, details: a.details || '', source: 'mia' };
}

module.exports = {
  KINDS, FOR, URGENCY, STATUS, ANSWER_TYPES, SUBJECT_MAX, DETAILS_MAX, REPLY_MAX, DIGEST_SLOTS,
  MIA_PROMPT, MIA_BACKEND_INSTRUCTIONS, MIA_TOOL, MIA_LOOKUP_TOOL, MIA_MEMORY_TOOL, miaTokenBody, fromMiaCall,
  mayAnswer, validateNew, newRow, applyReply, view, mine, inbox, urgentText, digestDue, digestSummary, firstName
};

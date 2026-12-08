// ============================================================================
// GODWINS FAMILY CARE — patient texts handed to the right person, as they land.
//
// Owner, 2026-12-03: "need us to fix the quo webhook so this happens". A text
// from a patient or their POA on either GFC line (the Main line or the
// Clinical / Care Coordination line, 346) is sorted as CLINICAL or CLINICAL
// OPERATIONS. Clinical goes to the Clinical Care Coordinator (Dr. Eldeeb),
// clinical operations to the Clinical Operations Coordinator (Marjorie). Each
// handoff is a text to that person, sent at once (owner chose "send right
// away" over approving each one), plus a to-do in their task list.
//
// THE RULES THAT SHAPE THIS FILE:
//
//  1. The handoff TEXT carries the patient's name, a callback number and a
//     one-line reason, and nothing clinical. The reason is a fixed label from
//     the list below, never words lifted from the patient's message, so a
//     text about chest pain reads "Urgent: call back now", not "chest pain".
//     The full message is in the app (the Care Team thread and the to-do),
//     behind a sign-in.
//  2. When the sort is unsure, it goes to CLINICAL. A clinician reading a
//     scheduling question costs a minute; a clinical question sitting in an
//     operations queue can cost much more.
//  3. Any clinical word wins over any operations word: "can you reschedule,
//     my sugar has been high" is clinical.
//  4. Who receives each kind is an admin setting (text_handoff_settings),
//     never a name in code. People change roles; the rule does not.
//
// This file is pure: no database, no network. routes/messaging.js does the
// storing and sending.
// ============================================================================
'use strict';

const ROUTES = Object.freeze({ CLINICAL: 'clinical', OPERATIONS: 'operations' });

// Read top to bottom; the first rule whose pattern matches names the reason.
// Patterns are word-bounded and case-insensitive. Kept deliberately plain so
// anyone can read why a text went where it went.
const URGENT_RULES = [
  { reason: 'Urgent: call back now', re: /\b(911|chest pain|can'?t breathe|cannot breathe|short(ness)? of breath|trouble breathing|fell|fallen|a fall|unresponsive|passed out|faint(ed)?|stroke|seizure|bleeding|overdos(e|ed)|suicid\w*|kill (myself|himself|herself)|emergency|er\b|ambulance)\b/i }
];
const CLINICAL_RULES = [
  { reason: 'Medication question', re: /\b(med|meds|medication\w*|medicine\w*|refill\w*|prescri\w*|rx|pharmacy|pills?|dose|dosage|inhaler|insulin)\b/i },
  { reason: 'Test results question', re: /\b(lab|labs|results?|blood ?work|x-?ray|scan|mri|ct)\b/i },
  { reason: 'Health question', re: /\b(pain|hurts?|hurting|fever|sick|ill|symptom\w*|dizz\w*|nause\w*|vomit\w*|diarrh\w*|cough\w*|swell\w*|swollen|wound|rash|infection|bp|blood pressure|sugar|glucose|a1c|oxygen|confus\w*|hospital\w*|discharg\w*|appetite|sleep\w*|anxi\w*|depress\w*|sore|bruis\w*|weak\w*|tired)\b/i }
];
const OPERATIONS_RULES = [
  { reason: 'Scheduling', re: /\b(schedul\w*|reschedul\w*|appointment\w*|appt|visit\w*|cancel\w*|come (by|out|over)|what time|when (is|are|will)|tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|calendar)\b/i },
  { reason: 'Billing or insurance', re: /\b(bill\w*|invoice\w*|pay|paid|payment\w*|copay|co-pay|charge\w*|statement\w*|insurance|medicare|medicaid|tricare|humana|aetna|uhc|united ?health\w*|cost|price)\b/i },
  { reason: 'Caregiver visits', re: /\b(caregiver\w*|aide\w*|shift\w*|sitter|home care|personal care)\b/i },
  { reason: 'Portal or login', re: /\b(portal|log ?in|password|sign ?in|account|app)\b/i },
  { reason: 'Paperwork or records', re: /\b(form\w*|paperwork|records?|fax\w*|document\w*|letter|sign\w*|consent\w*|fmla|disability)\b/i },
  { reason: 'Contact details change', re: /\b(address|moved|new (number|phone)|phone number|email)\b/i }
];

const firstMatch = (rules, text) => {
  for (const r of rules) if (r.re.test(text)) return r.reason;
  return null;
};

// Sort one text. Returns { route, reason, urgent }.
function classify(body) {
  const text = String(body || '').replace(/\s+/g, ' ').trim();
  const urgent = firstMatch(URGENT_RULES, text);
  if (urgent) return { route: ROUTES.CLINICAL, reason: urgent, urgent: true };
  const clinical = firstMatch(CLINICAL_RULES, text);
  if (clinical) return { route: ROUTES.CLINICAL, reason: clinical, urgent: false };
  const ops = firstMatch(OPERATIONS_RULES, text);
  if (ops) return { route: ROUTES.OPERATIONS, reason: ops, urgent: false };
  // Rule 2: unsure goes to clinical.
  return { route: ROUTES.CLINICAL, reason: 'General message, please read', urgent: false };
}

const prettyPhone = (e164) => {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(String(e164 || ''));
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : String(e164 || 'unknown number');
};

const LINE_LABEL = { main: 'Main line', care_team: '346 line', clinical: 'RingRx clinical line' };

// The text to the coordinator. Rule 1: name, callback, reason, nothing else.
// `patientName` is null for a number that is not on file.
function handoffText({ patientName, fromPoa = false, poaName = null, callback, reason, line, url }) {
  const who = patientName
    ? (fromPoa ? `${patientName} (from POA${poaName ? ` ${poaName}` : ''})` : patientName)
    : 'a number not on file';
  const parts = [
    `GFC patient text on the ${LINE_LABEL[line] || 'office line'}: ${who}.`,
    `Call back ${prettyPhone(callback)}.`,
    `Reason: ${reason}.`
  ];
  if (url) parts.push(`Open: ${url}`);
  return parts.join(' ');
}

// The to-do the coordinator sees in the app. The title follows rule 1 too
// (the task list and its email notice show titles); the full message goes in
// the detail, which only the assignee can open.
function taskFields({ patientName, fromPoa, poaName, callback, reason, urgent, line, body, at }) {
  return {
    title: `Text from ${fromPoa ? `POA${poaName ? ` ${poaName}` : ''} for ` : ''}${patientName}: ${reason}`.slice(0, 200),
    detail: [
      `Callback: ${prettyPhone(callback)}`,
      `Line: ${LINE_LABEL[line] || 'office line'}`,
      `Received: ${at}`,
      '',
      'Their message:',
      String(body || '').slice(0, 1700)
    ].join('\n'),
    category: 'call',
    priority: urgent ? 'urgent' : 'soon'
  };
}

// The admin setting. Returns who receives each kind, or null when unset or
// when the person saved there can no longer take a to-do (left, deactivated).
function recipientFor(route, settings, users, canTakeTasks) {
  const id = settings && (route === ROUTES.OPERATIONS ? settings.operationsUserId : settings.clinicalUserId);
  if (!id) return null;
  const u = (users || []).find(x => x && String(x.id) === String(id));
  if (!u || (u.accountStatus || 'active') === 'inactive') return null;
  if (typeof canTakeTasks === 'function' && !canTakeTasks(u)) return null;
  return u;
}

// Several texts in a row from one patient are one conversation: they join the
// open handoff made for that patient and that recipient in the last two hours,
// and the coordinator is not texted again for each one.
const FOLLOW_ON_MS = 2 * 60 * 60 * 1000;
function openHandoffToJoin(handoffs, { clientId, phone, assigneeId, now }) {
  const since = (now || Date.now()) - FOLLOW_ON_MS;
  return (handoffs || []).filter(h => h && h.assigneeId === String(assigneeId) &&
    (clientId ? h.clientId === String(clientId) : (!h.clientId && h.phone === phone)) &&
    Date.parse(h.at) >= since)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null;
}

module.exports = { ROUTES, classify, handoffText, taskFields, recipientFor, openHandoffToJoin, prettyPhone, FOLLOW_ON_MS, LINE_LABEL };

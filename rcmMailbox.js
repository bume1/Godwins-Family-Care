'use strict';
// The Availity SFTP mailbox, read on a schedule (RCM build, owner, 2026-12-04).
//
// Claims go OUT from OpenEMR: its own X12 partner setting uploads each 837 to
// Availity by SFTP (the "auto_sftp_claims_to_x12_partner" global and the
// X12_SFTP background service, present in 8.4). OpenEMR 8.4 cannot pull the
// answers back, so this module does: every 999, 277CA and 835 Availity drops
// in the mailbox is downloaded and read into the claim ledger through the same
// reader a person uploading a file by hand uses.
//
// Rules this module keeps:
//  - It never deletes or moves anything on Availity's side. A file it read is
//    remembered by name, size and date so it is not downloaded again; the
//    ledger also recognises a file by its contents, so a re-download changes
//    nothing.
//  - A file that could not be DOWNLOADED is not remembered, so the next run
//    tries it again. A file that was downloaded and is not a response file (a
//    report, a 837 echo) IS remembered, with the reason, so it is not fetched
//    on every run forever.
//  - The password never leaves the server and never appears in a status, a
//    log line or an error message.
//  - Nothing here decides what a file means. That is x12Responses.js and
//    rcmLedger.js, reached through the `ingest` function the caller passes.

const DEFAULT_HOST = 'files.availity.com';
const DEFAULT_PORT = 22;
const DEFAULT_RECEIVE_DIR = 'ReceiveFiles';
const DEFAULT_INTERVAL_MINUTES = 30;
const MIN_INTERVAL_MINUTES = 5;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_FILES_PER_RUN = 200;
const SEEN_LIMIT = 5000;
const HISTORY_LIMIT = 30;
// Availity expires an FTP mailbox password every 90 days (Manage Your FTP
// Mailbox, 2026-12-04). Billing is warned two weeks ahead.
const PASSWORD_LIFETIME_DAYS = 90;
const PASSWORD_WARN_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

const clean = (v) => (typeof v === 'string' ? v.trim() : '');

// Where the sign-in comes from. An admin saves it on the billing screen
// (stored encrypted; `stored` is what the server decrypted), or the server
// environment carries it. The environment wins when it has a user AND a
// password, so a box set up by hand is never overridden from a screen.
// What is missing is named in full so the setup takes one step, not several.
function mailboxSettings(env = process.env, stored = null) {
  const host = clean(env.AVAILITY_SFTP_HOST) || DEFAULT_HOST;
  const portRaw = Number(clean(env.AVAILITY_SFTP_PORT) || DEFAULT_PORT);
  const port = Number.isInteger(portRaw) && portRaw > 0 && portRaw < 65536 ? portRaw : DEFAULT_PORT;
  const envUser = clean(env.AVAILITY_SFTP_USER);
  const envPassword = typeof env.AVAILITY_SFTP_PASSWORD === 'string' ? env.AVAILITY_SFTP_PASSWORD : '';
  const st = stored && typeof stored === 'object' ? stored : null;
  const fromEnv = !!(envUser && envPassword);
  const username = fromEnv ? envUser : (clean(st && st.username) || envUser);
  const password = fromEnv ? envPassword : (st && typeof st.password === 'string' ? st.password : '');
  const source = fromEnv ? 'server' : (st && st.password ? 'saved' : null);
  const passwordSetAt = !fromEnv && st && st.passwordSetAt ? String(st.passwordSetAt) : null;
  const receiveDir = (clean(env.AVAILITY_SFTP_RECEIVE_DIR) || DEFAULT_RECEIVE_DIR).replace(/\/+$/, '') || '/';
  const minsRaw = Number(clean(env.AVAILITY_SFTP_POLL_MINUTES) || DEFAULT_INTERVAL_MINUTES);
  const intervalMinutes = Number.isFinite(minsRaw) ? Math.max(MIN_INTERVAL_MINUTES, Math.round(minsRaw)) : DEFAULT_INTERVAL_MINUTES;
  const off = /^(0|false|off|no)$/i.test(clean(env.AVAILITY_SFTP_ENABLED));
  const missing = [];
  if (!username) missing.push('the mailbox username');
  if (!password) missing.push('the mailbox password');
  return { configured: !off && missing.length === 0, switchedOff: off, missing, host, port, username, password, source, passwordSetAt, receiveDir, intervalMinutes };
}

// When the saved password runs out, and whether billing should be told now.
// Only a password saved on the screen has a known date; one set on the server
// by hand does not, so nothing is claimed about it.
function passwordExpiry(passwordSetAt, now = new Date()) {
  const set = passwordSetAt ? new Date(passwordSetAt) : null;
  if (!set || Number.isNaN(set.getTime())) return null;
  const expiresAt = new Date(set.getTime() + PASSWORD_LIFETIME_DAYS * DAY_MS);
  const daysLeft = Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS);
  return { expiresAt: expiresAt.toISOString(), daysLeft, expired: daysLeft <= 0, warn: daysLeft <= PASSWORD_WARN_DAYS };
}

// What a username or password must look like before it is saved. Availity's
// own rules, so a typo is caught here rather than at the next sign-in.
function validateCredentials({ username, password }) {
  const u = clean(username);
  const errors = [];
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.@-]{2,99}$/.test(u)) errors.push('The username is 3 to 100 letters, numbers, _ - . or @, and cannot start with - . or @.');
  const p = typeof password === 'string' ? password : '';
  if (p.length < 14) errors.push('Availity mailbox passwords are at least 14 characters.');
  else if (!/[A-Z]/.test(p) || !/[a-z]/.test(p) || !/[0-9]/.test(p) || !/[^A-Za-z0-9]/.test(p)) errors.push('Availity mailbox passwords have an upper-case letter, a lower-case letter, a number and a symbol.');
  if (p && /[\r\n]/.test(p)) errors.push('The password cannot contain a line break.');
  return { ok: errors.length === 0, errors, username: u };
}

// What a screen may be shown. No password, ever.
function publicSettings(s, now = new Date()) {
  return { configured: s.configured, switchedOff: s.switchedOff, missing: s.missing.slice(), host: s.host, port: s.port, username: s.username || null, source: s.source || null, passwordSetAt: s.passwordSetAt || null, passwordExpiry: passwordExpiry(s.passwordSetAt, now), receiveDir: s.receiveDir, intervalMinutes: s.intervalMinutes };
}

const seenKey = (f) => `${f.name}|${f.size}|${f.modifyTime}`;

function joinPath(dir, name) {
  if (!dir || dir === '.') return name;
  return `${dir.replace(/\/+$/, '')}/${name}`;
}

// Turn an SFTP or network failure into a sentence an office can act on. The
// raw message is kept for an admin; the password cannot be in it because it
// is never put into a message here, and is scrubbed in case a library echoes it.
function describeFailure(err, settings) {
  const raw = String((err && err.message) || err || 'unknown error');
  const msg = settings && settings.password ? raw.split(settings.password).join('[hidden]') : raw;
  const code = err && err.code;
  let hint = null;
  if (/authentication|All configured authentication methods failed|permission denied \(password/i.test(msg)) {
    hint = 'Availity refused the sign-in. The password may have expired (every 90 days) or been mistyped. Reset it under Manage Your FTP Mailbox in Availity, then save the new one on the billing screen.';
  } else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /getaddrinfo/i.test(msg)) {
    hint = `The server could not find ${settings ? settings.host : 'the Availity host'}. Check the host name and the server's network.`;
  } else if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || /timed out|ECONNREFUSED|ETIMEDOUT/i.test(msg)) {
    hint = 'The server could not reach Availity on the SFTP port. The host may need its outbound firewall opened to Availity.';
  } else if (/No such file|does not exist|ENOENT/i.test(msg)) {
    hint = `The folder "${settings ? settings.receiveDir : ''}" is not in the mailbox. Availity puts responses in ReceiveFiles; if this mailbox differs, set AVAILITY_SFTP_RECEIVE_DIR on the server.`;
  }
  return { message: msg.slice(0, 500), hint };
}

// One run. `connect(settings)` returns a client with list(dir), get(path) and
// end(); `ingest({ text, fileName })` reads one file into the ledger and
// returns { outcome, type, message } where outcome is read | duplicate |
// not_response | too_large. `state` is the stored mailbox state; the updated
// state is returned, never written here.
async function pullOnce({ connect, settings, state, ingest, now = () => new Date() }) {
  const prior = state && typeof state === 'object' ? state : {};
  const seen = { ...(prior.seen || {}) };
  const counts = { listed: 0, new: 0, read: 0, duplicate: 0, skipped: 0, failed: 0 };
  const files = [];
  const startedAt = now().toISOString();
  let client = null;
  let run;
  if (!settings || !settings.configured) {
    run = { at: startedAt, ok: false, counts, files, error: settings && settings.switchedOff ? 'Reading the Availity mailbox is switched off.' : `The Availity mailbox is not set up. Missing ${(settings && settings.missing || []).join(' and ')}.`, hint: null };
  } else {
    try {
      client = await connect(settings);
      const listing = await client.list(settings.receiveDir);
      const regular = (listing || []).filter(f => f && f.type === '-' && typeof f.name === 'string' && !f.name.startsWith('.'));
      counts.listed = regular.length;
      const fresh = regular.filter(f => !seen[seenKey(f)])
        .sort((a, b) => (Number(a.modifyTime) || 0) - (Number(b.modifyTime) || 0))
        .slice(0, MAX_FILES_PER_RUN);
      counts.new = fresh.length;
      for (const f of fresh) {
        const entry = { name: f.name, size: f.size, at: now().toISOString() };
        if (Number(f.size) > MAX_FILE_BYTES) {
          entry.outcome = 'too_large';
          entry.message = 'Larger than any response file this practice should receive; not downloaded.';
          counts.skipped++;
          seen[seenKey(f)] = entry;
          files.push(entry);
          continue;
        }
        let text;
        try {
          const buf = await client.get(joinPath(settings.receiveDir, f.name));
          text = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
        } catch (err) {
          // Not remembered: the next run tries this file again.
          entry.outcome = 'download_failed';
          entry.message = describeFailure(err, settings).message;
          counts.failed++;
          files.push(entry);
          continue;
        }
        let result;
        try {
          result = await ingest({ text, fileName: f.name });
        } catch (err) {
          entry.outcome = 'download_failed';
          entry.message = `Downloaded but could not be read into the ledger: ${describeFailure(err, settings).message}`;
          counts.failed++;
          files.push(entry);
          continue;
        }
        entry.outcome = result.outcome;
        entry.type = result.type || null;
        entry.message = result.message || '';
        if (result.outcome === 'read') counts.read++;
        else if (result.outcome === 'duplicate') counts.duplicate++;
        else counts.skipped++;
        seen[seenKey(f)] = entry;
        files.push(entry);
      }
      run = { at: startedAt, ok: counts.failed === 0, counts, files, error: counts.failed ? `${counts.failed} file${counts.failed === 1 ? '' : 's'} could not be downloaded and will be tried again.` : null, hint: null };
    } catch (err) {
      const d = describeFailure(err, settings);
      run = { at: startedAt, ok: false, counts, files, error: d.message, hint: d.hint };
    } finally {
      if (client && typeof client.end === 'function') {
        try { await client.end(); } catch (e) { /* closing a dead connection is not a failure of the run */ }
      }
    }
  }
  run.finishedAt = now().toISOString();
  // Keep the memory of read files bounded: newest kept.
  const seenEntries = Object.entries(seen);
  const trimmedSeen = seenEntries.length > SEEN_LIMIT
    ? Object.fromEntries(seenEntries.sort((a, b) => String(b[1].at).localeCompare(String(a[1].at))).slice(0, SEEN_LIMIT))
    : seen;
  const history = [run, ...((prior.history || []))].slice(0, HISTORY_LIMIT);
  const lastSuccessAt = run.ok ? run.at : (prior.lastSuccessAt || null);
  return { run, state: { ...prior, seen: trimmedSeen, history, lastRun: run, lastSuccessAt } };
}

// What the screen shows: the last run and the last good one, no file names
// from older runs beyond the history kept.
function mailboxView(settings, state, now = new Date()) {
  const st = state && typeof state === 'object' ? state : {};
  return { settings: publicSettings(settings, now), lastRun: st.lastRun || null, lastSuccessAt: st.lastSuccessAt || null, history: (st.history || []).slice(0, 10) };
}

// The real client. Kept apart so tests pass their own.
function sftpConnector() {
  const SftpClient = require('ssh2-sftp-client');
  return async (settings) => {
    const client = new SftpClient('gfc-availity');
    await client.connect({ host: settings.host, port: settings.port, username: settings.username, password: settings.password, readyTimeout: 20000, retries: 1 });
    return client;
  };
}

module.exports = {
  DEFAULT_HOST, DEFAULT_PORT, DEFAULT_RECEIVE_DIR, DEFAULT_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES, MAX_FILE_BYTES,
  PASSWORD_LIFETIME_DAYS, PASSWORD_WARN_DAYS, passwordExpiry, validateCredentials,
  mailboxSettings, publicSettings, pullOnce, mailboxView, describeFailure, seenKey, sftpConnector
};

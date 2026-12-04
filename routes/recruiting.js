// ============================================================================
// RECRUITING routes — website job applications and the office's review queue
// (owner, 2026-12-03). The rules are in recruiting.js; this file stores,
// gates, files the resume and tells people.
//
//   GET  /api/website/apply/options          what the form offers (public)
//   POST /api/website/apply                  an application, with an optional
//                                            resume (public, multipart)
//   GET  /api/recruiting/applications        the queue
//   POST /api/recruiting/applications        add a candidate who applied
//                                            somewhere else (office)
//   GET  /api/recruiting/applications/:id    one application, in full
//   GET  /api/recruiting/applications/:id/resume   the resume file
//   POST /api/recruiting/applications/:id/resume   attach one (upload or
//                                            a Drive link, office)
//   POST /api/recruiting/applications/:id/applied-elsewhere  how an
//                                            office-added candidate applied,
//                                            with their application file
//   GET  /api/recruiting/applications/:id/application-file   that file
//   POST /api/recruiting/applications/:id/stage    move it, with a reason
//                                            where it closes
//   POST /api/recruiting/applications/:id/owner    who is working it
//   POST /api/recruiting/applications/:id/notes    a reviewer's note
//   POST /api/recruiting/applications/:id/screening        book (or move)
//                                            the screening call
//   POST /api/recruiting/applications/:id/screening/cancel cancel it
//   POST /api/recruiting/applications/:id/screening/outcome how it went
//
// Who: the Recruiting module (accountTypes.js): the Super Admin, managers
// and care coordinators by default, and anyone the Super Admin grants it to.
// An application is personal information but not PHI; it is still kept off
// the public routes' responses entirely, and every read is in the activity
// log.
// ============================================================================

'use strict';

const express = require('express');
const crypto = require('crypto');
const multer = require('multer');
const rec = require('../recruiting');
const accountTypes = require('../accountTypes');

const STORE = 'job_applications';
const DONE = 'Thank you. We have your application and will be in touch within two business days.';
// The office's Recruiting Pipeline sheet (owner's choice, 2026-11-28). New
// applications are added to the role's tab (Caregivers, or Clinical & Liaison;
// see rec.sheetTabFor) and their stage kept in step.
const DEFAULT_PIPELINE_SHEET = '1btbhnNCGrhFuONjfEp0Mqw6qxzb1JwnHW1l4B7DtkbE';

module.exports = function createRecruitingRoutes(deps) {
  const { db, authenticateToken, uuidv4, logActivity, getUsers, getAppBaseUrl, sendEmail, emailTemplates, hashIp, makeLimiter, practiceToday } = deps;
  const drive = deps.drive;
  const calendar = deps.calendar;
  const env = deps.env || process.env;
  const officeEmail = () => String(env.RECRUITING_NOTIFY_EMAIL || deps.officeEmail || '').trim();
  const sheetId = () => (env.RECRUITING_PIPELINE_SHEET_ID === undefined ? DEFAULT_PIPELINE_SHEET : String(env.RECRUITING_PIPELINE_SHEET_ID).trim());
  const router = express.Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: rec.RESUME_MAX_BYTES + 1024, files: 1, fields: 120 } });
  const applyLimited = makeLimiter({ max: 5, windowMs: 3600 * 1000 });
  const nowIso = () => new Date().toISOString();
  const rows = async () => ((await db.get(STORE)) || []).filter(Boolean);
  async function save(row) {
    const all = await rows();
    const i = all.findIndex(r => r.id === row.id);
    row.updatedAt = nowIso();
    if (i >= 0) all[i] = row; else all.push(row);
    await db.set(STORE, all);
    return row;
  }
  const appUrl = async (row) => `${await getAppBaseUrl()}/recruiting#${row.id}`;
  const say = (p) => String(p || '');

  // ---- the gate -----------------------------------------------------------
  const requireRecruiter = (req, res, next) => {
    const u = req.user;
    if (u && u.accountStatus !== 'inactive' && accountTypes.hasModule(u, 'recruiting')) return next();
    return res.status(403).json({ error: 'Recruiting is for the office. Ask the Super Admin for the Recruiting module.', code: 'RECRUITING_ONLY' });
  };
  const load = async (req, res) => {
    const row = (await rows()).find(r => r.id === req.params.id);
    if (!row) { res.status(404).json({ error: 'No application with that id.', code: 'APPLICATION_NOT_FOUND' }); return null; }
    return row;
  };
  const actor = (req) => ({ id: req.user.id, name: req.user.name || req.user.email || 'Staff' });

  // ---- the Recruiting Pipeline sheet, best-effort ------------------------
  // The app is the record. The sheet is kept in step so the office's one
  // pipeline view still shows every candidate; a sheet failure never fails
  // the application or the change, and the screen says the sheet is behind.
  const HAND_KEPT_TAB = 'NP Priority';
  // A short pause between candidates keeps a catch-up inside Google's
  // per-minute write quota.
  const SHEET_PACE_MS = deps.sheetPaceMs != null ? deps.sheetPaceMs : (Number(env.RECRUITING_SHEET_PACE_MS) >= 0 && env.RECRUITING_SHEET_PACE_MS !== undefined ? Number(env.RECRUITING_SHEET_PACE_MS) : 3000);
  // `cache` (optional, used by the catch-up job) holds each tab's rows so a
  // run of 75 candidates reads every tab once instead of 75 times, which
  // keeps it inside Google's read quota. It is kept current as rows are
  // added or adopted, so each candidate sees the rows the last one wrote.
  async function syncSheet(row, cache) {
    const id = sheetId();
    if (!id) return row;
    try {
      const sheets = await drive.getSheetsClient();
      const values = rec.sheetRow(row, await appUrl(row));
      const marker = `App ref ${row.ref}`;
      const tab = `'${rec.sheetTabFor(row.role).replace(/'/g, "''")}'`;
      const readTab = async (range) => {
        if (cache && cache[range]) return cache[range];
        const got = await sheets.spreadsheets.values.get({ spreadsheetId: id, range });
        const v = ((got && got.data && got.data.values) || []).map(r => r.slice());
        if (cache) cache[range] = v;
        return v;
      };
      const all = await readTab(`${tab}!A:O`);
      let at = all.findIndex(r => String(r[9] || '').includes(marker));
      let adopted = !!(row.sheet && row.sheet.adopted);
      // A candidate the office adds by hand is often already a row the
      // office typed into the sheet. Take that row over (same name, no app
      // reference yet) instead of adding a second one, and keep its notes.
      const key = (v) => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
      const want = key(values[0]);
      // An NP the office loaded from the hand-kept NP Priority tab is
      // already in the sheet there. That tab has its own columns and the
      // office keeps it by hand, so it is left alone and no second row is
      // added to Clinical & Liaison.
      if (at < 1 && row.source === 'office' && want && rec.sheetTabFor(row.role) === 'Clinical & Liaison') {
        const names = await readTab(`'${HAND_KEPT_TAB}'!B:B`).catch(() => []);
        if (names.some((r, i) => i >= 1 && key(r[0]) === want)) {
          row.sheet = { synced: true, at: nowIso(), handKept: HAND_KEPT_TAB };
          return row;
        }
      }
      if (at < 1 && row.source === 'office') {
        const hit = all.findIndex((r, i) => i >= 1 && want && key(r[0]) === want && !/App ref /.test(String(r[9] || '')));
        if (hit >= 1) {
          const j = String(all[hit][9] || '').trim();
          const note = j ? `${j} | ${marker}` : marker;
          await sheets.spreadsheets.values.update({ spreadsheetId: id, range: `${tab}!J${hit + 1}`, valueInputOption: 'RAW', requestBody: { values: [[note]] } });
          while (all[hit].length < 10) all[hit].push('');
          all[hit][9] = note;
          at = hit; adopted = true;
        }
      }
      if (at >= 1) {
        // Only the columns the app owns move: Status, Stage, Next step, Next
        // step date, Owner. A note the office typed in the sheet stays.
        const n = at + 1;
        await sheets.spreadsheets.values.update({ spreadsheetId: id, range: `${tab}!I${n}`, valueInputOption: 'RAW', requestBody: { values: [[values[8]]] } });
        await sheets.spreadsheets.values.update({ spreadsheetId: id, range: `${tab}!L${n}:O${n}`, valueInputOption: 'RAW', requestBody: { values: [values.slice(11, 15)] } });
      } else {
        await sheets.spreadsheets.values.append({ spreadsheetId: id, range: `${tab}!A:O`, valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS', requestBody: { values: [values] } });
        if (cache) all.push(values.slice());
      }
      row.sheet = { synced: true, at: nowIso(), ...(adopted ? { adopted: true } : {}) };
    } catch (e) {
      row.sheet = { synced: false, at: nowIso(), error: String((e && e.message) || e).slice(0, 200) };
      console.error('[RECRUITING] pipeline sheet not updated (non-fatal):', row.sheet.error);
    }
    return row;
  }
  // Fire-and-forget after the response, then store what happened.
  function syncLater(row) {
    syncSheet(JSON.parse(JSON.stringify(row))).then(async (r) => {
      const fresh = (await rows()).find(x => x.id === r.id);
      if (fresh) { fresh.sheet = r.sheet; const all = await rows(); const i = all.findIndex(x => x.id === r.id); all[i] = fresh; await db.set(STORE, all); }
    }).catch(err => console.error('[RECRUITING] sheet sync error (non-fatal):', err.message));
  }

  const email = async (to, subject, paragraphs, opts = {}) => {
    if (!to) return { success: false, skipped: true };
    const m = emailTemplates.renderGfcEmail({ paragraphs, ...opts });
    try { return await sendEmail(to, subject, m.text, { htmlBody: m.html }); }
    catch (e) { console.error('[RECRUITING] email failed (non-fatal):', e.message); return { success: false, error: e.message }; }
  };

  // ======================================================================
  // PUBLIC: the application form
  // ======================================================================
  router.get('/api/website/apply/options', (req, res) => {
    res.json({
      roles: rec.ROLES.filter(r => r.open).map(r => ({ id: r.id, label: r.label, title: r.title, family: r.family, transport: !!r.transport, licenseTypes: r.licenseTypes || null })),
      days: rec.DAYS, positions: rec.POSITIONS, certTypes: rec.CERT_TYPES, sources: rec.SOURCES,
      years: rec.YEARS, employmentTypes: rec.EMPLOYMENT_TYPES, payPreferences: rec.PAY_PREFERENCES, deaStatus: rec.DEA_STATUS, partnerTypes: rec.PARTNER_TYPES,
      citizenship: rec.CITIZENSHIP, crimeQuestions: rec.CRIME_QUESTIONS, maxResumeBytes: rec.RESUME_MAX_BYTES
    });
  });

  const takeResume = (req, res, next) => upload.single('resume')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'The resume is over 5 MB. Please upload a smaller file.', code: 'RESUME_TOO_LARGE' });
    return res.status(400).json({ error: 'The form could not be read. Please try again.', code: 'APPLY_BAD_FORM' });
  });

  router.post('/api/website/apply', takeResume, async (req, res) => {
    try {
      const b = req.body || {};
      if (b.website) return res.json({ message: DONE }); // honeypot
      const n = rec.normalizeApplication(b, { today: practiceToday() });
      if (n.error) return res.status(400).json(n);
      // Check the file before anything is stored, so a bad file is a clear
      // refusal the applicant can fix, not an application with a hole in it.
      let resumeCheck = null;
      if (req.file) {
        resumeCheck = rec.checkResume(req.file.buffer, req.file.originalname);
        if (!resumeCheck.ok) return res.status(400).json({ error: resumeCheck.error, code: resumeCheck.code });
      }
      const ipKey = hashIp(req);
      if (applyLimited(ipKey)) return res.status(429).json({ error: 'Too many applications from here. Please try again in an hour, or call (404) 913-6705.', code: 'APPLY_RATE_LIMITED' });
      const at = nowIso();
      const row = rec.buildRow({ id: uuidv4(), ref: rec.makeRef(crypto.randomBytes), value: n.value, at, ipHash: ipKey });
      if (req.file) {
        // A resume that could not be filed does not lose the application:
        // the office sees "resume could not be saved" and asks for it.
        try {
          const safe = rec.fullName(row).replace(/[^A-Za-z0-9 .-]/g, '').trim() || 'Applicant';
          const stored = await drive.uploadJobApplicationFile(`${row.ref} ${safe}`, `${safe} - Resume.${resumeCheck.ext}`, req.file.buffer, resumeCheck.mime);
          row.resume = { fileId: stored.fileId, fileName: `${safe} - Resume.${resumeCheck.ext}`, mime: resumeCheck.mime, size: req.file.buffer.length, at };
        } catch (e) {
          row.resumeError = 'The resume was sent but could not be saved. Ask the applicant to email it.';
          console.error('[RECRUITING] resume not filed:', e.message);
        }
      }
      await save(row);
      await logActivity('public', 'Website visitor', 'job_application_received', 'job_application', row.id, { role: row.role, ref: row.ref });
      res.json({ message: DONE, ref: row.ref });

      // After the answer: tell the applicant, tell the office, fill the sheet.
      const name = row.applicant.firstName;
      email(row.applicant.email, 'We have your application', [
        'Thank you for applying to Godwins Family Care. We have your application and will be in touch within two business days.',
        `Your reference number is ${row.ref}. If you call us, it helps us find your application.`,
        'If you have questions, reply to this email or call (404) 913-6705.'
      ], { greeting: name, headline: 'Thank you for applying' });
      const office = officeEmail();
      if (office) {
        email(office, `New ${(rec.roleOf(row.role) || {}).label || 'job'} application: ${rec.fullName(row)}`, [
          `${rec.fullName(row)} applied for the ${(rec.roleOf(row.role) || {}).label || row.role} role on the website.`,
          row.resume ? 'A resume is attached to the application in the app.' : (row.resumeError || 'No resume was uploaded.')
        ], { headline: 'New job application', fields: [{ label: 'Reference', value: row.ref }, { label: 'City', value: row.applicant.city }], ctaLabel: 'Review in the app', ctaUrl: await appUrl(row) });
      }
      syncLater(row);
    } catch (error) {
      console.error('Job application error:', error);
      if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again or call (404) 913-6705.', code: 'APPLY_FAILED' });
    }
  });

  // ======================================================================
  // STAFF: the review queue
  // ======================================================================
  router.get('/api/recruiting/applications', authenticateToken, requireRecruiter, async (req, res) => {
    const all = await rows();
    all.sort((a, b) => String(b.submittedAt).localeCompare(String(a.submittedAt)));
    const users = (await getUsers()) || [];
    // Who can be given an application or make a screening call: active team
    // members with the Recruiting module.
    const team = users.filter(u => u && u.accountStatus !== 'inactive' && accountTypes.hasModule(u, 'recruiting'))
      .map(u => ({ id: u.id, name: u.name || u.email })).sort((a, b) => a.name.localeCompare(b.name));
    res.json({
      applications: all.map(rec.summary),
      stages: rec.STAGES, roles: rec.ROLES, team, me: req.user.id,
      screenMethods: rec.SCREEN_METHODS, outcomes: rec.OUTCOMES, screenQuestions: rec.SCREEN_QUESTIONS, screenQuestionsByFamily: rec.SCREEN_QUESTIONS_BY_FAMILY,
      needsReason: rec.NEEDS_REASON, setByAction: rec.SET_BY_ACTION, appliedVia: rec.APPLIED_VIA,
      // How many candidates the pipeline sheet does not have yet, so the
      // screen can offer to catch it up.
      sheetBehind: sheetId() ? all.filter(r => !(r.sheet && r.sheet.synced)).length : 0,
      sheetSync: sheetJobView()
    });
  });

  // Catch the pipeline sheet up. Every change already tries the sheet, but a
  // failure (a Google permission, an outage) leaves rows behind until that
  // candidate changes again. This walks the ones that are behind, one at a
  // time so each sees the rows the last one added, and stores the outcome.
  // The catch-up runs in the background. A request that waited on 75
  // candidates outlived the proxy and was cut off before anything was
  // saved, so the route answers at once, each candidate's result is saved
  // as soon as it is known, and the list reports progress.
  let sheetJob = null;
  const saveSheetResult = async (r) => {
    const all = await rows(); const i = all.findIndex(x => x.id === r.id);
    if (i >= 0) { all[i].sheet = r.sheet; await db.set(STORE, all); }
  };
  async function runSheetJob(todo, job, who) {
    const cache = {};
    for (const r of todo) {
      let out = await syncSheet(JSON.parse(JSON.stringify(r)), cache);
      // Google answers a burst with a quota error; wait it out and try once more.
      if (!out.sheet.synced && /quota|rate limit|429/i.test(out.sheet.error || '')) {
        await new Promise(ok => setTimeout(ok, SHEET_PACE_MS * 20));
        out = await syncSheet(JSON.parse(JSON.stringify(r)), cache);
      }
      await saveSheetResult(out);
      job.done += 1;
      if (!out.sheet.synced) { job.failed += 1; if (!job.error) job.error = out.sheet.error; }
      await new Promise(ok => setTimeout(ok, SHEET_PACE_MS));
    }
    job.running = false; job.finishedAt = nowIso();
    await logActivity(who.id, who.name, 'recruiting_sheet_sync', 'job_application', null, { tried: job.total, failed: job.failed });
  }
  const sheetJobView = () => sheetJob && { running: sheetJob.running, total: sheetJob.total, done: sheetJob.done, failed: sheetJob.failed, error: sheetJob.error, startedAt: sheetJob.startedAt, finishedAt: sheetJob.finishedAt || null };
  router.post('/api/recruiting/sheet/sync', authenticateToken, requireRecruiter, async (req, res) => {
    if (!sheetId()) return res.status(409).json({ error: 'No pipeline sheet is set up.', code: 'NO_PIPELINE_SHEET' });
    if (sheetJob && sheetJob.running) return res.status(202).json({ job: sheetJobView() });
    const everyone = (req.body || {}).all === true;
    const todo = (await rows()).filter(r => everyone || !(r.sheet && r.sheet.synced));
    sheetJob = { running: true, total: todo.length, done: 0, failed: 0, error: null, startedAt: nowIso() };
    const job = sheetJob;
    res.status(202).json({ job: sheetJobView() });
    runSheetJob(todo, job, actor(req)).catch((e) => {
      job.running = false; job.finishedAt = nowIso(); job.error = job.error || String((e && e.message) || e).slice(0, 200);
      console.error('[RECRUITING] sheet catch-up stopped:', job.error);
    });
  });

  // Add a candidate who applied somewhere else: Indeed, ZipRecruiter, email,
  // a phone call, a referral. The office records what it knows; the
  // candidate fills in the application form later from the link.
  router.post('/api/recruiting/applications', authenticateToken, requireRecruiter, async (req, res) => {
    const n = rec.normalizeOfficeCandidate(req.body);
    if (n.error) return res.status(400).json(n);
    const all = await rows();
    const key = (r) => `${String((r.applicant || {}).firstName || '').toLowerCase().trim()}|${String((r.applicant || {}).lastName || '').toLowerCase().trim()}|${r.role}`;
    const dup = all.find(r => key(r) === key(n.value) && (rec.stageOf(r.stage) || {}).open !== false);
    if (dup && (req.body || {}).allowDuplicate !== true) return res.status(409).json({ error: `${rec.fullName(dup)} is already in the pipeline for this role (${rec.stageOf(dup.stage).label}). Open that record instead.`, code: 'CANDIDATE_EXISTS', id: dup.id });
    const row = rec.buildOfficeRow({ id: uuidv4(), ref: rec.makeRef(crypto.randomBytes), value: n.value, at: nowIso(), by: actor(req) });
    await save(row);
    await logActivity(req.user.id, req.user.name, 'job_application_added_by_office', 'job_application', row.id, { role: row.role, ref: row.ref, stage: row.stage });
    res.json({ application: rec.detail(row), summary: rec.summary(row) });
    syncLater(row);
  });

  router.get('/api/recruiting/applications/:id', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    await logActivity(req.user.id, req.user.name, 'job_application_viewed', 'job_application', row.id, {});
    res.json({ application: rec.detail(row), nextStep: rec.nextStep(row) });
  });

  router.get('/api/recruiting/applications/:id/resume', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    if (!row.resume) return res.status(404).json({ error: 'This application has no resume.', code: 'NO_RESUME' });
    try {
      const buf = await drive.downloadFileBuffer(row.resume.fileId);
      await logActivity(req.user.id, req.user.name, 'job_application_resume_opened', 'job_application', row.id, {});
      res.set('Content-Type', row.resume.mime);
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cache-Control', 'no-store');
      res.set('Content-Disposition', `${row.resume.mime === 'application/pdf' ? 'inline' : 'attachment'}; filename="${String(row.resume.fileName).replace(/[^A-Za-z0-9 ._-]/g, '')}"`);
      res.send(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
    } catch (e) {
      console.error('[RECRUITING] resume read failed:', e.message);
      res.status(502).json({ error: 'The resume could not be read from Google Drive. Try again in a minute.', code: 'RESUME_UNAVAILABLE' });
    }
  });

  // ---- attaching files the office already holds --------------------------
  // A candidate added by hand often applied on the earlier GFC form or sent a
  // resume by email, and those files are in Drive. The office attaches them
  // here, by upload or by pasting the Drive link; either way a copy is filed
  // in the candidate's folder under GFC Job Applications. A Drive link is
  // only taken from the recruiting folders, so this cannot be used to pull
  // any other file in the Drive into the app.
  const DEFAULT_IMPORT_FOLDERS = [
    '13pwknPs3a21zYYYkmoa_pzthEIl4yFk9', // Applications (earlier caregiver form)
    '1Fo9xc2qTeoJEYDJGDi8OybhN2c0SzkWk', // Resumes
    '1mPuFKztSPgun1p6hqviQI6_RcJSlrp5O', // Resumes (older)
    '1azhnqT9hURqMKYIj4wbNZ1SDX1dBJZMT', // Applications (People)
    '1fPpUjG4heoNpi30eqbX8RSbIn3pBg-yQ'  // GFC Job Applications
  ];
  const importFolders = () => {
    const extra = String(env.RECRUITING_IMPORT_FOLDER_IDS || '').split(',').map(x => x.trim()).filter(Boolean);
    const root = String(env.RECRUITING_APPLICATIONS_FOLDER_ID || '').trim();
    return new Set([...DEFAULT_IMPORT_FOLDERS, ...extra, ...(root ? [root] : [])]);
  };
  async function inRecruitingFolder(info) {
    const allowed = importFolders();
    let parents = info.parents || [];
    for (let depth = 0; depth < 4 && parents.length; depth++) {
      if (parents.some(p => allowed.has(p))) return true;
      const up = await drive.getFileInfo(parents[0]).catch(() => null);
      parents = (up && up.parents) || [];
    }
    return false;
  }
  const takeFile = (req, res, next) => upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'The file is over 5 MB. Please use a smaller file.', code: 'FILE_TOO_LARGE' });
    return res.status(400).json({ error: 'The upload could not be read. Please try again.', code: 'FILE_BAD_FORM' });
  });
  // The file from an upload or a pasted Drive link: { buf, name } or
  // { error, code, status }. `what` names it in the messages.
  async function incomingFile(req, what) {
    if (req.file) return { buf: req.file.buffer, name: req.file.originalname || '' };
    const link = String((req.body || {}).driveUrl || '').trim();
    if (!link) return null;
    const id = rec.driveIdFrom(link);
    if (!id) return { status: 400, error: 'That does not look like a Google Drive link. Open the file in Drive and copy its link.', code: 'DRIVE_LINK_BAD' };
    let info;
    try { info = await drive.getFileInfo(id); }
    catch (e) { return { status: 400, error: `Drive could not find that ${what}. Check the link, and that the file is in the recruiting folders.`, code: 'DRIVE_FILE_NOT_FOUND' }; }
    if (info.trashed) return { status: 400, error: `That ${what} is in the Drive trash.`, code: 'DRIVE_FILE_TRASHED' };
    if (!(await inRecruitingFolder(info))) return { status: 400, error: `Only files in the recruiting folders (Applications, Resumes, GFC Job Applications) can be attached. Move the ${what} there first.`, code: 'DRIVE_FILE_OUTSIDE' };
    try {
      if (info.mimeType === 'application/vnd.google-apps.document') {
        return { buf: await drive.exportFileBuffer(id, 'application/pdf'), name: `${info.name}.pdf` };
      }
      // A Drive file's name may have lost its extension; the type Drive
      // reports puts it back so the byte check reads it the same way.
      let name = String(info.name || '');
      const ext = { 'application/pdf': '.pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx', 'application/msword': '.doc' }[info.mimeType];
      if (ext && !name.toLowerCase().endsWith(ext)) name += ext;
      return { buf: await drive.downloadFileBuffer(id), name };
    } catch (e) {
      console.error('[RECRUITING] drive read failed:', e.message);
      return { status: 502, error: `The ${what} could not be read from Google Drive. Try again in a minute.`, code: 'DRIVE_READ_FAILED' };
    }
  }
  // Checks the bytes (PDF or Word only), files a copy in the candidate's
  // folder and returns the stored record, or { error }.
  async function fileIt(row, got, what, label) {
    const chk = rec.checkResume(got.buf, got.name);
    if (!chk.ok) return { status: 400, error: chk.error.replace(/resume/g, what), code: chk.code };
    const safe = rec.fullName(row).replace(/[^A-Za-z0-9 .-]/g, '').trim() || 'Applicant';
    const fileName = `${safe} - ${label}.${chk.ext}`;
    try {
      const stored = await drive.uploadJobApplicationFile(`${row.ref} ${safe}`, fileName, got.buf, chk.mime);
      return { file: { fileId: stored.fileId, fileName, mime: chk.mime, size: got.buf.length, at: nowIso() } };
    } catch (e) {
      console.error('[RECRUITING] file not stored:', e.message);
      return { status: 502, error: `The ${what} could not be saved to Google Drive. Try again in a minute.`, code: 'DRIVE_SAVE_FAILED' };
    }
  }

  router.post('/api/recruiting/applications/:id/resume', authenticateToken, requireRecruiter, takeFile, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    const got = await incomingFile(req, 'resume');
    if (!got) return res.status(400).json({ error: 'Choose a file or paste the Drive link to the resume.', code: 'FILE_MISSING' });
    if (got.error) return res.status(got.status).json({ error: got.error, code: got.code });
    const out = await fileIt(row, got, 'resume', 'Resume');
    if (out.error) return res.status(out.status).json({ error: out.error, code: out.code });
    const who = actor(req);
    const replaced = !!row.resume;
    row.resume = { ...out.file, by: who.id, byName: who.name };
    delete row.resumeError;
    row.notes.push({ at: nowIso(), by: who.id, byName: who.name, text: replaced ? 'Replaced the resume.' : 'Attached the resume.', system: true });
    await save(row);
    await logActivity(req.user.id, req.user.name, 'job_application_resume_attached', 'job_application', row.id, { replaced, from: req.file ? 'upload' : 'drive' });
    res.json({ application: rec.detail(row), summary: rec.summary(row) });
  });

  // How a candidate added by hand applied, and their application if we
  // hold it. A website application is its own record and needs none of this.
  router.post('/api/recruiting/applications/:id/applied-elsewhere', authenticateToken, requireRecruiter, takeFile, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    if (row.source !== 'office') return res.status(409).json({ error: 'This candidate applied on the website; their application is already here.', code: 'APPLIED_ON_WEBSITE' });
    const n = rec.normalizeAppliedElsewhere(req.body);
    if (n.error) return res.status(400).json(n);
    const prev = row.appliedElsewhere || null;
    if (!n.value && !prev) return res.status(400).json({ error: 'Choose how they applied.', code: 'APPLIED_VIA_UNKNOWN' });
    const got = await incomingFile(req, 'application');
    if (got && got.error) return res.status(got.status).json({ error: got.error, code: got.code });
    let file = prev ? prev.file : null;
    if (got) {
      const out = await fileIt(row, got, 'application', 'Application');
      if (out.error) return res.status(out.status).json({ error: out.error, code: out.code });
      file = out.file;
    }
    const who = actor(req);
    row.appliedElsewhere = { ...(prev || {}), ...(n.value || {}), file, at: nowIso(), by: who.id, byName: who.name };
    row.notes.push({ at: nowIso(), by: who.id, byName: who.name, text: `${rec.appliedElsewhereText(row.appliedElsewhere)}.${got ? ' Application attached.' : ''}`, system: true });
    await save(row);
    await logActivity(req.user.id, req.user.name, 'job_application_applied_elsewhere', 'job_application', row.id, { via: row.appliedElsewhere.via, attached: !!got });
    res.json({ application: rec.detail(row), summary: rec.summary(row) });
  });

  router.get('/api/recruiting/applications/:id/application-file', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    const f = row.appliedElsewhere && row.appliedElsewhere.file;
    if (!f) return res.status(404).json({ error: 'No application file is attached.', code: 'NO_APPLICATION_FILE' });
    try {
      const buf = await drive.downloadFileBuffer(f.fileId);
      await logActivity(req.user.id, req.user.name, 'job_application_file_opened', 'job_application', row.id, {});
      res.set('Content-Type', f.mime);
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cache-Control', 'no-store');
      res.set('Content-Disposition', `${f.mime === 'application/pdf' ? 'inline' : 'attachment'}; filename="${String(f.fileName).replace(/[^A-Za-z0-9 ._-]/g, '')}"`);
      res.send(Buffer.isBuffer(buf) ? buf : Buffer.from(buf));
    } catch (e) {
      console.error('[RECRUITING] application file read failed:', e.message);
      res.status(502).json({ error: 'The application could not be read from Google Drive. Try again in a minute.', code: 'APPLICATION_FILE_UNAVAILABLE' });
    }
  });

  router.post('/api/recruiting/applications/:id/stage', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    const to = String((req.body || {}).stage || '');
    const reason = String((req.body || {}).reason || '').trim().slice(0, 500);
    const chk = rec.checkStageChange(row, to, reason);
    if (!chk.ok) return res.status(400).json({ error: chk.error, code: chk.code });
    const who = actor(req);
    // Closing an application with a call still booked takes the call back.
    if (!rec.stageOf(to).open && row.screening && row.screening.status === 'scheduled') {
      row.screening.status = 'cancelled'; row.screening.cancelledAt = nowIso();
      if (calendar) calendar.removeScreening(db, row.id).catch(() => {});
    }
    row.history.push({ at: nowIso(), by: who.id, byName: who.name, from: row.stage, to, reason: reason || null });
    row.stage = to;
    if (!row.ownerId) { row.ownerId = who.id; row.ownerName = who.name; }
    // A polite close, only when the reviewer asks for it.
    let emailed = false;
    if ((req.body || {}).emailApplicant === true && ['not_now', 'not_a_fit'].includes(to)) {
      const r = await email(row.applicant.email, 'Your application to Godwins Family Care', [
        'Thank you for your interest in Godwins Family Care and for the time you put into your application.',
        to === 'not_now'
          ? 'We are not able to move forward right now. We keep applications on file and may reach out if a role opens that fits your availability and experience.'
          : 'After careful review, we will not be moving forward with your application at this time.',
        'We wish you the very best.'
      ], { greeting: row.applicant.firstName, headline: 'Thank you for applying' });
      emailed = !!(r && r.success !== false);
      row.history[row.history.length - 1].emailedApplicant = emailed;
    }
    await save(row);
    await logActivity(req.user.id, req.user.name, 'job_application_stage', 'job_application', row.id, { to, emailed });
    res.json({ application: rec.detail(row), emailed });
    syncLater(row);
  });

  router.post('/api/recruiting/applications/:id/owner', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    const ownerId = String((req.body || {}).ownerId || '');
    const users = (await getUsers()) || [];
    const u = users.find(x => x && x.id === ownerId && x.accountStatus !== 'inactive' && accountTypes.hasModule(x, 'recruiting'));
    if (!u) return res.status(400).json({ error: 'Choose someone on the team with the Recruiting module.', code: 'OWNER_NOT_RECRUITER' });
    row.ownerId = u.id; row.ownerName = u.name || u.email;
    row.notes.push({ at: nowIso(), by: req.user.id, byName: actor(req).name, text: `Assigned to ${row.ownerName}.`, system: true });
    await save(row);
    res.json({ application: rec.detail(row) });
    syncLater(row);
  });

  router.post('/api/recruiting/applications/:id/notes', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    const text = String((req.body || {}).text || '').replace(/\r\n?/g, '\n').trim().slice(0, 2000);
    if (!text) return res.status(400).json({ error: 'Type a note first.', code: 'NOTE_EMPTY' });
    row.notes.push({ at: nowIso(), by: req.user.id, byName: actor(req).name, text });
    // Opening a new application and writing about it is reviewing it.
    if (row.stage === 'new') {
      row.history.push({ at: nowIso(), by: req.user.id, byName: actor(req).name, from: 'new', to: 'reviewing', reason: 'Note added' });
      row.stage = 'reviewing';
      if (!row.ownerId) { row.ownerId = req.user.id; row.ownerName = actor(req).name; }
      syncLater(row);
    }
    await save(row);
    res.json({ application: rec.detail(row) });
  });

  // Is "date time" (Georgia wall time) still ahead of now?
  function inFuture(date, time) {
    const tz = 'America/New_York';
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
    const g = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return `${date}T${time}` > `${g.year}-${g.month}-${g.day}T${g.hour}:${g.minute}`;
  }
  const fmtWhen = (date, time) => {
    const [y, m, d] = date.split('-').map(Number); const [h, mi] = time.split(':').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    const t = `${((h + 11) % 12) + 1}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
    return `${day} at ${t} Eastern`;
  };

  router.post('/api/recruiting/applications/:id/screening', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    if (!rec.stageOf(row.stage).open) return res.status(400).json({ error: 'This application is closed. Reopen it before booking a call.', code: 'APPLICATION_CLOSED' });
    const b = req.body || {};
    const n = rec.normalizeScreening(b, { startsInFuture: (b.date && b.time) ? inFuture(String(b.date), String(b.time)) : undefined });
    if (n.error) return res.status(400).json(n);
    if (n.value.method === 'phone' && !row.applicant.cell) return res.status(400).json({ error: 'There is no phone number for this candidate. Choose a video call, or add their number in a note and ask them to apply on the form.', code: 'SCREEN_NO_PHONE' });
    const users = (await getUsers()) || [];
    const screener = users.find(x => x && x.id === n.value.interviewerId && x.accountStatus !== 'inactive' && accountTypes.hasModule(x, 'recruiting'));
    if (!screener) return res.status(400).json({ error: 'Choose someone on the team with the Recruiting module to make the call.', code: 'SCREENER_NOT_RECRUITER' });
    const who = actor(req);
    const moving = row.screening && row.screening.status === 'scheduled';
    const cal = calendar ? await calendar.upsertScreening(db, row.id, {
      applicantName: rec.fullName(row), roleLabel: (rec.roleOf(row.role) || {}).label, date: n.value.date, startTime: n.value.time,
      durationMinutes: n.value.minutes, method: n.value.method, phone: row.applicant.cell,
      interviewerEmail: screener.email, applicantEmail: row.applicant.email
    }) : { invited: false, reason: 'not_configured' };
    row.screening = {
      status: 'scheduled', date: n.value.date, time: n.value.time, minutes: n.value.minutes, method: n.value.method,
      interviewerId: screener.id, interviewerName: screener.name || screener.email, note: n.value.note,
      bookedAt: nowIso(), bookedBy: who.id, bookedByName: who.name,
      calendar: { invited: !!cal.invited, reason: cal.invited ? null : (cal.reason || null) }, meetLink: cal.meetLink || null,
      history: [...((row.screening && row.screening.history) || []), ...(moving ? [{ at: nowIso(), byName: who.name, text: `Moved from ${row.screening.date} ${row.screening.time}` }] : [])]
    };
    if (row.stage !== 'screen_scheduled') {
      row.history.push({ at: nowIso(), by: who.id, byName: who.name, from: row.stage, to: 'screen_scheduled', reason: `Screening call booked for ${rec.callLabel(n.value.date, n.value.time)}` });
      row.stage = 'screen_scheduled';
    }
    if (!row.ownerId) { row.ownerId = who.id; row.ownerName = who.name; }
    // The applicant hears from us even when the calendar is not set up, so a
    // call never depends on an invite they might not have received.
    let emailed = false;
    if (n.value.emailApplicant) {
      const how = n.value.method === 'video'
        ? (row.screening.meetLink ? `It is a video call. Join with this link: ${row.screening.meetLink}` : 'It is a video call. The link is in the calendar invite we sent you.')
        : `It is a phone call. ${row.screening.interviewerName} will call you at ${row.applicant.cell}.`;
      const r = await email(row.applicant.email, moving ? 'Your screening call has moved' : 'Your screening call with Godwins Family Care', [
        `${moving ? 'Your screening call has a new time' : 'We would like to talk with you about your application'}: ${fmtWhen(n.value.date, n.value.time)}. It takes about ${n.value.minutes} minutes.`,
        how,
        'If that time does not work, reply to this email or call (404) 913-6705 and we will find another.'
      ], { greeting: row.applicant.firstName, headline: moving ? 'Your call has moved' : 'Let\'s talk', fields: [{ label: 'Reference', value: row.ref }] });
      emailed = !!(r && r.success !== false);
    }
    row.screening.emailedApplicant = emailed;
    await save(row);
    await logActivity(req.user.id, req.user.name, 'job_application_screen_booked', 'job_application', row.id, { date: n.value.date, method: n.value.method, invited: !!cal.invited, emailed });
    res.json({ application: rec.detail(row), invited: !!cal.invited, calendarReason: cal.invited ? null : cal.reason, emailed });
    syncLater(row);
  });

  router.post('/api/recruiting/applications/:id/screening/cancel', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    if (!row.screening || row.screening.status !== 'scheduled') return res.status(400).json({ error: 'No call is booked.', code: 'NO_SCREEN' });
    const reason = String((req.body || {}).reason || '').trim().slice(0, 300);
    if (!reason) return res.status(400).json({ error: 'Say why the call is cancelled.', code: 'CANCEL_REASON_REQUIRED' });
    const who = actor(req);
    row.screening.status = 'cancelled'; row.screening.cancelledAt = nowIso(); row.screening.cancelReason = reason;
    if (calendar) await calendar.removeScreening(db, row.id);
    row.history.push({ at: nowIso(), by: who.id, byName: who.name, from: row.stage, to: 'reviewing', reason: `Screening call cancelled: ${reason}` });
    row.stage = 'reviewing';
    await save(row);
    res.json({ application: rec.detail(row) });
    syncLater(row);
  });

  router.post('/api/recruiting/applications/:id/screening/outcome', authenticateToken, requireRecruiter, async (req, res) => {
    const row = await load(req, res); if (!row) return;
    if (!row.screening || row.screening.status !== 'scheduled') return res.status(400).json({ error: 'Book the screening call first.', code: 'NO_SCREEN' });
    const n = rec.normalizeOutcome(req.body, row.role);
    if (n.error) return res.status(400).json(n);
    const who = actor(req);
    const s = row.screening;
    if (n.value.outcome === 'no_show') {
      // Stays booked-but-missed, so the next step is plainly "rebook or close".
      s.status = 'no_show'; s.outcomeAt = nowIso(); s.outcomeBy = who.name; s.notes = n.value.notes;
      row.history.push({ at: nowIso(), by: who.id, byName: who.name, from: row.stage, to: 'reviewing', reason: 'Did not answer the screening call' });
      row.stage = 'reviewing';
    } else {
      s.status = 'done'; s.outcome = n.value.outcome; s.answers = n.value.answers; s.notes = n.value.notes; s.rating = n.value.rating;
      s.outcomeAt = nowIso(); s.outcomeBy = who.name;
      row.history.push({ at: nowIso(), by: who.id, byName: who.name, from: row.stage, to: 'screened', reason: 'Screening call completed' });
      row.history.push({ at: nowIso(), by: who.id, byName: who.name, from: 'screened', to: n.value.stage, reason: n.value.outcome === 'not_a_fit' ? n.value.notes : (rec.OUTCOMES.find(o => o.id === n.value.outcome) || {}).label });
      row.stage = n.value.stage;
    }
    await save(row);
    await logActivity(req.user.id, req.user.name, 'job_application_screened', 'job_application', row.id, { outcome: n.value.outcome });
    res.json({ application: rec.detail(row) });
    syncLater(row);
  });

  router.syncSheet = syncSheet;
  return router;
};

module.exports.STORE = STORE;
module.exports.DEFAULT_PIPELINE_SHEET = DEFAULT_PIPELINE_SHEET;

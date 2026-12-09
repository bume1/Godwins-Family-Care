'use strict';
// PROBE HARNESS ONLY. Never loaded by the app. Start a probe server with
//   PORT=3199 DATA_STORE=memory MFA_ENFORCE=false PROBE_SIDE_PORT=3198 \
//     node -r ./scripts/probe/capture_preload.js server.js
// and the server keeps running the shipped code, with two test seams on a
// second port that only listens on localhost:
//   POST /seed   { key, rows }  appends TEST rows to a collection
//   GET  /mail                  every email the app tried to send, with its
//                               attachments (base64), instead of sending it
// It exists so a probe can check what an email actually carried without a
// mail transport, and seed rows (visit logs) that only a phone can file.
if (process.env.NODE_ENV === 'production') throw new Error('The probe harness never runs in production.');
const http = require('http');
const path = require('path');
const email = require(path.join(process.cwd(), 'email'));
const dataStore = require(path.join(process.cwd(), 'dataStore'));

const sent = [];
const capture = async (to, subject, text, opts = {}) => {
  sent.push({ to, subject, text, attachments: (opts.attachments || []).map(a => ({ filename: a.filename, contentType: a.contentType, base64: Buffer.from(a.content).toString('base64') })) });
  return { success: true, id: `probe-${sent.length}` };
};
email.sendEmail = capture;

// With PROBE_DRIVE=1, Drive is an in-memory stand-in too:
//   POST /drive/put  { base64 }  stores a file and returns its fileId
//   POST /drive/fail { fileId }  makes that file fail to read
const drive = new Map();
const driveFail = new Set();
if (process.env.PROBE_DRIVE === '1') {
  const googledrive = require(path.join(process.cwd(), 'googledrive'));
  googledrive.uploadClientDocumentFile = async (_client, _meta, buf) => {
    const fileId = `probe-drive-${drive.size + 1}`; drive.set(fileId, Buffer.from(buf)); return { fileId };
  };
  googledrive.downloadFileBuffer = async (fileId) => {
    if (driveFail.has(fileId) || !drive.has(fileId)) throw new Error('File not found');
    return drive.get(fileId);
  };
}

let store = null;
const create = dataStore.createStore;
dataStore.createStore = (...args) => { store = create(...args); return store; };

const port = Number(process.env.PROBE_SIDE_PORT || 3198);
http.createServer((req, res) => {
  const done = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (req.method === 'GET' && req.url === '/mail') return done(200, { sent });
  if (req.method === 'POST' && (req.url === '/drive/put' || req.url === '/drive/fail')) {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      const b = JSON.parse(raw || '{}');
      if (req.url === '/drive/fail') { driveFail.add(b.fileId); return done(200, { ok: true }); }
      const fileId = `probe-drive-${drive.size + 1}`; drive.set(fileId, Buffer.from(b.base64 || '', 'base64'));
      done(200, { fileId });
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/seed') {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', async () => {
      try {
        const { key, rows } = JSON.parse(raw);
        const all = (await store.get(key)) || [];
        await store.set(key, all.concat(rows));
        done(200, { ok: true, count: rows.length });
      } catch (e) { done(400, { error: e.message }); }
    });
    return;
  }
  done(404, {});
}).listen(port, '127.0.0.1');

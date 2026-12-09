// ============================================================================
// DOCUMENTS TO REVIEW OR SIGN: the shared screens (owner, 2026-11-09)
// ============================================================================
// Loaded by My GFC (my.html, caregiver.html), the admin hub and the onboarding
// page, so a staff member signs a document the same way wherever they meet it,
// and the office sends one the same way from a person's record or by type.
//
//   GFCDocSign.WaitingOnYou   the staff member's list: open, acknowledge, sign
//   GFCDocSign.SignWorkspace  full screen: the document on the left, the
//                             questions and signature on the right, and the
//                             page their signing adds drawn as a PREVIEW
//                             (owner, 2026-11-15: sign the way the tax forms
//                             are signed). Page images come from /pdf-pages.js.
//   GFCDocSign.OfficeDocuments the office: send a document, see who has done it
//
// The signature pad is the shared one in /welcome-packet-ui.js. Every class
// starts with `ds-` so the page's own styles never reach it.
// ============================================================================
(function () {
const { useState, useEffect, useCallback } = React;

(function injectStyles() {
  if (document.getElementById('docsign-styles')) return;
  const el = document.createElement('style');
  el.id = 'docsign-styles';
  el.textContent = `.ds{--n:#033D50;--g:#C9A44A;--m:#41555f;--e:#E1D7C5;--w:#F6EFE2;--ok:#1d7a5a;--bad:#B5462E;font-family:'DM Sans',system-ui,sans-serif;color:#1a2a32}
.ds *{box-sizing:border-box}
.ds-row{display:flex;align-items:center;gap:10px;padding:11px 2px;border-bottom:1px solid #ECE4D6;flex-wrap:wrap}
.ds-row:last-child{border-bottom:0}
.ds-grow{flex:1;min-width:180px} .ds-grow b{display:block;color:var(--n);font-weight:700;overflow-wrap:anywhere} .ds-grow small{display:block;color:var(--m);font-size:13px}
.ds-btn{display:inline-flex;align-items:center;gap:6px;border-radius:10px;padding:8px 13px;font:600 14px/1.3 inherit;font-family:inherit;cursor:pointer;border:1px solid var(--n);background:var(--n);color:#fff;width:auto;margin:0}
.ds-btn.ds-ghost{background:#fff;color:var(--n);border:1.5px solid var(--e)}
.ds-btn.ds-warn{background:#fff;color:var(--bad);border:1.5px solid rgba(181,70,46,.4)}
.ds-btn[disabled]{opacity:.5;cursor:not-allowed}
.ds-pill{display:inline-flex;border-radius:999px;padding:3px 10px;font-size:12.5px;font-weight:600;background:var(--w);color:var(--n);white-space:nowrap}
.ds-pill.ds-ok{background:#e7f4ee;color:var(--ok)} .ds-pill.ds-wait{background:#FBF1DC;color:#6b5121}
.ds-box{border:1px solid var(--e);border-radius:14px;padding:14px;margin:8px 0 12px;background:#fff}
.ds label.ds-l{display:block;font-size:13px;font-weight:600;color:var(--m);margin:12px 0 5px}
.ds input[type=text],.ds input[type=date],.ds textarea,.ds select{width:100%;background:#fff;border:1px solid var(--e);border-radius:10px;padding:10px 12px;font:inherit;color:#1a2a32}
.ds .ds-check{display:flex;gap:8px;align-items:flex-start;font-size:14px;margin:8px 0;font-weight:500;color:#1a2a32}
.ds .ds-check input{width:auto;margin-top:3px}
.ds-note{background:var(--w);border:1px solid #ECE4D6;border-radius:12px;padding:11px 13px;color:var(--m);font-size:14px;margin:6px 0}
.ds-err{background:#fdecea;border:1px solid rgba(181,70,46,.3);color:var(--bad);border-radius:10px;padding:10px 12px;margin:8px 0;font-size:14px}
.ds-okmsg{background:#e7f4ee;color:var(--ok);border-radius:10px;padding:10px 12px;margin:8px 0;font-size:14px}
.ds-acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.ds-who{font-size:13px;color:var(--m);margin-top:4px}
.ds-ws{position:fixed;inset:0;z-index:100000;background:#f4f1ea;display:flex;flex-direction:column}
.ds-ws-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid var(--e);background:#fff}
.ds-ws-head b{display:block;color:var(--n);font-size:16px;overflow-wrap:anywhere} .ds-ws-head small{display:block;color:var(--m);font-size:12.5px}
.ds-ws-head .ds-btn{white-space:nowrap}
.ds-ws-body{flex:1;display:grid;grid-template-columns:minmax(0,3fr) minmax(320px,2fr);min-height:0}
.ds-ws-doc{overflow:auto;padding:16px;background:#e7e3db}
.ds-ws-page{margin:0 auto 14px;max-width:820px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.18)}
.ds-ws-page img{display:block;width:100%;height:auto}
.ds-ws-added{max-width:820px;margin:4px auto 8px;font-size:12.5px;font-weight:600;color:var(--m);text-align:center}
.ds-ws-side{overflow:auto;padding:16px 20px 28px;background:#fff;border-left:1px solid var(--e)}
.ds-ws-msg{color:var(--m);text-align:center;padding:40px 10px}
.ds-ws-toggle{display:none}
@media(max-width:899px){.ds-ws-head{flex-wrap:wrap}.ds-ws-body{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.ds-ws-side{min-width:0}.ds-ws-doc{max-height:45vh}.ds-ws-doc.ds-hide{display:none}.ds-ws-side{border-left:0;border-top:1px solid var(--e)}.ds-ws-toggle{display:inline-flex}}
.ds button.btn{display:inline-flex;align-items:center;border-radius:10px;padding:7px 12px;font:600 13.5px/1.3 inherit;font-family:inherit;cursor:pointer;background:#fff;color:var(--n);border:1.5px solid var(--e);width:auto}`;
  document.head.appendChild(el);
})();

const getToken = () => localStorage.getItem('admin_token') || localStorage.getItem('unified_token') || localStorage.getItem('portal_token');
const call = async (path, opts = {}) => {
  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
  const headers = { Authorization: `Bearer ${getToken()}` };
  if (!isForm) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method: opts.method || 'GET', headers,
    body: opts.body ? (isForm ? opts.body : JSON.stringify(opts.body)) : undefined });
  let data = null; try { data = await res.json(); } catch (_) { /* empty */ }
  if (!res.ok) { const e = new Error((data && data.error) || `Request failed (${res.status})`); e.code = data && data.code; throw e; }
  return data;
};
// Opens through the app, token in the header. A new tab where the browser
// allows it; otherwise it downloads, so a phone that blocks the tab still
// gets the document.
const openPdf = async (path, name) => {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) { let m = 'That document could not be opened.'; try { m = (await res.json()).error || m; } catch (_) {} throw new Error(m); }
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url; a.target = '_blank'; a.rel = 'noopener';
  if (/iPhone|iPad|iPod/.test(navigator.userAgent)) a.download = name || 'document.pdf';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};
const TZ = window.GFC_TIME && window.GFC_TIME.PRACTICE_TIMEZONE;
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: TZ }) : '');
const verb = (action) => (action === 'sign' ? 'Sign' : 'Acknowledge');
// "Sign Here" opens the in-app viewer (owner, 2026-11-18), the same one tax forms use.
const openVerb = (action) => (action === 'sign' ? 'Sign Here' : 'Acknowledge');
const done = (action) => (action === 'sign' ? 'Signed' : 'Acknowledged');

// ---- The staff member ---------------------------------------------------------
// ---- The workspace -------------------------------------------------------------
// Full screen, drawn on the page body so no header or bottom menu sits over
// it. Left: the document as the office sent it, then the page their signing
// adds, redrawn half a second after the name or signature changes and marked
// PREVIEW. Right: the same questions and the same POST as before. Nothing is
// recorded until they press Sign or Acknowledge.
const fetchPdf = async (path, opts) => {
  const res = await fetch(path, Object.assign({ headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' } }, opts || {}));
  if (!res.ok) { let m = 'The document could not be drawn.'; try { m = (await res.json()).error || m; } catch (_) { /* not json */ } throw new Error(m); }
  return res.arrayBuffer();
};
// A document the office sent, or a GFC policy (owner, 2026-11-15). Both
// answer /file, /preview and /sign the same way.
const DOC_PATHS = {
  file: (d) => (d.kind === 'policy' ? `/api/my/policy-docs/${encodeURIComponent(d.policyId)}/file` : `/api/my/document-sends/${encodeURIComponent(d.id)}/file`),
  preview: (d) => (d.kind === 'policy' ? `/api/my/policy-docs/${encodeURIComponent(d.policyId)}/preview` : `/api/my/document-sends/${encodeURIComponent(d.id)}/preview`),
  sign: (d) => (d.kind === 'policy' ? `/api/my/policy-docs/${encodeURIComponent(d.policyId)}/sign` : `/api/my/document-sends/${encodeURIComponent(d.id)}/sign`),
  fields: (d) => (d.kind === 'policy' ? `/api/my/policy-docs/${encodeURIComponent(d.policyId)}/fields` : `/api/my/document-sends/${encodeURIComponent(d.id)}/fields`)
};
function SignWorkspace({ doc, onDone, onCancel }) {
  const [name, setName] = useState('');
  const [ack, setAck] = useState(false);
  const [sig, setSig] = useState('');
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [pages, setPages] = useState(null); const [problem, setProblem] = useState('');
  const [added, setAdded] = useState(null);
  const [showDoc, setShowDoc] = useState(true);
  // Lines they type themselves, e.g. "Training completed on" (2026-12-02).
  const [inputs, setInputs] = useState([]); const [vals, setVals] = useState({});
  const abort = React.useRef(null);
  const addedRef = React.useRef(null);
  const paneRef = React.useRef(null);
  const Pad = window.GFCWelcomePacketUI && window.GFCWelcomePacketUI.SignaturePad;
  const Pdf = window.GFCPdfPages;
  const zoomer = Pdf && Pdf.useZoom ? Pdf.useZoom(paneRef) : { bar: null, pageStyle: null };
  const signing = doc.action === 'sign';
  useEffect(() => {
    const was = document.body.style.overflow; document.body.style.overflow = 'hidden';
    let gone = false;
    (async () => {
      try {
        if (!Pdf) throw new Error('The document viewer could not load.');
        const imgs = await Pdf.pages(await fetchPdf(DOC_PATHS.file(doc)));
        if (!gone) setPages(imgs);
      } catch (e) { if (!gone) setProblem(e.message); }
    })();
    call(DOC_PATHS.fields(doc)).then(r => { if (!gone) setInputs((r && r.inputs) || []); }).catch(() => { /* no typed lines */ });
    return () => { gone = true; document.body.style.overflow = was; if (abort.current) abort.current.abort(); };
  }, [doc.id]);
  // The page their signing adds, redrawn as they type and sign.
  useEffect(() => {
    if (!Pdf) return undefined;
    const t = setTimeout(async () => {
      if (abort.current) abort.current.abort();
      const ctl = new AbortController(); abort.current = ctl;
      try {
        const res = await fetch(DOC_PATHS.preview(doc), { method: 'POST', signal: ctl.signal,
          headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ printedName: name.trim(), signaturePng: signing ? sig : undefined, fieldValues: vals }) });
        if (!res.ok || ctl.signal.aborted) return;
        // The pages their signing changes (2026-12-02): their own lines inside
        // the document, then the record page. An older server sends none.
        const filled = String(res.headers.get('X-Filled-Pages') || '').split(',').map(Number).filter(n => n > 0);
        const buf = await res.arrayBuffer();
        const imgs = await Pdf.pages(buf, filled.length ? { only: filled } : { lastOnly: true });
        if (!ctl.signal.aborted) setAdded(imgs.length ? imgs : null);
      } catch (e) { /* the preview is a help, never a blocker */ }
    }, added ? 500 : 0);
    return () => clearTimeout(t);
  }, [name, sig, vals]);
  const toAdded = () => { if (addedRef.current && addedRef.current.scrollIntoView) addedRef.current.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  const ready = name.trim() && ack && (!signing || sig) && (!signing || inputs.every(i => String(vals[i.id] || '').trim()));
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      await call(DOC_PATHS.sign(doc), { method: 'POST',
        body: { printedName: name.trim(), acknowledged: ack, signaturePng: signing ? sig : undefined, fieldValues: vals } });
      await onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const fallback = () => openPdf(DOC_PATHS.file(doc), doc.fileName).catch(e => setErr(e.message));
  return ReactDOM.createPortal(
    <div className="ds ds-ws" role="dialog" aria-modal="true" aria-label={doc.title}>
      <div className="ds-ws-head">
        <div><b>{doc.title}</b><small>{doc.kind === 'policy' ? `GFC policy${doc.version && doc.version !== 'Current' ? `, version ${doc.version}` : ''}` : `Sent ${fmtDate(doc.sentAt)}${doc.sentByName ? ` by ${doc.sentByName}` : ''}`}. It is a preview until you {signing ? 'sign' : 'acknowledge'}.</small></div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="ds-btn ds-ghost ds-ws-toggle" onClick={() => setShowDoc(!showDoc)}>{showDoc ? 'Hide Document' : 'Show Document'}</button>
          <button className="ds-btn ds-ghost" disabled={busy} onClick={onCancel}>Close</button>
        </div>
      </div>
      <div className="ds-ws-body">
        <div ref={paneRef} className={`ds-ws-doc${showDoc ? '' : ' ds-hide'}`}>
          {!problem && pages && zoomer.bar}
          {problem && <div className="ds-ws-msg">{problem}<div className="ds-acts" style={{ justifyContent: 'center' }}><button className="ds-btn ds-ghost" onClick={fallback}><i className="ti ti-file-text" />Open Document</button></div></div>}
          {!problem && !pages && <p className="ds-ws-msg">Drawing the document…</p>}
          {!problem && pages && pages.map((p, i) => (
            <div className="ds-ws-page" key={i} style={zoomer.pageStyle || undefined}><img src={p.src} alt={`${doc.title}, page ${i + 1}`} /></div>
          ))}
          {!problem && pages && added && (
            <div ref={addedRef}>
              <div className="ds-ws-added">{added.length > 1
                ? `What your ${signing ? 'signature' : 'acknowledgment'} fills in: your lines on page${added.length > 2 ? 's' : ''} ${added.slice(0, -1).map(p => p.page).join(', ')}, and the record page added at the end. Preview, not signed.`
                : `This page is added when you ${signing ? 'sign' : 'acknowledge'}. Preview, not signed.`}</div>
              {added.map((p, i) => (
                <div key={i} className="ds-ws-page" style={zoomer.pageStyle || undefined}><img src={p.src} alt={i === added.length - 1 ? `The page your ${signing ? 'signature' : 'acknowledgment'} adds, preview` : `Page ${p.page} with your lines filled, preview`} /></div>
              ))}
            </div>
          )}
        </div>
        <div className="ds-ws-side">
          {doc.note && <div className="ds-note">{doc.note}</div>}
          <div className="ds-who">Read the whole document before you {signing ? 'sign' : 'acknowledge'} it. Below it, a preview shows every line your {signing ? 'signature' : 'acknowledgment'} fills in, and the record page it adds. It fills in as you type and sign.</div>
          <label className="ds-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} />
            <span>I have read and understood this document{signing ? ', and I agree to it' : ''}.</span></label>
          <label className="ds-l">Your full name</label>
          <input type="text" value={name} maxLength={160} onFocus={toAdded} onChange={e => setName(e.target.value)} autoComplete="name" />
          {signing && inputs.map(i => (
            <div key={i.id}>
              <label className="ds-l">{i.label} (page {i.page})</label>
              <input type={i.type === 'date' ? 'date' : 'text'} value={vals[i.id] || ''} maxLength={80} onFocus={toAdded} onChange={e => setVals(Object.assign({}, vals, { [i.id]: e.target.value }))} />
            </div>
          ))}
          {signing && (
            <div onPointerDown={toAdded}>
              <label className="ds-l">Your signature</label>
              {Pad ? <Pad onChange={setSig} /> : <div className="ds-note">Loading the signature pad…</div>}
            </div>
          )}
          <div className="ds-who">Your {signing ? 'signed' : 'acknowledged'} copy files to My Documents, where you and the office can open it.</div>
          {err && <div className="ds-err">{err}</div>}
          <div className="ds-acts">
            <button className="ds-btn" disabled={busy || !ready} onClick={submit}>{busy ? 'Saving…' : verb(doc.action)}</button>
            <button className="ds-btn ds-ghost" disabled={busy} onClick={onCancel}>Cancel</button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

// `only` limits the list to one sent document (the onboarding drawer).
function WaitingOnYou({ only, showDone = true, onChanged, emptyText }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [open, setOpen] = useState(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => call('/api/my/document-sends').then(setD).catch(e => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  if (err) return <div className="ds"><div className="ds-err">{err}</div></div>;
  if (!d) return <div className="ds"><div className="ds-note">Loading…</div></div>;
  const pick = (list) => (only ? list.filter(x => x.id === only) : list);
  const waiting = pick(d.waiting); const finished = pick(d.done);
  const after = async (doc) => { setOpen(null); setMsg(`${done(doc.action)}. Your copy is in My Documents.`); await load(); if (onChanged) await onChanged(); };
  return (
    <div className="ds">
      {msg && <div className="ds-okmsg">{msg}</div>}
      {!waiting.length && !finished.length && <div className="ds-note">{emptyText || 'Nothing is waiting on you.'}</div>}
      {waiting.map(x => (
        <div key={x.id}>
          <div className="ds-row">
            <i className="ti ti-signature" style={{ fontSize: 22, color: 'var(--n)' }} />
            <div className="ds-grow"><b>{x.title}</b><small>{x.kind === 'policy' ? `GFC policy${x.version && x.version !== 'Current' ? `, version ${x.version}` : ''}` : `Sent ${fmtDate(x.sentAt)}${x.sentByName ? ` by ${x.sentByName}` : ''}`} · to {x.action === 'sign' ? 'sign' : 'acknowledge'}{x.needsSignature ? '. You acknowledged it before; it now has to be signed' : ''}</small></div>
            <span className="ds-pill ds-wait">Waiting on you</span>
            {open !== x.id && <button className="ds-btn" onClick={() => setOpen(x.id)}>{openVerb(x.action)}</button>}
          </div>
          {open === x.id && <SignWorkspace doc={x} onDone={() => after(x)} onCancel={() => setOpen(null)} />}
        </div>
      ))}
      {showDone && finished.map(x => (
        <div className="ds-row" key={x.id}>
          <i className="ti ti-circle-check" style={{ fontSize: 22, color: 'var(--ok)' }} />
          <div className="ds-grow"><b>{x.title}</b><small>{done(x.action)} {fmtDate(x.doneAt)}</small></div>
          {x.documentId && <button className="ds-btn ds-ghost" onClick={() => openPdf(`/api/my/documents/${encodeURIComponent(x.documentId)}/file`, `${x.title}.pdf`).catch(e => setErr(e.message))}>Open My Copy</button>}
        </div>
      ))}
    </div>
  );
}

// ---- The office ---------------------------------------------------------------
// Send a document: to one person (`userId`) or, with no userId, to everyone of
// the chosen types, now and later.
function SendForm({ userId, userName, types, onSent, onCancel }) {
  const [f, setF] = useState({ title: '', note: '', action: 'sign', types: [] });
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  // Every line in the PDF and whose it is (2026-12-02), read when it is chosen.
  const [lines, setLines] = useState(null); const [reading, setReading] = useState(false);
  const set = (k, v) => setF(Object.assign({}, f, { [k]: v }));
  const toggle = (t) => set('types', f.types.includes(t) ? f.types.filter(x => x !== t) : f.types.concat([t]));
  const pick = async (chosen) => {
    setFile(chosen); setLines(null); setErr('');
    if (!chosen) return;
    setReading(true);
    try {
      const fd = new FormData(); fd.append('file', chosen); if (userId) fd.append('userId', userId);
      const out = await call('/api/my/admin/document-sends/fields', { method: 'POST', body: fd });
      setLines(out.fields || []);
    } catch (e) { setErr(e.message); } finally { setReading(false); }
  };
  const setOwner = (id, party) => setLines(lines.map(x => (x.id === id ? Object.assign({}, x, { party }) : x)));
  const unplaced = (lines || []).filter(x => x.party === 'unknown').length;
  const ready = f.title.trim() && file && lines && !reading && !unplaced && (userId || f.types.length);
  const send = async () => {
    setBusy(true); setErr('');
    try {
      const fd = new FormData();
      fd.append('file', file); fd.append('title', f.title.trim()); fd.append('note', f.note); fd.append('action', f.action);
      fd.append('scope', JSON.stringify(userId ? { userId } : { types: f.types }));
      fd.append('fieldPlan', JSON.stringify(Object.fromEntries((lines || []).map(x => [x.id, x.party]))));
      const out = await call('/api/my/admin/document-sends', { method: 'POST', body: fd });
      await onSent(out.send);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="ds-box">
      <label className="ds-l">Document name</label>
      <input type="text" value={f.title} maxLength={200} onChange={e => set('title', e.target.value)} placeholder="e.g. Employment Agreement 2027" />
      <label className="ds-l">The PDF</label>
      <input type="file" accept="application/pdf,.pdf" onChange={e => pick(e.target.files[0] || null)} />
      {reading && <div className="ds-note">Reading every signature, name and date line…</div>}
      {lines && <FieldOwners lines={lines} onChange={setOwner} />}
      <label className="ds-l">What they do with it</label>
      <label className="ds-check"><input type="radio" checked={f.action === 'sign'} onChange={() => set('action', 'sign')} /><span><b>Sign</b>: they draw their signature and type their name</span></label>
      <label className="ds-check"><input type="radio" checked={f.action === 'acknowledge'} onChange={() => set('action', 'acknowledge')} /><span><b>Acknowledge</b>: they confirm they read it and type their name</span></label>
      <label className="ds-l">A note for them (optional)</label>
      <textarea rows={2} value={f.note} maxLength={1000} onChange={e => set('note', e.target.value)} placeholder="What it is, and anything they should know" />
      {userId ? <div className="ds-who">Goes to {userName || 'this person'} only.</div> : (
        <div>
          <label className="ds-l">Who gets it (everyone of these types, now and later)</label>
          <label className="ds-check"><input type="checkbox" checked={f.types.includes('all')} onChange={() => toggle('all')} /><span>All staff</span></label>
          {!f.types.includes('all') && (types || []).map(t => (
            <label key={t.id} className="ds-check"><input type="checkbox" checked={f.types.includes(t.id)} onChange={() => toggle(t.id)} /><span>{t.label}</span></label>
          ))}
        </div>
      )}
      <div className="ds-who">Their lines fill in when they sign. GFC's lines wait for a countersignature after they sign, from the person named on them or anyone on the admin team.</div>
      {err && <div className="ds-err">{err}</div>}
      <div className="ds-acts">
        <button className="ds-btn" disabled={busy || !ready} onClick={send}>{busy ? 'Sending…' : 'Send Document'}</button>
        {onCancel && <button className="ds-btn ds-ghost" disabled={busy} onClick={onCancel}>Cancel</button>}
      </div>
    </div>
  );
}

const OWNERS = [['hire', 'They fill it'], ['office', 'GFC countersigns it'], ['send', 'Date it when sent'], ['skip', 'Leave it blank']];
function FieldOwners({ lines, onChange }) {
  const open = lines.filter(x => x.party === 'unknown').length;
  if (!lines.length) return <div className="ds-note">No signature, name or date lines were found inside this PDF. Their signing adds a record page at the end.</div>;
  return (
    <div className="ds-box">
      <div className="ds-who">{lines.length} line{lines.length === 1 ? '' : 's'} found. {open ? `${open} need${open === 1 ? 's' : ''} an owner before it can go.` : 'Each one has an owner.'}</div>
      {lines.map(x => (
        <div className="ds-row" key={x.id}>
          <div className="ds-grow"><b>{x.label || 'Line'}</b><small>Page {x.page}{x.context ? ` · ${x.context}` : ''}</small></div>
          <select value={x.party === 'unknown' ? '' : x.party} onChange={e => onChange(x.id, e.target.value || 'unknown')}>
            <option value="">Who fills it?</option>
            {OWNERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </div>
      ))}
    </div>
  );
}

// Signed documents with lines for GFC, waiting on a countersignature.
function CountersignQueue({ userId, onDone }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [open, setOpen] = useState(null); const [msg, setMsg] = useState('');
  const [name, setName] = useState(''); const [title, setTitle] = useState(''); const [sig, setSig] = useState(''); const [ack, setAck] = useState(false); const [busy, setBusy] = useState(false);
  const Pad = window.GFCWelcomePacketUI && window.GFCWelcomePacketUI.SignaturePad;
  const load = useCallback(() => call(`/api/my/admin/countersign${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`).then(setD).catch(e => setErr(e.message)), [userId]);
  useEffect(() => { load(); }, [load]);
  const offers = (d && d.offers) || [];
  if (!d || (!d.documents.length && !offers.length)) return msg ? <div className="ds"><div className="ds-okmsg">{msg}</div></div> : null;
  const go = async (x) => {
    setBusy(true); setErr('');
    try {
      await call(`/api/my/admin/documents/${encodeURIComponent(x.documentId)}/countersign`, { method: 'POST', body: { printedName: name.trim(), title: title.trim(), signaturePng: sig, acknowledged: ack } });
      setOpen(null); setSig(''); setAck(false); setMsg(`Countersigned. The fully executed copy of "${x.title}" is in ${x.name}'s Documents.`); await load(); if (onDone) onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  // An offer's agreements are signed together, through the offer's own route
  // (the same one the offer card in Staff Onboarding uses).
  const goOffer = async (o) => {
    setBusy(true); setErr('');
    try {
      const r = await call(`/api/onboarding/admin/people/${encodeURIComponent(o.userId)}/offer/countersign`, { method: 'POST', body: { printedName: name.trim(), title: title.trim(), signaturePng: sig, acknowledged: ack } });
      const n = (r && r.countersigned) || o.documents.length;
      setOpen(null); setSig(''); setAck(false);
      setMsg(`Countersigned ${n} agreement${n === 1 ? '' : 's'} for ${o.name}. The fully executed copies are in their Documents. Release their access from their offer card in Staff Onboarding.`);
      await load(); if (onDone) onDone();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const form = (key, label, onGo) => open === key && (
    <div className="ds-box">
      <label className="ds-check"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} /><span>{label}</span></label>
      <label className="ds-l">Your full name</label>
      <input type="text" value={name} maxLength={160} onChange={e => setName(e.target.value)} autoComplete="name" />
      <label className="ds-l">Your title (printed on any Title line)</label>
      <input type="text" value={title} maxLength={120} onChange={e => setTitle(e.target.value)} />
      <label className="ds-l">Your signature</label>
      {Pad ? <Pad onChange={setSig} /> : <div className="ds-note">Loading the signature pad…</div>}
      <div className="ds-acts">
        <button className="ds-btn" disabled={busy || !ack || !name.trim() || !sig} onClick={onGo}>{busy ? 'Signing…' : 'Countersign'}</button>
        <button className="ds-btn ds-ghost" disabled={busy} onClick={() => setOpen(null)}>Cancel</button>
      </div>
    </div>
  );
  return (
    <div className="ds" style={{ marginBottom: 14 }}>
      <h3 style={{ margin: '0 0 4px', color: 'var(--n)' }}>Waiting for GFC to countersign</h3>
      {msg && <div className="ds-okmsg">{msg}</div>}{err && <div className="ds-err">{err}</div>}
      {offers.map(o => (
        <div key={`offer-${o.userId}`}>
          <div className="ds-row">
            <i className="ti ti-signature" style={{ fontSize: 22, color: 'var(--n)' }} />
            <div className="ds-grow"><b>{userId ? 'Offer and agreements' : `${o.name}: offer and agreements`}</b>
              <small>{o.documents.length} agreement{o.documents.length === 1 ? '' : 's'}{o.signedAt ? ` · signed ${fmtDate(o.signedAt)}` : ''}{o.signer ? ` · GFC lines for ${o.signer}` : ''}</small>
              <small>{o.documents.join(' · ')}</small></div>
            {open !== `offer-${o.userId}` && <button className="ds-btn" onClick={() => { setOpen(`offer-${o.userId}`); setMsg(''); }}>Countersign</button>}
          </div>
          {form(`offer-${o.userId}`, 'I have reviewed the signed agreements and sign them for Godwins Family Care LLC.', () => goOffer(o))}
        </div>
      ))}
      {d.documents.map(x => (
        <div key={x.documentId}>
          <div className="ds-row">
            <i className="ti ti-signature" style={{ fontSize: 22, color: 'var(--n)' }} />
            <div className="ds-grow"><b>{x.title}</b><small>{userId ? '' : `${x.name} · `}signed {fmtDate(x.signedAt)} · {x.lines} GFC line{x.lines === 1 ? '' : 's'}{x.signer ? ` for ${x.signer}` : ''}</small></div>
            <button className="ds-btn ds-ghost" onClick={() => openPdf(`/api/caregiver/documents/${encodeURIComponent(x.documentId)}/file`, `${x.title}.pdf`).catch(e => setErr(e.message))}>Their Signed Copy</button>
            {open !== x.documentId && <button className="ds-btn" onClick={() => { setOpen(x.documentId); setMsg(''); }}>Countersign</button>}
          </div>
          {form(x.documentId, 'I reviewed their signed copy and sign it for Godwins Family Care LLC.', () => go(x))}
        </div>
      ))}
    </div>
  );
}

const scopeText = (scope, types) => {
  if (!scope) return '';
  if (scope.userId) return 'One person';
  if (scope.chapter) return 'An onboarding task';
  if (scope.types && scope.types.includes('all')) return 'All staff';
  const label = (id) => ((types || []).find(t => t.id === id) || { label: id }).label;
  return (scope.types || []).map(label).join(', ');
};

// An offer agreement with lines for GFC that they have signed and GFC has not
// countersigned is not done (owner, 2026-12-09). The Countersign button sits
// in the queue above the list.
const gfcWait = (s, doneCount) => !!(s.offer && s.gfcSigns && !s.countersignedAt && s.recipients.length && doneCount === s.recipients.length);

// Sent documents with who has and hasn't done them. With `userId`, only the
// documents that reach that person, and their own status on each.
function OfficeDocuments({ userId, userName }) {
  const [d, setD] = useState(null); const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false); const [openId, setOpenId] = useState(null); const [msg, setMsg] = useState('');
  const load = useCallback(() => call(`/api/my/admin/document-sends${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`).then(setD).catch(e => setErr(e.message)), [userId]);
  useEffect(() => { setD(null); load(); }, [load]);
  const withdraw = async (s) => {
    if (!window.confirm(`Withdraw "${s.title}"? Anyone who has not done it yet will no longer see it. Copies already signed stay filed.`)) return;
    try { await call(`/api/my/admin/document-sends/${encodeURIComponent(s.id)}`, { method: 'DELETE' }); setMsg('Withdrawn.'); await load(); } catch (e) { setErr(e.message); }
  };
  const openOriginal = (s) => openPdf(`/api/my/document-sends/${encodeURIComponent(s.id)}/file`, s.fileName).catch(e => setErr(e.message));
  const openCopy = (r, s) => openPdf(`/api/caregiver/documents/${encodeURIComponent(r.documentId)}/file`, `${s.title} - ${r.name}.pdf`).catch(e => setErr(e.message));
  return (
    <div className="ds">
      <CountersignQueue userId={userId} onDone={load} />
      {err && <div className="ds-err">{err}</div>}{msg && <div className="ds-okmsg">{msg}</div>}
      {!adding && <button className="ds-btn" onClick={() => { setAdding(true); setMsg(''); }}><i className="ti ti-send" />Send a Document</button>}
      {adding && <SendForm userId={userId} userName={userName} types={d && d.types} onCancel={() => setAdding(false)}
        onSent={async () => { setAdding(false); setMsg('Sent. It is waiting on them in My GFC.'); await load(); }} />}
      {!d ? <div className="ds-note">Loading…</div> : !d.sends.length ? <div className="ds-note" style={{ marginTop: 10 }}>{userId ? 'No documents have been sent to this person.' : 'No documents have been sent yet.'}</div> : d.sends.map(s => {
        const mine = userId ? s.recipients.find(r => r.userId === String(userId)) : null;
        const doneCount = s.recipients.filter(r => r.done).length;
        return (
          <div key={s.id}>
            <div className="ds-row">
              <i className="ti ti-file-certificate" style={{ fontSize: 22, color: 'var(--n)' }} />
              <div className="ds-grow"><b>{s.title}</b>
                <small>{s.action === 'sign' ? 'To sign' : 'To acknowledge'} · sent {fmtDate(s.createdAt)}{s.createdByName ? ` by ${s.createdByName}` : ''}{userId ? '' : ` · ${scopeText(s.scope, d.types)}`}</small></div>
              {gfcWait(s, doneCount)
                ? <span className="ds-pill ds-wait">Signed · GFC to countersign</span>
                : s.countersignedAt
                  ? <span className="ds-pill ds-ok">Fully executed {fmtDate(s.countersignedAt)}</span>
                  : mine
                    ? <span className={`ds-pill ${mine.done ? 'ds-ok' : 'ds-wait'}`}>{mine.done ? `${done(s.action)} ${fmtDate(mine.doneAt)}` : 'Not yet'}</span>
                    : <span className="ds-pill">{doneCount} of {s.recipients.length} done</span>}
              <button className="ds-btn ds-ghost" onClick={() => openOriginal(s)}>Original</button>
              {mine && mine.done && mine.documentId && <button className="ds-btn ds-ghost" onClick={() => openCopy(mine, s)}>Signed Copy</button>}
              {!userId && <button className="ds-btn ds-ghost" onClick={() => setOpenId(openId === s.id ? null : s.id)}>{openId === s.id ? 'Hide' : 'Who'}</button>}
              {/* On one person's record, only what went to them alone: a
                  by-type document is withdrawn from the Documents to Sign page. */}
              {(!userId || (s.scope && s.scope.userId === String(userId))) && <button className="ds-btn ds-warn" onClick={() => withdraw(s)}>Withdraw</button>}
            </div>
            {openId === s.id && (
              <div className="ds-box">
                {!s.recipients.length && <div className="ds-note">Nobody of these types is on staff yet. Anyone added later will get it.</div>}
                {s.recipients.map(r => (
                  <div className="ds-row" key={r.userId}>
                    <div className="ds-grow"><b>{r.name}</b></div>
                    <span className={`ds-pill ${r.done ? 'ds-ok' : 'ds-wait'}`}>{r.done ? `${done(s.action)} ${fmtDate(r.doneAt)}` : 'Not yet'}</span>
                    {r.done && r.documentId && <button className="ds-btn ds-ghost" onClick={() => openCopy(r, s)}>Signed Copy</button>}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <OfficePolicies userId={userId} />
    </div>
  );
}

// GFC policies (owner, 2026-11-16): each policy every person signs or
// acknowledges, and who has. With `userId`, that person's own policies (their
// Staff Record). A policy is never sent or withdrawn here: who owes it comes
// from their onboarding checklist, and a new version reaches everyone again.
function OfficePolicies({ userId }) {
  const [d, setD] = useState(null); const [err, setErr] = useState(''); const [openId, setOpenId] = useState(null);
  useEffect(() => { setD(null); call(`/api/my/admin/policy-signatures${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`).then(setD).catch(e => setErr(e.message)); }, [userId]);
  const openCopy = (r, p) => openPdf(`/api/caregiver/documents/${encodeURIComponent(r.documentId)}/file`, `${p.title} - ${r.name}.pdf`).catch(e => setErr(e.message));
  const state = (r, p) => (r.done ? `${r.method === 'paper' ? 'Signed on paper' : done(p.action)} ${fmtDate(r.doneAt)}` : r.needsSignature ? 'Acknowledged, not signed' : 'Not yet');
  return (
    <div className="ds" style={{ marginTop: 18 }}>
      <h3 style={{ margin: '0 0 4px', color: 'var(--n)' }}>GFC Policies</h3>
      <div className="ds-who">Signed or acknowledged on the signing screen. Who owes each one comes from their onboarding checklist.</div>
      {err && <div className="ds-err">{err}</div>}
      {!d ? <div className="ds-note">Loading…</div> : !d.policies.length ? <div className="ds-note">No policies apply{userId ? ' to this person' : ''}.</div> : d.policies.map(p => {
        const mine = userId ? p.people[0] : null;
        const doneCount = p.people.filter(r => r.done).length;
        return (
          <div key={p.policyId}>
            <div className="ds-row">
              <i className="ti ti-file-certificate" style={{ fontSize: 22, color: 'var(--n)' }} />
              <div className="ds-grow"><b>{p.title}</b><small>{p.action === 'sign' ? 'To sign' : 'To acknowledge'}{p.version && p.version !== 'Current' ? ` · version ${p.version}` : ''}</small></div>
              {mine
                ? <span className={`ds-pill ${mine.done ? 'ds-ok' : 'ds-wait'}`}>{state(mine, p)}</span>
                : <span className="ds-pill">{doneCount} of {p.people.length} done</span>}
              {mine && mine.done && mine.documentId && <button className="ds-btn ds-ghost" onClick={() => openCopy(mine, p)}>Signed Copy</button>}
              {!userId && <button className="ds-btn ds-ghost" onClick={() => setOpenId(openId === p.policyId ? null : p.policyId)}>{openId === p.policyId ? 'Hide' : 'Who'}</button>}
            </div>
            {openId === p.policyId && (
              <div className="ds-box">
                {p.people.map(r => (
                  <div className="ds-row" key={r.userId}>
                    <div className="ds-grow"><b>{r.name}</b></div>
                    <span className={`ds-pill ${r.done ? 'ds-ok' : 'ds-wait'}`}>{state(r, p)}</span>
                    {r.done && r.documentId && <button className="ds-btn ds-ghost" onClick={() => openCopy(r, p)}>Signed Copy</button>}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

window.GFCDocSign = { WaitingOnYou, SignWorkspace, SendForm, OfficeDocuments, OfficePolicies, CountersignQueue, openPdf };
})();

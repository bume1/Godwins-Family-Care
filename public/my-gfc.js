// ============================================================================
// MY GFC — the shared staff portal pieces (owner, 2026-11-08)
// ============================================================================
// Loaded by public/my.html and by public/caregiver.html, which IS a
// caregiver's My GFC: one frame, one set of sections, one copy. Wrapped in a
// function so its names never collide with a page's own, and exported as
// window.MyGFC. Every class it styles starts with `mg-`, so a page's own
// .card or .btn can never restyle it, and it can never restyle theirs.
// ============================================================================
(function () {
// The formatted editor and reader, shared with the clinical workspace
// (/components/formatted-field.jsx). If the page did not load it, the editor
// falls back to a plain box rather than failing to render at all.
const FMT = (typeof window !== 'undefined' && window.GFC_FORMATTED) || null;
const { useState, useEffect, useCallback } = React;

// If the component did not load, the screen degrades to a plain box rather
// than failing to render — the same fallback the messaging composer has. And
// `WRITES_MARKUP` is what the composer declares, so a fallback box's plain
// text is never stored as markup and then read through the formatter.
const WRITES_MARKUP = !!FMT;
const FormattedView = FMT ? FMT.FormattedView
  : (({ markup }) => <p style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{markup}</p>);
const FormattedField = FMT ? FMT.FormattedField
  : (({ value, onChange, minRows, placeholder }) => (
      <textarea rows={minRows || 5} value={value} placeholder={placeholder}
        onChange={e => onChange && onChange(e.target.value)} />
    ));

(function injectStyles() {
  if (document.getElementById('mygfc-styles')) return;
  const el = document.createElement('style');
  el.id = 'mygfc-styles';
  el.textContent = `.mygfc{--navy:#033D50;--goldd:#C9A44A;--gold-ink:#9A7430;--cream:#FAF7F2;--wash:#F6EFE2;--ink:#1a2a32;--mut:#41555f;--edge:#ECE4D6;--edge2:#E1D7C5;--green:#1d7a5a;--red:#B5462E;--mg-side:248px;font-family:'DM Sans',system-ui,sans-serif;color:var(--ink);background:var(--cream)}
.mygfc *{box-sizing:border-box}
.mg-shell{display:flex;min-height:100vh;position:relative}
.mg-side{display:none}
.mg-main{flex:1;min-width:0;position:relative}
.mg-body{padding:18px 16px 110px;max-width:1080px;margin:0 auto;position:relative;z-index:1}
.mg-top{position:sticky;top:0;z-index:20;background:rgba(250,247,242,.96);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--edge)}
.mg-top img{height:34px} .mg-top a{font-size:14px;font-weight:600;text-decoration:none;color:var(--navy)}
.mg-top button{font-family:inherit;font-size:14px;font-weight:600;color:var(--navy);background:none;border:0;cursor:pointer;padding:0;width:auto;margin:0}
.mg-main.mg-home .mg-top{background:transparent;border-bottom:none;backdrop-filter:none;position:relative;z-index:2}
.mg-main.mg-home::before{content:"";position:absolute;left:0;right:0;top:0;height:380px;z-index:0;pointer-events:none;
  background:linear-gradient(to bottom,rgba(250,247,242,.35),rgba(250,247,242,.1) 38%,rgba(250,247,242,0) 55%),url('/banners/banner-portal.jpg') 36% top / cover no-repeat;
  -webkit-mask-image:linear-gradient(to bottom,#000 66%,transparent 100%);mask-image:linear-gradient(to bottom,#000 66%,transparent 100%)}
.mg-hello{padding:0 2px 96px}
.mg-hello h1,.mg-hello p{text-shadow:0 0 14px rgba(250,247,242,.95),0 0 4px rgba(250,247,242,.9)}
.mg-ptitle{margin:6px 0 18px}
.mg-hello h1,.mg-ptitle h1{font-family:'Cormorant Garamond',Georgia,serif;font-weight:600;color:var(--navy);margin:0;line-height:1.15;font-size:32px}
.mg-ptitle p,.mg-hello p{font-size:15.5px;color:var(--mut);margin:4px 0 0;font-weight:500}
.mg-card{background:#fff;border:1px solid var(--edge);border-radius:16px;padding:18px;margin-bottom:16px;box-shadow:0 1px 2px rgba(3,61,80,.04),0 6px 18px -12px rgba(3,61,80,.18)}
.mg-card h2,.mg-card h3{font-family:'Cormorant Garamond',Georgia,serif;font-weight:600;color:var(--navy);margin:0;line-height:1.15}
.mg-card h2{font-size:22px} .mg-card h3{font-size:19px;margin-top:18px}
.mg-card a{color:var(--navy)}
.mg-card-h{display:flex;justify-content:space-between;align-items:baseline;gap:10px;margin-bottom:6px;flex-wrap:wrap}
.mg-lead{margin:0 0 10px;color:var(--mut);font-size:14.5px}
.mg-tiles{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:18px}
.mg-tile{background:#fff;border:1px solid var(--edge);border-radius:16px;padding:14px;text-align:left;cursor:pointer;display:flex;flex-direction:column;gap:8px;min-height:118px;box-shadow:0 1px 2px rgba(3,61,80,.04),0 6px 18px -12px rgba(3,61,80,.18);font-family:inherit;width:auto;margin:0}
.mg-tile:hover{border-color:var(--goldd)}
.mg-ic{width:42px;height:42px;border-radius:12px;background:var(--wash);display:flex;align-items:center;justify-content:center;color:var(--navy);font-size:22px}
.mg-tile b{display:block;font-size:15px;font-weight:700;color:var(--navy)} .mg-tile small{display:block;font-size:13px;color:var(--gold-ink);font-weight:600}
.mg-row{display:flex;align-items:center;gap:12px;padding:12px 2px;border-bottom:1px solid var(--edge)}
.mg-row:last-child{border-bottom:0}
.mg-grow{flex:1;min-width:0} .mg-grow b{display:block;overflow-wrap:anywhere;color:var(--navy);font-weight:700} .mg-grow small{color:var(--mut);font-size:13px}
.mg-big{font-size:22px;color:var(--navy);width:40px;height:40px;border-radius:12px;background:var(--wash);display:flex;align-items:center;justify-content:center;flex:none}
.mg-btn{width:auto;margin:0;border-radius:12px;padding:10px 16px;font-family:inherit;font-size:14.5px;font-weight:600;cursor:pointer;border:1px solid var(--navy);background:var(--navy);color:#fff;display:inline-flex;gap:7px;align-items:center;justify-content:center;text-decoration:none;box-shadow:0 6px 16px -8px rgba(3,61,80,.6);line-height:1.3}
.mg-btn.mg-ghost{background:#fff;color:var(--navy);border:1.5px solid var(--edge2);box-shadow:none}
.mg-btn.mg-warn{background:#fff;color:var(--red);border:1.5px solid rgba(181,70,46,.4);box-shadow:none}
a.mg-btn,a.mg-btn:link,a.mg-btn:visited,a.mg-btn:hover{color:#fff;text-decoration:none}
a.mg-btn.mg-ghost,a.mg-btn.mg-ghost:link,a.mg-btn.mg-ghost:visited,a.mg-btn.mg-ghost:hover{color:var(--navy)}
.mg-btn.mg-sm{padding:7px 12px;font-size:13.5px;border-radius:10px} .mg-btn[disabled]{opacity:.5;cursor:not-allowed}
.mg-pill{display:inline-flex;border-radius:999px;padding:3px 10px;font-size:12.5px;font-weight:600;white-space:nowrap;background:var(--wash);color:var(--navy)}
.mg-pill.mg-ok{background:#e7f4ee;color:var(--green)} .mg-pill.mg-bad{background:#fdecea;color:var(--red)} .mg-pill.mg-wait{background:#FBF1DC;color:#6b5121}
.mg-bar{height:9px;background:var(--wash);border-radius:6px;overflow:hidden;margin:10px 0 14px}
.mg-bar>span{display:block;height:100%;background:var(--goldd)}
.mg-note{background:var(--wash);border:1px solid var(--edge);border-radius:12px;padding:12px 14px;color:var(--mut);font-size:14px;margin:6px 0}
.mg-err{background:#fdecea;border:1px solid rgba(181,70,46,.3);color:var(--red);border-radius:11px;padding:11px 13px;margin-bottom:12px;font-size:14px}
.mg-crumbs{display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:10px;font-size:14px}
.mg-crumbs button{background:none;border:0;color:var(--navy);cursor:pointer;padding:2px 4px;text-decoration:underline;font-size:14px;width:auto;margin:0}
.mg-card label{display:block;font-size:13px;font-weight:600;color:var(--mut);margin:12px 0 5px}
.mg-card input[type=text],.mg-card textarea{width:100%;background:#fff;border:1px solid var(--edge2);border-radius:11px;padding:11px 13px;font:inherit;color:var(--ink)}
.mg-card input[type=text]:focus,.mg-card textarea:focus{outline:none;border-color:var(--navy);box-shadow:0 0 0 3px rgba(3,61,80,.1)}
.mg-checks{display:flex;flex-wrap:wrap;gap:8px}
.mg-card .mg-checks label{display:inline-flex;gap:6px;align-items:center;margin:0;font-weight:500;color:var(--ink);border:1px solid var(--edge2);border-radius:10px;padding:6px 10px;background:#fff}
.mg-tabs{position:fixed;bottom:0;left:0;right:0;background:#fff;border-top:1px solid var(--edge);display:flex;z-index:30;box-shadow:0 -4px 16px rgba(3,61,80,.06);padding-bottom:env(safe-area-inset-bottom)}
.mg-tabs button{flex:1;width:auto;margin:0;background:none;border:none;padding:9px 2px 12px;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:3px;color:var(--mut);font-family:inherit;font-size:11px;font-weight:600;position:relative}
.mg-tabs button i{font-size:22px;color:var(--navy)}
.mg-tabs button.mg-on{color:var(--gold-ink)} .mg-tabs button.mg-on i{color:var(--gold-ink)}
.mg-tabs button.mg-on::before{content:"";position:absolute;top:0;left:28%;right:28%;height:3px;border-radius:0 0 3px 3px;background:var(--goldd)}
.mg-menu{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:18px}
@media (min-width:640px){.mg-tiles,.mg-menu{grid-template-columns:repeat(3,1fr)} .mg-body{padding:22px 28px 110px}}
@media (min-width:1024px){
  .mg-shell{background:linear-gradient(90deg,#fff calc(var(--mg-side) - 1px),var(--edge) calc(var(--mg-side) - 1px),var(--edge) var(--mg-side),transparent var(--mg-side))}
  .mg-side{display:flex;flex-direction:column;width:var(--mg-side);flex-shrink:0;position:sticky;top:0;height:100vh;padding:22px 14px;overflow-y:auto}
  .mg-side img.mg-logo{height:46px;align-self:flex-start;margin:0 10px 8px}
  .mg-tag{font-family:'Cormorant Garamond',serif;font-size:18px;font-weight:600;color:var(--gold-ink);margin:0 14px 18px}
  .mg-side button{display:flex;width:100%;align-items:center;gap:13px;background:none;border:none;border-radius:12px;padding:12px 14px;margin:0 0 2px;font-family:inherit;font-size:15px;font-weight:600;color:var(--navy);cursor:pointer;text-align:left}
  .mg-side button i{font-size:21px;color:var(--navy)}
  .mg-side button:hover{background:var(--wash)}
  .mg-side button.mg-on{background:var(--goldd);color:#fff} .mg-side button.mg-on i{color:#fff}
  .mg-foot{margin-top:auto;padding:16px 8px 0;border-top:1px solid var(--edge);font-size:13px;color:var(--mut)}
  .mg-foot b{display:block;color:var(--navy);font-size:14px}
  .mg-foot a,.mg-foot button{display:inline-block;margin-top:8px;font-weight:600;text-decoration:none;color:var(--navy);padding:0;width:auto;font-size:13px}
  .mg-top,.mg-tabs,.mg-phone-only{display:none}
  .mg-body{padding:32px clamp(24px,3vw,48px) 48px;max-width:1160px}
  .mg-main.mg-home::before{height:clamp(300px,25vw,480px);background:url('/banners/banner-portal.jpg') right 40% / cover no-repeat;
    -webkit-mask-image:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.14) 30%,rgba(0,0,0,.75) 56%,#000 72%),linear-gradient(to bottom,#000 58%,transparent 100%);
    -webkit-mask-composite:source-in;
    mask-image:linear-gradient(90deg,transparent 0%,rgba(0,0,0,.14) 30%,rgba(0,0,0,.75) 56%,#000 72%),linear-gradient(to bottom,#000 58%,transparent 100%);mask-composite:intersect}
  .mg-hello{padding:clamp(20px,3vw,48px) 0 clamp(48px,6vw,96px);min-height:clamp(180px,15vw,290px);display:flex;flex-direction:column;justify-content:center}
  .mg-hello h1,.mg-ptitle h1{font-size:40px}
  .mg-tiles{grid-template-columns:repeat(3,1fr);gap:16px}
}`;
  document.head.appendChild(el);
})();

const getToken = () => localStorage.getItem('admin_token') || localStorage.getItem('unified_token') || localStorage.getItem('portal_token');

const call = async (path, opts = {}) => {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.code = data && data.code; err.status = res.status; err.detail = data && data.detail;
    throw err;
  }
  return data;
};

// A document opens ON THE PAGE through the app, token in the HEADER
// (/file-preview.js). A spreadsheet export is a download, so it keeps one.
const openFile = async (path, name) => window.GFCFilePreview.open({ path, name, token: getToken() });
const downloadFile = async (path, name) => {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error('That file could not be opened.');
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name || 'document'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};

const TZ = window.GFC_TIME && window.GFC_TIME.PRACTICE_TIMEZONE;
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: TZ }) : '');
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: TZ }) : '');

const KIND_LABELS = { timesheet: 'Timesheet', visit_note: 'Signed visit note', mileage: 'Mileage or expense', certification: 'Certification',
  id_document: 'Photo ID', paystub: 'Paystub', w9: 'W-9', w4: 'W-4', g4: 'G-4', state_cert: 'State withholding certificate', i9: 'I-9', w8ben: 'W-8BEN', clinician_onboarding: 'Onboarding document', signed_document: 'Signed document', other: 'Other' };
const STATUS_PILL = { accepted: ['mg-ok', 'Accepted'], received: ['mg-wait', 'With the office'], rejected: ['mg-bad', 'Sent back'] };

function Section({ title, sub, children, right, id }) {
  return (
    <div className="mg-card" id={id}>
      {(title || right) && <div className="mg-card-h">{title ? <h2>{title}</h2> : <span />}{right}</div>}
      {sub && <p className="mg-lead">{sub}</p>}
      {children}
    </div>
  );
}

function Tile({ icon, title, sub, onClick }) {
  return (
    <button className="mg-tile" onClick={onClick}>
      <span className="mg-ic"><i className={`ti ${icon}`} /></span>
      <span><b>{title}</b><small>{sub}</small></span>
    </button>
  );
}

// ---- Onboarding ---------------------------------------------------------------
// The library is a My GFC section now. On /my the link switches to it in place
// (a same-page hash link would not re-render); anywhere else it navigates.
const libraryHere = (e) => {
  if (window.location.pathname !== '/my') return;
  e.preventDefault();
  window.dispatchEvent(new CustomEvent('mygfc:go', { detail: 'library' }));
};
function OnboardingSummary({ onboarding, compact }) {
  if (!onboarding) return <p className="mg-note">Loading your onboarding…</p>;
  if (onboarding.error) return <p className="mg-note">Your onboarding could not be loaded right now.</p>;
  if (!onboarding.started) {
    return (
      <div>
        <p className="mg-note">The office hasn't started your onboarding checklist yet. It will show here once they do.</p>
        <a className="mg-btn mg-ghost" href="/my#library" onClick={libraryHere}><i className="ti ti-books" />Open the Training Library</a>
      </div>
    );
  }
  const c = onboarding.track.counts;
  const pct = c.items ? Math.round((c.complete / c.items) * 100) : 0;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <span><b>{c.complete}</b> of {c.items} items done</span>
        <span>
          {c.waitingOnHer > 0 && <span className="mg-pill mg-wait" style={{ marginRight: 6 }}>{c.waitingOnHer} waiting on you</span>}
          {c.returned > 0 && <span className="mg-pill mg-bad">{c.returned} sent back</span>}
        </span>
      </div>
      <div className="mg-bar"><span style={{ width: `${pct}%` }} /></div>
      {!compact && <p style={{ color: 'var(--mut)', fontSize: 14 }}>Your checklist, uploads, policy acknowledgments and training all live on your onboarding page.</p>}
      <a className="mg-btn" href="/onboarding"><i className="ti ti-route" />Open My Onboarding</a>
      <a className="mg-btn mg-ghost" href="/onboarding#training" style={{ marginLeft: 8 }}><i className="ti ti-school" />My Training</a>
      <a className="mg-btn mg-ghost" href="/my#library" onClick={libraryHere} style={{ marginLeft: 8 }}><i className="ti ti-books" />Training Library</a>
    </div>
  );
}

// ---- Documents --------------------------------------------------------------
const signedFileUrl = (d) => (d.pdf === 'packet' ? '/api/caregiver/welcome-packet/signed.pdf'
  : d.pdf === 'taxform' ? `/api/my/pay-setup/forms/${d.form}.pdf`
  : `/api/caregiver/welcome-packet/attestations/${d.kind}.pdf`);

function Signed({ signed, onError }) {
  if (!signed) return <p className="mg-note">Loading…</p>;
  if (!signed.length) return <p className="mg-note">Nothing signed yet. What you sign during onboarding shows here.</p>;
  return signed.map(d => (
    <div className="mg-row" key={d.id}>
      <i className="ti ti-signature mg-big" />
      <div className="mg-grow">
        <b>{d.title}</b>
        <small>{d.version ? `Version ${d.version} · ` : ''}Signed {fmtDate(d.signedAt)}{d.filedByOffice ? ` · Filed by ${d.filedByName || 'the office'}` : ''}</small>
        {d.current === false && <small style={{ display: 'block', color: 'var(--red)' }}>A newer version is out. You'll be asked to sign it.</small>}
      </div>
      {d.pdf
        ? <button className="mg-btn mg-ghost mg-sm" onClick={() => openFile(signedFileUrl(d), `${d.title}.pdf`).catch(e => onError(e.message))}>Open</button>
        : (d.links || []).slice(0, 1).map(u => <a key={u} className="mg-btn mg-ghost mg-sm" href={u} target="_blank" rel="noopener noreferrer">Open</a>)}
    </div>
  ));
}

function Documents({ docs, onError }) {
  if (!docs) return <p className="mg-note">Loading…</p>;
  if (!docs.length) return <p className="mg-note">Nothing is on file for you yet. Documents you or the office upload will show here.</p>;
  return docs.map(d => {
    const pill = STATUS_PILL[d.status];
    return (
      <div className="mg-row" key={d.id}>
        <i className="ti ti-file mg-big" />
        <div className="mg-grow">
          <b>{d.fileName}</b>
          <small>{d.itemTitle || KIND_LABELS[d.kind] || 'Document'} · {fmtDate(d.uploadedAt)} · {d.filedByOffice ? `Filed by ${d.uploadedByName || 'the office'}` : 'You sent this'}</small>
          {d.reviewNote && <small style={{ display: 'block', color: 'var(--red)' }}>Sent back: {d.reviewNote}</small>}
        </div>
        {pill && <span className={`mg-pill ${pill[0]}`}>{pill[1]}</span>}
        <button className="mg-btn mg-ghost mg-sm" onClick={() => openFile(`/api/my/documents/${d.id}/file`, d.fileName).catch(e => onError(e.message))}>Open</button>
      </div>
    );
  });
}

// ---- Policies (live) --------------------------------------------------------------
// Always the canonical copy in Drive, which the office updates in place. The
// preview is Drive's own viewer, so it shows whatever version is current.
function Policies({ policies, isAdmin }) {
  const [open, setOpen] = useState(null);
  if (!policies) return <p className="mg-note">Loading…</p>;
  return (
    <div>
      {policies.map(p => (
        <div key={p.id}>
          <div className="mg-row">
            <i className="ti ti-book mg-big" />
            <div className="mg-grow">
              <b>{p.title}</b>
              <small>Current version {p.version}</small>
              {p.signed && p.signed.current && <small style={{ display: 'block', color: 'var(--green)' }}>You signed this version {fmtDate(p.signed.at)}</small>}
              {p.signed && !p.signed.current && <small style={{ display: 'block', color: 'var(--red)' }}>Updated since you signed version {p.signed.version}. Please read the new version.</small>}
            </div>
            <button className="mg-btn mg-ghost mg-sm" onClick={() => setOpen(open === p.id ? null : p.id)}>{open === p.id ? 'Close' : 'Preview'}</button>
            <a className="mg-btn mg-ghost mg-sm" href={p.url} target="_blank" rel="noopener noreferrer">Open in Drive</a>
          </div>
          {open === p.id && (
            <iframe title={p.title} src={p.previewUrl} style={{ width: '100%', height: 560, border: '1px solid var(--line)', borderRadius: 10, margin: '6px 0 12px' }} allow="autoplay" />
          )}
        </div>
      ))}
      {isAdmin && <p className="mg-note" style={{ marginTop: 12 }}>These always open the current version in Google Drive. Sign in with your GFC Google account if Drive asks. Copies you signed are in My Documents.</p>}
    </div>
  );
}

// ---- Shared folders ---------------------------------------------------------
function FolderBrowser({ folder, onBack }) {
  const [path, setPath] = useState([]);   // [{id, name}]
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setData(null); setErr('');
    const q = path.map(p => p.id).join(',');
    call(`/api/my/folders/${folder.id}/items?path=${encodeURIComponent(q)}`)
      .then(setData).catch(e => setErr(e.message));
  }, [folder.id, path]);
  return (
    <div>
      <div className="mg-crumbs">
        <button onClick={onBack}>Shared Folders</button><span>/</span>
        <button onClick={() => setPath([])}>{folder.label}</button>
        {path.map((p, i) => (
          <React.Fragment key={p.id}><span>/</span><button onClick={() => setPath(path.slice(0, i + 1))}>{p.name}</button></React.Fragment>
        ))}
      </div>
      {err && <div className="mg-err">{err}</div>}
      {!data && !err && <p className="mg-note">Loading…</p>}
      {data && !data.items.length && <p className="mg-note">This folder is empty.</p>}
      {data && data.items.map(i => (
        <div className="mg-row" key={i.id}>
          <i className={`ti ${i.isFolder ? 'ti-folder' : 'ti-file'} mg-big`} />
          <div className="mg-grow"><b>{i.name}</b>{i.modifiedTime && <small>Updated {fmtDate(i.modifiedTime)}</small>}</div>
          {i.isFolder
            ? <button className="mg-btn mg-ghost mg-sm" onClick={() => setPath(path.concat([{ id: i.id, name: i.name }]))}>Open</button>
            : i.url && <a className="mg-btn mg-ghost mg-sm" href={i.url} target="_blank" rel="noopener noreferrer">Open in Drive</a>}
        </div>
      ))}
      <p className="mg-note" style={{ marginTop: 12 }}>Files open in Google Drive. Sign in with your GFC Google account if Drive asks.</p>
    </div>
  );
}

function SharedFolders({ folders }) {
  const [open, setOpen] = useState(null);
  if (open) return <FolderBrowser folder={open} onBack={() => setOpen(null)} />;
  if (!folders) return <p className="mg-note">Loading…</p>;
  if (!folders.length) return <p className="mg-note">No shared folders are assigned to you yet. The office adds them for your role.</p>;
  return folders.map(f => (
    <div className="mg-row" key={f.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(f)}>
      <i className="ti ti-folder mg-big" />
      <div className="mg-grow"><b>{f.label}</b>{f.description && <small>{f.description}</small>}</div>
      <i className="ti ti-chevron-right" />
    </div>
  ));
}

// Quick picks. The admin team is administrators, managers AND care
// coordinators (owner, 2026-11-08).
const AUDIENCE_GROUPS = [
  { id: 'adminTeam', label: 'Admin team', types: ['admin', 'manager', 'coordinator'] },
  { id: 'clinicians', label: 'All clinicians', types: ['provider', 'rn', 'lcsw', 'lmsw'] },
  { id: 'caregivers', label: 'Caregivers', types: ['caregiver'] }
];

// The admin team's side: which folders each role or person sees.
function ManageFolders({ onChanged }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ link: '', label: '', description: '', types: [], userIds: [] });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => call('/api/my/admin/folders').then(setData).catch(e => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const toggle = (key, v) => setForm(f => ({ ...f, [key]: f[key].includes(v) ? f[key].filter(x => x !== v) : f[key].concat([v]) }));
  const add = async () => {
    setBusy(true); setErr('');
    try {
      await call('/api/my/admin/folders', { method: 'POST', body: form });
      setForm({ link: '', label: '', description: '', types: [], userIds: [] });
      await load(); onChanged();
    } catch (e) { setErr(e.detail ? `${e.message} (${e.detail})` : e.message); }
    setBusy(false);
  };
  const remove = async (id) => {
    if (!window.confirm('Remove this folder from My GFC? Nothing in Drive is deleted.')) return;
    try { await call(`/api/my/admin/folders/${id}`, { method: 'DELETE' }); await load(); onChanged(); } catch (e) { setErr(e.message); }
  };
  if (!data) return err ? <div className="mg-err">{err}</div> : <p className="mg-note">Loading…</p>;
  const typeLabel = Object.fromEntries(data.types.map(t => [t.id, t.label]));
  const personName = Object.fromEntries(data.people.map(p => [p.id, p.name]));
  return (
    <div>
      {err && <div className="mg-err">{err}</div>}
      {data.folders.map(f => (
        <div className="mg-row" key={f.id}>
          <i className="ti ti-folder mg-big" />
          <div className="mg-grow">
            <b>{f.label}</b>
            <small>Seen by: {f.types.map(t => typeLabel[t]).concat(f.userIds.map(id => personName[id] || 'a removed account')).join(', ')}</small>
          </div>
          <button className="mg-btn mg-warn mg-sm" onClick={() => remove(f.id)}>Remove</button>
        </div>
      ))}
      {!data.folders.length && <p className="mg-note">No folders assigned yet.</p>}
      <h3 style={{ marginTop: 18, fontSize: 19 }}>Add a folder</h3>
      <label>Drive folder link</label>
      <input type="text" value={form.link} onChange={e => setForm({ ...form, link: e.target.value })} placeholder="https://drive.google.com/drive/folders/…" />
      <label>Name people will see</label>
      <input type="text" value={form.label} onChange={e => setForm({ ...form, label: e.target.value })} placeholder="Clinical Forms" />
      <label>Description (optional)</label>
      <input type="text" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
      <label>Everyone in these roles</label>
      <div className="mg-checks" style={{ marginBottom: 8 }}>
        {AUDIENCE_GROUPS.map(g => (
          <button key={g.id} type="button" className="mg-btn mg-ghost mg-sm" onClick={() => setForm(f => ({ ...f, types: Array.from(new Set(f.types.concat(g.types))) }))}>+ {g.label}</button>
        ))}
      </div>
      <div className="mg-checks">
        {data.types.map(t => (
          <label key={t.id}><input type="checkbox" checked={form.types.includes(t.id)} onChange={() => toggle('types', t.id)} />{t.label}</label>
        ))}
      </div>
      <label>Or these people</label>
      <div className="mg-checks">
        {data.people.map(p => (
          <label key={p.id}><input type="checkbox" checked={form.userIds.includes(p.id)} onChange={() => toggle('userIds', p.id)} />{p.name}</label>
        ))}
      </div>
      <p className="mg-note" style={{ marginTop: 12 }}>
        The folder has to be shared with the GFC admin Google account so the app can list it. Each person still opens files under their own Google sign-in, so Drive's sharing settings decide who can read a file.
      </p>
      <button className="mg-btn" disabled={busy || !form.link || !form.label} onClick={add}><i className="ti ti-plus" />Add Folder</button>
    </div>
  );
}

// ---- Hours & pay -------------------------------------------------------------
const usd = (n) => (n == null ? '' : Number(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' }));
// A bare pay date read at midday UTC, so it is the same calendar day in Georgia.
const fmtDay = (ymd) => (ymd ? fmtDate(`${ymd}T12:00:00Z`) : '');

// Today in Georgia, so a stub for a payday still ahead never reads as paid.
const todayYmd = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
function PayStubs({ stubs, onError }) {
  if (!stubs) return <p className="mg-note">Loading…</p>;
  if (!stubs.length) return <p className="mg-note">No pay stubs yet. Each one shows here after payroll runs.</p>;
  return stubs.map(p => (
    <div className="mg-row" key={p.id}>
      <i className="ti ti-receipt mg-big" />
      <div className="mg-grow">
        <b>{p.voidedAt ? 'Voided: ' : ''}{p.payDate > todayYmd() ? 'Payday' : 'Paid'} {fmtDay(p.payDate)} · {usd(p.net)} net</b>
        <small>{fmtDay(p.periodStart)} – {fmtDay(p.periodEnd)} · {usd(p.gross)} gross{p.hours != null ? ` · ${p.hours} hours` : ''}</small>
      </div>
      {p.hasPdf && <button className="mg-btn mg-ghost mg-sm" onClick={() => openFile(`/api/my/paystubs/${p.id}/file`, `Pay stub ${p.payDate}.pdf`).catch(e => onError(e.message))}>Open</button>}
    </div>
  ));
}

function Hours({ hours }) {
  if (!hours) return <p className="mg-note">Loading…</p>;
  return (
    <div>
      <p style={{ marginTop: 0 }}>You clock in and out from <a href="/caregiver#schedule">My Schedule</a>. <b>{hours.totalHours || 0}</b> hours on record in the last 30 days.</p>
      {hours.timeLogs.slice(0, 15).map(l => (
        <div className="mg-row" key={l.id}>
          <i className="ti ti-clock mg-big" />
          <div className="mg-grow"><b>{fmtTime(l.clockInAt)}{l.clientName ? ` · ${l.clientName}` : ''}</b><small>{l.totalMinutes != null ? `${(l.totalMinutes / 60).toFixed(2)} hours` : 'Still clocked in'}</small></div>
        </div>
      ))}
      <a className="mg-btn mg-ghost" href="#" onClick={(e) => { e.preventDefault(); downloadFile('/api/scheduling/my-hours.csv', 'my-hours.csv').catch(() => {}); }}>
        <i className="ti ti-download" />Download My Hours
      </a>
    </div>
  );
}

// ---- Headshot and bio -----------------------------------------------------------
// An image behind the token: fetched with the header, shown from a blob URL.
function AuthImage({ path, version, alt, size }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    if (!path) return undefined;
    let url = null; let live = true;
    fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(r => (r.ok ? r.blob() : null)).then(b => { if (b && live) { url = URL.createObjectURL(b); setSrc(url); } }).catch(() => {});
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [path, version]);
  const box = { width: size, height: size, borderRadius: '50%', objectFit: 'cover', background: '#EEF4F6', flex: 'none',
    display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--navy)', fontSize: size / 2.6 };
  return src ? <img src={src} alt={alt} style={box} /> : <span style={box}><i className="ti ti-user" /></span>;
}

function BioEditor() {
  const [bio, setBio] = useState(null);
  const [form, setForm] = useState({ title: '', bio: '' });
  const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { call('/api/my/bio').then(b => { setBio(b); setForm({ title: b.title, bio: b.bio }); }).catch(e => setErr(e.message)); }, []);
  const save = async () => {
    setBusy(true); setErr(''); setMsg('');
    try { setBio(await call('/api/my/bio', { method: 'PUT', body: form })); setMsg('Saved.'); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const uploadPhoto = async (file) => {
    if (!file) return;
    setBusy(true); setErr(''); setMsg('');
    const fd = new FormData(); fd.append('file', file);
    try {
      const res = await fetch('/api/my/bio/headshot', { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` }, body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'That photo could not be uploaded.');
      setBio(data); setMsg('Photo updated.');
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  if (!bio) return err ? <div className="mg-err">{err}</div> : <p className="mg-note">Loading…</p>;
  return (
    <div>
      {err && <div className="mg-err">{err}</div>}
      <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <AuthImage path={bio.hasHeadshot ? '/api/my/bio/headshot' : ''} version={bio.updatedAt} alt="Your headshot" size={96} />
        <label className="mg-btn mg-ghost mg-sm" style={{ margin: 0 }}>
          <i className="ti ti-camera" />{bio.hasHeadshot ? 'Replace Photo' : 'Upload Photo'}
          <input type="file" accept="image/jpeg,image/png" style={{ display: 'none' }} onChange={e => uploadPhoto(e.target.files[0])} />
        </label>
        {bio.onWebsite && <span className="mg-chip" data-bio-status style={{ padding: '4px 10px', borderRadius: 999, fontSize: 13, background: bio.websiteUpdatePending ? '#FEF3C7' : '#DCFCE7', color: bio.websiteUpdatePending ? '#92400E' : '#166534' }}>{bio.websiteUpdatePending ? 'Update waiting for approval' : 'On the website'}</span>}
      </div>
      <label>Title as it should read on the website</label>
      <input type="text" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Family Nurse Practitioner" />
      <label>Bio</label>
      <textarea rows={6} value={form.bio} onChange={e => setForm({ ...form, bio: e.target.value })} placeholder="A few sentences about you, your experience and why you do this work." />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10 }}>
        <button className="mg-btn" disabled={busy} onClick={save}>Save Bio</button>
        {msg && <span style={{ color: 'var(--green)' }}>{msg}</span>}
      </div>
    </div>
  );
}



// ---- The W-2 time clock -------------------------------------------------------
// The SAME clock caregivers use (owner, 2026-11-08: "nothing should be
// recreated"): the shared schedule component, mounted in staff mode, writing
// the same time logs the admin corrects and exports on the scheduling board.
// The shared availability form for any staff member (owner, 2026-11-09).
function StaffAvailabilityMount() {
  const id = 'mygfc-staff-availability';
  useEffect(() => {
    const lib = window.GFCCaregiverSchedule;
    if (!lib) return undefined;
    lib.mount(id, { authToken: getToken(), onlyTabs: ['availability'] });
    return () => lib.unmount(id);
  }, []);
  return <div id={id} />;
}

// My Schedule (owner, 2026-12-02): the same calendar the caregiver app opens
// on, scoped to this person: their shifts and offers, plus their own clinical
// visits when they are a clinician. Availability is mounted beneath it.
function StaffScheduleMount({ profile }) {
  const id = 'mygfc-staff-schedule';
  useEffect(() => {
    const lib = window.GFCCaregiverSchedule;
    if (!lib) return undefined;
    // A clinician's visits are their own OpenEMR calendar. The route locks a
    // clinician to it; the provider id keeps an admin who also sees patients
    // on theirs rather than the whole practice's.
    // An admin-team member with no provider mapping has no visits of their
    // own, and the appointment read hands an admin the WHOLE practice when no
    // provider is named (owner, 2026-12-03: My Schedule is only your own).
    const ownVisits = !!(profile && profile.isClinician && (profile.visitProviderId || !profile.isAdmin));
    const loadVisits = ownVisits ? async (from, to) => {
      const q = `from=${from}&to=${to}${profile.visitProviderId ? `&providerId=${encodeURIComponent(profile.visitProviderId)}` : ''}`;
      const res = await fetch(`/api/clinical/appointments?${q}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      const data = await res.json().catch(() => null);
      if (!res.ok) { const e = new Error((data && data.error) || `Request failed (${res.status})`); e.code = data && data.code; throw e; }
      const rows = (data && data.appointments) || [];
      return profile.visitProviderId ? rows.filter(v => !v.providerId || String(v.providerId) === String(profile.visitProviderId)) : rows;
    } : null;
    lib.mount(id, { authToken: getToken(), onlyTabs: ['schedule', 'offers'], loadVisits });
    return () => lib.unmount(id);
  }, [profile && profile.id]);
  return <div id={id} />;
}

function StaffClockMount() {
  const id = 'mygfc-staff-clock';
  useEffect(() => {
    const lib = window.GFCCaregiverSchedule;
    if (!lib) return undefined;
    lib.mount(id, { authToken: getToken(), staffOnly: true });
    return () => lib.unmount(id);
  }, []);
  return <div id={id} />;
}

// ---- A liaison's clients --------------------------------------------------------
// The enrollment summary of each client assigned to this liaison: status, how
// complete, and what is still needed. Nothing clinical (owner, 2026-11-08).
const ENROLLMENT_LABELS = { intake_pending: ['mg-wait', 'Intake in progress'], ready_for_review: ['mg-wait', 'With the office for review'],
  needs_followup: ['mg-bad', 'Needs follow-up'], enrolled: ['mg-ok', 'Enrolled'] };
const SERVICE_LINE_LABELS = { PHC: 'Private Home Care', IHPC: 'In-Home Primary Care', BOTH: 'Home Care and Primary Care' };

function LiaisonClients() {
  const [clients, setClients] = useState(null); const [err, setErr] = useState(''); const [open, setOpen] = useState(null);
  useEffect(() => { call('/api/my/clients').then(d => setClients(d.clients)).catch(e => setErr(e.message)); }, []);
  if (err) return <div className="mg-err">{err}</div>;
  if (!clients) return <p className="mg-note">Loading…</p>;
  if (!clients.length) return <p className="mg-note">No clients are assigned to you yet. The office assigns them on your account.</p>;
  return clients.map(c => {
    const st = ENROLLMENT_LABELS[c.reviewState] || ['', c.enrollmentStatus];
    const needed = c.stillNeeded.consents.length + c.stillNeeded.details.length;
    return (
      <div key={c.id}>
        <div className="mg-row" style={{ cursor: 'pointer' }} onClick={() => setOpen(open === c.id ? null : c.id)}>
          <i className="ti ti-user mg-big" />
          <div className="mg-grow">
            <b>{c.name}</b>
            <small>{SERVICE_LINE_LABELS[c.serviceLine] || 'Service not chosen yet'} · {c.completionPct}% complete{c.submittedAt ? ` · Intake sent ${fmtDate(c.submittedAt)}` : ''}</small>
          </div>
          <span className={`mg-pill ${st[0]}`}>{st[1]}</span>
          <i className={`ti ${open === c.id ? 'ti-chevron-up' : 'ti-chevron-down'}`} />
        </div>
        {open === c.id && (
          <div style={{ padding: '4px 4px 14px 54px' }}>
            <div className="mg-bar"><span style={{ width: `${c.completionPct}%` }} /></div>
            {needed === 0
              ? <p className="mg-note">Nothing is outstanding on this client's enrollment.</p>
              : (
                <div>
                  {c.stillNeeded.consents.length > 0 && (<div><b style={{ color: 'var(--navy)' }}>Forms still to sign</b>
                    <ul style={{ margin: '4px 0 10px', paddingLeft: 20 }}>{c.stillNeeded.consents.map(x => <li key={x}>{x}</li>)}</ul></div>)}
                  {c.stillNeeded.details.length > 0 && (<div><b style={{ color: 'var(--navy)' }}>Details still needed</b>
                    <ul style={{ margin: '4px 0 0', paddingLeft: 20 }}>{c.stillNeeded.details.map(x => <li key={x}>{x}</li>)}</ul></div>)}
                </div>
              )}
          </div>
        )}
      </div>
    );
  });
}

// ---- The shell -------------------------------------------------------------------
// One frame for every staff member (owner, 2026-11-08): the patient portal's
// look. A white sidebar on a computer, a white menu along the bottom of a
// phone. `sections` fill the sidebar; `phoneTabs` fill the phone menu, which
// only fits about five.
// Back to the Portal Hub to reach other areas (owner, 2026-11-09). The query
// keeps the hub from sending them straight back to their landing page.
const PORTAL_HUB = '/login?hub=1';
// `tag` names the area under the logo; the Admin Hub uses this same frame
// (owner, 2026-11-09) and passes its own.
// `hideHub` drops the Portal Hub button: the offer letter page (2026-11-19)
// is the only thing a new hire can open until they sign.
function Shell({ sections, phoneTabs, view, go, name, typeLabel, home, title, subtitle, firstName, banner, children, footExtra, hideHub = false, hello, tag = 'My GFC' }) {
  const isHome = view === 'home';
  return (
    <div className="mygfc">
      <div className="mg-shell">
        <aside className="mg-side">
          <img className="mg-logo" src="/brand/logo-full-color-transparent.png" alt="Godwins Family Care" />
          <div className="mg-tag">{tag}</div>
          <nav>
            {sections.map(s => (
              <button key={s.id} className={view === s.id ? 'mg-on' : ''} onClick={() => go(s.id)}><i className={`ti ${s.icon}`} />{s.label}{s.count > 0 && <span className="mg-pill mg-wait" style={{ marginLeft: 'auto' }}>{s.count}</span>}</button>
            ))}
            {!hideHub && <button onClick={() => { window.location.href = PORTAL_HUB; }}><i className="ti ti-layout-grid" />Portal Hub</button>}
          </nav>
          <div className="mg-foot">
            <b>{name}</b>{typeLabel}
            {home && <div><a href={home.href}>← {home.label}</a></div>}
            {footExtra}
          </div>
        </aside>
        <main className={`mg-main${isHome ? ' mg-home' : ''}`}>
          <div className="mg-top">
            <img src="/brand/logo-full-color-transparent.png" alt="Godwins Family Care" />
            {home ? <a href={home.href}>← {home.label}</a> : (footExtra || <span />)}
          </div>
          {banner}
          <div className="mg-body">
            {isHome
              ? <div className="mg-hello"><h1>{(hello && hello.title) || `Hi, ${firstName}`}</h1><p>{(hello && hello.sub) || `${typeLabel} · Godwins Family Care`}</p></div>
              : (title && <div className="mg-ptitle"><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>)}
            {children}
          </div>
        </main>
        <nav className="mg-tabs">
          {phoneTabs.map(s => (
            <button key={s.id} className={(s.match ? s.match.includes(view) : view === s.id) ? 'mg-on' : ''} onClick={() => go(s.id)}><i className={`ti ${s.icon}`} />{s.short || s.label}{s.count > 0 ? ` (${s.count})` : ''}</button>
          ))}
        </nav>
      </div>
    </div>
  );
}

// ---- Documents waiting on you (owner, 2026-11-13) ------------------------------
// One banner on Home, straight to My Documents, like the announcement banner.
function DocsWaitingBanner({ docs, onOpen }) {
  if (!docs || !docs.length) return null;
  const one = docs[0];
  return (
    <button onClick={onOpen} style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', margin: '0 0 14px', padding: '12px 14px', borderRadius: 14, border: 'none', background: '#033D50', color: '#fff', fontFamily: 'inherit', fontSize: 15, fontWeight: 600, cursor: 'pointer' }}>
      <i className="ti ti-signature" style={{ fontSize: 20, color: '#F5CD85' }} />
      <span style={{ flex: 1 }}>{docs.length === 1 ? `Document to ${one.action === 'sign' ? 'sign' : 'acknowledge'}: ${one.title}` : `${docs.length} documents waiting on you`}</span>
      <i className="ti ti-chevron-right" />
    </button>
  );
}

// ---- Announcements (owner, 2026-11-10) -----------------------------------------
// Office news and upgrade notes. The rows are the caregiver Feed's, read
// through one audience rule on the server, so caregivers see the same posts in
// their Feed. One composer for everyone who posts: the admin team.
function AnnouncementList({ items, onReviewed, onError }) {
  if (!items) return <p className="mg-note">Loading…</p>;
  if (!items.length) return <p className="mg-note">No announcements right now.</p>;
  const mark = (id) => call(`/api/my/announcements/${id}/reviewed`, { method: 'POST' }).then(onReviewed).catch(e => onError(e.message));
  return items.map(a => (
    <div className="mg-row" key={a.id} style={{ alignItems: 'flex-start' }}>
      <i className="ti ti-speakerphone mg-big" />
      <div className="mg-grow">
        <b>{a.title}</b>
        <small>{fmtDate(a.at)}{a.byName ? ` · ${a.byName}` : ''}</small>
        {a.body && (a.format === 'markup'
          ? <div style={{ margin: '6px 0' }}><FormattedView markup={a.body} /></div>
          : <p style={{ whiteSpace: 'pre-wrap', margin: '6px 0' }}>{a.body}</p>)}
        {a.link && <a className="mg-btn mg-ghost mg-sm" href={a.link} target="_blank" rel="noopener noreferrer">Open the guide</a>}
      </div>
      {a.reviewedAt
        ? <span className="mg-pill mg-ok">Reviewed</span>
        : <button className="mg-btn mg-sm" onClick={() => mark(a.id)}>I've Reviewed This</button>}
    </div>
  ));
}

// Announcements to CLIENTS (owner, 2026-11-15: "move client announcements into
// myGFC ... and then a section to send announcements to clients"). It posts to
// the SAME /api/announcements routes the client portal screen used, so there is
// one store and one audience rule; only the screen moved.
//
// The Super Admin alone, matching requireClientPortalAdmin on the server. The
// caller passes `canPost` from the profile's own `canPostToClients`, which is a
// narrower fact than `isAdmin`: a manager shown this form would be refused.
function ManageClientAnnouncements({ canPost }) {
  const [rows, setRows] = useState(null);
  const [clients, setClients] = useState([]);
  const [form, setForm] = useState({ title: '', content: '', type: 'info', priority: false, pinned: false, everyone: true, slugs: [] });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => Promise.all([
    call('/api/announcements').then(setRows).catch(e => setErr(e.message)),
    call('/api/users').then(u => setClients((u || []).filter(x => x && x.role === 'client' && x.accountStatus !== 'inactive'))).catch(() => setClients([]))
  ]), []);
  useEffect(() => { load(); }, [load]);
  const post = async () => {
    setBusy(true); setErr('');
    try {
      await call('/api/announcements', { method: 'POST', body: {
        title: form.title, content: form.content, format: WRITES_MARKUP ? 'markup' : 'plain',
        type: form.type, priority: form.priority, pinned: form.pinned,
        targetAll: form.everyone, targetClients: form.everyone ? [] : form.slugs
      } });
      setForm({ title: '', content: '', type: 'info', priority: false, pinned: false, everyone: true, slugs: [] });
      await load();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const remove = async (id) => {
    if (!window.confirm('Delete this client announcement?')) return;
    try { await call(`/api/announcements/${id}`, { method: 'DELETE' }); await load(); } catch (e) { setErr(e.message); }
  };
  const toggleSlug = (v) => setForm(f => ({ ...f, slugs: f.slugs.includes(v) ? f.slugs.filter(x => x !== v) : f.slugs.concat([v]) }));
  if (!canPost) return <p className="mg-note">Announcements to clients are posted by the Super Admin.</p>;
  if (!rows) return err ? <div className="mg-err">{err}</div> : <p className="mg-note">Loading…</p>;
  return (
    <div>
      {err && <div className="mg-err">{err}</div>}
      <p className="mg-note">This goes to <b>clients</b>, on their portal home and by email. It never reaches the team — team news is the section above. Carry no other client's name and nothing clinical.</p>
      <label>Title</label>
      <input type="text" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Holiday office hours" />
      <label>Message</label>
      <FormattedField value={form.content} onChange={v => setForm(f => ({ ...f, content: v }))} minRows={5}
        placeholder="What your clients need to know" />
      <label>Kind</label>
      <select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}>
        <option value="info">Information</option>
        <option value="success">Good news</option>
        <option value="warning">Please read</option>
      </select>
      <div className="mg-checks">
        <label><input type="checkbox" checked={form.priority} onChange={() => setForm(f => ({ ...f, priority: !f.priority }))} />Priority — asks them to read it carefully</label>
        <label><input type="checkbox" checked={form.pinned} onChange={() => setForm(f => ({ ...f, pinned: !f.pinned }))} />Pinned — stays at the top</label>
      </div>
      <label>Who sees it</label>
      <div className="mg-checks">
        <label><input type="checkbox" checked={form.everyone} onChange={() => setForm(f => ({ ...f, everyone: !f.everyone }))} />Every client</label>
        {!form.everyone && clients.map(c => (
          <label key={c.slug || c.id}><input type="checkbox" checked={form.slugs.includes(c.slug)} disabled={!c.slug}
            onChange={() => toggleSlug(c.slug)} />{c.name || c.email}{c.slug ? '' : ' (no portal link yet)'}</label>
        ))}
      </div>
      <button className="mg-btn" disabled={busy || !form.title || !form.content} onClick={post}>
        {busy ? 'Posting…' : 'Post to Clients'}
      </button>
      <h4 style={{ marginTop: 18 }}>Posted</h4>
      {rows.length === 0 ? <p className="mg-note">Nothing posted yet.</p> : rows.map(a => (
        <div className="mg-row" key={a.id} style={{ alignItems: 'flex-start' }}>
          <i className="ti ti-speakerphone mg-big" />
          <div className="mg-grow">
            <b>{a.title}</b>
            <small>
              {fmtDate(a.createdAt)}
              {/* Who it actually reached. This figure was being computed and
                  shown on no screen at all, because the only component that
                  rendered it was never mounted. */}
              {a.emailQueued ? ` · emailed ${a.emailQueued.queued} of ${a.emailQueued.total} clients` : ''}
              {a.emailQueued && a.emailQueued.skipped ? ` (${a.emailQueued.skipped} unsubscribed or inactive)` : ''}
              {a.targetAll === false ? ` · ${(a.targetClients || []).length} chosen` : ''}
            </small>
          </div>
          <button className="mg-btn mg-ghost mg-sm" onClick={() => remove(a.id)}>Delete</button>
        </div>
      ))}
    </div>
  );
}

function ManageAnnouncements({ onChanged }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ title: '', body: '', link: '', everyone: true, roles: [], userIds: [] });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  const load = useCallback(() => call('/api/my/admin/announcements').then(setData).catch(e => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const post = async () => {
    setBusy(true); setErr('');
    try {
      await call('/api/caregiver/broadcasts', { method: 'POST', body: {
        title: form.title, body: form.body, format: WRITES_MARKUP ? 'markup' : 'plain', link: form.link,
        audience: form.everyone ? 'all_staff' : form.roles,
        userIds: form.everyone ? [] : form.userIds
      } });
      setForm({ title: '', body: '', link: '', everyone: true, roles: [], userIds: [] });
      await load(); onChanged();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const retire = async (id) => {
    if (!window.confirm('Take this announcement down? It stays in the record.')) return;
    try { await call(`/api/caregiver/broadcasts/${id}/retire`, { method: 'POST' }); await load(); onChanged(); } catch (e) { setErr(e.message); }
  };
  if (!data) return err ? <div className="mg-err">{err}</div> : <p className="mg-note">Loading…</p>;
  const label = Object.fromEntries(data.roles.map(r => [r.value, r.label]));
  const toggle = (v) => setForm(f => ({ ...f, roles: f.roles.includes(v) ? f.roles.filter(x => x !== v) : f.roles.concat([v]) }));
  const togglePerson = (v) => setForm(f => ({ ...f, userIds: f.userIds.includes(v) ? f.userIds.filter(x => x !== v) : f.userIds.concat([v]) }));
  const nameOf = Object.fromEntries((data.people || []).map(p => [String(p.id), p.name]));
  return (
    <div>
      {err && <div className="mg-err">{err}</div>}
      <p className="mg-note">An announcement reaches everyone you choose, on their My GFC Home and, for caregivers, their Feed. Each person also gets it by email, word for word. Write it for the whole team: no client names or health details.</p>
      <label>Title</label>
      <input type="text" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="App update: what's new this week" />
      <label>Message</label>
      {/* The same editor a clinical note uses — bold, italic, underline,
          bulleted and numbered lists, and a section heading. What is stored is
          the six-shape markup, never HTML, and the email renders the same
          shapes so what arrives matches what was typed. */}
      <FormattedField value={form.body} onChange={v => setForm(f => ({ ...f, body: v }))} minRows={5}
        placeholder="What the team needs to know" />
      <label>Link to a guide (optional)</label>
      <input type="text" value={form.link} onChange={e => setForm({ ...form, link: e.target.value })} placeholder="https://docs.google.com/…" />
      <label>Who sees it</label>
      <div className="mg-checks">
        <label><input type="checkbox" checked={form.everyone} onChange={() => setForm(f => ({ ...f, everyone: !f.everyone }))} />Everyone on the team</label>
        {!form.everyone && data.roles.map(r => (
          <label key={r.value}><input type="checkbox" checked={form.roles.includes(r.value)} onChange={() => toggle(r.value)} />{r.label}</label>
        ))}
      </div>
      {!form.everyone && (
        <div>
          <label>Or these people</label>
          <div className="mg-checks">
            {(data.people || []).map(p => (
              <label key={p.id}><input type="checkbox" checked={form.userIds.includes(p.id)} onChange={() => togglePerson(p.id)} />{p.name}{p.typeLabel ? ` (${p.typeLabel})` : ''}</label>
            ))}
          </div>
        </div>
      )}
      <button className="mg-btn" style={{ marginTop: 10 }} disabled={busy || !form.title.trim() || (!form.everyone && !form.roles.length && !form.userIds.length)} onClick={post}><i className="ti ti-send" />Post Announcement</button>

      <h3 style={{ marginTop: 22, fontSize: 19 }}>Posted</h3>
      {!data.announcements.length && <p className="mg-note">Nothing posted yet.</p>}
      {data.announcements.map(a => (
        <div className="mg-row" key={a.id} style={{ alignItems: 'flex-start', opacity: a.active ? 1 : 0.6 }}>
          <div className="mg-grow">
            <b>{a.title}</b>
            <small>{fmtDate(a.at)} · {a.audience === 'all_staff' ? 'Everyone' : a.audience.map(t => label[t] || t).concat((a.userIds || []).map(id => nameOf[String(id)] || 'a former staff member')).join(', ')}{a.active ? '' : ' · Taken down'} · {a.reviewed.length} reviewed, {a.notReviewed.length} not yet</small>
            {open === a.id && (
              <div style={{ marginTop: 6 }}>
                <div><small><b>Not yet:</b> {a.notReviewed.join(', ') || 'Everyone has reviewed it.'}</small></div>
                <div><small><b>Reviewed:</b> {a.reviewed.join(', ') || 'No one yet.'}</small></div>
              </div>
            )}
          </div>
          <button className="mg-btn mg-ghost mg-sm" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? 'Hide' : 'Who'}</button>
          {a.active && <button className="mg-btn mg-warn mg-sm" onClick={() => retire(a.id)}>Take Down</button>}
        </div>
      ))}
    </div>
  );
}


// ---- The Mia Desk (owner, 2026-12-02) ------------------------------------------
// Staff send a question, an approval, a blocker or an FYI to Dr. Ume or the
// office, and the answer comes back here. The admin team works the queue on
// the same screen. Urgent requests text Dr. Ume; nothing in that text or in
// any email carries the words typed here.
const DESK_PILL = { open: 'mg-wait', answered: 'mg-ok', done: '' };
function DeskThread({ r, canAnswer, isMine, onChanged }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async (status) => {
    setBusy(true); setErr('');
    try { await call(`/api/my/desk/${r.id}/reply`, { method: 'POST', body: { text, status } }); setText(''); onChanged(); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  return (
    <div style={{ borderTop: '1px solid var(--edge)', paddingTop: 10, marginTop: 8 }}>
      {r.details && <p style={{ whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>{r.details}</p>}
      {r.replies.map((x, i) => (
        <div key={i} className="mg-note" style={{ background: x.fromOffice ? '#e7f4ee' : 'var(--wash)' }}>
          <small><b>{x.byName}</b> · {fmtTime(x.at)}</small>
          <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{x.text}</p>
        </div>
      ))}
      {err && <div className="mg-err">{err}</div>}
      {r.status !== 'done' && (
        <div>
          <textarea rows={3} value={text} onChange={e => setText(e.target.value)} placeholder={canAnswer && !isMine ? 'Your answer' : 'Add a reply'}
            style={{ width: '100%', fontFamily: 'inherit', fontSize: 15, padding: 10, borderRadius: 10, border: '1px solid var(--edge2)', margin: '6px 0' }} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="mg-btn mg-sm" disabled={busy || !text.trim()} onClick={() => go(null)}>{canAnswer && !isMine ? 'Send Answer' : 'Send Reply'}</button>
            <button className="mg-btn mg-sm mg-ghost" disabled={busy} onClick={() => go('done')}>Mark Done</button>
          </div>
        </div>
      )}
      {r.status === 'done' && <button className="mg-btn mg-sm mg-ghost" disabled={busy} onClick={() => go('open')}>Reopen</button>}
    </div>
  );
}
function DeskRow({ r, canAnswer, isMine, onChanged, showWho }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mg-row" style={{ display: 'block' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }} onClick={() => setOpen(!open)}>
        <div className="mg-grow">
          <b>{r.subject}</b>
          <small>{r.source === 'mia' ? 'Via Mia · ' : ''}{r.kindLabel} for {r.forLabel}{showWho ? ` · from ${r.requesterName}` : ''} · {fmtTime(r.createdAt)}{r.replies.length ? ` · ${r.replies.length} repl${r.replies.length === 1 ? 'y' : 'ies'}` : ''}</small>
        </div>
        {r.urgency === 'urgent' && r.status !== 'done' && <span className="mg-pill mg-bad">Urgent</span>}
        <span className={`mg-pill ${DESK_PILL[r.status] || ''}`}>{r.statusLabel}</span>
      </div>
      {open && <DeskThread r={r} canAnswer={canAnswer} isMine={isMine} onChanged={onChanged} />}
    </div>
  );
}

// Mia on video (Nuance Labs). Shown only when the server has a Nuance key.
// The SDK is vendored (public/vendor) and loaded on the first tap, so no one
// else pays for it. Mia hands a request to this page through send_to_desk,
// and the page posts it to the desk exactly as a typed request.
const NUANCE_SDK = '/vendor/nuance-js-sdk-0.42.0.js';
const loadNuance = () => new Promise((resolve, reject) => {
  if (window.NuanceSDK) return resolve(window.NuanceSDK);
  const el = document.createElement('script');
  el.src = NUANCE_SDK; el.async = true;
  el.onload = () => (window.NuanceSDK ? resolve(window.NuanceSDK) : reject(new Error('Mia could not load.')));
  el.onerror = () => reject(new Error('Mia could not load.'));
  document.head.appendChild(el);
});
const MIA_END = { end_call: 'Mia ended the call.', content: 'The call ended because something in it broke Nuance\'s use policy.', age_check: 'The call ended.', time_limit: 'The call reached its time limit.' };
function MiaCall({ onSent }) {
  const [state, setState] = useState('idle');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [camOn, setCamOn] = useState(false);
  const conv = React.useRef(null);
  const videoRef = React.useRef(null);
  const audioRef = React.useRef(null);
  useEffect(() => () => { if (conv.current) conv.current.disconnect().catch(() => {}); }, []);
  const start = async () => {
    setErr(''); setNote(''); setState('connecting');
    try {
      const sdk = await loadNuance();
      const c = sdk.createNuanceConversation({
        token: async () => (await call('/api/my/desk/mia/session', { method: 'POST' })).token,
        mediaDevices: { cameraEnabled: false },
        maxSessionSeconds: 900
      });
      conv.current = c;
      c.onChange((e) => {
        if (e.type === 'tracks-changed') {
          if (c.avatar.videoTrack && videoRef.current) c.avatar.videoTrack.attach(videoRef.current);
          if (c.avatar.audioTrack && audioRef.current) c.avatar.audioTrack.attach(audioRef.current);
        }
        if (e.type === 'avatar-preparing') setNote('Mia is getting ready. This can take up to half a minute.');
        if (e.type === 'avatar-presented') {
          setState('live'); setNote('');
          c.sendInterfaceEvent({ type: 'response.create', response: { instructions: 'Greet the staff member by saying you are Mia, the AI desk assistant. Ask them to tap Turn Camera On so you can see them, as long as no patient or family member is in view. Then ask whether they want to learn how something works at GFC, or need something from the GFC team. If you remember earlier calls with them, offer to pick up where you left off.' } }).catch(() => {});
        }
        if (e.type === 'session-ended') { setCamOn(false); setState('idle'); conv.current = null; setNote(MIA_END[e.reason] || 'The call ended.'); }
      });
      c.onToolCall(async (tc) => {
        const a = tc.arguments || {};
        // Her library of GFC's approved documents. The server already took the
        // phone numbers and long digit runs out of the passages.
        if (tc.name === 'look_up_gfc') {
          try {
            const out = await call(`/api/my/desk/mia/knowledge?q=${encodeURIComponent(String(a.question || '').slice(0, 300))}`);
            return c.sendToolResult(tc.callId, { found: !!out.found, passages: out.passages || [] });
          } catch (e) {
            return c.sendToolResult(tc.callId, { error: { message: 'The documents could not be read right now.' } });
          }
        }
        if (tc.name === 'remember_for_next_time') {
          try {
            await call('/api/my/desk/mia/memory', { method: 'POST', body: { topic: a.topic, note: a.note || '' } });
            return c.sendToolResult(tc.callId, { ok: true });
          } catch (e) {
            return c.sendToolResult(tc.callId, { ok: false, reason: 'Not saved. Notes are about what was learned, never a patient.' });
          }
        }
        if (tc.name !== 'send_to_desk') return c.sendToolResult(tc.callId, { error: { message: 'That is not something this desk can do.' } });
        try {
          const out = await call('/api/my/desk', { method: 'POST', body: { kind: a.kind, forWhom: a.for_whom, urgency: a.urgency, subject: a.summary, details: a.details || '', source: 'mia' } });
          onSent && onSent();
          // No numbers or ids go back: Nuance ends a call on a phone number in a result.
          await c.sendToolResult(tc.callId, { ok: true, sent_to: out.request.forLabel, urgent_text_sent: !!out.alerted });
        } catch (e) {
          await c.sendToolResult(tc.callId, { error: { message: e.message || 'The desk did not take it.' } });
        }
      });
      await c.connect();
    } catch (e) {
      setState('idle'); conv.current = null;
      setErr(e && e.code === 'MIA_NOT_CONFIGURED' ? 'Mia is not switched on yet.' : (e && e.message) || 'Mia could not start. Type your request below instead.');
    }
  };
  // The camera starts off and Mia asks for it (owner, 2026-12-02), so nobody is
  // on camera by surprise, for example in a patient's home.
  const toggleCamera = async () => {
    const c = conv.current; if (!c) return;
    try { if (camOn) await c.user.disableVideo(); else await c.user.enableVideo(); setCamOn(!camOn); }
    catch (e) { setErr(camOn ? 'The camera did not turn off.' : 'The camera did not turn on. Check that the browser may use it.'); }
  };
  const stop = async () => { setCamOn(false); if (conv.current) { try { await conv.current.disconnect(); } catch (e) { /* already gone */ } } conv.current = null; setState('idle'); };
  return (
    <div>
      {/* The video frame is always on screen (owner, 2026-12-02: staff should see
          Mia when they open the link, not a form). Idle, it shows the button. */}
      <div style={{ position: 'relative', background: '#0b2530', borderRadius: 14, overflow: 'hidden', maxWidth: 560, aspectRatio: '4 / 3', margin: '10px 0' }}>
        <video ref={videoRef} autoPlay playsInline style={{ width: '100%', height: '100%', objectFit: 'cover', display: state === 'live' ? 'block' : 'none' }} />
        <audio ref={audioRef} autoPlay />
        {state !== 'live' && (
          <div data-mia-idle style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, color: '#f3ead8', textAlign: 'center', padding: 20 }}>
            <i className="ti ti-user-circle" style={{ fontSize: 72, opacity: .85 }} />
            <div style={{ fontSize: 18, fontWeight: 600 }}>{state === 'connecting' ? 'Connecting to Mia…' : 'Mia is ready when you are'}</div>
            {state === 'idle' && <button className="mg-btn" onClick={start} style={{ background: '#c9a24a', color: '#0b2530', fontSize: 16, padding: '12px 22px' }}><i className="ti ti-video" />Talk to Mia</button>}
          </div>
        )}
      </div>
      <p className="mg-note" style={{ maxWidth: 560 }}>Mia is an AI assistant. Refer to a patient by their code in the app only, never by name or health details.</p>
      {note && <p className="mg-note">{note}</p>}
      {err && <div className="mg-err">{err}</div>}
      {state === 'live' && <button className="mg-btn mg-ghost" style={{ marginRight: 8 }} onClick={toggleCamera}><i className={'ti ' + (camOn ? 'ti-video-off' : 'ti-video')} />{camOn ? 'Turn Camera Off' : 'Turn Camera On'}</button>}
      {state !== 'idle' && <button className="mg-btn mg-warn" onClick={stop} disabled={state === 'ending'}><i className="ti ti-phone-off" />{state === 'connecting' ? 'Cancel' : 'Hang Up'}</button>}
    </div>
  );
}
// Super Admin only: connect Mia by pasting the Nuance API key. The server
// checks it with Nuance first and stores it encrypted; the key never comes
// back to the page, only its last four characters.
function MiaConnect({ c, onChanged }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (body) => {
    setBusy(true); setErr('');
    try { await call('/api/my/desk/mia/connection', { method: 'PUT', body }); setKey(''); onChanged(); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  if (c.connected) {
    return (
      <p className="mg-note" style={{ marginTop: 10 }}>
        Mia is connected{c.source === 'app' && c.keyLast4 ? ` (Nuance key ending ${c.keyLast4})` : ' (key set on the server)'}.
        {c.source === 'app' && <> <button className="mg-btn mg-warn" disabled={busy} onClick={() => { if (window.confirm('Disconnect Mia? Staff will only be able to type requests.')) save({ disconnect: true }); }}>Disconnect</button></>}
        {err && <span className="mg-err" style={{ display: 'block' }}>{err}</span>}
      </p>
    );
  }
  return (
    <Section title="Connect Mia" sub="Paste the API key from platform.nuancelabs.ai. The app checks it with Nuance and stores it encrypted. Only Super Admins see this.">
      {err && <div className="mg-err">{err}</div>}
      {!c.canSave && <p className="mg-note">The app cannot store secrets yet, so the key has to be set on the server instead.</p>}
      <input type="password" autoComplete="off" value={key} onChange={e => setKey(e.target.value)} placeholder="nk_…"
        style={{ fontFamily: 'inherit', fontSize: 15, padding: '9px 10px', borderRadius: 10, border: '1px solid var(--edge2)', width: '100%', boxSizing: 'border-box' }} />
      <button className="mg-btn" style={{ marginTop: 10 }} disabled={busy || !key.trim() || !c.canSave} onClick={() => save({ key: key.trim() })}>{busy ? 'Checking with Nuance…' : 'Connect Mia'}</button>
    </Section>
  );
}

function MiaDesk({ profile }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const blank = { kind: 'question', forWhom: 'owner', urgency: 'today', subject: '', details: '' };
  const [f, setF] = useState(blank);
  const load = useCallback(() => call('/api/my/desk').then(setD).catch(e => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);
  const send = async () => {
    setBusy(true); setErr(''); setOk('');
    try {
      const out = await call('/api/my/desk', { method: 'POST', body: f });
      setF(blank);
      setOk(f.urgency === 'urgent'
        ? (out.alerted ? 'Sent. Dr. Ume was texted that an urgent request is waiting.' : 'Sent, and marked urgent. The text alert did not go out, so it will be in the next digest.')
        : 'Sent. You will get an email when there is an answer.');
      load();
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  if (!d) return <Section>{err ? <div className="mg-err">{err}</div> : <p className="mg-note">Loading…</p>}</Section>;
  const o = d.options;
  const sel = (key, map) => (
    <select value={f[key]} onChange={e => setF({ ...f, [key]: e.target.value })}
      style={{ fontFamily: 'inherit', fontSize: 15, padding: '9px 10px', borderRadius: 10, border: '1px solid var(--edge2)', background: '#fff', width: '100%' }}>
      {Object.entries(map).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
    </select>
  );
  const lab = { display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--mut)', margin: '8px 0 4px' };
  const myOpen = d.mine.filter(r => r.status !== 'done');
  const myDone = d.mine.filter(r => r.status === 'done');
  return (
    <div>
      {err && <div className="mg-err">{err}</div>}
      {/* Mia's face comes first (owner, 2026-12-02); typing stays as the backup. */}
      {d.mia && d.mia.connection && !d.mia.connection.connected && <MiaConnect c={d.mia.connection} onChanged={load} />}
      {d.mia && d.mia.available && <Section title="Talk to Mia" sub="Say what you need from the GFC team. Mia sends it to the desk, the same as typing it."><MiaCall onSent={load} />{d.mia.connection && <MiaConnect c={d.mia.connection} onChanged={load} />}</Section>}
      {d.canAnswer && d.inbox && (
        <Section title={`Waiting on the Office (${d.inbox.open.length})`} sub="Every request still waiting on an answer, most urgent first, then the one waiting longest. Answer here and the person is emailed that an answer is waiting.">
          {d.inbox.open.length ? d.inbox.open.map(r => <DeskRow key={r.id} r={r} canAnswer isMine={String(r.requesterId) === String(profile.id)} onChanged={load} showWho />)
            : <p className="mg-note">Nothing is waiting. Every request has been answered.</p>}
          {d.inbox.answered.length > 0 && <details style={{ marginTop: 10 }}><summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--navy)' }}>Answered, waiting on the person who asked ({d.inbox.answered.length})</summary>
            {d.inbox.answered.map(r => <DeskRow key={r.id} r={r} canAnswer isMine={String(r.requesterId) === String(profile.id)} onChanged={load} showWho />)}</details>}
          {d.inbox.done.length > 0 && <details style={{ marginTop: 10 }}><summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--navy)' }}>Recently done ({d.inbox.done.length})</summary>
            {d.inbox.done.map(r => <DeskRow key={r.id} r={r} canAnswer isMine={false} onChanged={load} showWho />)}</details>}
        </Section>
      )}
      <Section title={d.mia && d.mia.available ? 'Or Type a Request' : 'Send a Request'} sub="A quick way to get an answer or help from the GFC team, without waiting to catch someone.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 10 }}>
          <label><span style={lab}>What is it</span>{sel('kind', o.kinds)}</label>
          <label><span style={lab}>For</span>{sel('forWhom', o.for)}</label>
          <label><span style={lab}>How soon</span>{sel('urgency', o.urgency)}</label>
        </div>
        <label><span style={lab}>In a few words</span>
          <input value={f.subject} maxLength={140} onChange={e => setF({ ...f, subject: e.target.value })} placeholder="For example: Approve Friday's supply order"
            style={{ width: '100%', fontFamily: 'inherit', fontSize: 15, padding: 10, borderRadius: 10, border: '1px solid var(--edge2)' }} /></label>
        <label><span style={lab}>Details (optional)</span>
          <textarea rows={4} value={f.details} onChange={e => setF({ ...f, details: e.target.value })}
            style={{ width: '100%', fontFamily: 'inherit', fontSize: 15, padding: 10, borderRadius: 10, border: '1px solid var(--edge2)' }} /></label>
        {f.urgency === 'urgent' && <p className="mg-note">Urgent texts Dr. Ume right away. Use it when work is stopped until you hear back.</p>}
        {ok && <p className="mg-note" style={{ background: '#e7f4ee', color: 'var(--green)' }}>{ok}</p>}
        <div style={{ marginTop: 10 }}><button className="mg-btn" disabled={busy || f.subject.trim().length < 3} onClick={send}><i className="ti ti-send" />Send Request</button></div>
      </Section>
      <Section title="My Requests" sub="What you sent and the answers. Open one to reply or mark it done.">
        {myOpen.length ? myOpen.map(r => <DeskRow key={r.id} r={r} canAnswer={d.canAnswer} isMine onChanged={load} />)
          : <p className="mg-note">You have nothing waiting.</p>}
        {myDone.length > 0 && <details style={{ marginTop: 10 }}><summary style={{ cursor: 'pointer', fontWeight: 600, color: 'var(--navy)' }}>Done ({myDone.length})</summary>
          {myDone.map(r => <DeskRow key={r.id} r={r} canAnswer={d.canAnswer} isMine onChanged={load} />)}</details>}
      </Section>
    </div>
  );
}

// ---- What every staff member has ---------------------------------------------------
const STAFF_SECTIONS = [
  // The staff welcome packet (owner, 2026-11-09): not for caregivers, whose
  // welcome packet is in the caregiver app.
  { id: 'welcome', label: 'Welcome Packet', icon: 'ti-confetti', short: 'Welcome', notCaregiver: true, subtitle: 'How to reach you, your emergency contact, your availability, and how you like to learn.' },
  // Caregivers read announcements in their Feed, so the section is not theirs.
  // The Mia Desk (owner, 2026-12-02). Not for caregivers yet: their app has its
  // own tab list, and the desk joins it as its own step.
  { id: 'desk', label: 'Mia Desk', icon: 'ti-message-chatbot', short: 'Mia', notCaregiver: true, subtitle: 'Get an answer or help from the GFC team.' },
  { id: 'announcements', label: 'Announcements', icon: 'ti-speakerphone', short: 'News', notCaregiver: true, subtitle: 'News and app updates from the office.' },
  { id: 'onboarding', label: 'Onboarding', icon: 'ti-route', subtitle: 'Your checklist, uploads and training.' },
  // The Training Library in the menu (owner, 2026-12-07): the same library as
  // /onboarding#library, from one shared file (staff-library.js). Caregivers
  // keep theirs in the caregiver app.
  { id: 'library', label: 'Training Library', icon: 'ti-books', short: 'Library', notCaregiver: true },
  { id: 'documents', label: 'My Documents', icon: 'ti-file-text', short: 'Documents', subtitle: 'What you signed, and every file on record for you.' },
  { id: 'policies', label: 'Policies', icon: 'ti-book', subtitle: 'The latest version of every policy you work under.' },
  { id: 'folders', label: 'Shared Folders', icon: 'ti-folders', short: 'Folders', subtitle: 'The Drive folders set up for your role.' },
  // Scheduling, not pay (owner, 2026-12-02): your schedule on a calendar, and
  // your availability beneath it, for every staff member but caregivers, who
  // keep both in the caregiver app. The id stays 'availability' so links to
  // /my#availability keep working.
  { id: 'availability', label: 'My Schedule', icon: 'ti-calendar-time', short: 'Schedule', notCaregiver: true, subtitle: 'Your shifts and visits on a calendar, and the days and hours you can work.' },
  { id: 'hours', label: 'Hours & Pay', icon: 'ti-clock', short: 'Pay', subtitle: 'Your time clock, pay stubs, pay setup and tax forms.' },
  // Headshots and bios are read by the admin team on each person's User
  // Management form, not on a page here (owner, 2026-11-09).
  { id: 'account', label: 'My Profile', icon: 'ti-user-circle', short: 'Profile', subtitle: 'Your headshot, website bio and sign-in.' }
];
const staffSectionsFor = (profile) => {
  const list = STAFF_SECTIONS.filter(s => (!s.adminTeam || (profile && profile.isAdmin)) && !(s.notCaregiver && profile && profile.isCaregiver));
  // First until it is signed; after that it sits at the end, beside My Profile.
  if (profile && profile.welcomeDone) return list.filter(s => s.id !== 'welcome').concat(list.filter(s => s.id === 'welcome'));
  return list;
};

// Loads everything the staff sections read. One hook, so both pages read the
// same data the same way.
function useStaffData() {
  const [profile, setProfile] = useState(null);
  const [fatal, setFatal] = useState('');
  const [onboarding, setOnboarding] = useState(null);
  const [docs, setDocs] = useState(null);
  const [signed, setSigned] = useState(null);
  const [policies, setPolicies] = useState(null);
  const [stubs, setStubs] = useState(null);
  const [folders, setFolders] = useState(null);
  const [hours, setHours] = useState(null);
  const [news, setNews] = useState(null);
  const [sends, setSends] = useState(null);
  const [err, setErr] = useState('');
  const loadFolders = useCallback(() => call('/api/my/folders').then(d => setFolders(d.folders)).catch(e => setErr(e.message)), []);
  const loadNews = useCallback(() => call('/api/my/announcements').then(d => setNews(d.announcements)).catch(e => setErr(e.message)), []);
  // Documents the office sent to sign or acknowledge (owner, 2026-11-13): read
  // once here so Home and the menu can say something is waiting.
  const loadSends = useCallback(() => call('/api/my/document-sends').then(d => setSends(d.waiting || [])).catch(() => setSends([])), []);
  useEffect(() => {
    if (!getToken()) { window.location.href = '/login'; return; }
    call('/api/my/profile').then(p => {
      setProfile(p);
      call('/api/onboarding/me').then(setOnboarding).catch(() => setOnboarding({ error: true }));
      call('/api/my/documents').then(d => { setDocs(d.documents); setSigned(d.signed); }).catch(e => setErr(e.message));
      call('/api/my/policies').then(d => setPolicies(d.policies)).catch(e => setErr(e.message));
      call('/api/my/paystubs').then(d => setStubs(d.paystubs)).catch(e => setErr(e.message));
      loadFolders();
      loadNews();
      loadSends();
      if (p.isCaregiver) {
        const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);
        call(`/api/scheduling/time-logs?from=${from}`).then(setHours).catch(() => setHours({ timeLogs: [], totalHours: 0 }));
      }
    }).catch(e => setFatal(e.code === 'STAFF_PORTAL_STAFF_ONLY' ? 'My GFC is for GFC staff.' : e.message));
  }, [loadFolders, loadNews, loadSends]);
  const reloadProfile = useCallback(() => call('/api/my/profile').then(setProfile).catch(() => {}), []);
  // A document signed here files a copy; the list below shows it at once.
  const reloadDocs = useCallback(() => { loadSends(); return call('/api/my/documents').then(d => { setDocs(d.documents); setSigned(d.signed); }).catch(e => setErr(e.message)); }, [loadSends]);
  return { profile, fatal, onboarding, docs, signed, policies, stubs, folders, hours, news, loadNews, waitingDocs: sends || [], err, setErr, loadFolders, reloadProfile, reloadDocs };
}

// The tiles on Home that lead to the staff sections.
function StaffTiles({ data, go, only, extra }) {
  const { docs, signed, policies, folders, stubs } = data;
  const all = [
    { id: 'desk', el: <Tile key="desk" icon="ti-message-chatbot" title="Mia Desk" sub="Ask the GFC team" onClick={() => go('desk')} /> },
    { id: 'onboarding', el: <Tile key="onboarding" icon="ti-route" title="Onboarding" sub="Your checklist and training" onClick={() => go('onboarding')} /> },
    { id: 'library', el: <Tile key="library" icon="ti-books" title="Training Library" sub="Trainings and SOPs for your role" onClick={() => go('library')} /> },
    { id: 'documents', el: <Tile key="documents" icon="ti-file-text" title="My Documents" sub={docs && signed ? `${signed.length} signed · ${docs.length} on file` : 'What you signed and sent'} onClick={() => go('documents')} /> },
    { id: 'policies', el: <Tile key="policies" icon="ti-book" title="Policies" sub={policies && policies.some(p => p.signed && !p.signed.current) ? 'A policy was updated' : 'The current version of each policy'} onClick={() => go('policies')} /> },
    { id: 'folders', el: <Tile key="folders" icon="ti-folders" title="Shared Folders" sub={folders ? `${folders.length} assigned to you` : 'Drive folders for your role'} onClick={() => go('folders')} /> },
    { id: 'availability', el: <Tile key="availability" icon="ti-calendar-time" title="My Schedule" sub="Your calendar and availability" onClick={() => go('availability')} /> },
    { id: 'hours', el: <Tile key="hours" icon="ti-clock" title="Hours & Pay" sub={stubs && stubs.length ? `Last paid ${fmtDay(stubs[0].payDate)}` : 'Pay stubs'} onClick={() => go('hours')} /> },
    { id: 'account', el: <Tile key="account" icon="ti-user-circle" title="My Profile" sub="Headshot, bio and sign-in" onClick={() => go('account')} /> },
    // Clinicians and office staff file incidents and near misses here (owner,
    // 2026-11-30; SOP-INC-01 3.2). Caregivers keep the visit log's safety section.
    { id: 'incident', el: <Tile key="incident" icon="ti-alert-triangle" title="Report an Incident" sub="Incidents and near misses" onClick={() => { window.location.href = '/incident-report'; }} /> }
  ];
  const cg = data.profile && data.profile.isCaregiver;
  return <div className="mg-tiles">{extra}{all.filter(t => (!only || only.includes(t.id)) && !(cg && (t.id === 'availability' || t.id === 'library'))).map(t => t.el)}</div>;
}

// The body of one staff section. Returns null for a view it does not own.
function StaffView({ view, data }) {
  const { profile, onboarding, docs, signed, policies, stubs, folders, hours, setErr, loadFolders } = data;
  if (view === 'onboarding') return <Section><OnboardingSummary onboarding={onboarding} /></Section>;
  if (view === 'library' && !profile.isCaregiver) {
    const L = window.GFCStaffLibrary;
    return <Section>{L ? <L.StaffLibrary embedded onGoTraining={() => { window.location.href = '/onboarding#training'; }} /> : <p className="mg-note">Loading…</p>}</Section>;
  }
  if (view === 'desk' && !profile.isCaregiver) return <MiaDesk profile={profile} />;
  if (view === 'welcome' && !profile.isCaregiver) {
    const UI = window.GFCWelcomePacketUI;
    return <Section>{UI ? <UI.StaffWelcomePacket onDone={() => { if (data.reloadProfile) data.reloadProfile(); }} /> : <p className="mg-note">Loading…</p>}</Section>;
  }
  if (view === 'documents') {
    return (
      <div>
        {/* Documents the office sent to sign or acknowledge (owner, 2026-11-09). */}
        {window.GFCDocSign && <Section title="Waiting on You" sub="Documents the office sent you to read and sign or acknowledge. Your copy files below."><window.GFCDocSign.WaitingOnYou onChanged={data.reloadDocs} /></Section>}
        <Section title="What You Signed" sub="Policies and forms you signed, with the version and date."><Signed signed={signed} onError={setErr} /></Section>
        <Section title="Files on Record" sub="Everything on file for you, whether you sent it or the office filed it."><Documents docs={docs} onError={setErr} /></Section>
      </div>
    );
  }
  if (view === 'announcements' && !profile.isCaregiver) {
    return (
      <div>
        <Section><AnnouncementList items={data.news} onReviewed={data.loadNews} onError={setErr} /></Section>
        {profile.isAdmin && <Section title="Post an Announcement" sub="One place to post for the whole team, caregivers included."><ManageAnnouncements onChanged={data.loadNews} /></Section>}
        {profile.canPostToClients && <Section title="Post to Clients" sub="An announcement for clients, on their portal home and by email."><ManageClientAnnouncements canPost={profile.canPostToClients} /></Section>}
      </div>
    );
  }
  if (view === 'policies') return <Section><Policies policies={policies} isAdmin={!!profile.isAdmin} /></Section>;
  if (view === 'folders') {
    return (
      <div>
        <Section><SharedFolders folders={folders} /></Section>
        {profile.isAdmin && <Section title="Manage Shared Folders" sub="Choose which Drive folders each role or person sees here."><ManageFolders onChanged={loadFolders} /></Section>}
      </div>
    );
  }
  if (view === 'availability' && !profile.isCaregiver) {
    return (
      <div>
        <Section id="mg-schedule" title="My Schedule" sub={profile.isClinician ? 'Your shifts and your clinical visits. Tap a day to see what is on it.' : 'Your shifts. Tap a day to see what is on it, and accept any shift the office offers you.'}><StaffScheduleMount profile={profile} /></Section>
        <Section id="mg-availability" title="My Availability" sub="The days and hours you are available. Update it any time; the office schedules from your most recent one."><StaffAvailabilityMount /></Section>
      </div>
    );
  }
  if (view === 'hours') {
    return (
      <div>
        {!profile.isCaregiver && (profile.employmentType === 'W2' || !profile.employmentType) && <Section id="mg-clock" title="Time Clock" sub="Clock in when you start work and out when you stop. Shifts the office assigns you are in My Schedule."><StaffClockMount /></Section>}
        {!profile.isCaregiver && profile.employmentType === 'HYBRID' && <Section id="mg-clock" title="Time Clock" sub="For your employed clinical work only. Exam cases are paid by case and are not clocked here."><StaffClockMount /></Section>}
        {!profile.isCaregiver && profile.employmentType === '1099' && <Section id="mg-clock" title="Time Clock"><p className="mg-note">As a contractor, your hours are recorded on your own platform.</p></Section>}
        {window.MyPay && window.MyPay.Timesheets && profile.employmentType !== '1099' && <Section id="mg-timesheets" title="My Timesheets" sub="Check your hours after each pay period ends. Tell the office if something is wrong, before payroll runs."><window.MyPay.Timesheets /></Section>}
        <Section title="Pay Stubs" sub="Your pay stubs from payroll. Tax and pay questions go to the office."><PayStubs stubs={stubs} onError={setErr} /></Section>
        {profile.isCaregiver && <Section title="My Hours"><Hours hours={hours} /></Section>}
        {profile.isAdmin && <Section title="Staff Hours"><p className="mg-note">Everyone's clocked hours, caregivers and W-2 staff alike, are corrected in Staff Scheduling → Time Logs. Payroll is run, and the hours file exported, in Payroll.</p><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><a className="mg-btn mg-ghost" href="/scheduling">Open Staff Scheduling</a><a className="mg-btn mg-ghost" href="/payroll">Open Payroll</a></div></Section>}
        {/* Payroll (2026-11-08): public/my-pay.js, loaded before this file. */}
        {window.MyPay && <Section id="mg-pay" title="Pay Setup" sub="Your tax forms and how you are paid. Payroll needs these before it can pay you."><window.MyPay.PaySetup /></Section>}
        {window.MyPay && <window.MyPay.ContractorInvoices Section={Section} />}
        {window.MyPay && <Section title="Tax Forms" sub="Your W-2 or 1099."><window.MyPay.TaxForms /></Section>}
      </div>
    );
  }
  if (view === 'account') {
    return (
      <div>
        <Section title="Headshot and Bio" sub="Used for your profile on the GFC website."><BioEditor /></Section>
        {/* The one account area (owner, 2026-11-09): the same cards /account
            shows clients and family, from /account-cards.js. */}
        <Section title="Sign-in and Security" sub="Your password, two-step sign-in, backup codes and the devices you're signed in on.">
          {window.GFCAccount ? <window.GFCAccount.AccountCards /> : <p className="mg-note">Loading…</p>}
        </Section>
      </div>
    );
  }
  return null;
}

window.MyGFC = { DocsWaitingBanner, Shell, Section, Tile, Signed, StaffTiles, StaffView, useStaffData, STAFF_SECTIONS, staffSectionsFor, AnnouncementList,
  OnboardingSummary, LiaisonClients, call, getToken, openFile };
})();

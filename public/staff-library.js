// The Training Library, shared by /onboarding and My GFC (owner, 2026-12-06:
// "bring the library out into the My GFC menu panel"). One copy of the
// library, the training material reader and the SOP code pill, so the two
// pages cannot drift. Loaded as text/babel before each page's own script.
(function () {
const { useState, useEffect } = React;
const getToken = () => localStorage.getItem('admin_token') || localStorage.getItem('unified_token') || localStorage.getItem('portal_token');
const call = async (path) => {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } });
  let data = null;
  try { data = await res.json(); } catch (e) { /* empty */ }
  if (!res.ok) { const err = new Error((data && data.error) || `Request failed (${res.status})`); err.code = data && data.code; err.status = res.status; throw err; }
  return data;
};
// A file opens through the app with the token in the HEADER, never the URL.
const openFile = async (path, name) => {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error('That file could not be opened.');
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name || 'document'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};
const MPATH = {
  material: (w, m) => w.library ? `/api/onboarding/library/${m}/material` : w.office ? `/api/onboarding/admin/library/${m}/material` : `/api/onboarding/me/modules/${m}/material`,
  materialFile: (w, m, f) => w.library ? `/api/onboarding/library/${m}/material/files/${f}` : w.office ? `/api/onboarding/admin/library/${m}/material/files/${f}` : `/api/onboarding/me/modules/${m}/material/files/${f}`
};
// The library's look, scoped to .gfc-lib so it reads the same inside My GFC.
const CSS = `
.gfc-lib{--navy:#033D50;--gold:#C9A44A;--cream:#FAF7F2;--ink:#1B2A33;--mut:#4F6470;--line:#E1D9C9;--green:#3F7A5C;--red:#B5462E;--grey:#9AA5AB}
.gfc-lib h2,.gfc-lib h3{font-family:'Cormorant Garamond',Georgia,serif;font-weight:600;color:var(--navy);margin:0;line-height:1.15}
.gfc-lib input,.gfc-lib select{font-family:inherit;font-size:15px;padding:9px 11px;border-radius:9px;border:1px solid var(--line);background:#fff}
.gfc-lib .pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:3px 10px;font-size:12.5px;font-weight:600;white-space:nowrap}
.gfc-lib .p-NOT_STARTED{background:#F3F1EC;color:var(--mut);border:1px solid var(--line)}
.gfc-lib .p-NOT_APPLICABLE{background:#EEF0F1;color:var(--grey)}
.gfc-lib .p-her{background:var(--navy);color:#fff}
.gfc-lib .btn{border-radius:9px;padding:9px 14px;font-size:14px;font-weight:600;cursor:pointer;border:1px solid var(--navy);background:var(--navy);color:#fff;display:inline-flex;gap:7px;align-items:center;text-decoration:none}
.gfc-lib .btn.gold{background:#A97E2B;border-color:#A97E2B}
.gfc-lib .btn.ghost{background:#fff;color:var(--navy)}
.gfc-lib .btn.sm{padding:6px 10px;font-size:13px}
.gfc-lib .err{background:#FBE9E5;border:1px solid #EBC3B8;color:var(--red);border-radius:10px;padding:10px 12px;margin:8px 0;font-size:14px}
.gfc-lib .note{background:var(--cream);border:1.5px dashed var(--gold);border-radius:10px;padding:10px 12px;font-size:14px;color:var(--mut);margin:8px 0}
.gfc-lib .line-card{border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:10px;background:#fff}
.gfc-lib .acc{border:1px solid var(--line);border-radius:14px;background:#fff;margin-bottom:10px;overflow:hidden}
.gfc-lib .acc-h{display:flex;gap:12px;align-items:center;padding:14px;cursor:pointer}
.gfc-lib .acc-b{padding:0 14px 10px}
`;
if (!document.getElementById('gfc-lib-css')) { const s = document.createElement('style'); s.id = 'gfc-lib-css'; s.textContent = CSS; document.head.appendChild(s); }
const FORMAT = { LIBRARY: 'GFC Training', VIDEO: 'Video', READ: 'Read', LIVE: 'Live Session', EXTERNAL: 'Outside Training', OBSERVED: 'Observed', SHADOW: 'Shadowing', IN_APP: 'In the App', 'VIDEO + OBSERVED': 'Video and Observed', 'READ + OBSERVED': 'Read and Observed', 'VIDEO + READ': 'Video and Reading' };
const shownFormat = (m) => m.shownFormat || m.format;
const formatLabel = (m) => `${FORMAT[shownFormat(m)] || shownFormat(m)}${m.formatPlanned ? ' (planned)' : ''}`;
const CodePill = ({ code }) => code ? <span className="pill p-her" style={{ whiteSpace: 'nowrap' }}>SOP-{code}</span> : <span className="pill p-NOT_APPLICABLE" style={{ whiteSpace: 'nowrap' }}>Other</span>;

const MaterialView = ({ moduleId, base }) => {
  const [d, setD] = useState(null); const [err, setErr] = useState('');
  useEffect(() => { call(MPATH.material(base, moduleId)).then(setD).catch(e => setErr(e.message)); }, [moduleId, base.office]);
  if (err) return <div className="err">{err}</div>;
  if (!d) return <div className="note">Loading training…</div>;
  return (
    <div className="gfc-lib" style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 10 }}>
      {d.note && <div className="note" style={{ whiteSpace: 'pre-wrap' }}>{d.note}</div>}
      {d.sopDocument.readError && d.sops.length > 0 && <div className="err">The SOP could not be read from Drive right now ({d.sopDocument.readError}). <a href={d.sopDocument.url} target="_blank" rel="noopener">Open the SOP document</a>.</div>}
      {d.sops.map(sec => (
        <div key={sec.id} style={{ marginBottom: 14 }}>
          <h3 style={{ fontSize: 17 }}>{sec.id}{sec.title ? ` · ${sec.title}` : ''}</h3>
          {sec.lines ? <div style={{ fontSize: 14.5, lineHeight: 1.6, maxWidth: 760 }}>{window.GFCSopFormat.sopBlocks(sec.lines).map((b, i) =>
            b.kind === 'gap' ? <div key={i} style={{ height: 6 }} />
            : b.kind === 'table' ? <div key={i} style={{ fontFamily: 'ui-monospace,monospace', fontSize: 12.5, overflowWrap: 'anywhere' }}>{b.text}</div>
            : b.kind === 'meta' ? <div key={i} style={{ fontSize: 12.5, color: 'var(--mut)', marginBottom: 8 }}>{b.text}</div>
            : b.kind === 'heading' ? <div key={i} style={{ fontWeight: 700, color: 'var(--navy)', margin: '14px 0 4px' }}>{b.text}</div>
            : b.kind === 'bullet' ? <div key={i} style={{ display: 'flex', gap: 8, margin: '3px 0 3px 4px' }}><span style={{ color: 'var(--gold)' }}>•</span><span>{b.lead && <b>{b.lead} </b>}{b.text}</span></div>
            : <p key={i} style={{ margin: '0 0 8px' }}>{b.lead && <b>{b.lead} </b>}{b.text}</p>)}</div>
            : <div className="note">This procedure could not be read. <a href={d.sopDocument.url} target="_blank" rel="noopener">Open the SOP document</a>.</div>}
        </div>
      ))}
      {d.links.map(l => <div key={l.id} style={{ fontSize: 14, marginTop: 4 }}><i className={`ti ${l.kind === 'video' ? 'ti-player-play' : l.kind === 'document' ? 'ti-file-text' : 'ti-link'}`} /> <a href={l.url} target="_blank" rel="noopener">{l.label}</a></div>)}
      {d.files.map(f => <div key={f.id} style={{ fontSize: 14, marginTop: 4 }}><i className="ti ti-paperclip" /> <a href="#" onClick={e => { e.preventDefault(); openFile(MPATH.materialFile(base, moduleId, f.id), f.name).catch(x => setErr(x.message)); }}>{f.name}</a></div>)}
      {d.sopDocument.version && d.sops.length > 0 && <div style={{ fontSize: 12, color: 'var(--mut)', marginTop: 8 }}>Read from Clinical SOPs Set 1, v{d.sopDocument.version}.</div>}
    </div>
  );
};

// ---- THE TRAINING LIBRARY, for every staff member (owner, 2026-11-16) --------
// Every GFC training, read only. One with no material yet is greyed out and
// still links the policy or SOP it ties to, so the SOP can be read in Drive in
// the meantime. Completing a training stays on her own Training tab.
const LibraryCard = ({ m, onGoTraining }) => {
  const [open, setOpen] = useState(false);
  const tie = m.policy && <div style={{ fontSize: 13, marginTop: 4, color: m.comingSoon ? 'var(--mut)' : undefined }}>Ties to: {m.policy.url ? <a href={m.policy.url} target="_blank" rel="noopener">{m.policy.document}</a> : m.policy.document}{m.policy.sections ? `, ${m.policy.sections}` : ''}</div>;
  return (
    <div className="line-card" data-library-module={m.id} aria-disabled={m.comingSoon ? 'true' : undefined} style={m.comingSoon ? { opacity: 0.6, background: '#F3F1EC' } : undefined}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <b style={{ flex: 1 }}>{m.title}</b>
        {m.comingSoon && <span className="pill p-NOT_STARTED">Coming Soon</span>}
      </div>
      <div style={{ fontSize: 13, color: 'var(--mut)' }}>{m.assigned && <b style={{ color: 'var(--green)' }}>On your onboarding · </b>}{m.audience ? `For ${m.audience} · ` : ''}{formatLabel(m)}{m.minutes ? ` · ${m.minutes} min` : ''}</div>
      {m.description && <div style={{ fontSize: 14, marginTop: 4, whiteSpace: 'pre-wrap' }}>{m.description}</div>}
      {tie}
      {!m.comingSoon && !m.ready && <div style={{ fontSize: 13, color: 'var(--mut)', marginTop: 2 }}>Done {m.format === 'EXTERNAL' ? 'through an outside course' : 'with the office'}.</div>}
      {m.ready && <button className="btn sm ghost" style={{ marginTop: 6 }} onClick={() => setOpen(!open)}>{open ? 'Hide Training' : 'Open Training'}</button>}
      {open && <MaterialView moduleId={m.id} base={{ library: true, office: false }} />}
      {m.assigned && onGoTraining && <button className="btn sm gold" style={{ marginTop: 6, marginLeft: 6 }} onClick={onGoTraining}><i className="ti ti-school" />Go to My Training</button>}
    </div>
  );
};
// ---- THE LIBRARY BY SOP CODE (owner, 2026-12-04, regrouped 2026-12-06) -------
// One list, grouped by the code in each procedure id (SOP-ORD-03 sits in ORD):
// under each code, the SOPs that open in Drive and the trainings that teach
// them. It opens on the codes for the roles this person holds (every role,
// not only the first); "All of GFC" shows every training, and every role's
// SOPs for the office. Who an SOP or training is for is set in the Admin Hub.
const LibrarySopRow = ({ doc }) => (
  <div data-library-sop={doc.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap', padding: '8px 0', borderBottom: '1px solid var(--line, #EFE8DA)' }}>
    <i className="ti ti-file-text" style={{ color: 'var(--navy)', marginTop: 2 }} />
    <div style={{ flex: '1 1 200px' }}>
      <b>{doc.title}</b>
      <div style={{ fontSize: 13 }}>{doc.procedures.map(p => <div key={p.id}><b>{p.id}</b>{p.title ? ` · ${p.title}` : ''}</div>)}</div>
      {doc.otherCodes.length > 0 && <div style={{ fontSize: 12.5, color: 'var(--mut)' }}>Also covers {doc.otherCodes.map(c => `SOP-${c}`).join(', ')}</div>}
    </div>
    {doc.url ? <a className="btn sm ghost" href={doc.url} target="_blank" rel="noopener noreferrer"><i className="ti ti-external-link" />Open SOP</a> : <span style={{ fontSize: 13, color: 'var(--mut)' }}>No file linked yet</span>}
  </div>
);
const StaffLibrary = ({ onGoTraining }) => {
  const [lib, setLib] = useState(null); const [sops, setSops] = useState(null); const [err, setErr] = useState('');
  const [scope, setScope] = useState('mine'); const [q, setQ] = useState(''); const [code, setCode] = useState(''); const [openCodes, setOpenCodes] = useState([]);
  useEffect(() => { call('/api/onboarding/library').then(setLib).catch(e => setErr(e.message)); }, []);
  useEffect(() => { setSops(null); call(`/api/onboarding/sops${scope === 'all' ? '?all=1' : ''}`).then(setSops).catch(e => setErr(e.message)); }, [scope]);
  if (err) return <div className="err">{err}</div>;
  if (!lib || !sops) return <div className="note">Loading the library…</div>;
  const needle = q.trim().toLowerCase();
  const hit = (text) => !needle || String(text || '').toLowerCase().includes(needle);
  const modules = lib.modules.filter(m => (scope === 'all' || m.forMyRoles || m.assigned) && (!code || (m.sopCode || 'other') === code)
    && hit(`${m.sopCode ? `SOP-${m.sopCode}` : ''} ${m.title} ${(m.policy && m.policy.document) || ''}`));
  const docsFor = (c) => ((sops.groups.find(g => g.code === c) || {}).documents || [])
    .filter(doc => hit(`SOP-${c} ${doc.title} ${doc.procedures.map(p => `${p.id} ${p.title}`).join(' ')}`));
  const codeList = (lib.sopCodes || []).slice();
  sops.groups.forEach(g => { if (!codeList.some(c => c.code === g.code)) codeList.push({ code: g.code, name: g.name, covers: g.covers }); });
  const sections = codeList.filter(c => !code || c.code === code)
    .map(c => ({ code: c.code, name: c.name, covers: c.covers, docs: docsFor(c.code), rows: modules.filter(m => m.sopCode === c.code) }))
    .filter(sec => sec.docs.length || sec.rows.length);
  const other = modules.filter(m => !m.sopCode);
  if (other.length && (!code || code === 'other')) sections.push({ code: null, name: 'Other Trainings', covers: '', docs: [], rows: other });
  const choices = codeList.filter(c => docsFor(c.code).length || lib.modules.some(m => m.sopCode === c.code && (scope === 'all' || m.forMyRoles || m.assigned)));
  const key = (sec) => String(sec.code || 'other');
  const isOpen = (sec) => !!needle || !!code || openCodes.includes(key(sec));
  const toggle = (sec) => setOpenCodes(openCodes.includes(key(sec)) ? openCodes.filter(c => c !== key(sec)) : openCodes.concat([key(sec)]));
  return (
    <div className="gfc-lib" data-staff-library>
      <h2 style={{ marginBottom: 4 }}>Training Library</h2>
      <div style={{ fontSize: 14, color: 'var(--mut)', marginBottom: 10 }} data-library-scope-label>
        {scope === 'all' ? 'All of GFC, grouped by SOP code' : `${lib.roleLabel || 'Your role'}, grouped by SOP code`}
      </div>
      {lib.onboardingStarted && onGoTraining && <button className="btn sm gold" style={{ marginBottom: 10 }} onClick={onGoTraining}><i className="ti ti-school" />Go to My Training</button>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search, such as ORD-03 or payroll" style={{ flex: '1 1 180px' }} />
        <select value={code} onChange={e => setCode(e.target.value)} style={{ maxWidth: 260 }} data-library-code-filter>
          <option value="">All codes</option>
          {choices.map(c => <option key={c.code} value={c.code}>SOP-{c.code} · {c.name}</option>)}
          {lib.modules.some(m => !m.sopCode && (scope === 'all' || m.forMyRoles || m.assigned)) && <option value="other">Other Trainings</option>}
        </select>
        <div style={{ display: 'flex', gap: 4 }} data-library-scope>
          <button className={`btn sm ${scope === 'mine' ? '' : 'ghost'}`} onClick={() => setScope('mine')}>My Roles</button>
          <button className={`btn sm ${scope === 'all' ? '' : 'ghost'}`} onClick={() => setScope('all')}>All of GFC</button>
        </div>
      </div>
      {sections.length === 0 && <div className="note">{needle || code ? 'Nothing matches.' : 'Nothing is set for your role yet.'}</div>}
      {sections.map(sec => (
        <div key={key(sec)} className="acc" data-library-code={key(sec)} data-sop-group={sec.code || undefined}>
          <div className="acc-h" onClick={() => toggle(sec)}>
            <CodePill code={sec.code} />
            <div style={{ flex: 1 }}><b style={{ color: 'var(--navy)' }}>{sec.name}</b>{sec.covers && <div style={{ fontSize: 13, color: 'var(--mut)' }}>{sec.covers}</div>}</div>
            <span style={{ fontSize: 12.5, color: 'var(--mut)', whiteSpace: 'nowrap', textAlign: 'right' }}>
              {sec.docs.length > 0 && <div>{sec.docs.length} {sec.docs.length === 1 ? 'SOP' : 'SOPs'}</div>}
              {sec.rows.length > 0 && <div>{sec.rows.length} {sec.rows.length === 1 ? 'training' : 'trainings'}</div>}
            </span>
            <i className={`ti ti-chevron-${isOpen(sec) ? 'up' : 'down'}`} />
          </div>
          {isOpen(sec) && <div className="acc-b">
            {sec.docs.length > 0 && <div style={{ marginBottom: 8 }}>{sec.docs.map(doc => <LibrarySopRow key={doc.key} doc={doc} />)}</div>}
            {sec.rows.map(m => <LibraryCard key={m.id} m={m} onGoTraining={onGoTraining} />)}
          </div>}
        </div>
      ))}
    </div>
  );
};

window.GFCStaffLibrary = { StaffLibrary, LibraryCard, LibrarySopRow, MaterialView, CodePill, FORMAT, shownFormat, formatLabel };
})();

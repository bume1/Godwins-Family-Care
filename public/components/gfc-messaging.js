/* ============================================================================
 * GFC Messaging — a mountable thread component (Session 9)
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * MOUNT CONTRACT
 * ─────────────────────────────────────────────────────────────────────────────
 *   Load:   <script src="/components/gfc-messaging.js"></script>
 *   Mount:  window.GFCMessaging.mount('some-element-id', {
 *             userId:        me.id,     // display and bookkeeping only
 *             role:          'client',  // display only; the server decides
 *             scopeClientId: null,      // staff: whose threads to show. PASSING
 *                                       // one fixes the scope and removes the
 *                                       // picker; leaving it null lets a staff
 *                                       // user choose from the clients they
 *                                       // cover (the server decides which).
 *             authToken:     token,     // what actually authorizes
 *             onUnread:      (n) => {}  // optional badge callback
 *             hostStartsMessages: false, // the host lists channels to start
 *                                       // (with each one's reason when off), so
 *                                       // the list leaves those cards out
 *             audience:      null,      // optional 'patient' | 'team': list only
 *                                       // threads with (or without) the patient's
 *                                       // side on them, as the server marks them
 *             startCompose:  null,      // optional channel id: open straight
 *                                       // into a new message on that channel
 *                                       // (the portal's "Ask a Question").
 *                                       // Ignored unless the server lists the
 *                                       // channel as available to this caller.
 *             startText:     null,      // optional opening words for that new
 *                                       // message (e.g. "About my appointment: ").
 *                                       // Plain text; the person edits it freely.
 *           });
 *   Unmount: window.GFCMessaging.unmount('some-element-id');
 *
 * `userId` and `role` are for RENDERING. Every route below resolves the caller
 * from the TOKEN and applies the visibility rules server-side, so passing
 * someone else's id or a role you do not hold changes nothing you can read. The
 * component hides what you cannot see; the server refuses it. Two independent
 * gates over one rule, which is the same shape Session 6 used for the visit-log
 * schema — hiding a thing client-side is styling, refusing it is the control.
 *
 * No framework. Plain DOM, so it drops into the React portals (React 18 +
 * Babel) without a second copy of React and without a build step, and into the
 * caregiver app the same way. Brand tokens scoped under `.gfcm`.
 *
 * FORMATTED TEXT AND ATTACHMENTS (owner, 2026-09-29). A message is composed in a
 * small rich-text editor (bold, italic, underline, bullets, numbers, heading —
 * the six shapes in /note-format.js, which the host page must load; without it
 * the composer falls back to plain text). What is SENT is that markup, never
 * HTML, and it is rendered by the same escaping renderer, so nothing a person
 * types can become live markup. Up to five PDF/JPEG/PNG files ride along; they
 * are opened through the app with the caller's token, never a public link. The
 * server types every file by its bytes and refuses what it does not recognise,
 * so the checks here are a convenience, not the control.
 *
 * A message written before formatting existed is PLAIN TEXT and is shown as
 * such — it is never run through the formatter.
 *
 * DELIBERATELY NOT BUILT (brief): read receipts beyond a per-user read mark,
 * typing indicators, realtime push. In-app plus the existing notification queue
 * only.
 * ==========================================================================*/

(function (global) {
  'use strict';

  var API = global.location.origin;
  var instances = Object.create(null);

  var CSS = [
    '.gfcm{--navy:#033D50;--gold:#F5CD85;--goldd:#C9A44A;--cream:#FAF7F2;--ink:#1a2a32;--mut:#41555f;--red:#A32D2D;--green:#0f6e56;--line:#e5ddcb;font-size:16px;line-height:1.5;color:var(--ink)}',
    '.gfcm *{box-sizing:border-box}',
    '.gfcm h3{font-family:"Cormorant Garamond",Georgia,serif;font-size:19px;color:var(--navy);font-weight:600;margin:0 0 8px}',
    '.gfcm .mcard{background:#fff;border:1px solid #ECE4D6;border-radius:16px;padding:14px 16px;margin-bottom:12px;box-shadow:0 1px 2px rgba(3,61,80,.04),0 6px 18px -12px rgba(3,61,80,.18)}',
    '.gfcm .mrow{display:flex;gap:12px;align-items:flex-start;width:100%;text-align:left;background:none;border:none;border-bottom:1px solid #ece6db;padding:12px 4px;cursor:pointer;font-family:inherit;font-size:15px}',
    '.gfcm .mrow .mbody{flex:1;min-width:0}',
    '.gfcm .mav{width:40px;height:40px;border-radius:50%;background:#F6EFE2;color:var(--navy);border:1px solid #E1D7C5;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex-shrink:0}',
    '.gfcm .mhead{display:flex;gap:12px;align-items:center;padding-bottom:12px;border-bottom:1px solid #ece6db}',
    '.gfcm .mhead .mav{width:46px;height:46px;font-size:16px}',
    '.gfcm .mhead h3{margin:0}',
    '.gfcm .mlog{display:flex;flex-direction:column;padding:14px 0 6px}',
    '.gfcm .mrow:last-child{border-bottom:none}',
    '.gfcm .mrow:hover{background:#faf8f3}',
    '.gfcm .mtop{display:flex;justify-content:space-between;gap:10px;align-items:baseline}',
    '.gfcm .mlabel{font-weight:600;color:var(--navy)}',
    '.gfcm .mmu{font-size:14px;color:var(--mut)}',
    '.gfcm .mprev{font-size:14px;color:var(--mut);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.gfcm .mbadge{background:var(--gold);color:var(--navy);border-radius:11px;padding:1px 8px;font-size:12px;font-weight:700}',
    '.gfcm .mchip{display:inline-block;border-radius:20px;padding:2px 9px;font-size:12px;font-weight:600;background:#eef2f4;color:var(--navy)}',
    '.gfcm .mchip.awaiting_response{background:#fdf0e0;color:#8a5a12}',
    '.gfcm .mchip.acknowledged{background:#e7edf0;color:var(--navy)}',
    '.gfcm .mchip.responded{background:#e3f0ea;color:var(--green)}',
    '.gfcm .mchip.closed{background:#eee;color:#555}',
    // Yellow: the patient (or family) sees this (owner, 2026-10-16).
    '.gfcm .mpt{display:inline-block;border-radius:20px;padding:2px 9px;font-size:11.5px;font-weight:700;background:#fdf3c4;color:#7a5a00;border:1px solid #f2d36b;white-space:nowrap}',
    '.gfcm .mptbar{background:#fdf6d8;border:1px solid #f2d36b;color:#6b4f00;border-radius:9px;padding:9px 11px;font-size:13.5px;margin:0 0 10px}',
    '.gfcm .mstart{display:flex;flex-direction:column;gap:8px}',
    '.gfcm .mstart .mbtn{text-align:left;display:flex;flex-direction:column;align-items:flex-start;gap:3px;white-space:normal}',
    '.gfcm .mstart .mdesc{font-size:12.5px;font-weight:400;color:#6b6458}',
    '.gfcm .mbub{border-radius:18px;padding:10px 14px;margin-bottom:4px;max-width:78%}',
    '.gfcm .mwrap{display:flex;flex-direction:column;margin-bottom:10px}',
    '.gfcm .mwrap.me{align-items:flex-end}',
    '.gfcm .mwrap.them{align-items:flex-start}',
    '.gfcm .mbub.them{background:#fff;border:1px solid #E1D7C5;border-bottom-left-radius:6px}',
    '.gfcm .mbub.me{background:#E6EEF3;color:var(--ink);border-bottom-right-radius:6px}',
    '.gfcm .mwho{font-size:13px;font-weight:600;margin-bottom:2px}',
    '.gfcm .mbub.them .mwho{color:var(--navy)}',
    '.gfcm .mbub.me .mwho{color:var(--navy)}',
    '.gfcm .mwhen{font-size:12px;color:var(--mut);opacity:.85;margin:0 6px}',
    '.gfcm .mbtn{border-radius:12px;padding:11px 14px;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit;border:1px solid var(--navy);background:var(--navy);color:var(--cream)}',
    '.gfcm .mbtn.gold{background:#A9853A;border-color:#A9853A;color:#fff}',
    '.gfcm .mbtn.ghost{background:#fff;color:var(--navy);border-color:#E1D7C5}',
    '.gfcm .mbtn[disabled]{opacity:.5;cursor:not-allowed}',
    '.gfcm .mbtns{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}',
    '.gfcm textarea,.gfcm select,.gfcm input{width:100%;border:1px solid #d8cdb8;border-radius:9px;padding:10px 12px;font-size:16px;font-family:inherit;background:#fff;color:var(--ink)}',
    '.gfcm textarea{min-height:88px;resize:vertical}',
    '.gfcm label{display:block;font-size:13px;font-weight:600;color:var(--navy);margin:9px 0 4px}',
    '.gfcm .mnote{background:var(--cream);border:1.5px dashed var(--goldd);border-radius:10px;padding:11px 12px;margin:9px 0;font-size:14px;color:var(--mut)}',
    '.gfcm .mnote b{color:var(--navy);display:block}',
    '.gfcm .merr{background:#fdeaea;border:1px solid #f0c0c0;color:var(--red);border-radius:9px;padding:10px 12px;font-size:14px;margin-bottom:10px}',
    '.gfcm .mok{background:#e8f2ee;border:1px solid #bfdccf;color:var(--green);border-radius:9px;padding:10px 12px;font-size:14px;margin-bottom:10px}',
    '.gfcm .mempty{text-align:center;color:var(--mut);padding:22px 10px;font-size:15px}',
    '.gfcm .mdis{opacity:.62}',
    // formatted message text (mirrors the note formatting), the editor, attachments
    '.gfcm .mfmt{font-size:15px;line-height:1.5;word-wrap:break-word}',
    '.gfcm .mfmt ul{list-style:disc;padding-left:1.25rem;margin:2px 0}',
    '.gfcm .mfmt ol{list-style:decimal;padding-left:1.4rem;margin:2px 0}',
    '.gfcm .mfmt h3{font-family:inherit;font-size:15px;font-weight:700;margin:4px 0 2px;color:inherit}',
    '.gfcm .mfmt strong{font-weight:700}.gfcm .mfmt em{font-style:italic}.gfcm .mfmt u{text-decoration:underline}',
    '.gfcm .mfmtbar{display:flex;flex-wrap:wrap;gap:5px;margin:4px 0 6px}',
    '.gfcm .mfmtb{border:1px solid var(--line);background:#fff;border-radius:7px;min-width:34px;height:32px;padding:0 9px;font-size:14px;color:var(--navy);cursor:pointer;font-family:inherit}',
    '.gfcm .mfmtb:hover{background:var(--cream)}',
    '.gfcm .mfmtb.on{background:var(--navy);color:#fff;border-color:var(--navy)}',
    '.gfcm .mfmt s{text-decoration:line-through}',
    '.gfcm .mfmt a{color:#0b5d7a;text-decoration:underline;word-break:break-all}',
    '.gfcm .mbub.me .mfmt a{color:#033D50}',
    '.gfcm .mhint{font-size:12px;margin-top:4px}',
    '.gfcm .meditor{min-height:96px;border:1px solid #d8cdb8;border-radius:9px;padding:10px 12px;background:#fff;color:var(--ink);outline:none;white-space:pre-wrap}',
    '.gfcm .meditor:focus{border-color:var(--goldd)}',
    '.gfcm .meditor:empty::before{content:attr(data-placeholder);color:#a8a29e}',
    '.gfcm .matts{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
    '.gfcm .matt{display:inline-flex;align-items:center;gap:6px;border:1px solid var(--line);background:var(--cream);border-radius:20px;padding:4px 10px;font-size:13px;color:var(--navy);cursor:pointer;font-family:inherit;max-width:100%}',
    '.gfcm .matt .mnm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}',
    '.gfcm .mbub.me .matt{background:#fff;border-color:#cfdbe3;color:var(--navy)}',
    '.gfcm .mattx{border:none;background:none;font-size:16px;line-height:1;color:var(--mut);cursor:pointer;padding:0 2px}',
    '.gfcm .mfile{display:inline-block;cursor:pointer}'
  ].join('\n');

  function injectCss() {
    if (document.getElementById('gfcm-css')) return;
    var el = document.createElement('style');
    el.id = 'gfcm-css';
    el.textContent = CSS;
    document.head.appendChild(el);
  }

  // Two initials for an avatar circle; a dash when there is no name.
  function initialsOf(name) {
    var w = String(name || '').split(/\s+/).filter(Boolean).slice(0, 2);
    return w.length ? w.map(function (x) { return x.charAt(0).toUpperCase(); }).join('') : '–';
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function fmtWhen(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    var today = new Date();
    var sameDay = d.toDateString() === today.toDateString();
    return sameDay
      ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' · ' +
        d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }

  var MAX_FILES = 5;
  var MAX_BYTES = 10 * 1024 * 1024;
  // The formatting toolbar (owner, 2026-10-16: "richer... bold, italicized,
  // etc"). Each command is the browser's own; what is SAVED is only ever the
  // shapes in /note-format.js, read back out of the editor by domToMarkup.
  var FMT_TOOLS = [
    ['bold', '<b>B</b>', 'Bold (Ctrl+B)'], ['italic', '<i>I</i>', 'Italic (Ctrl+I)'], ['underline', '<u>U</u>', 'Underline (Ctrl+U)'],
    ['strikeThrough', '<s>S</s>', 'Strikethrough'],
    ['insertUnorderedList', '&bull; List', 'Bulleted list (or type "- ")'], ['insertOrderedList', '1. List', 'Numbered list (or type "1. ")'],
    ['heading', 'Heading', 'Heading'], ['clear', 'Clear', 'Clear formatting']
  ];
  // What the editor reads back: strikethrough kept, Shift+Enter a real line break.
  var CAPTURE = { strike: true, newlines: true };
  function NF() { return global.GFC_NOTE_FORMAT || null; }
  // The yellow badge (owner, 2026-10-16): 'yes' the patient sees it, 'choose'
  // it can include the patient. Staff only; the patient side never sees it.
  function patientBadge(state, kind) {
    if (!state.staffView) return '';
    if (kind === 'yes') return ' <span class="mpt">Patient sees this</span>';
    if (kind === 'choose') return ' <span class="mpt">Can include the patient</span>';
    return '';
  }
  function newDraft() { return { markup: '', plain: '', files: [] }; }
  function fmtSize(n) {
    if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }

  // The body of a message as it should be SHOWN. A message with no format is
  // plain text (esc + line breaks) and never touches the formatter; a markup
  // message goes through the escaping renderer.
  function messageHtml(m) {
    var nf = NF();
    if (m.format === 'markup' && nf) return '<div class="mfmt">' + nf.renderHtml(m.body || '', { linkify: true }) + '</div>';
    return '<div>' + esc(m.body).replace(/\n/g, '<br>') + '</div>';
  }

  function attachmentsHtml(m) {
    if (!m.attachments || !m.attachments.length) return '';
    return '<div class="matts">' + m.attachments.map(function (a) {
      return '<button type="button" class="matt" data-att="' + esc(m.id) + '|' + esc(a.id) + '" data-att-name="' + esc(a.name) + '" title="Open ' + esc(a.name) + '">' +
        '&#128206; <span class="mnm">' + esc(a.name) + '</span> <span class="mmu">' + esc(fmtSize(a.size || 0)) + '</span></button>';
    }).join('') + '</div>';
  }

  function formatBar() {
    return '<div class="mfmtbar" role="toolbar" aria-label="Format your message">' + FMT_TOOLS.map(function (t) {
      return '<button type="button" class="mfmtb" data-fmt="' + t[0] + '" title="' + t[2] + '" aria-label="' + t[2] + '" aria-pressed="false">' + t[1] + '</button>';
    }).join('') + '</div>';
  }
  var FMT_HINT = '<div class="mmu mhint">Shift+Enter for a new line &middot; type "- " or "1. " to start a list &middot; pasted formatting is kept</div>';

  // The composer. `state.draft` is the source of truth, so a re-render (an error,
  // a refresh) never loses what somebody typed — the plain textarea it replaces
  // did, on every failed send.
  function renderEditor(state) {
    var nf = NF();
    var d = state.draft;
    var html = '';
    if (nf) {
      html += formatBar() +
        '<div class="meditor mfmt" data-editor="1" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Message" data-placeholder="Write your message"></div>' +
        FMT_HINT;
    } else {
      html += '<textarea data-field="body" maxlength="4000">' + esc(d.plain || '') + '</textarea>';
    }
    html += '<div class="matts">' + d.files.map(function (f, i) {
      return '<span class="matt">&#128206; <span class="mnm">' + esc(f.name) + '</span> <span class="mmu">' + esc(fmtSize(f.size)) + '</span>' +
        '<button type="button" class="mattx" data-remove-file="' + i + '" aria-label="Remove ' + esc(f.name) + '">&times;</button></span>';
    }).join('') + '</div>';
    html += '<div class="mbtns" style="align-items:center"><label class="mbtn ghost mfile">Attach File' +
      '<input type="file" data-files="1" multiple accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" hidden></label>' +
      '<span class="mmu">PDF, JPEG or PNG &middot; up to ' + MAX_FILES + ' files, 10 MB each</span></div>';
    return html;
  }

  // One rich editor, used by the composer and by the super admin's edit box.
  // `bar` is the toolbar (or a node containing it); `keep` saves what is in
  // the box. Everything here only changes what is ON SCREEN: what is saved is
  // read back through domToMarkup, so nothing a paste or a browser adds can
  // reach a message except the shapes /note-format.js allows.
  function wireRichEditor(editor, bar, keep) {
    var nf = NF();
    var run = function (cmd) {
      editor.focus();
      if (cmd === 'heading') {
        var inHeading = /^h\d$/i.test(String(document.queryCommandValue('formatBlock') || ''));
        document.execCommand('formatBlock', false, inHeading ? 'div' : 'h3');
      } else if (cmd === 'clear') {
        document.execCommand('removeFormat', false, null);
        if (/^h\d$/i.test(String(document.queryCommandValue('formatBlock') || ''))) document.execCommand('formatBlock', false, 'div');
      } else {
        document.execCommand(cmd, false, null);
      }
      keep(); paintBar();
    };
    var buttons = bar ? bar.querySelectorAll('[data-fmt]') : [];
    var paintBar = function () {
      Array.prototype.forEach.call(buttons, function (b) {
        var cmd = b.getAttribute('data-fmt');
        var on = false;
        try {
          if (cmd === 'heading') on = /^h\d$/i.test(String(document.queryCommandValue('formatBlock') || ''));
          else if (cmd !== 'clear') on = document.queryCommandState(cmd);
        } catch (e) { on = false; }
        b.classList.toggle('on', !!on && editor.contains(document.getSelection().anchorNode));
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    };
    Array.prototype.forEach.call(buttons, function (b) {
      // mousedown, not click: a click would take focus (and the selection) off the editor
      b.onmousedown = function (e) { e.preventDefault(); run(b.getAttribute('data-fmt')); };
    });
    editor.oninput = function () { autoList(editor); keep(); paintBar(); };
    editor.onblur = keep;
    editor.onkeyup = paintBar;
    editor.onmouseup = paintBar;
    editor.onfocus = paintBar;
    editor.onkeydown = function (e) {
      // Shift+Enter is a line break inside the paragraph, the way chat apps do it.
      if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); document.execCommand('insertLineBreak'); keep(); return; }
      var mod = e.ctrlKey || e.metaKey;
      if (mod && e.shiftKey && (e.key === 'x' || e.key === 'X')) { e.preventDefault(); run('strikeThrough'); }
      else if (mod && e.shiftKey && e.key === '8') { e.preventDefault(); run('insertUnorderedList'); }
      else if (mod && e.shiftKey && e.key === '7') { e.preventDefault(); run('insertOrderedList'); }
    };
    // A paste KEEPS its formatting (owner, 2026-10-16: "when copied it
    // leaves"). The HTML is parsed inert (DOMParser runs no script and loads
    // nothing), reduced to the allowed shapes, and re-rendered by the escaping
    // renderer before it is inserted, so only bold, italic, underline,
    // strikethrough, lists and headings come across. Plain text goes in as text.
    editor.onpaste = function (e) {
      var cd = e.clipboardData || window.clipboardData;
      if (!cd) return;
      e.preventDefault();
      var html = cd.getData && cd.getData('text/html');
      if (html && nf && global.DOMParser) {
        var doc = new global.DOMParser().parseFromString(html, 'text/html');
        var markup = nf.domToMarkup(doc.body, { strike: true });
        if (!nf.isBlank(markup)) { document.execCommand('insertHTML', false, nf.renderHtml(markup)); keep(); return; }
      }
      document.execCommand('insertText', false, cd.getData('text/plain') || '');
      keep();
    };
  }

  // Typing "- " or "* " (a bullet) or "1. " (a numbered list) at the start of
  // a line turns that line into a list, the way most editors do.
  function autoList(editor) {
    var sel = document.getSelection();
    if (!sel || !sel.isCollapsed || !sel.anchorNode || !editor.contains(sel.anchorNode)) return;
    var node = sel.anchorNode;
    if (node.nodeType !== 3) return;
    var text = node.nodeValue.slice(0, sel.anchorOffset).replace(/\u00a0/g, ' ');
    var kind = /^[-*] $/.test(text) ? 'insertUnorderedList' : /^1\. $/.test(text) ? 'insertOrderedList' : null;
    if (!kind) return;
    // Only at the start of a line, never mid-sentence or inside a list already.
    var prev = node.previousSibling;
    if (prev && prev.nodeName !== 'BR') return;
    for (var el = node.parentNode; el && el !== editor; el = el.parentNode) if (el.nodeName === 'LI') return;
    var range = document.createRange();
    range.setStart(node, 0); range.setEnd(node, sel.anchorOffset);
    sel.removeAllRanges(); sel.addRange(range);
    document.execCommand('delete');
    document.execCommand(kind);
  }

  // Read the editor (or the fallback textarea) into the draft. Called before
  // every re-render and before every send.
  function captureDraft(state, root) {
    if (!root) return;
    var nf = NF();
    var ed = root.querySelector('[data-editor]');
    if (ed && nf) state.draft.markup = nf.domToMarkup(ed, CAPTURE);
    var ta = root.querySelector('[data-field="body"]');
    if (ta) state.draft.plain = ta.value;
  }

  function draftPayload(state, root) {
    captureDraft(state, root);
    var nf = NF();
    if (nf) return { body: state.draft.markup, format: 'markup', blank: nf.isBlank(state.draft.markup) };
    var t = state.draft.plain || '';
    return { body: t, format: 'plain', blank: !t.trim() };
  }

  function apiForm(state, path, form) {
    return fetch(API + path, { method: 'POST', headers: { Authorization: 'Bearer ' + state.authToken }, body: form }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.error) || 'Request failed (' + res.status + ')');
          err.code = data && data.code; err.status = res.status; throw err;
        }
        return data;
      });
    });
  }

  // Post JSON when there is no file, multipart when there is.
  function postMessage(state, path, fields, files) {
    if (!files.length) return api(state, path, { method: 'POST', body: fields });
    var form = new FormData();
    Object.keys(fields).forEach(function (k) { if (fields[k] !== undefined && fields[k] !== null) form.append(k, fields[k]); });
    files.forEach(function (f) { form.append('files', f.file, f.name); });
    return apiForm(state, path, form);
  }

  // Attachments are read with the caller's token and handed to the browser as a
  // blob — never a public link. A pop-up opened after an await is blocked on
  // some phones, so a download is the fallback.
  function openAttachment(state, ref, name) {
    var parts = ref.split('|');
    return fetch(API + '/api/messaging/messages/' + encodeURIComponent(parts[0]) + '/attachments/' + encodeURIComponent(parts[1]),
      { headers: { Authorization: 'Bearer ' + state.authToken } }).then(function (res) {
      if (!res.ok) {
        return res.json().catch(function () { return {}; }).then(function (d) { throw new Error((d && d.error) || 'That attachment could not be opened.'); });
      }
      return res.blob();
    }).then(function (blob) {
      var url = URL.createObjectURL(blob);
      if (!window.open(url, '_blank')) {
        var a = document.createElement('a'); a.href = url; a.download = name || 'attachment';
        document.body.appendChild(a); a.click(); a.remove();
      }
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    });
  }

  function api(state, path, opts) {
    opts = opts || {};
    return fetch(API + path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + state.authToken },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.error) || 'Request failed (' + res.status + ')');
          err.code = data && data.code;
          err.status = res.status;
          throw err;
        }
        return data;
      });
    });
  }

  // ---- Render --------------------------------------------------------------
  function render(state) {
    var root = document.getElementById(state.elementId);
    if (!root) return;
    // NOT captured here. Reading the editor at render time would read the OLD
    // editor after a successful send and put the sent message straight back in
    // the box. The draft is kept current by the editor's own input events (see
    // bind) and read explicitly before a send or a file change.
    root.className = 'gfcm';

    var html = '';
    if (state.error) html += '<div class="merr">' + esc(state.error) + '</div>';
    if (state.notice) html += '<div class="mok">' + esc(state.notice) + '</div>';

    if (state.loading) {
      html += '<div class="mempty">Loading messages…</div>';
    } else if (state.view === 'thread') {
      html += renderThread(state);
    } else if (state.view === 'compose') {
      html += renderCompose(state);
    } else {
      html += renderList(state);
    }
    root.innerHTML = html;
    var nf = NF();
    var ed = root.querySelector('[data-editor]');
    if (ed && nf) ed.innerHTML = nf.renderHtml(state.draft.markup || '');
    var eed = root.querySelector('[data-edit-editor]');
    if (eed && nf && state.editing) eed.innerHTML = nf.renderHtml(state.editing.body || '');
    bind(state, root);
  }

  // Staff message ABOUT a client, so a staff screen with no client named has
  // every channel switched off with "none is selected" — which reads as a
  // broken app rather than as a step not yet taken. The list is the server's
  // (`/api/messaging/clients`), scoped the same way the routes are, so a name
  // shown here can always be opened and one that cannot never appears.
  // Is it settled which client we are talking about? Either the host fixed it,
  // or the user picked one, or there is only one it could be (a client and a
  // family member each cover exactly one, so they are never asked).
  function scopeSettled(state) {
    if (state.fixedScope || state.scopeClientId) return true;
    return !!state.pickerClients && state.pickerClients.length < 2;
  }

  function renderPicker(state) {
    if (state.fixedScope || !state.pickerClients || state.pickerClients.length < 2) return '';
    var opts = ['<option value="">Everyone I can see</option>'].concat(
      state.pickerClients.map(function (c) {
        return '<option value="' + esc(c.id) + '"' +
          (state.scopeClientId === c.id ? ' selected' : '') + '>' + esc(c.name) + '</option>';
      })
    ).join('');
    return '<div class="mcard"><label for="gfcm-client">Client</label>' +
      '<select id="gfcm-client" data-client-pick="1">' + opts + '</select>' +
      (state.scopeClientId ? '' :
        '<div class="mnote">Pick a client to start a new message. Conversations from every client you cover are listed below either way.</div>') +
      '</div>';
  }

  // `audience` narrows a list to conversations with the patient's side on them
  // ('patient') or staff only ('team'). The SERVER marks each thread and channel
  // (`withPatient`, from the channel's participants); this only filters on it.
  function inAudience(state, x) {
    if (!state.audience) return true;
    // A THREAD files by whether the patient is actually on it (owner,
    // 2026-10-16). Care Team is staff only and Care Update always carries the
    // patient (owner, 2026-12-07), so each files on one tab.
    var withPatient = typeof x.patientFacing === 'boolean' ? x.patientFacing : !!x.withPatient;
    if (x.patientSees === 'choose') return true;
    if (x.patientSees === 'no') withPatient = false;
    return state.audience === 'patient' ? withPatient : !withPatient;
  }

  function renderList(state) {
    var channels = state.channels.filter(function (c) { return inAudience(state, c); });
    var threads = state.threads.filter(function (t) { return inAudience(state, t); });
    var openable = channels.filter(function (c) { return c.available; });
    var blocked = channels.filter(function (c) { return !c.available; });

    var html = renderPicker(state) + '<div class="mcard"><h3>Messages</h3>';
    if (!threads.length) {
      html += '<div class="mempty">No conversations yet.</div>';
    } else {
      html += threads.map(function (t) {
        return '<button class="mrow" data-open="' + esc(t.id) + '">' +
          '<span class="mav">' + esc(initialsOf(t.clientName || t.channelLabel)) + '</span><span class="mbody">' +
          '<div class="mtop"><span class="mlabel">' + esc(t.channelLabel) + patientBadge(state, t.patientFacing ? 'yes' : null) + '</span>' +
          '<span class="mmu">' + esc(fmtWhen(t.lastMessageAt)) +
          (t.unread ? ' <span class="mbadge">' + t.unread + '</span>' : '') + '</span></div>' +
          '<div class="mmu">' + esc(t.clientName || '') +
          (t.responseStatus ? ' · <span class="mchip ' + esc(t.responseStatus) + '">' +
            esc(t.responseStatus.replace(/_/g, ' ')) + '</span>' : '') + '</div>' +
          '<div class="mprev">' + esc(t.lastMessagePreview) + '</div>' +
          '</span></button>';
      }).join('');
    }
    html += '</div>';

    // A host that offers starting a message itself (the client portal's "Ask a
    // Question", which lists every channel WITH its reason when it is off)
    // passes hostStartsMessages, so the list does not say it twice.
    if (state.hostStartsMessages) return html;
    if (openable.length) {
      // Each button says who sees it (owner, 2026-10-16), so nobody writes a
      // team note where the patient reads it.
      html += '<div class="mcard"><h3>Start a Message</h3>' +
        '<div class="mstart">' + openable.map(function (c) {
          return '<button class="mbtn ghost" data-compose="' + esc(c.id) + '">' +
            '<span>' + esc(c.label) + patientBadge(state, c.patientSees) + '</span>' +
            (c.audienceNote ? '<span class="mdesc">' + esc(c.audienceNote) + '</span>' : '') +
            '</button>';
        }).join('') + '</div></div>';
    }

    // A channel that is off is SHOWN, disabled, with the reason. Hiding it
    // leaves someone hunting for a button that is not there.
    // A channel that is off stays SHOWN with its reason — that is the brief's
    // rule and it is why a client who has no caregiver yet reads "the office
    // assigns one" instead of hunting for a missing button. The only case it is
    // withheld is a staff screen that has not named a client, where every
    // reason would read "none is selected" and say nothing about the client.
    if (blocked.length && scopeSettled(state)) {
      html += '<div class="mcard mdis"><h3>Not Available Yet</h3>' +
        blocked.map(function (c) {
          return '<div class="mnote"><b>' + esc(c.label) + '</b>' + esc(c.reason || '') + '</div>';
        }).join('') + '</div>';
    }
    return html;
  }

  function renderCompose(state) {
    var c = state.channels.filter(function (x) { return x.id === state.composeChannel; })[0] || {};
    return '<div class="mcard">' +
      '<h3>' + esc(c.label || 'New Message') + '</h3>' +
      '<p class="mmu">' + esc(c.blurb || '') + '</p>' +
      (state.staffView && c.patientSees === 'yes' ? '<div class="mptbar"><b>Patient sees this</b></div>' : '') +
      (c.code ? '<div class="mnote"><b>Before you send</b>' + esc(c.reason || '') + '</div>' : '') +
      renderComposeClient(state, c) +
      renderRecipients(state, c) +
      '<label>Message</label>' + renderEditor(state) +
      '<div class="mbtns">' +
      '<button class="mbtn gold" data-send="1">Send</button>' +
      '<button class="mbtn ghost" data-back="1">Cancel</button>' +
      '</div></div>';
  }

  // WHO IT GOES TO (owner, 2026-10-15): Care Team, and Support started by the
  // office. The list is the server's (channel.recipients); everyone starts
  // ticked and the sender unticks anyone it should not reach, the patient
  // included.
  // SUPPORT ABOUT A CLIENT, OR NOT (owner, 2026-10-15): a team member may tag
  // the client it is about, or send it with none. Tagging adds nobody; it only
  // files the conversation under that client.
  function renderComposeClient(state, c) {
    if (c.id !== 'support' || state.fixedScope || !state.pickerClients || !state.pickerClients.length) return '';
    var opts = ['<option value="">Not about a client</option>'].concat(state.pickerClients.map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (state.scopeClientId === p.id ? ' selected' : '') + '>' + esc(p.name) + '</option>';
    })).join('');
    return '<label for="gfcm-compose-client">About a client (optional)</label>' +
      '<select id="gfcm-compose-client" data-compose-client="1" style="margin-bottom:12px">' + opts + '</select>';
  }
  function recipientsOf(c) { return Array.isArray(c && c.recipients) ? c.recipients : null; }
  // Who starts ticked: everyone, except a person the server marks off by
  // default (other family on a Care Update, owner 2026-12-07). Someone the
  // server marks `locked` (the patient and POA on a Care Update) is always on.
  function defaultRecipients(list) {
    return list.filter(function (m) { return m.locked || m.defaultOn !== false; }).map(function (m) { return m.id; });
  }
  function renderRecipients(state, c) {
    var list = recipientsOf(c);
    if (!list) return '';
    if (!list.length) return '<div class="mnote"><b>Who gets this</b>There is nobody to send this to yet.</div>';
    // Support from the office is one-to-one: one person, so a radio list with
    // nobody picked yet (owner, 2026-10-15).
    var one = !!c.singleRecipient;
    var picked = state.recipients || (one ? [] : defaultRecipients(list));
    return '<label>Send to</label>' +
      '<div style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px">' +
      list.map(function (m) {
        var on = m.locked || picked.indexOf(m.id) !== -1;
        return '<label style="display:flex;align-items:center;gap:8px;font-size:14px;text-transform:none;letter-spacing:0;font-weight:500;color:inherit">' +
          '<input type="' + (one ? 'radio' : 'checkbox') + '" name="gfcm-recipient" data-recipient="' + esc(m.id) + '"' + (on ? ' checked' : '') + (m.locked ? ' disabled' : '') + ' style="width:auto"> ' +
          esc(m.name) + ' <span class="mmu">\u00b7 ' + esc(m.what) + '</span></label>';
      }).join('') + '</div>';
  }

  function renderThread(state) {
    var t = state.thread || {};
    var canMoveStatus = t.responseStatus && (state.role === 'clinical' || state.role === 'admin');
    var html = '<div class="mcard">' +
      '<div class="mbtns" style="margin:0 0 10px"><button class="mbtn ghost" data-back="1">← All Messages</button>' +
      // The super admin's alone; the server says who may (owner, 2026-10-14).
      (state.canDelete ? '<button class="mbtn ghost" data-delete-thread="1" style="margin-left:auto;color:#b42318">Delete Thread</button>' : '') +
      '</div>' +
      '<div class="mhead"><span class="mav">' + esc(initialsOf(t.clientName || t.channelLabel)) + '</span><div>' +
      '<h3>' + esc(t.clientName || t.channelLabel || 'Conversation') + '</h3>' +
      '<div class="mmu">' + esc(t.clientName ? (t.channelLabel || '') : '') +
      (t.lastMessageAt ? (t.clientName ? ' · ' : '') + 'Last message ' + esc(fmtWhen(t.lastMessageAt)) : '') +
      (t.responseStatus ? ' · <span class="mchip ' + esc(t.responseStatus) + '">' +
        esc(t.responseStatus.replace(/_/g, ' ')) + '</span>' : '') + '</div></div></div>';

    // Chat bubbles (owner mockup 12): theirs on the left, yours on the right,
    // each with its sender and time. The attribution line stays on every
    // bubble, because a POA's message must say whose behalf it is on.
    // Who is in this conversation, as the server lists them (owner,
    // 2026-10-16): name and what each person is, from their account.
    if (state.people && state.people.length) {
      html += '<div class="mmu" data-people="1" style="margin:-4px 0 10px">In this conversation: ' +
        state.people.map(function (p) {
          return esc(p.you ? 'You' : p.name) + ' (' + esc(p.label) + ')';
        }).join(', ') + '</div>';
    }
    if (state.staffView && state.patientFacing) {
      html += '<div class="mptbar"><b>Patient sees this</b>' +
        (state.staffResponderName ? ' \u00b7 ' + esc(state.staffResponderName) + ' answers the patient here.' : '') + '</div>';
    }
    html += '<div class="mlog">' + state.messages.map(function (m) {
      var side = m.mine ? 'me' : 'them';
      var ed = state.editing && state.editing.id === m.id ? state.editing : null;
      // Edit is the super admin's alone; the server says who may (owner,
      // 2026-10-14). A formatted message is edited in its stored form (the six
      // marks: **bold**, _italic_, __underline__, "- ", "1. ", "## ").
      // A formatted message is edited in the same rich box it was written in,
      // never as raw marks; a plain one stays a plain text box.
      var body = ed
        ? (m.format === 'markup' && NF()
            ? formatBar() + '<div class="meditor mfmt" data-edit-editor="1" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Edit message"></div>'
            : '<textarea class="minput" data-edit-body="1" rows="5" style="width:100%">' + esc(ed.body) + '</textarea>') +
          '<input class="minput" data-edit-reason="1" style="width:100%;margin-top:6px" maxlength="500" placeholder="Why is this being edited? (kept in the office record)" value="' + esc(ed.reason) + '">' +
          '<div class="mbtns"><button class="mbtn gold" data-edit-save="1">Save Edit</button><button class="mbtn ghost" data-edit-cancel="1">Cancel</button></div>'
        : messageHtml(m) + attachmentsHtml(m);
      return '<div class="mwrap ' + side + '"><div class="mbub ' + side + '">' +
        '<div class="mwho">' + esc(m.from) + (m.isPoa ? '' : ' · ' + esc(m.fromRoleLabel)) + '</div>' +
        body +
        '</div><div class="mwhen">' + esc(fmtWhen(m.sentAt)) + (m.via === 'sms' ? ' · By text' : '') + (m.edited ? ' · Edited' : '') +
        (state.canEdit && !ed ? ' · <button class="mbtn ghost" data-edit-msg="' + esc(m.id) + '" style="padding:0 6px;font-size:11px">Edit</button>' : '') +
        (state.canDeleteMessage && !ed ? ' · <button class="mbtn ghost" data-delete-msg="' + esc(m.id) + '" style="padding:0 6px;font-size:11px;color:#b42318">Delete</button>' : '') +
        '</div></div>';
    }).join('') + '</div>';

    if (state.canPost) {
      html += '<label>Reply</label>' + renderEditor(state) +
        '<div class="mbtns"><button class="mbtn gold" data-reply="1">Send Reply</button></div>';
    } else {
      html += '<div class="mnote"><b>You cannot reply here</b>' + esc(state.cannotPostReason || '') + '</div>';
    }

    if (canMoveStatus) {
      html += '<div class="mbtns" style="border-top:1px solid #ece6db;padding-top:10px;margin-top:12px">' +
        ['acknowledged', 'responded', 'closed'].map(function (s) {
          return '<button class="mbtn ghost" data-status="' + s + '">Mark ' + s.split('_').map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(' ') + '</button>';
        }).join('') + '</div>';
    }
    return html + '</div>';
  }

  // ---- Bind ----------------------------------------------------------------
  function bind(state, root) {
    var go = function (p) {
      state.error = '';
      state.notice = '';
      return p.catch(function (err) { state.error = err.message; render(state); });
    };

    var pick = root.querySelector('[data-client-pick]');
    if (pick) pick.onchange = function () {
      state.scopeClientId = pick.value || null;
      state.error = '';
      state.loading = true;
      render(state);
      refresh(state).catch(function (err) { state.loading = false; state.error = err.message; render(state); });
    };

    root.querySelectorAll('[data-open]').forEach(function (b) {
      b.onclick = function () { state.draft = newDraft(); go(openThread(state, b.getAttribute('data-open'))); };
    });
    root.querySelectorAll('[data-compose]').forEach(function (b) {
      b.onclick = function () {
        state.composeChannel = b.getAttribute('data-compose');
        state.draft = newDraft();
        state.recipients = null;   // null = everyone on the list
        state.view = 'compose';
        state.error = '';
        render(state);
      };
    });
    var del = root.querySelector('[data-delete-thread]');
    if (del) del.onclick = function () {
      var reason = window.prompt('Delete this whole conversation for everyone? It is removed from every screen and kept in the office record. Say why:');
      if (reason === null) return;
      if (!String(reason).trim()) { state.error = 'Say why this thread is being deleted.'; render(state); return; }
      del.disabled = true;
      go(api(state, '/api/messaging/threads/' + state.thread.id, { method: 'DELETE', body: { reason: reason } })
        .then(function () {
          state.draft = newDraft(); state.view = 'list'; state.thread = null;
          state.notice = 'Conversation deleted.';
          return refresh(state);
        }));
    };

    // Delete ONE message: the super admin's alone; the server says who may and
    // keeps the message in the office record (owner, 2026-10-16).
    root.querySelectorAll('[data-delete-msg]').forEach(function (b) {
      b.onclick = function () {
        var reason = window.prompt('Delete this message for everyone? It is removed from every screen and kept in the office record. Say why:');
        if (reason === null) return;
        if (!String(reason).trim()) { state.error = 'Say why this message is being deleted.'; render(state); return; }
        b.disabled = true;
        go(api(state, '/api/messaging/messages/' + b.getAttribute('data-delete-msg'), { method: 'DELETE', body: { reason: reason } })
          .then(function () { state.notice = 'Message deleted.'; return openThread(state, state.thread.id); }));
      };
    });
    root.querySelectorAll('[data-edit-msg]').forEach(function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-edit-msg');
        var m = state.messages.filter(function (x) { return x.id === id; })[0];
        if (!m) return;
        state.editing = { id: id, body: m.body || '', reason: '' };
        state.error = '';
        render(state);
      };
    });
    // What is typed is kept in state on every keystroke, so a refused save
    // keeps it (the composer's rule).
    var eb = root.querySelector('[data-edit-body]');
    if (eb) eb.oninput = function () { state.editing.body = eb.value; };
    var eed = root.querySelector('[data-edit-editor]');
    if (eed) {
      var keepEdit = function () { if (state.editing) state.editing.body = NF().domToMarkup(eed, CAPTURE); };
      wireRichEditor(eed, eed.previousElementSibling, keepEdit);
    }
    var er = root.querySelector('[data-edit-reason]');
    if (er) er.oninput = function () { state.editing.reason = er.value; };
    var ec = root.querySelector('[data-edit-cancel]');
    if (ec) ec.onclick = function () { state.editing = null; state.error = ''; render(state); };
    var es = root.querySelector('[data-edit-save]');
    if (es) es.onclick = function () {
      if (!String(state.editing.reason || '').trim()) { state.error = 'Say why this message is being edited.'; render(state); return; }
      es.disabled = true;
      go(api(state, '/api/messaging/messages/' + state.editing.id, { method: 'PUT', body: { body: state.editing.body, reason: state.editing.reason } })
        .then(function () { state.editing = null; state.notice = 'Message edited.'; return openThread(state, state.thread.id); }))
        .then(function () { es.disabled = false; });
    };

    var back = root.querySelector('[data-back]');
    if (back) back.onclick = function () { state.draft = newDraft(); state.view = 'list'; state.error = ''; refresh(state); };

    // ---- The composer ------------------------------------------------------
    var editor = root.querySelector('[data-editor]');
    // Keep the draft current as people type, so a re-render (an error, a refresh)
    // can restore it and a successful send can clear it for good.
    var keepDraft = function () { captureDraft(state, root); };
    if (editor) wireRichEditor(editor, editor.previousElementSibling, keepDraft);
    var plainBox = root.querySelector('[data-field="body"]');
    if (plainBox) plainBox.oninput = keepDraft;
    var picker = root.querySelector('[data-files]');
    if (picker) picker.onchange = function () {
      captureDraft(state, root);
      var problems = [];
      Array.prototype.forEach.call(picker.files, function (f) {
        if (state.draft.files.length >= MAX_FILES) problems.push('A message carries up to ' + MAX_FILES + ' attachments.');
        else if (f.size > MAX_BYTES) problems.push(f.name + ' is over 10 MB.');
        else if (!/^(application\/pdf|image\/jpeg|image\/png)$/.test(f.type) && !/\.(pdf|jpe?g|png)$/i.test(f.name)) problems.push(f.name + ' is not a PDF, JPEG or PNG.');
        else state.draft.files.push({ name: f.name, size: f.size, file: f });
      });
      state.error = problems.filter(function (x, i, a) { return a.indexOf(x) === i; }).join(' ');
      render(state);
    };
    root.querySelectorAll('[data-remove-file]').forEach(function (b) {
      b.onclick = function () {
        captureDraft(state, root);
        state.draft.files.splice(Number(b.getAttribute('data-remove-file')), 1);
        render(state);
      };
    });
    root.querySelectorAll('[data-att]').forEach(function (b) {
      b.onclick = function () {
        b.disabled = true;
        openAttachment(state, b.getAttribute('data-att'), b.getAttribute('data-att-name'))
          .catch(function (err) { state.error = err.message; render(state); })
          .then(function () { b.disabled = false; });
      };
    });

    var cc = root.querySelector('[data-compose-client]');
    if (cc) cc.onchange = function () {
      captureDraft(state, root);
      state.scopeClientId = cc.value || null;
      state.recipients = null;   // the office's list depends on the client
      refresh(state).catch(function (err) { state.error = err.message; render(state); });
    };
    root.querySelectorAll('[data-recipient]').forEach(function (box) {
      box.onchange = function () {
        state.recipients = Array.prototype.slice.call(root.querySelectorAll('[data-recipient]'))
          .filter(function (x) { return x.checked; }).map(function (x) { return x.getAttribute('data-recipient'); });
      };
    });

    var send = root.querySelector('[data-send]');
    if (send) send.onclick = function () {
      var d = draftPayload(state, root);
      if (d.blank && !state.draft.files.length) { state.error = 'Write a message first.'; render(state); return; }
      var ch = state.channels.filter(function (x) { return x.id === state.composeChannel; })[0] || {};
      var list = recipientsOf(ch);
      var picked = list ? (state.recipients || (ch.singleRecipient ? [] : defaultRecipients(list))) : null;
      if (list && list.length && !picked.length) { captureDraft(state, root); state.error = 'Choose at least one person to send this to.'; render(state); return; }
      send.disabled = true;
      go(postMessage(state, '/api/messaging/threads',
        { channel: state.composeChannel, clientId: state.scopeClientId || undefined, body: d.body, format: d.format,
          recipientIds: list && list.length ? JSON.stringify(picked) : undefined }, state.draft.files)
        .then(function (res) {
          state.draft = newDraft();      // cleared ONLY on success: a failed send keeps every word and file
          state.view = 'list';
          state.notice = res.notice || 'Message sent.';
          return refresh(state);
        })).then(function () { send.disabled = false; });
    };

    var reply = root.querySelector('[data-reply]');
    if (reply) reply.onclick = function () {
      var d = draftPayload(state, root);
      if (d.blank && !state.draft.files.length) { state.error = 'Write a message first.'; render(state); return; }
      reply.disabled = true;
      go(postMessage(state, '/api/messaging/threads/' + state.thread.id + '/messages', { body: d.body, format: d.format }, state.draft.files)
        .then(function () { state.draft = newDraft(); return openThread(state, state.thread.id); }))
        .then(function () { reply.disabled = false; });
    };

    root.querySelectorAll('[data-status]').forEach(function (b) {
      b.onclick = function () {
        go(api(state, '/api/messaging/threads/' + state.thread.id + '/response-status', {
          method: 'POST', body: { status: b.getAttribute('data-status') }
        }).then(function () { return openThread(state, state.thread.id); }));
      };
    });
  }

  // ---- Data ----------------------------------------------------------------
  function openThread(state, id) {
    return api(state, '/api/messaging/threads/' + id).then(function (res) {
      state.thread = res.thread;
      state.messages = res.messages || [];
      state.canPost = !!res.canPost;
      state.cannotPostReason = res.cannotPostReason;
      state.canDelete = !!res.canDelete;
      state.canEdit = !!res.canEdit;
      state.canDeleteMessage = !!res.canDeleteMessage;
      state.patientFacing = !!res.patientFacing;
      state.staffResponderName = res.staffResponderName || null;
      state.people = res.people || [];
      state.view = 'thread';
      state.loading = false;
      render(state);
      reportUnread(state);
    });
  }

  function refresh(state) {
    var q = state.scopeClientId ? '?clientId=' + encodeURIComponent(state.scopeClientId) : '';
    return Promise.all([
      api(state, '/api/messaging/threads' + q),
      api(state, '/api/messaging/channels' + q),
      // A picker the caller cannot fail on: if the list cannot be read the
      // panel still renders its threads, with no picker, rather than showing
      // an error over a working inbox.
      state.fixedScope ? Promise.resolve({ clients: [] })
                       : api(state, '/api/messaging/clients').catch(function () { return { clients: [] }; })
    ]).then(function (r) {
      state.threads = r[0].threads || [];
      state.staffView = !!r[0].staffView;
      state.channels = r[1].channels || [];
      state.pickerClients = r[2].clients || [];
      // A staff member who covers exactly one client is never shown a picker,
      // so that client is the one: without this every client channel read
      // "none is selected" with no way to choose.
      if (state.staffView && !state.fixedScope && !state.scopeClientId && state.pickerClients.length === 1) {
        state.scopeClientId = state.pickerClients[0].id;
        return refresh(state);
      }
      state.loading = false;
      render(state);
      reportUnread(state);
    });
  }

  function reportUnread(state) {
    if (typeof state.onUnread !== 'function') return;
    var n = state.threads.reduce(function (a, t) { return a + (t.unread || 0); }, 0);
    try { state.onUnread(n); } catch (e) { /* a host callback must not break the panel */ }
  }

  // ---- Public API ----------------------------------------------------------
  function mount(elementId, options) {
    options = options || {};
    if (!elementId) throw new Error('gfc-messaging: an element id is required');
    if (!options.authToken) throw new Error('gfc-messaging: authToken is required');
    injectCss();

    var state = {
      elementId: elementId,
      userId: options.userId || null,
      role: options.role || null,
      scopeClientId: options.scopeClientId || null,
      // A host that named a client OWNS the scope — the client portal is about
      // one client and must never offer a way to look at another. Only a staff
      // surface that named none gets the picker.
      fixedScope: !!options.scopeClientId,
      pickerClients: [],
      authToken: options.authToken,
      onUnread: options.onUnread || null,
      hostStartsMessages: !!options.hostStartsMessages,
      audience: options.audience === 'patient' || options.audience === 'team' ? options.audience : null,
      view: 'list',
      loading: true,
      error: '', notice: '',
      threads: [], channels: [], messages: [],
      thread: null, canPost: false, cannotPostReason: null, canDelete: false, canEdit: false, editing: null,
      composeChannel: null,
      draft: newDraft()
    };
    instances[elementId] = state;
    render(state);
    refresh(state).then(function () {
      // Open straight into a new message only on a channel the SERVER says this
      // caller may start; anything else falls back to the list.
      var want = options.startCompose;
      if (!want) return;
      var ch = state.channels.filter(function (c) { return c.id === want && c.available; })[0];
      if (!ch) return;
      state.composeChannel = ch.id;
      state.draft = newDraft();
      var opening = typeof options.startText === 'string' ? options.startText.slice(0, 200) : '';
      if (opening) { state.draft.plain = opening; state.draft.markup = opening; }
      state.recipients = null;
      state.view = 'compose';
      render(state);
    }).catch(function (err) {
      state.loading = false;
      state.error = err.message;
      render(state);
    });
    return {
      refresh: function () { return refresh(state); },
      unmount: function () { unmount(elementId); }
    };
  }

  function unmount(elementId) {
    var root = document.getElementById(elementId);
    if (root) root.innerHTML = '';
    delete instances[elementId];
  }

  global.GFCMessaging = { mount: mount, unmount: unmount };
})(typeof window !== 'undefined' ? window : this);

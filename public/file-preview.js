// ============================================================================
// A STORED FILE OPENS ON THE PAGE (shared, 2026-12-08)
// ============================================================================
// Onboarding task files, course certificates, training material and My GFC
// documents all opened through a hidden download link. A desktop browser
// saved the file somewhere and showed nothing; a phone or the in-app browser
// often did nothing at all, so "the file does not open". The client page got
// the same fix in #486 (DocPreviewHost); this is the staff side's copy of it,
// written once so onboarding, the Training Library and My GFC cannot drift.
//
//   window.GFCFilePreview.open({ path, name, token })
//       path  : the app route that serves the file (never a Drive link)
//       name  : what the header shows and what Download saves it as
//       token : the Bearer token, from the page's own getToken()
//
// The file is fetched with the token in the HEADER, never the URL. An image
// shows in place; a PDF is drawn as page images (/pdf-pages.js) so every page
// reads on a phone, falling back to the browser's own viewer. Anything else
// offers Download. Open in New Tab and Download sit beside every preview.
// ============================================================================
(function () {
  if (window.GFCFilePreview) return;
  var seq = 0; var current = null; var onKey = null;

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'style') n.style.cssText = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }

  function close() {
    seq++;
    if (current) {
      if (current.url) URL.revokeObjectURL(current.url);
      if (current.root && current.root.parentNode) current.root.parentNode.removeChild(current.root);
    }
    current = null;
    if (onKey) { window.removeEventListener('keydown', onKey); onKey = null; }
  }

  var BTN = 'display:inline-flex;align-items:center;gap:4px;padding:6px 12px;border-radius:8px;border:1px solid #d6d3cb;background:#fff;color:#1f4e5f;font:600 13px system-ui,sans-serif;cursor:pointer;text-decoration:none;white-space:nowrap';

  function shell(name) {
    var title = el('div', { text: name || 'Document', style: 'font:600 14px system-ui,sans-serif;color:#1f2d35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1' });
    var tools = el('div', { style: 'display:flex;gap:6px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end' });
    var shut = el('button', { type: 'button', text: 'Close', 'aria-label': 'Close', style: BTN });
    shut.addEventListener('click', close);
    tools.appendChild(shut);
    var head = el('div', { style: 'display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid #ece9e1' }, [title, tools]);
    var body = el('div', { 'data-file-preview-body': '', style: 'flex:1;overflow:auto;background:#f6f4ef;display:flex;flex-direction:column;align-items:center;gap:12px;padding:12px;min-height:240px' });
    body.appendChild(el('div', { text: 'Loading…', style: 'color:#6b7280;font:14px system-ui,sans-serif;padding:32px' }));
    var box = el('div', { role: 'dialog', 'aria-modal': 'true', 'aria-label': name || 'Document', style: 'background:#fff;border-radius:12px;box-shadow:0 20px 50px rgba(0,0,0,.3);width:100%;max-width:960px;max-height:92vh;display:flex;flex-direction:column;overflow:hidden' }, [head, body]);
    box.addEventListener('click', function (e) { e.stopPropagation(); });
    var root = el('div', { 'data-file-preview': '', style: 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:12px' }, [box]);
    root.addEventListener('click', close);
    return { root: root, body: body, tools: tools, shut: shut };
  }

  function message(body, text, color) {
    body.innerHTML = '';
    body.appendChild(el('div', { text: text, style: 'color:' + (color || '#6b7280') + ';font:14px system-ui,sans-serif;padding:32px;text-align:center' }));
  }

  async function open(opts) {
    var path = opts && opts.path; var name = (opts && opts.name) || 'Document';
    close();
    var mine = ++seq;
    var ui = shell(name);
    current = { root: ui.root };
    document.body.appendChild(ui.root);
    onKey = function (e) { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    try {
      var res = await fetch(path, { headers: { Authorization: 'Bearer ' + ((opts && opts.token) || '') } });
      if (mine !== seq) return;
      if (!res.ok) { message(ui.body, 'That file could not be opened.', '#b42318'); return; }
      var type = String(res.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      var buf = await res.arrayBuffer();
      if (mine !== seq) return;
      var url = URL.createObjectURL(new Blob([buf], { type: type || 'application/octet-stream' }));
      current.url = url;
      var tab = el('a', { href: url, target: '_blank', rel: 'noreferrer', text: 'Open in New Tab', style: BTN });
      var save = el('a', { href: url, download: name, text: 'Download', style: BTN });
      ui.tools.insertBefore(save, ui.shut); ui.tools.insertBefore(tab, save);
      ui.body.innerHTML = '';
      if (/^image\/(png|jpeg|gif|webp)$/.test(type)) {
        ui.body.appendChild(el('img', { src: url, alt: name, style: 'max-width:100%;height:auto;object-fit:contain;background:#fff' }));
        return;
      }
      if (type === 'application/pdf') {
        var shown = false;
        if (window.GFCPdfPages) {
          try {
            var pages = await window.GFCPdfPages.pages(buf.slice(0));
            if (mine !== seq) return;
            pages.forEach(function (p, i) {
              ui.body.appendChild(el('img', { src: p.src, alt: name + ', page ' + (i + 1), style: 'width:100%;max-width:' + Math.round(p.width * 1.5) + 'px;height:auto;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.15)' }));
            });
            shown = pages.length > 0;
          } catch (e) { shown = false; }
        }
        if (!shown) {
          ui.body.innerHTML = '';
          ui.body.appendChild(el('iframe', { title: name, src: url, style: 'width:100%;height:78vh;border:0;background:#fff' }));
        }
        return;
      }
      message(ui.body, 'This file type cannot be shown here. Use Download to open it.');
    } catch (e) {
      if (mine !== seq) return;
      message(ui.body, 'That file could not be opened.', '#b42318');
    }
  }

  window.GFCFilePreview = { open: open, close: close };
})();

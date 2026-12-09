// ============================================================================
// KAICARE ACCESS, in the Care Management Program (owner, 2026-12-09).
// The Super Admin manages each care management partner here: its API key, the
// patients it supports (the only patients its key and its logins can see), the
// test lock, its logins, and a log of what it read. Shown only when
// GET /api/admin/partners answers, which it does for the Super Admin alone;
// every rule lives on the server (partnerApi.js, routes/partners.js).
// ============================================================================
(function () {
  'use strict';

  function el(tag, text, cls) {
    var n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  }
  function btn(label, onClick, ghost) {
    var b = el('button', label, ghost ? 'pa-btn pa-ghost' : 'pa-btn');
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' }); } catch (e) { return ''; }
  }
  function fmtTime(iso) {
    try { return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }); } catch (e) { return ''; }
  }
  var ACTIONS = {
    partner_patient_list_read: 'Viewed the patient list',
    partner_patient_record_read: 'Viewed a patient record',
    partner_patient_shared: 'Patient added',
    partner_patient_unshared: 'Patient removed',
    partner_key_issued: 'API key issued',
    partner_key_revoked: 'API key revoked',
    partner_test_lock_on: 'Test lock turned on',
    partner_test_lock_lifted: 'Test lock lifted',
    partner_login_created: 'Login added',
    partner_login_turned_off: 'Login turned off',
    partner_login_turned_on: 'Login turned on',
    partner_login_refused: 'Tried a page outside their access'
  };
  var VIA = { api: 'API key', login: 'Login', staff: 'GFC staff' };

  function mount(root, token) {
    var state = { partners: null, clients: [], newKey: null, msg: '', err: '', busy: false, activity: {} };
    var host = el('section');
    host.id = 'kaicare-access';
    host.setAttribute('data-partner-access', '');

    function req(url, opts) {
      opts = opts || {};
      var headers = { Authorization: 'Bearer ' + token };
      if (opts.body) headers['Content-Type'] = 'application/json';
      return fetch(url, { method: opts.method || 'GET', headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (j) {
            if (!r.ok) { var e = new Error(j.error || ('Request failed (' + r.status + ')')); e.status = r.status; throw e; }
            return j;
          });
        });
    }
    function run(p, okMsg) {
      state.busy = true; state.err = ''; state.msg = ''; render();
      return p.then(function (j) {
        if (j && j.partners) state.partners = j.partners;
        state.msg = okMsg || '';
        return j;
      }).catch(function (e) { state.err = e.message; return null; })
        .then(function (j) { state.busy = false; render(); return j; });
    }
    function loadActivity(p) {
      return req('/api/admin/partners/' + p.id + '/activity').then(function (j) { state.activity[p.id] = j.items || []; render(); })
        .catch(function (e) { state.activity[p.id] = { error: e.message }; render(); });
    }

    function partnerBlock(p) {
      var box = el('div', null, 'pa-partner');
      box.setAttribute('data-partner', p.id);
      box.appendChild(el('h3', p.name));

      // API key
      box.appendChild(el('h4', 'API Key'));
      var ks = el('p', p.key ? ('Key ending ' + p.key.last4 + ', issued ' + fmtDate(p.key.createdAt) + ' by ' + p.key.createdByName + '.') : 'No key issued.');
      ks.setAttribute('data-key-status', '');
      box.appendChild(ks);
      var kr = el('div', null, 'pa-row');
      kr.appendChild(btn(p.key ? 'Replace Key' : 'Issue Key', function () {
        if (p.key && !window.confirm('Replace ' + p.name + "'s key? The current key stops working immediately.")) return;
        run(req('/api/admin/partners/' + p.id + '/key', { method: 'POST' })).then(function (j) {
          if (j && j.key) { state.newKey = { partner: p.name, key: j.key }; render(); }
        });
      }));
      if (p.key) kr.appendChild(btn('Revoke Key', function () {
        if (!window.confirm('Revoke ' + p.name + "'s key? Their access through the API stops immediately.")) return;
        run(req('/api/admin/partners/' + p.id + '/key', { method: 'DELETE' }), 'Key revoked.');
      }, true));
      box.appendChild(kr);

      // Patients
      box.appendChild(el('h4', 'Patients ' + p.name + ' Supports'));
      var lock = el('p', p.testOnly ? 'Test lock on: only TEST patients can be added.' : 'Test lock off: real patients can be added one at a time.');
      lock.setAttribute('data-test-lock', '');
      lock.appendChild(document.createTextNode(' '));
      lock.appendChild(btn(p.testOnly ? 'Lift Test Lock' : 'Turn Test Lock On', function () {
        var on = !p.testOnly;
        if (!on && !window.confirm('Lift the test lock for ' + p.name + '? Real patients can then be added one at a time.')) return;
        run(req('/api/admin/partners/' + p.id + '/settings', { method: 'PUT', body: { testOnly: on } }), on ? 'Test lock on.' : 'Test lock lifted.');
      }, true));
      box.appendChild(lock);

      var shown = {};
      p.patients.forEach(function (x) { shown[x.clientId] = true; });
      var addRow = el('div', null, 'pa-row');
      var sel = el('select'); sel.setAttribute('data-share-pick', ''); sel.setAttribute('aria-label', 'Patient to add');
      sel.appendChild(el('option', 'Choose a patient')).value = '';
      state.clients.filter(function (c) { return !shown[c.id] && (!p.testOnly || /^TEST\s/.test(String(c.name || ''))); })
        .forEach(function (c) { var o = el('option', c.name); o.value = c.id; sel.appendChild(o); });
      addRow.appendChild(sel);
      var add = btn('Add Patient', function () {
        if (!sel.value) return;
        run(req('/api/admin/partners/' + p.id + '/patients/' + encodeURIComponent(sel.value), { method: 'PUT', body: { shared: true } }), 'Patient added.');
      });
      add.setAttribute('data-share-add', '');
      addRow.appendChild(add);
      box.appendChild(addRow);

      if (!p.patients.length) {
        box.appendChild(el('p', 'No patients yet. ' + p.name + ' sees nothing until a patient is added.', 'pa-muted'));
      } else {
        var t = el('table', null, 'pa-table'); t.setAttribute('data-shared-table', '');
        var hr = el('tr'); ['Patient', 'Added', 'By', ''].forEach(function (h) { hr.appendChild(el('th', h)); });
        var th = el('thead'); th.appendChild(hr); t.appendChild(th);
        var tb = el('tbody');
        p.patients.forEach(function (x) {
          var tr = el('tr');
          tr.appendChild(el('td', x.name + (x.isTest ? '' : ' (real patient)')));
          tr.appendChild(el('td', fmtDate(x.sharedAt)));
          tr.appendChild(el('td', x.sharedByName || ''));
          var td = el('td');
          td.appendChild(btn('Remove', function () {
            run(req('/api/admin/partners/' + p.id + '/patients/' + encodeURIComponent(x.clientId), { method: 'PUT', body: { shared: false } }), 'Patient removed.');
          }, true));
          tr.appendChild(td);
          tb.appendChild(tr);
        });
        t.appendChild(tb);
        box.appendChild(t);
      }

      // Logins
      box.appendChild(el('h4', p.name + ' Logins'));
      box.appendChild(el('p', 'A login sees the same patients and the same record as the API key, and nothing else.', 'pa-muted'));
      if (p.logins && p.logins.length) {
        var lt = el('table', null, 'pa-table'); lt.setAttribute('data-logins-table', '');
        var lh = el('tr'); ['Name', 'Email', 'Status', ''].forEach(function (h) { lh.appendChild(el('th', h)); });
        var lth = el('thead'); lth.appendChild(lh); lt.appendChild(lth);
        var ltb = el('tbody');
        p.logins.forEach(function (l) {
          var tr = el('tr');
          tr.appendChild(el('td', l.name));
          tr.appendChild(el('td', l.email));
          tr.appendChild(el('td', l.active ? (l.mfaEnrolled ? 'Active' : 'Active, two-step sign-in not set up yet') : 'Turned off'));
          var td = el('td');
          td.appendChild(btn(l.active ? 'Turn Off' : 'Turn On', function () {
            if (l.active && !window.confirm('Turn off ' + l.name + "'s login? They are signed out now.")) return;
            run(req('/api/admin/partners/' + p.id + '/logins/' + encodeURIComponent(l.userId) + '/active', { method: 'POST', body: { active: !l.active } }),
              l.active ? 'Login turned off.' : 'Login turned on.');
          }, true));
          tr.appendChild(td);
          ltb.appendChild(tr);
        });
        lt.appendChild(ltb);
        box.appendChild(lt);
      } else {
        box.appendChild(el('p', 'No logins yet.', 'pa-muted'));
      }
      var form = el('div', null, 'pa-row');
      var nm = el('input'); nm.type = 'text'; nm.placeholder = 'Full name'; nm.setAttribute('aria-label', 'Full name'); nm.setAttribute('data-login-name', '');
      var em = el('input'); em.type = 'email'; em.placeholder = 'Work email'; em.setAttribute('aria-label', 'Work email'); em.setAttribute('data-login-email', '');
      form.appendChild(nm); form.appendChild(em);
      var addL = btn('Add Login', function () {
        if (!nm.value.trim() || !em.value.trim()) { state.err = 'Enter their name and work email.'; render(); return; }
        run(req('/api/admin/partners/' + p.id + '/logins', { method: 'POST', body: { name: nm.value, email: em.value } })).then(function (j) {
          if (!j) return;
          state.msg = j.welcomeEmail === 'sent'
            ? 'Login added. They were emailed a temporary password and will set up two-step sign-in when they first sign in.'
            : 'Login added, but the welcome email did not go. Use "Send reset link" on their record.';
          render();
        });
      });
      addL.setAttribute('data-login-add', '');
      form.appendChild(addL);
      box.appendChild(form);

      // Activity
      box.appendChild(el('h4', 'Activity'));
      var act = state.activity[p.id];
      if (!act) {
        box.appendChild(btn('Show Activity', function () { loadActivity(p); }, true));
      } else if (act.error) {
        box.appendChild(el('p', act.error, 'pa-err'));
      } else if (!act.length) {
        box.appendChild(el('p', 'Nothing yet.', 'pa-muted'));
      } else {
        var at = el('table', null, 'pa-table'); at.setAttribute('data-activity-table', '');
        var ah = el('tr'); ['When', 'What', 'Patient', 'Who', 'Through'].forEach(function (h) { ah.appendChild(el('th', h)); });
        var ath = el('thead'); ath.appendChild(ah); at.appendChild(ath);
        var atb = el('tbody');
        act.forEach(function (a) {
          var tr = el('tr');
          tr.appendChild(el('td', fmtTime(a.at)));
          tr.appendChild(el('td', ACTIONS[a.action] || a.action));
          tr.appendChild(el('td', a.patientName || ''));
          tr.appendChild(el('td', a.by || ''));
          tr.appendChild(el('td', VIA[a.via] || a.via || ''));
          atb.appendChild(tr);
        });
        at.appendChild(atb);
        box.appendChild(at);
        box.appendChild(btn('Refresh Activity', function () { loadActivity(p); }, true));
      }
      return box;
    }

    function render() {
      host.innerHTML = '';
      var wrap = el('div', null, 'wrap');
      var h = el('h2'); h.appendChild(el('span', 'KaiCare', 'n')); h.appendChild(document.createTextNode('Partner Access'));
      wrap.appendChild(h);
      wrap.appendChild(el('p', 'Each partner sees only the patients added below, through its API key or its own logins.', 'sub'));
      if (state.err) { var e = el('p', state.err, 'pa-err'); e.setAttribute('role', 'alert'); e.setAttribute('data-partner-error', ''); wrap.appendChild(e); }
      if (state.msg) { var m = el('p', state.msg, 'pa-ok'); m.setAttribute('role', 'status'); wrap.appendChild(m); }
      if (state.newKey) {
        var nk = el('div', null, 'pa-newkey'); nk.setAttribute('data-new-key', '');
        nk.appendChild(el('p', state.newKey.partner + ' key. Copy it now. It is not shown again.'));
        nk.appendChild(el('code', state.newKey.key));
        var r = el('div', null, 'pa-row');
        r.appendChild(btn('Copy', function () {
          if (navigator.clipboard) navigator.clipboard.writeText(state.newKey.key);
          state.msg = 'Key copied.'; render();
        }));
        r.appendChild(btn('Done', function () { state.newKey = null; render(); }, true));
        nk.appendChild(r);
        wrap.appendChild(nk);
      }
      (state.partners || []).forEach(function (p) { wrap.appendChild(partnerBlock(p)); });
      Array.prototype.forEach.call(wrap.querySelectorAll('button'), function (b) { if (state.busy) b.disabled = true; });
      host.appendChild(wrap);
    }

    req('/api/admin/partners').then(function (j) {
      state.partners = j.partners || [];
      root.appendChild(host);
      var nav = root.querySelector('nav.sec .wrap');
      if (nav) { var a = el('a', 'Partner Access'); a.href = '#kaicare-access'; nav.appendChild(a); }
      render();
      return req('/api/users').then(function (u) {
        state.clients = (Array.isArray(u) ? u : (u.users || [])).filter(function (x) { return x && x.role === 'client'; })
          .sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); });
        render();
      }).catch(function () {});
    }).catch(function () { /* not the Super Admin: the section is not shown */ });
  }

  window.GfcCcmPartners = { mount: mount };
})();

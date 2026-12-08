/* Dashboard admin editor: sign-in, role-aware quick-edit form + full JSON editor (PUT /api/dashboard), CEO panel. */
(function () {
  'use strict';

  var M = window.DashboardMetrics;
  var $ = function (id) { return document.getElementById(id); };

  var MONTH_FIELDS = [
    { section: 'businessDevelopment', field: 'bids', label: 'BD · Number of bids' },
    { section: 'businessDevelopment', field: 'liveBids', label: 'BD · Live bids' },
    { section: 'businessDevelopment', field: 'liveBidsValue', label: 'BD · Value of live bids (£)' },
    { section: 'businessDevelopment', field: 'currentLeads', label: 'BD · Current leads' },
    { section: 'healthSafety', field: 'accidents', label: 'H&S · Total accidents' },
    { section: 'healthSafety', field: 'absences', label: 'H&S · Absences' },
    { section: 'itSystems', field: 'scheduledOutageDays', label: 'IT · Scheduled outage days' },
    { section: 'healthSafety', field: 'bulletin', label: 'H&S · Bulletin', kind: 'text' },
    { section: 'hr', field: 'bulletin', label: 'HR · Bulletin', kind: 'text' },
    { section: 'hr', field: 'benefits', label: 'HR · Benefits announcement', kind: 'text' },
    { section: 'commercial', field: 'payrollBulletin', label: 'Commercial · Payroll bulletin', kind: 'text' },
    { section: 'commercial', field: 'bestProjects', label: 'Commercial · Best projects (comma-separated)', kind: 'list' }
  ];

  var data = null;
  var activeTab = 'quick';
  var me = null; // { id, username, role } once signed in
  var started = false;

  var ROLE_LABEL = { employee: 'Employee', admin: 'Admin', ceo: 'CEO' };
  var canEdit = function () { return me && (me.role === 'admin' || me.role === 'ceo'); };

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** Employees get the editor in read-only mode (the server refuses their saves too). */
  function applyReadOnly() {
    var ro = !canEdit();
    document.querySelectorAll('#tab-quick input, #tab-quick select, #tab-quick textarea').forEach(function (i) {
      i.disabled = ro;
    });
    $('rawJson').readOnly = ro;
    $('saveBtn').disabled = ro;
    $('saveBtn').title = ro ? 'Read-only Employee access' : '';
    $('readonlyNotice').hidden = !ro;
  }

  function setStatus(msg, kind) {
    var s = $('status');
    s.textContent = msg;
    s.className = kind || '';
  }

  function showErrors(list) {
    var ul = $('errors');
    ul.innerHTML = '';
    (list || []).forEach(function (e) {
      var li = document.createElement('li');
      li.textContent = e;
      ul.appendChild(li);
    });
    ul.hidden = !(list && list.length);
  }

  function monthOptions(select) {
    select.innerHTML = M.MONTH_NAMES.map(function (n, i) {
      return '<option value="' + (i + 1) + '">' + n + '</option>';
    }).join('');
  }

  function ensureMonth(section, m) {
    if (!Array.isArray(data[section].monthly)) data[section].monthly = [];
    var list = data[section].monthly;
    var rec = M.monthRecord(list, m);
    if (!rec) {
      rec = { month: m };
      list.push(rec);
      list.sort(function (a, b) { return a.month - b.month; });
    }
    return rec;
  }

  // ---------- quick edit form ----------

  function fillQuick() {
    $('year').value = data.meta.year;
    $('currentMonth').value = data.meta.currentMonth;
    $('rotationSeconds').value = data.meta.rotationSeconds;
    $('hsTitle').value = data.healthSafety.bulletin.title;
    $('hsBody').value = data.healthSafety.bulletin.body;
    $('hrTitle').value = data.hr.bulletin.title;
    $('hrBody').value = data.hr.bulletin.body;
    fillMonthFields();
    fillStatusFields();
    applyReadOnly();
  }

  function fillMonthFields() {
    var m = Number($('editMonth').value);
    $('monthFields').innerHTML = '';
    MONTH_FIELDS.forEach(function (f) {
      var rec = M.monthRecord(data[f.section].monthly, m) || {};
      var wrap = document.createElement('div');
      var id = 'mf-' + f.section + '-' + f.field;
      var isNum = !f.kind;
      if (!isNum) wrap.style.gridColumn = '1 / -1';
      wrap.innerHTML = '<label for="' + id + '"></label><input id="' + id + '" ' +
        (isNum ? 'type="number" min="0" step="any"' : 'type="text" placeholder="Leave blank for none"') + '>';
      wrap.firstChild.textContent = f.label;
      var input = wrap.lastChild;
      if (f.kind === 'list') input.value = M.monthList(data[f.section].monthly, f.field, m).join(', ');
      else if (f.kind === 'text') input.value = M.monthText(data[f.section].monthly, f.field, m);
      else input.value = rec[f.field] != null ? rec[f.field] : 0;
      input.addEventListener('input', function () {
        var target = ensureMonth(f.section, m);
        if (f.kind === 'list') {
          target[f.field] = input.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
        } else if (f.kind === 'text') {
          target[f.field] = input.value.trim();
        } else {
          target[f.field] = input.value === '' ? 0 : Number(input.value);
        }
      });
      $('monthFields').appendChild(wrap);
    });
    applyReadOnly();
  }

  function fillStatusFields() {
    var root = $('statusFields');
    root.innerHTML = '';
    var add = function (item, options) {
      var wrap = document.createElement('div');
      var label = document.createElement('label');
      var select = document.createElement('select');
      label.textContent = item.name;
      options.forEach(function (o) {
        var opt = document.createElement('option');
        opt.value = opt.textContent = o;
        select.appendChild(opt);
      });
      select.value = options.indexOf(item.status) >= 0 ? item.status : options[0];
      item.status = select.value;
      select.addEventListener('change', function () { item.status = select.value; });
      wrap.appendChild(label);
      wrap.appendChild(select);
      root.appendChild(wrap);
    };
    data.itSystems.systems.forEach(function (s) { add(s, ['Online', 'Offline']); });
    data.itSystems.builds.forEach(function (b) { add(b, ['Successful build', 'Build fail']); });
  }

  function bindQuick() {
    var num = function (id, set) { $(id).addEventListener('input', function () { set(Number($(id).value)); }); };
    num('year', function (v) { data.meta.year = v; });
    num('rotationSeconds', function (v) { data.meta.rotationSeconds = v; });
    $('currentMonth').addEventListener('change', function () { data.meta.currentMonth = Number($('currentMonth').value); });
    $('editMonth').addEventListener('change', fillMonthFields);
    var text = function (id, obj, key) { $(id).addEventListener('input', function () { obj()[key] = $(id).value; }); };
    text('hsTitle', function () { return data.healthSafety.bulletin; }, 'title');
    text('hsBody', function () { return data.healthSafety.bulletin; }, 'body');
    text('hrTitle', function () { return data.hr.bulletin; }, 'title');
    text('hrBody', function () { return data.hr.bulletin; }, 'body');
  }

  // ---------- tabs ----------

  function syncFromRaw() {
    try {
      data = JSON.parse($('rawJson').value);
      return true;
    } catch (e) {
      setStatus('Invalid JSON: ' + e.message, 'err');
      return false;
    }
  }

  function switchTab(tab) {
    if (tab === activeTab) return;
    if (activeTab === 'raw') {
      if (!syncFromRaw()) return;
      try { fillQuick(); } catch (e) {
        setStatus('JSON is missing fields the quick editor needs - fix it in Full JSON first.', 'err');
        return;
      }
    }
    if (tab === 'raw') $('rawJson').value = JSON.stringify(data, null, 2);
    if (tab === 'ceo') loadCeo();
    activeTab = tab;
    document.querySelectorAll('[data-tab]').forEach(function (b) {
      b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === tab));
    });
    $('tab-quick').hidden = tab !== 'quick';
    $('tab-raw').hidden = tab !== 'raw';
    $('tab-ceo').hidden = tab !== 'ceo';
    setStatus('');
  }

  // ---------- CEO panel (the server also checks the role on every call) ----------

  function api(method, url, body) {
    return fetch(url, {
      method: method,
      cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (r.status === 401) showSignin('Your session has ended - please sign in again.');
        return { ok: r.ok, status: r.status, body: b };
      });
    });
  }

  function fmtWhen(iso) {
    var d = new Date(iso);
    return isNaN(d) ? iso : d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  }

  function userMsg(text, kind) {
    $('userMsg').textContent = text;
    $('userMsg').className = 'msg ' + (kind || '');
  }

  function renderUsers(users) {
    $('userRows').innerHTML = users.map(function (u) {
      var self = u.id === me.id;
      var opts = ['employee', 'admin', 'ceo'].map(function (r) {
        return '<option value="' + r + '"' + (r === u.role ? ' selected' : '') + '>' + ROLE_LABEL[r] + '</option>';
      }).join('');
      return '<tr><td>' + esc(u.username) + (self ? ' <span class="hint">(you)</span>' : '') + '</td>' +
        '<td><select data-user="' + u.id + '" aria-label="Role for ' + esc(u.username) + '"' +
        (self ? ' disabled title="You cannot change your own role"' : '') + '>' + opts + '</select></td>' +
        '<td>' + esc(fmtWhen(u.created_at)) + '</td></tr>';
    }).join('');
    $('userRows').querySelectorAll('select[data-user]').forEach(function (sel) {
      sel.addEventListener('change', function () {
        api('PATCH', '/api/users/' + sel.getAttribute('data-user'), { role: sel.value }).then(function (res) {
          if (!res.ok) userMsg((res.body.errors || ['Could not change role']).join('; '), 'err');
          else userMsg(res.body.user.username + ' is now ' + ROLE_LABEL[res.body.user.role] + '.', 'ok');
          loadCeo();
        });
      });
    });
  }

  function renderAudit(entries) {
    $('auditRows').innerHTML = entries.length ? entries.map(function (e) {
      return '<tr><td>' + esc(fmtWhen(e.created_at)) + '</td><td>' + esc(e.username) + '</td><td>' + esc(e.role) +
        '</td><td>' + esc(e.action) + '</td><td>' + esc(e.summary) + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="hint">No changes recorded yet.</td></tr>';
  }

  function loadCeo() {
    if (!me || me.role !== 'ceo') return;
    api('GET', '/api/users').then(function (res) { if (res.ok) renderUsers(res.body.users); });
    api('GET', '/api/audit?limit=200').then(function (res) { if (res.ok) renderAudit(res.body.entries); });
  }

  function createUser(e) {
    e.preventDefault();
    api('POST', '/api/users', { username: $('nuName').value.trim(), password: $('nuPass').value, role: $('nuRole').value })
      .then(function (res) {
        if (!res.ok) return userMsg((res.body.errors || ['Could not create user']).join('; '), 'err');
        $('nuName').value = '';
        $('nuPass').value = '';
        userMsg('Created ' + res.body.user.username + ' (' + ROLE_LABEL[res.body.user.role] + ').', 'ok');
        loadCeo();
      });
  }

  // ---------- sign in / out ----------

  function showSignin(message) {
    me = null;
    $('editorView').hidden = true;
    $('signinView').hidden = false;
    $('signinError').textContent = message || '';
    $('loginPass').value = '';
    $('loginUser').focus();
  }

  function showEditor(user) {
    me = user;
    $('signinView').hidden = true;
    $('editorView').hidden = false;
    $('whoName').textContent = user.username;
    $('whoRole').textContent = ROLE_LABEL[user.role] || user.role;
    $('whoRole').className = 'role role--' + user.role;
    $('ceoTabBtn').hidden = user.role !== 'ceo';
    if (!started) {
      started = true;
      load().then(function () { if (data) $('editMonth').value = String(data.meta.currentMonth); fillMonthFields(); });
    } else {
      applyReadOnly();
    }
  }

  function signIn(e) {
    e.preventDefault();
    $('signinBtn').disabled = true;
    $('signinError').textContent = '';
    api('POST', '/api/auth/login', { username: $('loginUser').value.trim(), password: $('loginPass').value })
      .then(function (res) {
        if (res.ok) return showEditor(res.body.user);
        $('signinError').textContent = (res.body.errors || ['Sign in failed'])[0];
      })
      .catch(function () { $('signinError').textContent = 'Could not reach the server.'; })
      .then(function () { $('signinBtn').disabled = false; });
  }

  function signOut() {
    api('POST', '/api/auth/logout').then(function () { location.reload(); });
  }

  // ---------- load / save ----------

  function load() {
    setStatus('Loading…');
    showErrors([]);
    return fetch('/api/dashboard', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        data = d;
        fillQuick();
        $('rawJson').value = JSON.stringify(data, null, 2);
        setStatus('Loaded', 'ok');
      })
      .catch(function (e) { setStatus('Could not load dashboard: ' + e.message, 'err'); });
  }

  function save() {
    if (!canEdit()) return setStatus('Read-only Employee access - ask an Admin to make this change.', 'err');
    if (activeTab === 'raw' && !syncFromRaw()) return;
    setStatus('Saving…');
    showErrors([]);
    fetch('/api/dashboard', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    })
      .then(function (r) { return r.json().then(function (body) { return { ok: r.ok, body: body }; }); })
      .then(function (res) {
        if (res.status === 401) return showSignin('Your session has ended - please sign in again.');
        if (res.status === 403) return setStatus('Not saved - your role cannot edit the dashboard.', 'err');
        if (!res.ok) {
          setStatus('Not saved - please fix the errors below.', 'err');
          showErrors(res.body.errors);
          return;
        }
        data = res.body.data;
        fillQuick();
        $('rawJson').value = JSON.stringify(data, null, 2);
        setStatus('Saved ' + new Date().toLocaleTimeString('en-GB') + ' - the TV view updates on its next loop.', 'ok');
      })
      .catch(function (e) { setStatus('Save failed: ' + e.message, 'err'); });
  }

  monthOptions($('currentMonth'));
  monthOptions($('editMonth'));
  $('editMonth').value = '12';
  bindQuick();
  document.querySelectorAll('[data-tab]').forEach(function (b) {
    b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
  });
  $('saveBtn').addEventListener('click', save);
  $('reloadBtn').addEventListener('click', load);
  $('signinForm').addEventListener('submit', signIn);
  $('signoutBtn').addEventListener('click', signOut);
  $('newUserForm').addEventListener('submit', createUser);

  // Show the sign-in screen first; the editor loads only for a signed-in user.
  fetch('/api/auth/me', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (body) { if (body && body.user) showEditor(body.user); else showSignin(); })
    .catch(function () { showSignin('Could not reach the server.'); });
})();

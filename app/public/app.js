const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const S = { state: null, types: {}, page: 'dashboard', auth: null };

async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && url !== '/api/login') boot();
    throw new Error(j.error ? t(j.error, j.params) : r.statusText);
  }
  return j;
}

function toast(msg, err) {
  const el = document.createElement('div');
  el.className = `alert alert-${err ? 'danger' : 'success'} alert-dismissible`;
  el.textContent = msg;
  $('#toast').append(el);
  setTimeout(() => el.remove(), err ? 6000 : 2500);
}

function confirmDialog(message, okLabel) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'modal modal-blur fade';
    el.tabIndex = -1;
    el.innerHTML = `<div class="modal-dialog modal-sm modal-dialog-centered"><div class="modal-content"><div class="modal-body text-center py-4"><i class="ti ti-alert-triangle text-danger mb-2" style="font-size:2.5rem"></i><div>${esc(message)}</div></div><div class="modal-footer"><button type="button" class="btn me-auto" data-bs-dismiss="modal">${t('common.cancel')}</button><button type="button" class="btn btn-danger" data-ok>${esc(okLabel || t('common.delete'))}</button></div></div></div>`;
    document.body.append(el);
    const modal = new tabler.bootstrap.Modal(el);
    let ok = false;
    el.querySelector('[data-ok]').onclick = () => { ok = true; modal.hide(); };
    el.addEventListener('hidden.bs.modal', () => { modal.dispose(); el.remove(); resolve(ok); });
    modal.show();
  });
}

const run = (p, okKey) => p.then((r) => (okKey && toast(t(okKey)), r)).catch((e) => (toast(e.message, true), Promise.reject(e)));

// ---- language switcher ----
const langSelect = () => `<select class="form-select form-select-sm w-auto" id="lang" aria-label="Language">${LOCALES
  .map((l) => `<option value="${esc(l.code)}" ${l.code === LANG ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select>`;

function bindLang() {
  $('#lang').onchange = async (e) => {
    await setLang(e.target.value);
    S.state ? render() : authView(S.auth);
  };
}

// ---- modal (Tabler / Bootstrap) ----
function modal(title, html, onSubmit) {
  const el = document.createElement('div');
  el.className = 'modal modal-blur fade';
  el.tabIndex = -1;
  el.innerHTML = `<div class="modal-dialog modal-dialog-centered modal-dialog-scrollable modal-fullscreen-sm-down"><form class="modal-content">
    <div class="modal-header"><h5 class="modal-title">${title}</h5><button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
    <div class="modal-body">${html}</div>
    <div class="modal-footer"><button type="button" class="btn me-auto" data-bs-dismiss="modal">${t('common.cancel')}</button><button class="btn btn-primary">${t('common.save')}</button></div>
  </form></div>`;
  document.body.append(el);
  const m = new tabler.bootstrap.Modal(el);
  el.addEventListener('hidden.bs.modal', () => (m.dispose(), el.remove()));
  const form = el.querySelector('form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    try {
      await onSubmit(form);
      m.hide();
      await refresh();
    } catch (err) {
      if (!err.silent) toast(err.message, true);
    }
  };
  m.show();
  return form;
}

// ---- boot / auth ----
async function boot() {
  const st = await fetch('/api/status').then((r) => r.json());
  S.state = null;
  if (st.setup) return authView(true);
  if (!st.authed) return authView(false);
  S.types = await api('GET', '/api/provider-types');
  await refresh();
}

function authView(setup) {
  S.auth = setup;
  $('#app').innerHTML = `
    <div class="page page-center"><div class="container container-tight py-4">
      <div class="text-end mb-2">${langSelect()}</div>
      <div class="text-center mb-4"><h1 class="navbar-brand-autodark"><i class="ti ti-server-bolt me-2"></i>Caddy UI</h1></div>
      <form class="card card-md"><div class="card-body">
        <h2 class="card-title text-center mb-4">${setup ? t('auth.setupTitle') : t('auth.loginTitle')}</h2>
        ${setup ? `<div class="mb-3"><label class="form-label">${t('auth.setupToken')}</label><input type="text" name="setupToken" class="form-control" required autocomplete="off" autofocus><small class="form-hint">${t('auth.setupTokenHint')}</small></div>` : ''}
        <div class="mb-3"><label class="form-label">${t('field.email')}</label><input type="email" name="email" class="form-control" required ${setup ? '' : 'autofocus'}></div>
        <div class="mb-3"><label class="form-label">${setup ? t('field.passwordMin') : t('field.password')}</label><input type="password" name="password" class="form-control" required minlength="${setup ? 8 : 1}"></div>
        <button class="btn btn-primary w-100">${setup ? t('auth.create') : t('auth.login')}</button>
      </div></form>
    </div></div>`;
  bindLang();
  $('#app form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('POST', setup ? '/api/setup' : '/api/login', Object.fromEntries(new FormData(e.target)));
      boot();
    } catch (err) {
      toast(err.message, true);
    }
  };
}

async function refresh() {
  S.state = await api('GET', '/api/state');
  render();
}

// ---- layout ----
const PAGES = {
  dashboard: 'ti-dashboard',
  proxy: 'ti-arrows-right-left',
  redirect: 'ti-corner-up-right',
  dns: 'ti-cloud-lock',
  settings: 'ti-settings',
};

function render() {
  const st = S.state;
  $('#app').innerHTML = `
    <div class="page">
      <header class="navbar navbar-expand-md d-print-none"><div class="container-xl">
        <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#navMenu" aria-label="${t('nav.menu')}"><span class="navbar-toggler-icon"></span></button>
        <h1 class="navbar-brand pe-0 pe-md-3"><i class="ti ti-server-bolt me-2"></i>Caddy UI</h1>
        <div class="collapse navbar-collapse" id="navMenu">
          <ul class="navbar-nav me-auto">${Object.entries(PAGES).map(([k, icon]) =>
            `<li class="nav-item"><a class="nav-link ${k === S.page ? 'active' : ''}" role="button" data-p="${k}"><i class="ti ${icon} me-1"></i>${t('nav.' + k)}</a></li>`).join('')}</ul>
          <div class="navbar-nav flex-md-row align-items-md-center gap-2 py-2 py-md-0">
            ${langSelect()}
            <span class="text-secondary text-truncate user-email">${esc(st.user.email)}</span>
            <button class="btn btn-sm" id="logout"><i class="ti ti-logout me-1"></i>${t('auth.logout')}</button>
          </div>
        </div>
      </div></header>
      <div class="page-wrapper"><div class="page-body"><div class="container-xl">
        ${st.caddy.ok ? '' : `<div class="alert alert-danger"><i class="ti ti-alert-triangle me-2"></i>${esc(t('caddy.banner', { detail: t(st.caddy.error, st.caddy.params) }))}</div>`}
        <div id="page"></div>
      </div></div></div>
    </div>`;
  bindLang();
  document.querySelectorAll('[data-p]').forEach((a) => (a.onclick = () => ((S.page = a.dataset.p), render())));
  $('#logout').onclick = async () => (await api('POST', '/api/logout'), boot());
  ({ dashboard, proxy, redirect, dns, settings })[S.page]($('#page'));
}

const header = (title, btn = '') => `<div class="page-header mt-0 mb-3"><div class="d-flex align-items-center flex-wrap gap-2"><h2 class="page-title">${title}</h2><div class="ms-auto">${btn}</div></div></div>`;

const tlsBadge = (h) => {
  const p = S.state.providers.find((x) => x.id === h.providerId);
  if (h.tls === 'none') return `<span class="badge bg-secondary-lt">${t('tls.badgeNone')}</span>`;
  if (h.tls === 'dns') return `<span class="badge bg-green-lt"><i class="ti ti-lock me-1"></i>${esc(t('tls.badgeDns', { name: p?.name ?? '?' }))}</span>`;
  return `<span class="badge bg-green-lt"><i class="ti ti-lock me-1"></i>${t('tls.badgeAuto')}</span>`;
};

const toggle = (checked, id) => `<label class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" data-toggle="${id}" ${checked ? 'checked' : ''}></label>`;
const domainsCell = (h) => h.domains.map((d) => `<div class="fw-bold">${esc(d)}</div>`).join('');

function listPage(el, { title, addLabel, items, head, row, onAdd, onEdit, endpoint, label, importable, canEnable }) {
  el.innerHTML = header(title, `${importable ? `<button class="btn me-2" id="import"><i class="ti ti-file-import me-1"></i>${t('import.button')}</button>` : ''}<button class="btn btn-primary" id="add"><i class="ti ti-plus me-1"></i>${addLabel}</button>`) + `
    <div class="card d-none mb-3" id="bulk"><div class="card-body py-2 d-flex flex-wrap align-items-center gap-2"><span id="bulkCount" class="me-auto fw-bold"></span>${canEnable ? `<button class="btn btn-sm" data-bulk="enable"><i class="ti ti-player-play me-1"></i>${t('bulk.enable')}</button><button class="btn btn-sm" data-bulk="disable"><i class="ti ti-player-pause me-1"></i>${t('bulk.disable')}</button>` : ''}<button class="btn btn-sm btn-outline-danger" data-bulk="delete"><i class="ti ti-trash me-1"></i>${t('common.delete')}</button></div></div>
    <div class="card">${items.length
      ? `<div class="table-responsive"><table class="table table-vcenter card-table table-stack"><thead><tr><th class="w-1"><input class="form-check-input" type="checkbox" id="selAll" aria-label="${t('bulk.selectAll')}"></th>${head.map((h) => `<th>${h}</th>`).join('')}<th class="w-1"></th></tr></thead><tbody>${items
          .map((h) => `<tr><td class="td-select"><input class="form-check-input" type="checkbox" data-sel="${h.id}"></td>${row(h)}<td class="text-nowrap"><button class="btn btn-sm btn-icon" title="${t('common.edit')}" data-edit="${h.id}"><i class="ti ti-pencil"></i></button> <button class="btn btn-sm btn-icon btn-outline-danger" title="${t('common.delete')}" data-del="${h.id}"><i class="ti ti-trash"></i></button></td></tr>`)
          .join('')}</tbody></table></div>`
      : `<div class="empty"><p class="empty-title">${t('common.empty')}</p></div>`}</div>`;
  el.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => head[i - 1] && td.setAttribute('data-label', head[i - 1])));
  $('#add').onclick = () => onAdd();
  if (importable) $('#import').onclick = importDialog;
  el.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => onEdit(items.find((x) => x.id === b.dataset.edit))));
  el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
    const h = items.find((x) => x.id === b.dataset.del);
    if (!(await confirmDialog(t('confirm.delete', { name: label(h) })))) return;
    try { await run(api('DELETE', `${endpoint}/${h.id}`), 'msg.deleted'); refresh(); } catch {}
  }));
  const boxes = [...el.querySelectorAll('[data-sel]')];
  const selected = () => boxes.filter((b) => b.checked).map((b) => b.dataset.sel);
  const syncBulk = () => {
    const n = selected().length;
    $('#bulk').classList.toggle('d-none', !n);
    $('#bulkCount').textContent = t('bulk.selected', { n });
    const all = $('#selAll');
    if (all) { all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
  };
  boxes.forEach((b) => (b.onchange = syncBulk));
  if ($('#selAll')) $('#selAll').onchange = (e) => { boxes.forEach((b) => (b.checked = e.target.checked)); syncBulk(); };
  el.querySelectorAll('[data-bulk]').forEach((b) => (b.onclick = async () => {
    const ids = selected();
    const action = b.dataset.bulk;
    if (action === 'delete' && !(await confirmDialog(t('confirm.deleteMany', { n: ids.length })))) return;
    try { await run(api('POST', `${endpoint}/bulk`, { ids, action }), action === 'delete' ? 'msg.deleted' : 'msg.saved'); } catch {}
    refresh();
  }));
  el.querySelectorAll('[data-toggle]').forEach((c) => (c.onchange = async () => {
    const h = items.find((x) => x.id === c.dataset.toggle);
    try { await run(api('PUT', `${endpoint}/${h.id}`, { ...h, enabled: c.checked })); } catch {}
    refresh();
  }));
}

// ---- Caddyfile import ----
function importDialog() {
  const form = modal(t('import.title'), `
    <p class="text-secondary">${t('import.hint')}</p>
    <textarea name="text" class="form-control font-monospace mb-2" rows="10" spellcheck="false" required></textarea>
    <input type="file" class="form-control mb-3" id="impFile" aria-label="${t('import.file')}">
    <div id="impResult"></div>`,
    async (f) => {
      const body = { text: f.text.value };
      if (!f.dataset.ready) {
        const r = await api('POST', '/api/import/caddyfile', body);
        const list = (items, fn) => `<ul class="list-unstyled mb-3">${items.map(fn).join('')}</ul>`;
        f.querySelector('#impResult').innerHTML =
          `<h4>${t('import.willImport', { n: r.imported.length })}</h4>` +
          (r.imported.length ? list(r.imported, (i) => `<li><span class="badge bg-blue-lt me-2">${t(`import.${i.kind}Kind`)}</span>${esc(i.label)}</li>`) : `<p class="text-secondary">${t('import.none')}</p>`) +
          (r.skipped.length ? `<h4>${t('import.skipped', { n: r.skipped.length })}</h4>` + list(r.skipped, (i) => `<li class="text-warning"><i class="ti ti-alert-triangle me-1"></i>${esc(i.label)}: <span class="text-secondary">${esc(t(i.reason.key, i.reason.params))}</span></li>`) : '');
        if (r.imported.length) {
          f.dataset.ready = '1';
          f.querySelector('.modal-footer .btn-primary').textContent = t('import.run', { n: r.imported.length });
        }
        throw Object.assign(new Error(), { silent: true });
      }
      const r = await api('POST', '/api/import/caddyfile', { ...body, apply: true });
      toast(t('msg.imported', { n: r.imported.length }));
    });
  const btn = form.querySelector('.modal-footer .btn-primary');
  btn.textContent = t('import.preview');
  const reset = () => { delete form.dataset.ready; btn.textContent = t('import.preview'); };
  form.text.oninput = reset;
  form.querySelector('#impFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (file) { form.text.value = await file.text(); reset(); }
  };
}

// ---- form helpers ----
const field = (label, input, hint = '') => `<div class="mb-3"><label class="form-label">${label}</label>${input}${hint ? `<small class="form-hint">${hint}</small>` : ''}</div>`;
const text = (name, v, extra = '') => `<input type="text" name="${name}" class="form-control" value="${esc(v)}" ${extra}>`;
const check = (name, on, label) => `<label class="form-check mb-2"><input class="form-check-input" type="checkbox" name="${name}" ${on ? 'checked' : ''}><span class="form-check-label">${label}</span></label>`;
const options = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('');

// プロバイダの入力欄ラベル: type別 -> 共通 -> サーバー定義(英語)の順
function fieldLabel(type, f) {
  for (const k of [`field.${type}.${f.key}`, `field.${f.key}`]) if (hasKey(k)) return t(k);
  return f.label;
}

function tlsFields(h = {}) {
  const provs = S.state.providers;
  return field(t('tls.label'), `<select name="tls" class="form-select">${options([
    ['auto', t('tls.optAuto')], ['dns', t('tls.optDns')], ['none', t('tls.optNone')],
  ], h.tls || 'auto')}</select>`) +
    `<div id="provRow" class="${h.tls === 'dns' ? '' : 'd-none'}">` +
    field(t('tls.provider'), `<select name="providerId" class="form-select">${options(provs.map((p) => [p.id, `${p.name} (${S.types[p.type]?.label})`]), h.providerId)}</select>`,
      provs.length ? '' : t('tls.noProviderHint')) + '</div>';
}

const bindTls = (form) => (form.tls.onchange = () => form.querySelector('#provRow').classList.toggle('d-none', form.tls.value !== 'dns'));

function formBody(form) {
  const b = Object.fromEntries(new FormData(form));
  for (const el of form.elements) if (el.type === 'checkbox') b[el.name] = el.checked;
  if (b.tls !== 'dns') delete b.providerId;
  return b;
}

// ---- pages ----
function dashboard(el) {
  const st = S.state;
  const stat = (n, label, icon) => `<div class="col-sm-6 col-lg-3"><div class="card card-sm"><div class="card-body"><div class="row align-items-center">
    <div class="col-auto"><span class="bg-primary text-white avatar"><i class="ti ${icon} fs-2"></i></span></div>
    <div class="col"><div class="font-weight-medium fs-2">${n}</div><div class="text-secondary">${label}</div></div></div></div></div></div>`;
  el.innerHTML = header(t('nav.dashboard')) + `<div class="row row-deck row-cards">
    ${stat(st.proxyHosts.length, t('dash.proxy'), 'ti-arrows-right-left')}
    ${stat(st.redirectHosts.length, t('dash.redirect'), 'ti-corner-up-right')}
    ${stat(st.providers.length, t('dash.dns'), 'ti-cloud-lock')}
    ${stat(st.caddy.ok ? `<span class="text-green">${t('status.ok')}</span>` : `<span class="text-red">${t('status.ng')}</span>`, t('caddy.connection'), 'ti-plug-connected')}
  </div>`;
}

function proxy(el) {
  const edit = (h = {}) => {
    const form = modal(h.id ? t('proxy.edit') : t('proxy.add'), `
      ${field(t('col.domains'), text('domains', (h.domains || []).join(', '), 'required placeholder="app.example.com, *.example.com"'), t('proxy.domainsHint'))}
      <div class="row">
        <div class="col-4 col-sm-3">${field(t('proxy.scheme'), `<select name="scheme" class="form-select">${options([['http', 'http'], ['https', 'https']], h.scheme)}</select>`)}</div>
        <div class="col-8 col-sm-6">${field(t('proxy.host'), text('forwardHost', h.forwardHost, `required placeholder="${esc(t('proxy.hostPh'))}"`))}</div>
        <div class="col-12 col-sm-3">${field(t('proxy.port'), `<input type="number" name="forwardPort" class="form-control" value="${esc(h.forwardPort)}" min="1" max="65535" required>`)}</div>
      </div>
      ${check('skipVerify', h.skipVerify, t('proxy.skipVerify'))}
      <hr>${tlsFields(h)}<hr>
      ${field(t('proxy.authUser'), text('authUser', h.authUser, 'autocomplete="off"'))}
      ${field(t('proxy.authPassword'), `<input type="password" name="authPassword" class="form-control" autocomplete="new-password" placeholder="${h.hasAuth ? esc(t('proxy.keepBlank')) : ''}">`)}
      <details class="mb-3"${h.advSite || h.advProxy ? ' open' : ''}>
        <summary class="mb-2">${t('proxy.advanced')}</summary>
        ${field(t('proxy.advSite'), `<textarea name="advSite" class="form-control font-monospace" rows="3" spellcheck="false" placeholder="header X-Frame-Options DENY">${esc(h.advSite)}</textarea>`, t('proxy.advSiteHint'))}
        ${field(t('proxy.advProxy'), `<textarea name="advProxy" class="form-control font-monospace" rows="4" spellcheck="false" placeholder="header_up Host {upstream_hostport}">${esc(h.advProxy)}</textarea>`, t('proxy.advProxyHint'))}
      </details>
      ${check('enabled', h.enabled !== false, t('common.enabled'))}`,
      (f) => run(api(h.id ? 'PUT' : 'POST', `/api/proxy-hosts${h.id ? '/' + h.id : ''}`, formBody(f)), 'msg.saved'));
    bindTls(form);
  };
  listPage(el, {
    title: t('nav.proxy'), addLabel: t('proxy.add'), items: S.state.proxyHosts,
    head: [t('col.domains'), t('col.destination'), t('col.ssl'), t('col.auth'), t('col.enabled')],
    row: (h) => `<td>${domainsCell(h)}</td><td class="text-secondary">${esc(h.scheme)}://${esc(h.forwardHost)}:${h.forwardPort}</td><td>${tlsBadge(h)}</td><td>${h.hasAuth ? '<span class="badge bg-blue-lt">Basic</span>' : ''}${h.advSite || h.advProxy ? ` <span class="badge bg-purple-lt">${t('proxy.badgeAdvanced')}</span>` : ''}${h.hasAuth || h.advSite || h.advProxy ? '' : '<span class="text-secondary">-</span>'}</td><td>${toggle(h.enabled, h.id)}</td>`,
    onAdd: () => edit(), onEdit: edit, endpoint: '/api/proxy-hosts', label: (h) => h.domains[0], importable: true, canEnable: true,
  });
}

function redirect(el) {
  const edit = (h = {}) => {
    const form = modal(h.id ? t('redirect.edit') : t('redirect.add'), `
      ${field(t('col.domains'), text('domains', (h.domains || []).join(', '), 'required'))}
      ${field(t('redirect.target'), text('target', h.target, 'required placeholder="https://example.org"'))}
      ${field(t('redirect.code'), `<select name="code" class="form-select">${options([301, 302, 307, 308].map((c) => [c, t('redirect.c' + c)]), h.code || 301)}</select>`)}
      ${check('preservePath', h.preservePath !== false, t('redirect.preservePath'))}
      <hr>${tlsFields(h)}
      ${check('enabled', h.enabled !== false, t('common.enabled'))}`,
      (f) => run(api(h.id ? 'PUT' : 'POST', `/api/redirect-hosts${h.id ? '/' + h.id : ''}`, formBody(f)), 'msg.saved'));
    bindTls(form);
  };
  listPage(el, {
    title: t('nav.redirect'), addLabel: t('redirect.add'), items: S.state.redirectHosts,
    head: [t('col.domains'), t('col.redirectTo'), t('col.ssl'), t('col.enabled')],
    row: (h) => `<td>${domainsCell(h)}</td><td class="text-secondary">${esc(h.target)} <span class="badge bg-secondary-lt">${h.code}</span></td><td>${tlsBadge(h)}</td><td>${toggle(h.enabled, h.id)}</td>`,
    onAdd: () => edit(), onEdit: edit, endpoint: '/api/redirect-hosts', label: (h) => h.domains[0], importable: true, canEnable: true,
  });
}

function dns(el) {
  const edit = (p = {}) => {
    const type = p.type || Object.keys(S.types)[0];
    const fieldsHtml = (tp) => S.types[tp].fields.map((f) => field(esc(fieldLabel(tp, f)),
      `<input type="${f.secret ? 'password' : 'text'}" name="cred_${f.key}" class="form-control" autocomplete="off"
        value="${esc(tp === p.type && !f.secret ? p.credentials?.[f.key] : '')}"
        placeholder="${f.secret && p.id && tp === p.type ? esc(t('proxy.keepBlank')) : ''}">`)).join('');
    const form = modal(p.id ? t('dns.edit') : t('dns.add'), `
      ${field(t('dns.name'), text('name', p.name, 'required'))}
      ${field(t('dns.type'), `<select name="type" class="form-select">${options(Object.entries(S.types).map(([k, v]) => [k, v.label]), type)}</select>`)}
      <div id="creds">${fieldsHtml(type)}</div>`,
      (f) => {
        const credentials = {};
        for (const fd of S.types[f.type.value].fields) credentials[fd.key] = f.elements['cred_' + fd.key].value;
        return run(api(p.id ? 'PUT' : 'POST', `/api/providers${p.id ? '/' + p.id : ''}`, { name: f.name.value, type: f.type.value, credentials }), 'msg.saved');
      });
    form.type.onchange = () => (form.querySelector('#creds').innerHTML = fieldsHtml(form.type.value));
  };
  listPage(el, {
    title: t('nav.dns'), addLabel: t('dns.add'), items: S.state.providers,
    head: [t('col.name'), t('col.provider'), t('col.inUse')],
    row: (p) => {
      const n = [...S.state.proxyHosts, ...S.state.redirectHosts].filter((h) => h.providerId === p.id).length;
      return `<td class="fw-bold">${esc(p.name)}</td><td>${esc(S.types[p.type]?.label)}</td><td class="text-secondary">${t('common.count', { n })}</td>`;
    },
    onAdd: () => edit(), onEdit: edit, endpoint: '/api/providers', label: (p) => p.name,
  });
}

function settings(el) {
  const s = S.state.settings;
  el.innerHTML = header(t('nav.settings')) + `<div class="row row-cards"><div class="col-lg-6">
    <form class="card" id="sf"><div class="card-header"><h3 class="card-title">ACME (Let's Encrypt)</h3></div><div class="card-body">
      ${field(t('settings.acmeEmail'), `<input type="email" name="acmeEmail" class="form-control" value="${esc(s.acmeEmail)}">`)}
      ${check('acmeStaging', s.acmeStaging, t('settings.staging'))}
    </div><div class="card-footer text-end"><button type="button" class="btn me-2" id="reload"><i class="ti ti-refresh me-1"></i>${t('settings.reload')}</button><button class="btn btn-primary">${t('common.save')}</button></div></form>
  </div><div class="col-lg-6">
    <form class="card" id="pf"><div class="card-header"><h3 class="card-title">${t('settings.passwordTitle')}</h3></div><div class="card-body">
      ${field(t('settings.currentPassword'), '<input type="password" name="current" class="form-control" required autocomplete="current-password">')}
      ${field(t('settings.newPassword'), '<input type="password" name="next" class="form-control" required minlength="8" autocomplete="new-password">')}
    </div><div class="card-footer text-end"><button class="btn btn-primary">${t('settings.change')}</button></div></form>
  </div></div>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await run(api('PUT', '/api/settings', { acmeEmail: f.acmeEmail.value, acmeStaging: f.acmeStaging.checked }), 'msg.saved'); refresh(); } catch {}
  };
  $('#reload').onclick = async () => { try { await run(api('POST', '/api/reload'), 'msg.reloaded'); } catch {} refresh(); };
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    try { await run(api('POST', '/api/password', { current: e.target.current.value, next: e.target.next.value }), 'msg.changed'); e.target.reset(); } catch {}
  };
}

initI18n().then(boot);

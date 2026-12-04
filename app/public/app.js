const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const S = { state: null, types: {}, page: 'dashboard' };

async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && url !== '/api/login') boot();
    throw new Error(j.error || r.statusText);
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

const run = (p, okMsg) => p.then((r) => (okMsg && toast(okMsg), r)).catch((e) => (toast(e.message, true), Promise.reject(e)));

// ---- modal (Tabler / Bootstrap) ----
function modal(title, html, onSubmit) {
  const el = document.createElement('div');
  el.className = 'modal modal-blur fade';
  el.tabIndex = -1;
  el.innerHTML = `<div class="modal-dialog modal-dialog-centered modal-dialog-scrollable modal-fullscreen-sm-down"><form class="modal-content">
    <div class="modal-header"><h5 class="modal-title">${title}</h5><button type="button" class="btn-close" data-bs-dismiss="modal"></button></div>
    <div class="modal-body">${html}</div>
    <div class="modal-footer"><button type="button" class="btn me-auto" data-bs-dismiss="modal">キャンセル</button><button class="btn btn-primary">保存</button></div>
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
      toast(err.message, true);
    }
  };
  m.show();
  return form;
}

// ---- boot / auth ----
async function boot() {
  const st = await fetch('/api/status').then((r) => r.json());
  if (st.setup) return authView(true);
  if (!st.authed) return authView(false);
  S.types = await api('GET', '/api/provider-types');
  await refresh();
}

function authView(setup) {
  $('#app').innerHTML = `
    <div class="page page-center"><div class="container container-tight py-4">
      <div class="text-center mb-4"><h1 class="navbar-brand-autodark"><i class="ti ti-server-bolt me-2"></i>Caddy UI</h1></div>
      <form class="card card-md"><div class="card-body">
        <h2 class="card-title text-center mb-4">${setup ? '管理者アカウントを作成' : 'ログイン'}</h2>
        <div class="mb-3"><label class="form-label">メールアドレス</label><input type="email" name="email" class="form-control" required autofocus></div>
        <div class="mb-3"><label class="form-label">パスワード${setup ? ' (8文字以上)' : ''}</label><input type="password" name="password" class="form-control" required minlength="${setup ? 8 : 1}"></div>
        <button class="btn btn-primary w-100">${setup ? '作成' : 'ログイン'}</button>
      </div></form>
    </div></div>`;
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
  dashboard: ['ダッシュボード', 'ti-dashboard'],
  proxy: ['プロキシホスト', 'ti-arrows-right-left'],
  redirect: ['リダイレクトホスト', 'ti-corner-up-right'],
  dns: ['DNSプロバイダ', 'ti-cloud-lock'],
  settings: ['設定', 'ti-settings'],
};

function render() {
  const st = S.state;
  $('#app').innerHTML = `
    <div class="page">
      <header class="navbar navbar-expand-md d-print-none"><div class="container-xl">
        <button class="navbar-toggler" type="button" data-bs-toggle="collapse" data-bs-target="#navMenu" aria-label="メニュー"><span class="navbar-toggler-icon"></span></button>
        <h1 class="navbar-brand pe-0 pe-md-3"><i class="ti ti-server-bolt me-2"></i>Caddy UI</h1>
        <div class="collapse navbar-collapse" id="navMenu">
          <ul class="navbar-nav me-auto">${Object.entries(PAGES).map(([k, [label, icon]]) =>
            `<li class="nav-item"><a class="nav-link ${k === S.page ? 'active' : ''}" role="button" data-p="${k}"><i class="ti ${icon} me-1"></i>${label}</a></li>`).join('')}</ul>
          <div class="navbar-nav flex-md-row align-items-md-center gap-2 py-2 py-md-0">
            <span class="text-secondary text-truncate user-email">${esc(st.user.email)}</span>
            <button class="btn btn-sm" id="logout"><i class="ti ti-logout me-1"></i>ログアウト</button>
          </div>
        </div>
      </div></header>
      <div class="page-wrapper"><div class="page-body"><div class="container-xl">
        ${st.caddy.ok ? '' : `<div class="alert alert-danger"><i class="ti ti-alert-triangle me-2"></i>Caddyに設定を反映できていません: ${esc(st.caddy.error)}</div>`}
        <div id="page"></div>
      </div></div></div>
    </div>`;
  document.querySelectorAll('[data-p]').forEach((a) => (a.onclick = () => ((S.page = a.dataset.p), render())));
  $('#logout').onclick = async () => (await api('POST', '/api/logout'), boot());
  ({ dashboard, proxy, redirect, dns, settings })[S.page]($('#page'));
}

const header = (title, btn = '') => `<div class="page-header mt-0 mb-3"><div class="d-flex align-items-center flex-wrap gap-2"><h2 class="page-title">${title}</h2><div class="ms-auto">${btn}</div></div></div>`;

const tlsBadge = (h) => {
  const p = S.state.providers.find((x) => x.id === h.providerId);
  if (h.tls === 'none') return '<span class="badge bg-secondary-lt">HTTPのみ</span>';
  if (h.tls === 'dns') return `<span class="badge bg-green-lt"><i class="ti ti-lock me-1"></i>DNS: ${esc(p?.name ?? '?')}</span>`;
  return '<span class="badge bg-green-lt"><i class="ti ti-lock me-1"></i>自動 (HTTP)</span>';
};

const toggle = (checked, id) => `<label class="form-check form-switch m-0"><input class="form-check-input" type="checkbox" data-toggle="${id}" ${checked ? 'checked' : ''}></label>`;
const domainsCell = (h) => h.domains.map((d) => `<div class="fw-bold">${esc(d)}</div>`).join('');

function listPage(el, { title, addLabel, items, head, row, onAdd, onEdit, endpoint, label }) {
  el.innerHTML = header(title, `<button class="btn btn-primary" id="add"><i class="ti ti-plus me-1"></i>${addLabel}</button>`) + `
    <div class="card">${items.length
      ? `<div class="table-responsive"><table class="table table-vcenter card-table table-stack"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}<th class="w-1"></th></tr></thead><tbody>${items
          .map((h) => `<tr>${row(h)}<td class="text-nowrap"><button class="btn btn-sm btn-icon" title="編集" data-edit="${h.id}"><i class="ti ti-pencil"></i></button> <button class="btn btn-sm btn-icon btn-outline-danger" title="削除" data-del="${h.id}"><i class="ti ti-trash"></i></button></td></tr>`)
          .join('')}</tbody></table></div>`
      : '<div class="empty"><p class="empty-title">まだ登録がありません</p></div>'}</div>`;
  el.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => head[i] && td.setAttribute('data-label', head[i])));
  $('#add').onclick = () => onAdd();
  el.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => onEdit(items.find((x) => x.id === b.dataset.edit))));
  el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
    const h = items.find((x) => x.id === b.dataset.del);
    if (!confirm(`${label(h)}を削除しますか?`)) return;
    try { await run(api('DELETE', `${endpoint}/${h.id}`), '削除しました'); refresh(); } catch {}
  }));
  el.querySelectorAll('[data-toggle]').forEach((c) => (c.onchange = async () => {
    const h = items.find((x) => x.id === c.dataset.toggle);
    try { await run(api('PUT', `${endpoint}/${h.id}`, { ...h, enabled: c.checked })); } catch {}
    refresh();
  }));
}

// ---- form helpers ----
const field = (label, input, hint = '') => `<div class="mb-3"><label class="form-label">${label}</label>${input}${hint ? `<small class="form-hint">${hint}</small>` : ''}</div>`;
const text = (name, v, extra = '') => `<input type="text" name="${name}" class="form-control" value="${esc(v)}" ${extra}>`;
const check = (name, on, label) => `<label class="form-check mb-2"><input class="form-check-input" type="checkbox" name="${name}" ${on ? 'checked' : ''}><span class="form-check-label">${label}</span></label>`;
const options = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('');

function tlsFields(h = {}) {
  const provs = S.state.providers;
  return field('SSL証明書', `<select name="tls" class="form-select">${options([
    ['auto', '自動取得 (HTTPチャレンジ)'], ['dns', '自動取得 (DNSチャレンジ / ワイルドカード対応)'], ['none', '使用しない (HTTPのみ)'],
  ], h.tls || 'auto')}</select>`) +
    `<div id="provRow" class="${h.tls === 'dns' ? '' : 'd-none'}">` +
    field('DNSプロバイダ', `<select name="providerId" class="form-select">${options(provs.map((p) => [p.id, `${p.name} (${S.types[p.type]?.label})`]), h.providerId)}</select>`,
      provs.length ? '' : '先に「DNSプロバイダ」を登録してください') + '</div>';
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
  el.innerHTML = header('ダッシュボード') + `<div class="row row-deck row-cards">
    ${stat(st.proxyHosts.length, 'プロキシホスト', 'ti-arrows-right-left')}
    ${stat(st.redirectHosts.length, 'リダイレクトホスト', 'ti-corner-up-right')}
    ${stat(st.providers.length, 'DNSプロバイダ', 'ti-cloud-lock')}
    ${stat(st.caddy.ok ? '<span class="text-green">正常</span>' : '<span class="text-red">異常</span>', 'Caddy接続', 'ti-plug-connected')}
  </div>`;
}

function proxy(el) {
  const edit = (h = {}) => {
    const form = modal(h.id ? 'プロキシホストを編集' : 'プロキシホストを追加', `
      ${field('ドメイン', text('domains', (h.domains || []).join(', '), 'required placeholder="app.example.com, *.example.com"'), 'カンマ区切りで複数指定できます')}
      <div class="row">
        <div class="col-4 col-sm-3">${field('スキーム', `<select name="scheme" class="form-select">${options([['http', 'http'], ['https', 'https']], h.scheme)}</select>`)}</div>
        <div class="col-8 col-sm-6">${field('転送先ホスト', text('forwardHost', h.forwardHost, 'required placeholder="192.168.1.10 / コンテナ名"'))}</div>
        <div class="col-12 col-sm-3">${field('ポート', `<input type="number" name="forwardPort" class="form-control" value="${esc(h.forwardPort)}" min="1" max="65535" required>`)}</div>
      </div>
      ${check('skipVerify', h.skipVerify, '転送先のTLS証明書を検証しない (https時)')}
      <hr>${tlsFields(h)}<hr>
      ${field('Basic認証ユーザー名 (任意)', text('authUser', h.authUser, 'autocomplete="off"'))}
      ${field('Basic認証パスワード', `<input type="password" name="authPassword" class="form-control" autocomplete="new-password" placeholder="${h.hasAuth ? '変更しない場合は空欄' : ''}">`)}
      ${check('enabled', h.enabled !== false, '有効')}`,
      (f) => run(api(h.id ? 'PUT' : 'POST', `/api/proxy-hosts${h.id ? '/' + h.id : ''}`, formBody(f)), '保存しました'));
    bindTls(form);
  };
  listPage(el, {
    title: 'プロキシホスト', addLabel: 'プロキシホストを追加', items: S.state.proxyHosts,
    head: ['ドメイン', '転送先', 'SSL', '認証', '有効'],
    row: (h) => `<td>${domainsCell(h)}</td><td class="text-secondary">${esc(h.scheme)}://${esc(h.forwardHost)}:${h.forwardPort}</td><td>${tlsBadge(h)}</td><td>${h.hasAuth ? '<span class="badge bg-blue-lt">Basic</span>' : '<span class="text-secondary">-</span>'}</td><td>${toggle(h.enabled, h.id)}</td>`,
    onAdd: () => edit(), onEdit: edit, endpoint: '/api/proxy-hosts', label: (h) => h.domains[0],
  });
}

function redirect(el) {
  const edit = (h = {}) => {
    const form = modal(h.id ? 'リダイレクトホストを編集' : 'リダイレクトホストを追加', `
      ${field('ドメイン', text('domains', (h.domains || []).join(', '), 'required'))}
      ${field('リダイレクト先URL', text('target', h.target, 'required placeholder="https://example.org"'))}
      ${field('ステータスコード', `<select name="code" class="form-select">${options([[301, '301 恒久的'], [302, '302 一時的'], [307, '307 一時的 (メソッド維持)'], [308, '308 恒久的 (メソッド維持)']], h.code || 301)}</select>`)}
      ${check('preservePath', h.preservePath !== false, 'パスとクエリを引き継ぐ')}
      <hr>${tlsFields(h)}
      ${check('enabled', h.enabled !== false, '有効')}`,
      (f) => run(api(h.id ? 'PUT' : 'POST', `/api/redirect-hosts${h.id ? '/' + h.id : ''}`, formBody(f)), '保存しました'));
    bindTls(form);
  };
  listPage(el, {
    title: 'リダイレクトホスト', addLabel: 'リダイレクトホストを追加', items: S.state.redirectHosts,
    head: ['ドメイン', 'リダイレクト先', 'SSL', '有効'],
    row: (h) => `<td>${domainsCell(h)}</td><td class="text-secondary">${esc(h.target)} <span class="badge bg-secondary-lt">${h.code}</span></td><td>${tlsBadge(h)}</td><td>${toggle(h.enabled, h.id)}</td>`,
    onAdd: () => edit(), onEdit: edit, endpoint: '/api/redirect-hosts', label: (h) => h.domains[0],
  });
}

function dns(el) {
  const edit = (p = {}) => {
    const type = p.type || Object.keys(S.types)[0];
    const fieldsHtml = (t) => S.types[t].fields.map((f) => field(esc(f.label),
      `<input type="${f.secret ? 'password' : 'text'}" name="cred_${f.key}" class="form-control" autocomplete="off"
        value="${esc(t === p.type && !f.secret ? p.credentials?.[f.key] : '')}"
        placeholder="${f.secret && p.id && t === p.type ? '変更しない場合は空欄' : ''}">`)).join('');
    const form = modal(p.id ? 'DNSプロバイダを編集' : 'DNSプロバイダを追加', `
      ${field('名前', text('name', p.name, 'required'))}
      ${field('プロバイダ', `<select name="type" class="form-select">${options(Object.entries(S.types).map(([k, v]) => [k, v.label]), type)}</select>`)}
      <div id="creds">${fieldsHtml(type)}</div>`,
      (f) => {
        const credentials = {};
        for (const t of S.types[f.type.value].fields) credentials[t.key] = f.elements['cred_' + t.key].value;
        return run(api(p.id ? 'PUT' : 'POST', `/api/providers${p.id ? '/' + p.id : ''}`, { name: f.name.value, type: f.type.value, credentials }), '保存しました');
      });
    form.type.onchange = () => (form.querySelector('#creds').innerHTML = fieldsHtml(form.type.value));
  };
  listPage(el, {
    title: 'DNSプロバイダ', addLabel: 'DNSプロバイダを追加', items: S.state.providers,
    head: ['名前', 'プロバイダ', '使用中'],
    row: (p) => {
      const n = [...S.state.proxyHosts, ...S.state.redirectHosts].filter((h) => h.providerId === p.id).length;
      return `<td class="fw-bold">${esc(p.name)}</td><td>${esc(S.types[p.type]?.label)}</td><td class="text-secondary">${n}件</td>`;
    },
    onAdd: () => edit(), onEdit: edit, endpoint: '/api/providers', label: (p) => p.name,
  });
}

function settings(el) {
  const s = S.state.settings;
  el.innerHTML = header('設定') + `<div class="row row-cards"><div class="col-lg-6">
    <form class="card" id="sf"><div class="card-header"><h3 class="card-title">ACME (Let's Encrypt)</h3></div><div class="card-body">
      ${field('証明書通知用メールアドレス', `<input type="email" name="acmeEmail" class="form-control" value="${esc(s.acmeEmail)}">`)}
      ${check('acmeStaging', s.acmeStaging, 'ステージング環境を使用 (テスト用・証明書は信頼されません)')}
    </div><div class="card-footer text-end"><button type="button" class="btn me-2" id="reload"><i class="ti ti-refresh me-1"></i>Caddyへ再反映</button><button class="btn btn-primary">保存</button></div></form>
  </div><div class="col-lg-6">
    <form class="card" id="pf"><div class="card-header"><h3 class="card-title">パスワード変更</h3></div><div class="card-body">
      ${field('現在のパスワード', '<input type="password" name="current" class="form-control" required autocomplete="current-password">')}
      ${field('新しいパスワード (8文字以上)', '<input type="password" name="next" class="form-control" required minlength="8" autocomplete="new-password">')}
    </div><div class="card-footer text-end"><button class="btn btn-primary">変更</button></div></form>
  </div></div>`;
  $('#sf').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    try { await run(api('PUT', '/api/settings', { acmeEmail: f.acmeEmail.value, acmeStaging: f.acmeStaging.checked }), '保存しました'); refresh(); } catch {}
  };
  $('#reload').onclick = async () => { try { await run(api('POST', '/api/reload'), '再反映しました'); } catch {} refresh(); };
  $('#pf').onsubmit = async (e) => {
    e.preventDefault();
    try { await run(api('POST', '/api/password', { current: e.target.current.value, next: e.target.next.value }), '変更しました'); e.target.reset(); } catch {}
  };
}

boot();

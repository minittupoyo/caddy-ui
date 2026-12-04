import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildConfig, PROVIDER_TYPES } from './caddy-config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const CADDY_ADMIN = process.env.CADDY_ADMIN || 'http://caddy:2019';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
const SESSION_TTL = 7 * 24 * 3600 * 1000;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (m) => new HttpError(400, m);

// ---- storage ----
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = fs.existsSync(DB_FILE)
  ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
  : {
      secret: crypto.randomBytes(32).toString('hex'),
      users: [],
      settings: { acmeEmail: '', acmeStaging: false },
      providers: [],
      proxyHosts: [],
      redirectHosts: [],
    };

function save() {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
}
save();

// ---- caddy ----
const caddyStatus = { ok: false, error: 'not applied yet' };

async function applyConfig() {
  let res;
  try {
    res = await fetch(`${CADDY_ADMIN}/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CADDY_ADMIN },
      body: JSON.stringify(buildConfig(db, CADDY_ADMIN)),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    Object.assign(caddyStatus, { ok: false, error: `Caddyに接続できません: ${e.message}` });
    return;
  }
  if (!res.ok) {
    const msg = (await res.text()).trim();
    throw bad(`Caddyが設定を拒否しました: ${msg}`);
  }
  Object.assign(caddyStatus, { ok: true, error: null });
}

// Caddyが拒否した場合は変更を巻き戻す
async function mutate(fn) {
  const snap = structuredClone(db);
  try {
    const result = fn();
    await applyConfig();
    save();
    return result;
  } catch (e) {
    db = snap;
    throw e;
  }
}

// ---- auth ----
const sign = (v) => crypto.createHmac('sha256', db.secret).update(v).digest('hex');

function makeSession(userId) {
  const body = `${userId}.${Date.now() + SESSION_TTL}`;
  return `${body}.${sign(body)}`;
}

function readSession(req) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [userId, exp, mac] = m[1].split('.');
  const expected = sign(`${userId}.${exp}`);
  if (!mac || mac.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  if (Number(exp) < Date.now()) return null;
  return db.users.find((u) => u.id === userId) ?? null;
}

function setCookie(res, value, maxAge) {
  res.setHeader(
    'Set-Cookie',
    `sid=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`,
  );
}

const DUMMY_HASH = bcrypt.hashSync('dummy', 12);
const fails = new Map();
function checkRate(ip) {
  const now = Date.now();
  const list = (fails.get(ip) ?? []).filter((t) => now - t < 15 * 60 * 1000);
  fails.set(ip, list);
  if (list.length >= 10) throw new HttpError(429, 'ログイン試行が多すぎます。しばらくしてから再試行してください');
  return list;
}

// ---- validation ----
const DOMAIN_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

function parseDomains(v, selfId) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/))
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!list.length) throw bad('ドメインを入力してください');
  for (const d of list) if (!DOMAIN_RE.test(d)) throw bad(`無効なドメイン: ${d}`);
  const used = new Set(
    [...db.proxyHosts, ...db.redirectHosts].filter((h) => h.id !== selfId).flatMap((h) => h.domains),
  );
  for (const d of list) if (used.has(d)) throw bad(`ドメインは既に使用されています: ${d}`);
  return [...new Set(list)];
}

function parseTls(body, domains) {
  const tls = ['auto', 'dns', 'none'].includes(body.tls) ? body.tls : 'auto';
  let providerId = null;
  if (tls === 'dns') {
    providerId = body.providerId;
    if (!db.providers.some((p) => p.id === providerId)) throw bad('DNSプロバイダを選択してください');
  } else if (domains.some((d) => d.startsWith('*.'))) {
    throw bad('ワイルドカードドメインにはDNSチャレンジが必要です');
  }
  return { tls, providerId };
}

function parseProxyHost(body, existing) {
  const id = existing?.id ?? crypto.randomUUID();
  const domains = parseDomains(body.domains, id);
  const forwardHost = String(body.forwardHost || '').trim();
  if (!/^[\w.-]+$/.test(forwardHost)) throw bad('転送先ホストが不正です');
  const forwardPort = Number(body.forwardPort);
  if (!Number.isInteger(forwardPort) || forwardPort < 1 || forwardPort > 65535) throw bad('ポート番号が不正です');

  const authUser = String(body.authUser || '').trim();
  let authHash = null;
  if (authUser) {
    if (/[:\s]/.test(authUser)) throw bad('認証ユーザー名に空白や:は使用できません');
    if (body.authPassword) authHash = bcrypt.hashSync(String(body.authPassword), 10);
    else if (existing?.authHash) authHash = existing.authHash;
    else throw bad('Basic認証のパスワードを入力してください');
  }

  return {
    id,
    enabled: body.enabled !== false,
    domains,
    scheme: body.scheme === 'https' ? 'https' : 'http',
    forwardHost,
    forwardPort,
    skipVerify: !!body.skipVerify,
    authUser: authUser || null,
    authHash,
    ...parseTls(body, domains),
  };
}

function parseRedirectHost(body, existing) {
  const id = existing?.id ?? crypto.randomUUID();
  const domains = parseDomains(body.domains, id);
  let target;
  try {
    target = new URL(String(body.target || '').trim());
    if (!['http:', 'https:'].includes(target.protocol)) throw 0;
  } catch {
    throw bad('リダイレクト先はhttp(s)のURLで指定してください');
  }
  const code = [301, 302, 307, 308].includes(Number(body.code)) ? Number(body.code) : 301;
  return {
    id,
    enabled: body.enabled !== false,
    domains,
    target: target.href.replace(/\/$/, ''),
    code,
    preservePath: body.preservePath !== false,
    ...parseTls(body, domains),
  };
}

function parseProvider(body, existing) {
  const type = PROVIDER_TYPES[body.type];
  if (!type) throw bad('未対応のプロバイダです');
  const name = String(body.name || '').trim();
  if (!name) throw bad('名前を入力してください');
  const credentials = {};
  for (const f of type.fields) {
    let v = String(body.credentials?.[f.key] ?? '').trim();
    if (!v && existing?.type === body.type) v = existing.credentials[f.key] ?? '';
    if (!v && !f.optional) throw bad(`${f.label}を入力してください`);
    if (v) credentials[f.key] = v;
  }
  return { id: existing?.id ?? crypto.randomUUID(), name, type: body.type, credentials };
}

// ---- views (秘匿情報を除去) ----
const viewProxy = ({ authHash, ...h }) => ({ ...h, hasAuth: !!authHash });
const viewProvider = (p) => ({
  id: p.id,
  name: p.name,
  type: p.type,
  credentials: Object.fromEntries(
    PROVIDER_TYPES[p.type].fields.map((f) => [f.key, f.secret ? '' : (p.credentials[f.key] ?? '')]),
  ),
});

// ---- app ----
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use('/vendor/tabler', express.static(path.join(__dirname, 'node_modules/@tabler/core/dist'), { index: false }));
app.use('/vendor/icons', express.static(path.join(__dirname, 'node_modules/@tabler/icons-webfont/dist'), { index: false }));
app.use('/vendor/font', express.static(path.join(__dirname, 'node_modules/@fontsource-variable/noto-sans-jp'), { index: false, maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public')));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const api = express.Router();
app.use('/api', api);

api.get('/status', (req, res) => {
  res.json({ setup: db.users.length === 0, authed: !!readSession(req) });
});

api.post(
  '/setup',
  wrap(async (req, res) => {
    if (db.users.length) throw new HttpError(403, '既にセットアップ済みです');
    const { email, password } = req.body;
    if (!email || !password || String(password).length < 8) throw bad('メールアドレスと8文字以上のパスワードが必要です');
    const user = { id: crypto.randomUUID(), email: String(email).trim(), hash: await bcrypt.hash(String(password), 12) };
    db.users.push(user);
    save();
    setCookie(res, makeSession(user.id), SESSION_TTL / 1000);
    res.json({ ok: true });
  }),
);

api.post(
  '/login',
  wrap(async (req, res) => {
    const list = checkRate(req.ip);
    const user = db.users.find((u) => u.email === String(req.body.email || '').trim());
    const ok = await bcrypt.compare(String(req.body.password || ''), user?.hash ?? DUMMY_HASH);
    if (!user || !ok) {
      list.push(Date.now());
      throw new HttpError(401, 'メールアドレスまたはパスワードが違います');
    }
    setCookie(res, makeSession(user.id), SESSION_TTL / 1000);
    res.json({ ok: true });
  }),
);

api.post('/logout', (req, res) => {
  setCookie(res, '', 0);
  res.json({ ok: true });
});

api.use((req, res, next) => {
  req.user = readSession(req);
  if (!req.user) return res.status(401).json({ error: '認証が必要です' });
  next();
});

api.get('/provider-types', (req, res) => res.json(PROVIDER_TYPES));

api.get('/state', (req, res) => {
  res.json({
    user: { email: req.user.email },
    settings: db.settings,
    providers: db.providers.map(viewProvider),
    proxyHosts: db.proxyHosts.map(viewProxy),
    redirectHosts: db.redirectHosts,
    caddy: caddyStatus,
  });
});

function crud(route, key, parse, view = (x) => x, guardDelete) {
  api.post(
    `/${route}`,
    wrap(async (req, res) => {
      const item = await mutate(() => {
        const it = parse(req.body, null);
        db[key].push(it);
        return it;
      });
      res.json(view(item));
    }),
  );
  api.put(
    `/${route}/:id`,
    wrap(async (req, res) => {
      const item = await mutate(() => {
        const i = db[key].findIndex((x) => x.id === req.params.id);
        if (i < 0) throw new HttpError(404, '見つかりません');
        db[key][i] = parse(req.body, db[key][i]);
        return db[key][i];
      });
      res.json(view(item));
    }),
  );
  api.delete(
    `/${route}/:id`,
    wrap(async (req, res) => {
      await mutate(() => {
        guardDelete?.(req.params.id);
        const i = db[key].findIndex((x) => x.id === req.params.id);
        if (i < 0) throw new HttpError(404, '見つかりません');
        db[key].splice(i, 1);
      });
      res.json({ ok: true });
    }),
  );
}

crud('proxy-hosts', 'proxyHosts', parseProxyHost, viewProxy);
crud('redirect-hosts', 'redirectHosts', parseRedirectHost);
crud('providers', 'providers', parseProvider, viewProvider, (id) => {
  if ([...db.proxyHosts, ...db.redirectHosts].some((h) => h.providerId === id)) {
    throw bad('このプロバイダを使用しているホストがあります');
  }
});

api.put(
  '/settings',
  wrap(async (req, res) => {
    const email = String(req.body.acmeEmail || '').trim();
    if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) throw bad('メールアドレスが不正です');
    await mutate(() => {
      db.settings = { acmeEmail: email, acmeStaging: !!req.body.acmeStaging };
    });
    res.json(db.settings);
  }),
);

api.post(
  '/password',
  wrap(async (req, res) => {
    const { current, next } = req.body;
    if (!(await bcrypt.compare(String(current || ''), req.user.hash))) throw bad('現在のパスワードが違います');
    if (String(next || '').length < 8) throw bad('新しいパスワードは8文字以上にしてください');
    req.user.hash = await bcrypt.hash(String(next), 12);
    save();
    res.json({ ok: true });
  }),
);

api.post(
  '/reload',
  wrap(async (req, res) => {
    await applyConfig();
    res.json(caddyStatus);
  }),
);

app.use('/api', (err, req, res, next) => {
  if (!(err instanceof HttpError)) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : '内部エラー' });
});

// 起動時にCaddyへ反映(Caddy起動待ちのためリトライ)
(async () => {
  for (let i = 0; i < 30; i++) {
    try {
      await applyConfig();
    } catch (e) {
      console.error(e.message);
    }
    if (caddyStatus.ok) return console.log('Caddy config applied');
    await new Promise((r) => setTimeout(r, 2000));
  }
})();

app.listen(3000, () => console.log('caddy-ui listening on :3000'));

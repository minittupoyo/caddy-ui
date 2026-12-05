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

// messageはクライアントが翻訳するキー
class HttpError extends Error {
  constructor(status, key, params = {}) {
    super(key);
    this.status = status;
    this.params = params;
  }
}
const bad = (key, params) => new HttpError(400, key, params);

// ---- storage ----
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

// DNS認証情報は保存時のみAES-256-GCMで暗号化する(鍵はdb.jsonとは別ファイル、またはDB_ENCRYPTION_KEY)
const KEY_FILE = path.join(DATA_DIR, 'secret.key');
function loadKey() {
  if (process.env.DB_ENCRYPTION_KEY) return crypto.createHash('sha256').update(process.env.DB_ENCRYPTION_KEY).digest();
  if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'hex');
}
const KEY = loadKey();
const ENC_PREFIX = 'enc:v1:';

function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ENC_PREFIX + [iv, c.getAuthTag(), ct].map((b) => b.toString('base64')).join(':');
}

// 平文(旧形式)はそのまま返し、次回のsaveで暗号化される
function decrypt(v) {
  if (!v.startsWith(ENC_PREFIX)) return v;
  const [iv, tag, ct] = v.slice(ENC_PREFIX.length).split(':').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
}

const mapCreds = (p, fn) => ({
  ...p,
  credentials: Object.fromEntries(Object.entries(p.credentials).map(([k, v]) => [k, fn(v)])),
});

let db = fs.existsSync(DB_FILE)
  ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
  : { users: [], settings: { acmeEmail: '', acmeStaging: false }, providers: [], proxyHosts: [], redirectHosts: [] };

// セッションはdbのロールバック対象外にするため別管理(sha256(sid)で保存)
let sessions = db.sessions ?? {};
delete db.sessions;
delete db.secret;
for (const h of db.proxyHosts) {
  h.advSite ??= '';
  h.advProxy ??= '';
}

try {
  db.providers = db.providers.map((p) => mapCreds(p, decrypt));
} catch {
  console.error('Failed to decrypt DNS credentials: check secret.key / DB_ENCRYPTION_KEY');
  process.exit(1);
}

function save() {
  const out = { ...db, providers: db.providers.map((p) => mapCreds(p, encrypt)), sessions };
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DB_FILE);
}
save();

// 初回セットアップは、ログに出力するトークンを知る人だけが実行できる
const SETUP_TOKEN = db.users.length ? null : process.env.SETUP_TOKEN || crypto.randomBytes(18).toString('base64url');
if (SETUP_TOKEN) console.log(`Setup token: ${SETUP_TOKEN}`);

// ---- caddy ----
const caddyStatus = { ok: false, error: 'caddy.notApplied', params: {} };

const MAX_ADV = 10000;
const ALLOWED_HANDLERS = new Set(['reverse_proxy', 'headers', 'encode', 'request_body', 'rewrite', 'static_response', 'subroute', 'vars', 'map', 'error', 'authentication']);
const FORBIDDEN_TEXT = /^\s*import\b|\{\$|\{(env|file|system)\./im;

function checkAdvText(text) {
  if (text.length > MAX_ADV) throw bad('err.advTooLong');
  if (FORBIDDEN_TEXT.test(text)) throw bad('err.caddyfileForbidden');
  return text;
}

// 生成したCaddyfile上の行番号を、入力欄ごとの行番号に直す
function locateError(msg, siteLines, proxyLines) {
  return msg.replace(/Caddyfile:(\d+)/, (_, n) => {
    const line = Number(n);
    if (line >= 2 && line < 2 + siteLines) return `site:${line - 1}`;
    if (line >= 3 + siteLines && line < 3 + siteLines + proxyLines) return `proxy:${line - 2 - siteLines}`;
    return 'Caddyfile';
  });
}

const walk = (node, fn) => {
  if (Array.isArray(node)) node.forEach((n) => walk(n, fn));
  else if (node && typeof node === 'object') {
    fn(node);
    Object.values(node).forEach((n) => walk(n, fn));
  }
};

// CaddyのadapterでCaddyfileをJSONに変換する
async function adaptCaddyfile(src, fmtDetail = (d) => d) {
  const res = await fetch(`${CADDY_ADMIN}/adapt`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/caddyfile', Origin: CADDY_ADMIN },
    body: src,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const detail = (await res.json().catch(() => ({}))).error ?? res.statusText;
    throw bad('err.caddyfileInvalid', { detail: fmtDetail(detail.replace(/^adapting config using caddyfile adapter: /, '')) });
  }
  return (await res.json()).result;
}

// 詳細設定(Caddyfile)をCaddyのadapterでJSONハンドラーに変換する
async function adaptHost(h) {
  const siteLines = h.advSite.split('\n').length;
  const proxyLines = h.advProxy.split('\n').length;
  const src = `:80 {\n${h.advSite}\nreverse_proxy ${h.scheme}://${h.forwardHost}:${h.forwardPort} {\n${h.advProxy}\n}\n}\n`;
  const result = await adaptCaddyfile(src, (d) => locateError(d, siteLines, proxyLines));
  const servers = Object.values(result.apps?.http?.servers ?? {});
  const server = servers[0];
  const extra = server ? Object.keys(server).filter((k) => !['listen', 'routes'].includes(k)) : [];
  if (servers.length !== 1 || Object.keys(result.apps).length !== 1 || extra.length || server.routes?.length !== 1) {
    throw bad('err.caddyfileUnsupported');
  }
  const handlers = server.routes[0].handle;
  walk(handlers, (o) => {
    if (typeof o.handler === 'string' && !ALLOWED_HANDLERS.has(o.handler)) throw bad('err.caddyfileHandlerDenied', { handler: o.handler });
  });
  if (FORBIDDEN_TEXT.test(JSON.stringify(handlers))) throw bad('err.caddyfileForbidden');
  if (h.skipVerify && h.scheme === 'https') {
    walk(handlers, (o) => {
      if (o.handler !== 'reverse_proxy') return;
      o.transport = { protocol: 'http', ...o.transport, tls: { ...o.transport?.tls, insecure_skip_verify: true } };
    });
  }
  return handlers;
}

async function applyConfig() {
  let config;
  try {
    const advanced = db.proxyHosts.filter((h) => h.advSite || h.advProxy);
    const adapted = new Map(await Promise.all(advanced.map(async (h) => [h.id, await adaptHost(h)])));
    config = buildConfig(db, CADDY_ADMIN, adapted);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    Object.assign(caddyStatus, { ok: false, error: 'caddy.unreachable', params: { detail: e.message } });
    return;
  }
  let res;
  try {
    res = await fetch(`${CADDY_ADMIN}/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CADDY_ADMIN },
      body: JSON.stringify(config),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    Object.assign(caddyStatus, { ok: false, error: 'caddy.unreachable', params: { detail: e.message } });
    return;
  }
  if (!res.ok) {
    const msg = (await res.text()).trim();
    throw bad('err.caddyRejected', { detail: msg });
  }
  Object.assign(caddyStatus, { ok: true, error: null, params: {} });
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
const COOKIE_NAME = COOKIE_SECURE ? '__Host-sid' : 'sid';
const hashSid = (sid) => crypto.createHash('sha256').update(sid).digest('hex');

function createSession(userId) {
  const now = Date.now();
  for (const [h, s] of Object.entries(sessions)) if (s.exp < now) delete sessions[h];
  const sid = crypto.randomBytes(32).toString('base64url');
  sessions[hashSid(sid)] = { userId, exp: now + SESSION_TTL };
  save();
  return sid;
}

function readSession(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`).exec(req.headers.cookie || '');
  if (!m) return null;
  const hash = hashSid(m[1]);
  const s = sessions[hash];
  if (!s || s.exp < Date.now()) return null;
  const user = db.users.find((u) => u.id === s.userId);
  return user ? { user, hash } : null;
}

function setCookie(res, value, maxAge) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`,
  );
}

const DUMMY_HASH = bcrypt.hashSync('dummy', 12);

function limiter(max, windowMs) {
  const hits = new Map();
  const live = (key) => {
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    list.length ? hits.set(key, list) : hits.delete(key);
    return list;
  };
  setInterval(() => [...hits.keys()].forEach(live), windowMs).unref();
  return {
    check(key) {
      if (live(key).length >= max) throw new HttpError(429, 'err.tooManyAttempts');
    },
    fail(key) {
      const list = live(key);
      list.push(Date.now());
      hits.set(key, list);
    },
    reset: (key) => hits.delete(key),
  };
}
const WINDOW = 15 * 60 * 1000;
const loginByIp = limiter(10, WINDOW);
const loginByUser = limiter(5, WINDOW);
const setupByIp = limiter(10, WINDOW);
const passwordByUser = limiter(5, WINDOW);

// ---- validation ----
const DOMAIN_RE = /^(\*\.)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

function parseDomains(v, selfId) {
  const list = (Array.isArray(v) ? v : String(v || '').split(/[\s,]+/))
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!list.length) throw bad('err.domainRequired');
  for (const d of list) if (!DOMAIN_RE.test(d)) throw bad('err.domainInvalid', { domain: d });
  const used = new Set(
    [...db.proxyHosts, ...db.redirectHosts].filter((h) => h.id !== selfId).flatMap((h) => h.domains),
  );
  for (const d of list) if (used.has(d)) throw bad('err.domainInUse', { domain: d });
  return [...new Set(list)];
}

function parseTls(body, domains) {
  const tls = ['auto', 'dns', 'none'].includes(body.tls) ? body.tls : 'auto';
  let providerId = null;
  if (tls === 'dns') {
    providerId = body.providerId;
    if (!db.providers.some((p) => p.id === providerId)) throw bad('err.providerRequired');
  } else if (domains.some((d) => d.startsWith('*.'))) {
    throw bad('err.wildcardNeedsDns');
  }
  return { tls, providerId };
}

function parseProxyHost(body, existing) {
  const id = existing?.id ?? crypto.randomUUID();
  const domains = parseDomains(body.domains, id);
  const forwardHost = String(body.forwardHost || '').trim();
  if (!/^[\w.-]+$/.test(forwardHost)) throw bad('err.forwardHostInvalid');
  const forwardPort = Number(body.forwardPort);
  if (!Number.isInteger(forwardPort) || forwardPort < 1 || forwardPort > 65535) throw bad('err.portInvalid');

  const authUser = String(body.authUser || '').trim();
  let authHash = null;
  if (authUser) {
    if (/[:\s]/.test(authUser)) throw bad('err.authUserInvalid');
    if (body.authPassword) authHash = bcrypt.hashSync(String(body.authPassword), 10);
    else if (existing?.authHash) authHash = existing.authHash;
    else throw bad('err.authPasswordRequired');
  }

  return {
    id,
    enabled: body.enabled !== false,
    domains,
    scheme: body.scheme === 'https' ? 'https' : 'http',
    forwardHost,
    forwardPort,
    skipVerify: !!body.skipVerify,
    advSite: checkAdvText(String(body.advSite ?? '').trim()),
    advProxy: checkAdvText(String(body.advProxy ?? '').trim()),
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
    const raw = String(body.target || '').trim();
    if (/[{}]/.test(raw)) throw 0; // Caddyのプレースホルダ展開を防ぐ
    target = new URL(raw);
    if (!['http:', 'https:'].includes(target.protocol)) throw 0;
  } catch {
    throw bad('err.redirectUrlInvalid');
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
  if (!type) throw bad('err.providerTypeUnsupported');
  const name = String(body.name || '').trim();
  if (!name) throw bad('err.nameRequired');
  const credentials = {};
  for (const f of type.fields) {
    let v = String(body.credentials?.[f.key] ?? '').trim();
    if (!v && existing?.type === body.type) v = existing.credentials[f.key] ?? '';
    if (!v && !f.optional) throw bad('err.fieldRequired', { field: f.label });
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
if (process.env.TRUST_PROXY) {
  const v = process.env.TRUST_PROXY;
  app.set('trust proxy', /^\d+$/.test(v) ? Number(v) : v);
}
app.use(express.json({ limit: '100kb' }));
// Express 5は本文が無い場合にreq.bodyがundefinedになる
app.use((req, res, next) => {
  req.body ??= {};
  next();
});

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', CSP);
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (COOKIE_SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
// 利用可能な言語一覧(locales/*.json から生成)
const LOCALES_DIR = path.join(__dirname, 'public/locales');
app.get('/locales/index.json', (req, res) => {
  const list = fs
    .readdirSync(LOCALES_DIR)
    .filter((f) => /^[\w-]+\.json$/.test(f))
    .map((f) => {
      const code = f.slice(0, -5);
      const name = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, f), 'utf8'))['lang.name'] || code;
      return { code, name };
    })
    .sort((a, b) => (a.code === 'en' ? -1 : b.code === 'en' ? 1 : a.code.localeCompare(b.code)));
  res.json(list);
});
app.use('/vendor/tabler', express.static(path.join(__dirname, 'node_modules/@tabler/core/dist'), { index: false }));
app.use('/vendor/icons', express.static(path.join(__dirname, 'node_modules/@tabler/icons-webfont/dist'), { index: false }));
app.use('/vendor/font', express.static(path.join(__dirname, 'node_modules/@fontsource-variable/noto-sans-jp'), { index: false, maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public')));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const api = express.Router();
app.use('/api', api);

// 状態を変更するリクエストは同一オリジンのみ許可(SameSite=Strictの多重防御)
api.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!['GET', 'HEAD'].includes(req.method)) {
    const site = req.headers['sec-fetch-site'];
    let ok = !site || site === 'same-origin' || site === 'none';
    if (ok && req.headers.origin) {
      try {
        ok = new URL(req.headers.origin).host === req.headers.host;
      } catch {
        ok = false;
      }
    }
    if (!ok) return res.status(403).json({ error: 'err.forbiddenOrigin' });
  }
  next();
});

api.get('/status', (req, res) => {
  res.json({ setup: db.users.length === 0, authed: !!readSession(req) });
});

api.post(
  '/setup',
  wrap(async (req, res) => {
    if (db.users.length) throw new HttpError(403, 'err.alreadySetup');
    setupByIp.check(req.ip);
    const given = Buffer.from(String(req.body.setupToken || ''));
    const want = Buffer.from(SETUP_TOKEN);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) {
      setupByIp.fail(req.ip);
      throw new HttpError(403, 'err.setupTokenInvalid');
    }
    const { email, password } = req.body;
    if (!email || !password || String(password).length < 8) throw bad('err.setupInvalid');
    const hash = await bcrypt.hash(String(password), 12);
    if (db.users.length) throw new HttpError(403, 'err.alreadySetup');
    const user = { id: crypto.randomUUID(), email: String(email).trim(), hash };
    db.users.push(user);
    setCookie(res, createSession(user.id), SESSION_TTL / 1000);
    res.json({ ok: true });
  }),
);

api.post(
  '/login',
  wrap(async (req, res) => {
    const email = String(req.body.email || '').trim();
    const userKey = email.toLowerCase();
    loginByIp.check(req.ip);
    loginByUser.check(userKey);
    const user = db.users.find((u) => u.email === email);
    const ok = await bcrypt.compare(String(req.body.password || ''), user?.hash ?? DUMMY_HASH);
    if (!user || !ok) {
      loginByIp.fail(req.ip);
      loginByUser.fail(userKey);
      console.warn(`Login failed from ${req.ip}`);
      throw new HttpError(401, 'err.badCredentials');
    }
    loginByUser.reset(userKey);
    setCookie(res, createSession(user.id), SESSION_TTL / 1000);
    res.json({ ok: true });
  }),
);

api.post('/logout', (req, res) => {
  const s = readSession(req);
  if (s) {
    delete sessions[s.hash];
    save();
  }
  setCookie(res, '', 0);
  res.json({ ok: true });
});

api.use((req, res, next) => {
  const s = readSession(req);
  if (!s) return res.status(401).json({ error: 'err.authRequired' });
  req.user = s.user;
  req.sidHash = s.hash;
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
        if (i < 0) throw new HttpError(404, 'err.notFound');
        db[key][i] = parse(req.body, db[key][i]);
        return db[key][i];
      });
      res.json(view(item));
    }),
  );
  api.post(
    `/${route}/bulk`,
    wrap(async (req, res) => {
      const { ids, action } = req.body;
      if (!Array.isArray(ids) || !ids.length || !['enable', 'disable', 'delete'].includes(action)) throw bad('err.badRequest');
      const set = new Set(ids.map(String));
      const count = await mutate(() => {
        const hit = db[key].filter((x) => set.has(x.id));
        if (!hit.length) throw new HttpError(404, 'err.notFound');
        if (action === 'delete') {
          hit.forEach((x) => guardDelete?.(x.id));
          db[key] = db[key].filter((x) => !set.has(x.id));
        } else {
          if (hit.some((x) => typeof x.enabled !== 'boolean')) throw bad('err.badRequest');
          hit.forEach((x) => (x.enabled = action === 'enable'));
        }
        return hit.length;
      });
      res.json({ count });
    }),
  );
  api.delete(
    `/${route}/:id`,
    wrap(async (req, res) => {
      await mutate(() => {
        guardDelete?.(req.params.id);
        const i = db[key].findIndex((x) => x.id === req.params.id);
        if (i < 0) throw new HttpError(404, 'err.notFound');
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
    throw bad('err.providerInUse');
  }
});

// ---- Caddyfile import ----
const MAX_IMPORT = 100000;

// 同じCaddyfile内で定義したスニペットのimportのみ許可し、ファイルのimportとenv系は拒否する
function checkImportText(text) {
  const snippets = new Set([...text.matchAll(/^\s*\(([^)\s]+)\)\s*\{/gm)].map((m) => m[1]));
  const plain = text.replace(/^\s*import\b(.*)$/gim, (line, rest) => {
    const name = rest.trim().split(/\s+/)[0].replace(/^["']|["']$/g, '');
    if (!snippets.has(name)) throw bad('err.caddyfileForbidden');
    return '';
  });
  if (FORBIDDEN_TEXT.test(plain)) throw bad('err.caddyfileForbidden');
}
const skipReason = (key, params = {}) => ({ key, params });

// reverse_proxyのheaders(JSON)をheader_up/header_downに戻す。表現できなければnull
function headersToCaddyfile(headers) {
  if (!headers) return '';
  const q = (v) => (/^[^\s"'\\`]+$/.test(v) ? v : `"${v.replace(/["\\]/g, '\\$&')}"`);
  const lines = [];
  for (const [side, dir] of [['request', 'header_up'], ['response', 'header_down']]) {
    const { set = {}, add = {}, delete: del = [], ...other } = headers[side] ?? {};
    if (Object.keys(other).length) return null;
    for (const [k, vs] of Object.entries(set)) {
      if (vs.length !== 1) return null;
      lines.push(`${dir} ${q(k)} ${q(vs[0])}`);
    }
    for (const [k, vs] of Object.entries(add)) for (const v of vs) lines.push(`${dir} ${q('+' + k)} ${q(v)}`);
    for (const k of del) lines.push(`${dir} ${q('-' + k)}`);
  }
  if (Object.keys(headers).some((k) => !['request', 'response'].includes(k)) || lines.some((l) => /[\r\n]/.test(l))) return null;
  return lines.join('\n');
}

// adapt結果のrouteを、このUIで表現できる形(proxy/redirect)に変換する
function routeToCandidate(route, tls) {
  const hosts = route.match?.length === 1 && Object.keys(route.match[0]).join() === 'host' ? route.match[0].host : null;
  if (!hosts) throw skipReason('import.unsupportedMatch');
  let handlers = route.handle ?? [];
  if (handlers.length === 1 && handlers[0].handler === 'subroute') {
    const inner = handlers[0].routes ?? [];
    if (inner.length !== 1 || inner[0].match) throw skipReason('import.unsupportedStructure');
    handlers = inner[0].handle ?? [];
  }
  const names = (list) => [...new Set(list.map((o) => o.handler))].join(', ');
  const base = { domains: hosts, tls };

  let auth = null;
  if (handlers[0]?.handler === 'authentication') {
    const a = handlers[0];
    const accounts = a.providers?.http_basic?.accounts ?? [];
    const algo = a.providers?.http_basic?.hash?.algorithm ?? 'bcrypt';
    if (Object.keys(a.providers ?? {}).join() !== 'http_basic' || accounts.length !== 1 || algo !== 'bcrypt' || !/^\$2[aby]\$/.test(accounts[0].password ?? '') || /[:\s]/.test(accounts[0].username ?? '') || !accounts[0].username) {
      throw skipReason('import.unsupportedAuth');
    }
    auth = { authUser: accounts[0].username, authHash: accounts[0].password };
    handlers = handlers.slice(1);
  }
  if (handlers.length !== 1) throw skipReason('import.unsupportedHandlers', { detail: names(handlers) || '-' });
  const [h] = handlers;

  if (h.handler === 'reverse_proxy') {
    const { handler, upstreams, transport, headers, ...rest } = h;
    const t = transport ?? {};
    const advProxy = headersToCaddyfile(headers);
    const tlsKeys = Object.keys(t.tls ?? {});
    const ok = !Object.keys(rest).length && upstreams?.length === 1 && Object.keys(upstreams[0]).join() === 'dial' &&
      (!transport || (Object.keys(t).every((k) => ['protocol', 'tls'].includes(k)) && (t.protocol ?? 'http') === 'http' && tlsKeys.every((k) => k === 'insecure_skip_verify')));
    const m = ok && advProxy !== null && /^([\w.-]+):(\d+)$/.exec(upstreams[0].dial);
    if (!m) throw skipReason('import.unsupportedProxy');
    return { kind: 'proxy', body: { ...base, forwardHost: m[1], forwardPort: m[2], scheme: t.tls ? 'https' : 'http', skipVerify: !!t.tls?.insecure_skip_verify, advProxy }, auth };
  }

  if (h.handler === 'static_response' && !auth) {
    const loc = h.headers?.Location;
    const { handler, status_code, headers, ...rest } = h;
    if (Object.keys(rest).length || Object.keys(headers ?? {}).join() !== 'Location' || loc?.length !== 1 || ![301, 302, 307, 308].includes(status_code)) {
      throw skipReason('import.unsupportedHandlers', { detail: 'static_response' });
    }
    const preservePath = loc[0].endsWith('{http.request.uri}');
    return { kind: 'redirect', body: { ...base, target: preservePath ? loc[0].slice(0, -'{http.request.uri}'.length) : loc[0], code: status_code, preservePath } };
  }
  throw skipReason('import.unsupportedHandlers', { detail: names(handlers) });
}

// 取り込むとTLSの挙動が変わってしまう設定(tlsディレクティブ、独自証明書、内部CAなど)があるか
const INTERNAL_HOST = /^(\d+\.\d+\.\d+\.\d+|[^.]+|.*\.(local|localhost|internal|home\.arpa))$/;
function hasTlsOverride(result, server, domains) {
  const tls = result.apps?.tls;
  if (tls?.certificates) return true;
  if (server.automatic_https?.disable) return true;
  if ((server.tls_connection_policies ?? []).some((p) => p.match?.sni?.some((d) => domains.includes(d)))) return true;
  const policies = tls?.automation?.policies ?? [];
  if (policies.some((p) => (p.subjects ? p.subjects.some((d) => domains.includes(d)) : p.issuers?.some((i) => i.module !== 'acme')))) return true;
  return domains.some((d) => INTERNAL_HOST.test(d));
}

function candidatesFromAdapt(result) {
  const candidates = [];
  const skipped = [];
  for (const server of Object.values(result.apps?.http?.servers ?? {})) {
    const listen = server.listen ?? [];
    const tls = listen.length === 1 && listen[0] === ':80' ? 'none' : listen.length === 1 && listen[0] === ':443' ? 'auto' : null;
    for (const route of server.routes ?? []) {
      const label = route.match?.[0]?.host?.join(', ') ?? '(no host)';
      try {
        if (!tls) throw skipReason('import.unsupportedPort', { port: listen.join(', ') });
        const c = routeToCandidate(route, tls);
        if (tls === 'auto' && hasTlsOverride(result, server, c.body.domains)) throw skipReason('import.unsupportedTls');
        candidates.push({ label, ...c });
      } catch (e) {
        if (!e?.key) throw e;
        skipped.push({ label, reason: e });
      }
    }
  }
  return { candidates, skipped };
}

// dbに直接追加する。呼び出し側でmutate()か巻き戻しを行うこと
function addCandidates(candidates, skipped) {
  const imported = [];
  for (const c of candidates) {
    try {
      const it = c.kind === 'proxy' ? parseProxyHost(c.body, null) : parseRedirectHost(c.body, null);
      if (c.auth) Object.assign(it, c.auth);
      db[c.kind === 'proxy' ? 'proxyHosts' : 'redirectHosts'].push(it);
      imported.push({ kind: c.kind, label: c.label });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      skipped.push({ label: c.label, reason: skipReason(e.message, e.params) });
    }
  }
  return imported;
}

api.post(
  '/import/caddyfile',
  wrap(async (req, res) => {
    const text = String(req.body.text ?? '');
    if (!text.trim()) throw bad('err.caddyfileEmpty');
    if (text.length > MAX_IMPORT) throw bad('err.advTooLong');
    checkImportText(text);
    let result;
    try {
      result = await adaptCaddyfile(text);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(502, 'caddy.unreachable', { detail: e.message });
    }
    const { candidates, skipped } = candidatesFromAdapt(result);
    let imported;
    if (req.body.apply) {
      imported = await mutate(() => addCandidates(candidates, skipped));
    } else {
      const snap = structuredClone(db);
      imported = addCandidates(candidates, skipped);
      db = snap;
    }
    res.json({ applied: !!req.body.apply, imported, skipped });
  }),
);

api.put(
  '/settings',
  wrap(async (req, res) => {
    const email = String(req.body.acmeEmail || '').trim();
    if (email && !/^[^@\s]+@[^@\s]+$/.test(email)) throw bad('err.emailInvalid');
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
    passwordByUser.check(req.user.id);
    if (!(await bcrypt.compare(String(current || ''), req.user.hash))) {
      passwordByUser.fail(req.user.id);
      throw bad('err.currentPasswordWrong');
    }
    if (String(next || '').length < 8) throw bad('err.newPasswordShort');
    req.user.hash = await bcrypt.hash(String(next), 12);
    // 他のセッションは失効させる
    for (const [h, sess] of Object.entries(sessions)) if (sess.userId === req.user.id && h !== req.sidHash) delete sessions[h];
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
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, params: err.params });
  res.status(err.status || 500).json({ error: err.status ? 'err.badRequest' : 'err.internal' });
});

// 起動時にCaddyへ反映(Caddy起動待ちのためリトライ)
(async () => {
  for (let i = 0; i < 30; i++) {
    try {
      await applyConfig();
    } catch (e) {
      console.error(e.message);
      Object.assign(caddyStatus, { ok: false, error: e.message, params: e.params ?? {} });
    }
    if (caddyStatus.ok) return console.log('Caddy config applied');
    await new Promise((r) => setTimeout(r, 2000));
  }
})();

app.listen(3000, () => console.log('caddy-ui listening on :3000'));

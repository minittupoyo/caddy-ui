export const PROVIDER_TYPES = {
  cloudflare: {
    label: 'Cloudflare',
    fields: [{ key: 'api_token', label: 'API token', secret: true }],
  },
  route53: {
    label: 'AWS Route 53',
    fields: [
      { key: 'access_key_id', label: 'Access Key ID', secret: false },
      { key: 'secret_access_key', label: 'Secret Access Key', secret: true },
      { key: 'region', label: 'Region', secret: false, optional: true },
    ],
  },
  digitalocean: {
    label: 'DigitalOcean',
    fields: [{ key: 'auth_token', label: 'API token', secret: true }],
  },
  duckdns: {
    label: 'DuckDNS',
    fields: [{ key: 'api_token', label: 'Token', secret: true }],
  },
  godaddy: {
    label: 'GoDaddy',
    fields: [{ key: 'api_token', label: 'API token', secret: true }],
  },
  porkbun: {
    label: 'Porkbun',
    fields: [
      { key: 'api_key', label: 'API Key', secret: false },
      { key: 'api_secret_key', label: 'API Secret Key', secret: true },
    ],
  },
  vultr: {
    label: 'Vultr',
    fields: [{ key: 'api_token', label: 'API token', secret: true }],
  },
};

const STAGING_CA = 'https://acme-staging-v02.api.letsencrypt.org/directory';

export function buildConfig(db, adminUrl, adapted = new Map()) {
  const adminHost = new URL(adminUrl).host;
  const routes = [];
  const skip = [];
  const dnsGroups = new Map();

  const addRoute = (h, handle) => {
    if (!h.enabled) return;
    routes.push({ match: [{ host: h.domains }], handle, terminal: true });
    if (h.tls === 'none') skip.push(...h.domains);
    if (h.tls === 'dns') {
      const g = dnsGroups.get(h.providerId) ?? [];
      g.push(...h.domains);
      dnsGroups.set(h.providerId, g);
    }
  };

  for (const h of db.proxyHosts) {
    const handle = [];
    if (h.authUser) {
      handle.push({
        handler: 'authentication',
        providers: { http_basic: { accounts: [{ username: h.authUser, password: h.authHash }] } },
      });
    }
    if (adapted.has(h.id)) {
      handle.push(...adapted.get(h.id));
    } else {
      const rp = { handler: 'reverse_proxy', upstreams: [{ dial: `${h.forwardHost}:${h.forwardPort}` }] };
      if (h.scheme === 'https') {
        rp.transport = { protocol: 'http', tls: h.skipVerify ? { insecure_skip_verify: true } : {} };
      }
      handle.push(rp);
    }
    addRoute(h, handle);
  }

  for (const h of db.redirectHosts) {
    const loc = h.target.replace(/\/+$/, '') + (h.preservePath ? '{http.request.uri}' : '');
    addRoute(h, [{ handler: 'static_response', status_code: h.code, headers: { Location: [loc] } }]);
  }

  const isWild = (r) => r.match[0].host.some((d) => d.startsWith('*.'));
  routes.sort((a, b) => Number(isWild(a)) - Number(isWild(b)));
  routes.push({ handle: [{ handler: 'static_response', status_code: 404, body: '404 Not Found' }] });

  const issuerBase = { module: 'acme' };
  if (db.settings.acmeEmail) issuerBase.email = db.settings.acmeEmail;
  if (db.settings.acmeStaging) issuerBase.ca = STAGING_CA;

  const policies = [];
  for (const [providerId, subjects] of dnsGroups) {
    const p = db.providers.find((x) => x.id === providerId);
    if (!p) continue;
    policies.push({
      subjects: [...new Set(subjects)],
      issuers: [
        { ...issuerBase, challenges: { dns: { provider: { name: p.type, ...p.credentials } } } },
      ],
    });
  }
  if (db.settings.acmeEmail || db.settings.acmeStaging) policies.push({ issuers: [issuerBase] });

  const config = {
    admin: { listen: '0.0.0.0:2019', origins: [adminHost] },
    apps: {
      http: {
        servers: {
          main: {
            listen: [':80', ':443'],
            routes,
            ...(skip.length ? { automatic_https: { skip } } : {}),
          },
        },
      },
    },
  };
  if (policies.length) config.apps.tls = { automation: { policies } };
  return config;
}

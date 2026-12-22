// Transient review-only smoke script. Read-only GETs, no auth, no redirects.
// Run only after explicit operator rollout sign-off.

if (process.env.PROD_SMOKE_ENABLE !== 'approved-rollout') {
  console.error('Public smoke requires the rollout-ready gate.');
  process.exit(2);
}

const API = 'https://api.yug-postel.ru';
const CMS = 'https://cms.yug-postel.ru';
const STORE = 'https://yug-postel.ru';
const ALLOWED_HOSTS = new Set([new URL(API).host, new URL(CMS).host, new URL(STORE).host]);
const TIMEOUT_MS = 10_000;
const FIXED_UUID = '00000000-0000-4000-8000-000000000000';
const SAFE_SEGMENT = /^[\p{L}\p{M}\p{N}_~-]+$/u;
const MESSAGES = [];
let FAILED = 0;

function record(label, status, ok, detail) {
  if (!ok) FAILED++;
  const d = detail ? ` (${detail})` : '';
  MESSAGES.push(`${ok ? 'PASS' : 'FAIL'} ${label}: ${status}${d}`);
}

function hostAllowed(url) {
  const u = new URL(url);
  return u.protocol === 'https:' && ALLOWED_HOSTS.has(u.host);
}

async function get(pathOrUrl) {
  const url = /^https:\/\//.test(pathOrUrl) ? pathOrUrl : API + pathOrUrl;
  if (!hostAllowed(url)) return { error: 'host-not-allowed' };
  if (typeof fetch !== 'function') return { error: 'no-fetch' };
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json,text/html,*/*;q=0.8' },
      signal: AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined,
    });
    return { status: res.status, headers: res.headers, res };
  } catch (e) {
    const name = e && typeof e.name === 'string' ? e.name : 'Error';
    return { error: `request-failed:${name}` };
  }
}

async function readJson(res) {
  try {
    const text = await res.text();
    if (text.length > 1_000_000) return { error: 'too-large' };
    return { value: JSON.parse(text) };
  } catch (e) {
    return { error: 'invalid-json' };
  }
}

function noStore(headers) {
  const cc = (headers.get('cache-control') || '').toLowerCase();
  return cc.split(',').map((s) => s.trim()).includes('no-store');
}

function validatePath(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.length > 255) return false;
  return path.slice(1).replace(/\/$/, '').split('/').every((segment) => SAFE_SEGMENT.test(segment));
}

function sortedUnique(list) {
  return list.every((value, index) => index === 0 || list[index - 1] < value);
}

function directive(headers, wanted) {
  const entries = (headers.get('content-security-policy') || '').split(/[;,]/);
  return entries.map((entry) => entry.trim().split(/\s+/)).find(([name]) => name === wanted)?.slice(1) || [];
}

async function groupHealth() {
  const checks = [
    ['api/health/redis', API + '/health/redis'],
    [`cms/health`, CMS + '/server/health'],
    [`store/healthz`, STORE + '/healthz'],
  ];
  for (const [label, url] of checks) {
    const r = await get(url);
    record(label, r.error || r.status, !r.error && r.status >= 200 && r.status < 300);
  }
}

function denyFraming(headers) {
  const ancestors = directive(headers, 'frame-ancestors');
  return ancestors.length === 1 && ancestors[0] === "'none'"
    && (headers.get('x-frame-options') || '').toUpperCase() === 'DENY';
}

async function groupLegacyAndHeaders() {
  const legacyApi = await get(API + '/content/pages/delivery');
  record('api-legacy', legacyApi.error || legacyApi.status, legacyApi.status === 200);
  const storefront = await get(STORE + '/info/delivery');
  record('storefront-delivery', storefront.error || storefront.status, storefront.status === 200);

  const admin = await get(CMS + '/admin/');
  let adminOk = false;
  if (!admin.error && admin.status === 200) {
    const frameSources = directive(admin.headers, 'frame-src');
    adminOk = frameSources.includes("'self'") && frameSources.includes(STORE);
  }
  record('admin-html-frame-src', admin.error || admin.status, adminOk);

  const view = await get(STORE + '/__cms-preview/view');
  let viewOk = false;
  if (!view.error) {
    const ancestors = directive(view.headers, 'frame-ancestors');
    const xfo = view.headers.get('x-frame-options');
    viewOk = view.status === 401 && noStore(view.headers) && !xfo &&
      ancestors.length === 1 && ancestors[0] === CMS;
  }
  record('storefront-preview-view', view.error || view.status, viewOk);

  const accept = await get(STORE + '/__cms-preview/accept');
  record('storefront-preview-accept', accept.error || accept.status,
    accept.status === 400 && noStore(accept.headers) && denyFraming(accept.headers));

  const exit = await get(STORE + '/__cms-preview/exit');
  record('storefront-preview-exit', exit.error || exit.status,
    exit.status === 303 && noStore(exit.headers) && denyFraming(exit.headers));

  const media = await get(STORE + `/__cms-preview/media/${FIXED_UUID}`);
  const mediaCache = media.headers && (media.headers.get('cache-control') || '').toLowerCase();
  const mediaOk = !media.error && media.status === 401 && noStore(media.headers) &&
    mediaCache.includes('private') && denyFraming(media.headers);
  record('storefront-preview-media', media.error || media.status, mediaOk);
}

async function groupEditorial() {
  const index = await get(API + '/content/editorial-index-paths');
  if (index.error) { record('editorial-index', index.error, false); return; }
  const json = await readJson(index.res);
  const paths = json.value;
  const okIndex = index.status === 200 && noStore(index.headers) &&
    !json.error && Array.isArray(paths) && paths.every(validatePath) && sortedUnique(paths);
  record('editorial-index', index.status, okIndex);

  const reserved = await get(API + '/content/editorial-page?path=%2Finfo%2Fdelivery');
  const missing = reserved.res ? await readJson(reserved.res) : {};
  record('editorial-reserved-delivery', reserved.error || reserved.status,
    reserved.status === 404 && noStore(reserved.headers) && missing.value?.code === 'CONTENT_NOT_FOUND');

  if (!okIndex || paths.length === 0) {
    record('editorial-fixture', 'skipped', true, okIndex ? 'no public dynamic fixture available' : 'index check failed');
    return;
  }
  const path = paths[0];
  const encoded = encodeURIComponent(path);
  const api = await get(API + `/content/editorial-page?path=${encoded}`);
  const apiJson = api.res ? await readJson(api.res) : {};
  const apiOk = api.status === 200 && noStore(api.headers) && !apiJson.error &&
    apiJson.value && apiJson.value.path === path;
  record('editorial-page-api', api.error || api.status, apiOk);
  const store = await get(STORE + path);
  record('editorial-page-storefront', store.error || store.status,
    store.status === 200 && noStore(store.headers));
}

const groups = [groupHealth, groupLegacyAndHeaders, groupEditorial];
await Promise.all(groups.map(async (group) => {
  try { await group(); } catch { record(group.name, 'check-error', false); }
}));
for (const line of MESSAGES) console.log(line);
process.exitCode = FAILED ? 1 : 0;

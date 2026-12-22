import { randomUUID } from 'node:crypto';

const CMS = 'http://127.0.0.1:8055';
const HOST = 'yug-postel.ru';
const T = 10000;
const out = (s, r = 'ok') => process.stdout.write(`stage=${s} result=${r}\n`);
const die = (s, r = 'fail') => { out(s, r); process.exit(1); };
if (process.env.PREVIEW_SMOKE_ENABLE !== 'approved-rollout') die('enable', 'blocked');
const ADMIN = process.env.DIRECTUS_SCHEMA_ADMIN_TOKEN;
if (!ADMIN) die('token', 'missing');
const rawOrigin = process.env.PREVIEW_SMOKE_STOREFRONT_ORIGIN || '';
let u;
try { u = new URL(rawOrigin); } catch { die('storefront-origin', 'invalid'); }
const ip4 = /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./;
const internalHost = u.hostname === 'storefront' && u.port === '3000';
const privateIp = ip4.test(u.hostname) && /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname);
if (u.protocol !== 'http:' || u.username || u.password || u.search || u.hash || u.pathname !== '/' ||
    (!(internalHost || privateIp) || u.port !== '3000')) die('storefront-origin', 'rejected');
const SF = u.origin;
const storefrontHeaders = { Host: HOST, 'X-Forwarded-Host': HOST, 'X-Forwarded-Proto': 'https', 'X-Forwarded-Port': '443' };
const id = randomUUID();
const slug = `codex-release-preview-${id}`;
const pagePath = `/${slug}`;
const originalTitle = `Original release preview fixture ${id}`;
const versionTitle = `Signed named preview fixture ${id}`;
const versionKey = `release-preview-${id.slice(0, 8)}`;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let stage = 'preflight';
let needsCleanup = false;

function check(ok, status = 'mismatch') {
  if (!ok) {
    const error = new Error('smoke-check-failed');
    error.stage = stage;
    error.status = Number.isInteger(status) ? String(status) : 'mismatch';
    throw error;
  }
}

function reportFailure(error) {
  out(error?.stage || stage, `fail:${error?.status || 'request-or-read'}`);
  process.exitCode = 1;
}

function cms(path, { method = 'GET', body } = {}) {
  return fetch(CMS + path, {
    method, redirect: 'manual', signal: AbortSignal.timeout(T),
    headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function storefront(path, cookie) {
  return fetch(SF + path, {
    redirect: 'manual', signal: AbortSignal.timeout(T),
    headers: cookie ? { ...storefrontHeaders, Cookie: cookie } : storefrontHeaders,
  });
}

function noStore(response) {
  return (response.headers.get('cache-control') || '').split(',').some((part) => part.trim() === 'no-store');
}

async function data(response, status = 200) {
  check(response.status === status, response.status);
  return (await response.json()).data;
}

function exactPath(resource, fields, filters) {
  const params = new URLSearchParams({ fields, limit: '2' });
  for (const [key, value] of Object.entries(filters)) params.set(`filter[${key}][_eq]`, value);
  return `/${resource}?${params}`;
}

async function fixturePages() {
  const result = await data(await cms(exactPath('items/page', 'id,slug,path,title,status', { slug })));
  check(Array.isArray(result));
  return result;
}

async function fixtureVersions() {
  const result = await data(await cms(exactPath('versions', 'id,item,collection,key', { collection: 'page', key: versionKey })));
  check(Array.isArray(result));
  return result;
}

function ownsPage(page) {
  return Boolean(page && /^[1-9][0-9]*$/.test(String(page.id)) && page.slug === slug && page.path === pagePath &&
    page.title === originalTitle && page.status === 'draft');
}

function ownsVersion(version, page) {
  return Boolean(version && page && uuid.test(version.id) && version.collection === 'page' && version.key === versionKey &&
    String(version.item) === String(page.id));
}

async function cleanUp() {
  stage = 'cleanup-lookup';
  const [pages, versions] = await Promise.all([fixturePages(), fixtureVersions()]);
  check(pages.length === 0 || (pages.length === 1 && ownsPage(pages[0])));
  check(versions.length === 0 || (versions.length === 1 && ownsVersion(versions[0], pages[0])));
  if (versions.length) {
    stage = 'cleanup-version';
    const response = await cms(`/versions/${versions[0].id}`, { method: 'DELETE' });
    check([204, 404].includes(response.status), response.status);
  }
  if (pages.length) {
    stage = 'cleanup-page';
    const response = await cms(`/items/page/${pages[0].id}`, { method: 'DELETE' });
    check([204, 404].includes(response.status), response.status);
  }
  stage = 'cleanup-readback';
  const [remainingPages, remainingVersions] = await Promise.all([fixturePages(), fixtureVersions()]);
  check(remainingPages.length === 0 && remainingVersions.length === 0);
  out('cleanup', 'draft=0 version=0');
}

try {
  const [pages, versions, anonymous] = await Promise.all([
    fixturePages(), fixtureVersions(), storefront('/__cms-preview/view'),
  ]);
  check(pages.length === 0 && versions.length === 0);
  check(anonymous.status === 401 && noStore(anonymous), anonymous.status);
  out('origin-preview-anonymous', '401 no-store');
  needsCleanup = true;

  stage = 'create-draft';
  const page = await data(await cms('/items/page', { method: 'POST', body: {
    slug, path: pagePath, title: originalTitle, status: 'draft', robots: 'noindex,nofollow',
  } }));
  check(ownsPage(page));

  stage = 'create-version';
  const version = await data(await cms('/versions', { method: 'POST', body: {
    collection: 'page', item: String(page.id), key: versionKey, name: 'Release preview smoke',
  } }));
  check(ownsVersion(version, page));
  const save = await cms(`/versions/${version.id}/save`, { method: 'POST', body: { title: versionTitle } });
  check(save.ok, save.status);

  stage = 'named-version-readback';
  const [original, named] = await Promise.all([
    cms(`/items/page/${page.id}?fields=title`).then((response) => data(response)),
    cms(`/items/page/${page.id}?fields=title&version=${versionKey}`).then((response) => data(response)),
  ]);
  check(original.title === originalTitle && named.title === versionTitle);
  out('named-version-readback', 'main-and-version-distinct');

  stage = 'draft-public-path-at-origin';
  const draftPublicPath = await storefront(pagePath);
  check(draftPublicPath.status === 404 && noStore(draftPublicPath), draftPublicPath.status);
  out(stage, '404 no-store');

  stage = 'signed-preview-mint';
  const mint = await cms(`/storefront-ops-bridge/cms-preview/page/${page.id}?version=${versionKey}`);
  check(mint.status === 307 && noStore(mint), mint.status);
  const handoff = new URL(mint.headers.get('location') || '');
  const tokenPairs = [...handoff.searchParams.entries()];
  check(handoff.origin === `https://${HOST}` && !handoff.username && !handoff.password && !handoff.hash &&
    handoff.pathname === '/__cms-preview/accept' && tokenPairs.length === 1 && tokenPairs[0][0] === 'token' && Boolean(tokenPairs[0][1]));
  out(stage, '307 no-store');

  stage = 'signed-preview-handoff';
  const accept = await storefront(handoff.pathname + handoff.search);
  check(accept.status === 303 && accept.headers.get('location') === '/__cms-preview/view' && noStore(accept), accept.status);
  const sessionCookie = accept.headers.getSetCookie().find((value) => value.startsWith('cms_preview_token='));
  const [cookie, ...attributes] = (sessionCookie || '').split(';').map((part) => part.trim().toLowerCase());
  check(cookie.length > 'cms_preview_token='.length && ['secure', 'httponly', 'samesite=lax', 'path=/__cms-preview'].every((part) =>
    attributes.includes(part)) && !attributes.some((part) => part.startsWith('domain=')));
  out(stage, '303 no-store host-only Secure HttpOnly SameSite=Lax');

  stage = 'named-preview-view';
  const view = await storefront('/__cms-preview/view', sessionCookie.split(';', 1)[0]);
  check(view.status === 200 && noStore(view), view.status);
  const html = await view.text();
  check(html.includes(versionTitle) && !html.includes(originalTitle));
  out(stage, '200 no-store named-title');
} catch (error) {
  reportFailure(error);
} finally {
  if (needsCleanup) {
    try { await cleanUp(); }
    catch (error) { reportFailure(error); out('cleanup-fixture', slug); }
  }
}

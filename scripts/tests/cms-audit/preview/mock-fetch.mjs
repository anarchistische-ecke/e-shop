const DIRECTUS = 'http://127.0.0.1:8055';
const STOREFRONT = 'http://storefront:3000';
const AUTH = 'Bearer test-token';
const MINTED_TOKEN = 'test-fixture-signed-token';
const UUID = '0f0e0d0c-0b0a-4908-8706-050403020100';
const state = { page: null, versions: new Map() };
const response = (s, h = {}, b = null) => new Response(b, { status: s, headers: h });

const handlers = {
  'GET /items/page': (url) => response(200, {}, JSON.stringify({ data: state.page?.slug === url.searchParams.get('filter[slug][_eq]') ? [state.page] : [] })),
  'POST /items/page': (u, init) => {
    state.page = { id: 42, ...JSON.parse(init.body) };
    if (process.env.MOCK_POST_TIMEOUT === '1') throw new Error('simulated uncertain write');
    return response(200, { 'Content-Type': 'application/json' }, JSON.stringify({ data: state.page }));
  },
  'GET /items/page/42': (u) => {
    const v = u.searchParams.get('version');
    const title = v ? [...state.versions.values()].find((version) => version.key === v)?.title : state.page?.title;
    return response(200, {}, JSON.stringify({ data: { id: 42, title } }));
  },
  'POST /versions': (u, init) => {
    const b = JSON.parse(init.body);
    const rec = { ...b, id: UUID };
    state.versions.set(UUID, rec);
    return response(200, { 'Content-Type': 'application/json' }, JSON.stringify({ data: rec }));
  },
  'GET /versions': () => response(200, { 'Content-Type': 'application/json' }, JSON.stringify({ data: [...state.versions.values()] })),
};
function dhandler(url, init) {
  if (url.pathname === '/versions/' + encodeURIComponent(UUID) + '/save' && init.method === 'POST') {
    const b = JSON.parse(init.body);
    state.versions.set(UUID, { ...state.versions.get(UUID), title: b.title ?? b.data?.title });
    return response(200, { 'Content-Type': 'application/json' }, JSON.stringify({ data: state.versions.get(UUID) }));
  }
  const m = url.pathname.match(/^\/versions\/([0-9a-f-]+)$/);
  if (m && init.method === 'DELETE') {
    if (m[1] !== UUID || !state.versions.has(UUID)) return response(404);
    state.versions.delete(UUID);
    return response(204);
  }
  if (url.pathname === '/items/page/42' && init.method === 'DELETE') {
    state.page = null;
    return response(204);
  }
  if (url.pathname === '/storefront-ops-bridge/cms-preview/page/42' && url.searchParams.get('version') === state.versions.get(UUID)?.key) {
    return response(307, { 'Cache-Control': 'private, no-store', location: 'https://yug-postel.ru/__cms-preview/accept?token=' + MINTED_TOKEN });
  }
  const key = `${init.method} ${url.pathname}`;
  const h = handlers[key];
  if (h) return h(url, init);
  return response(404);
}
function shandler(url, init) {
  if (init.headers.has('Authorization')) throw new Error('storefront must not receive Authorization');
  if (init.headers.get('X-Forwarded-Host') !== 'yug-postel.ru') return response(400, { 'Cache-Control': 'no-store' });
  if (init.headers.get('X-Forwarded-Proto') !== 'https') return response(400, { 'Cache-Control': 'no-store' });
  if (url.pathname === '/__cms-preview/accept') {
    if (url.searchParams.get('token') !== MINTED_TOKEN) return response(401);
    return response(303, {
      'Set-Cookie': 'cms_preview_token=v1; Path=/__cms-preview; Secure; HttpOnly; SameSite=Lax',
      Location: '/__cms-preview/view',
      'Cache-Control': 'private, no-store',
    });
  }
  if (url.pathname === '/__cms-preview/view') {
    if (init.headers.get('cookie') !== 'cms_preview_token=v1') return response(401, { 'Cache-Control': 'no-store' });
    const body = process.env.MOCK_VIEW_BAD === '1' ? '<h1>wrong-title</h1>' : `<h1>${state.versions.get(UUID).title}</h1>`;
    return response(200, { 'Cache-Control': 'no-store', 'Content-Type': 'text/html' }, body);
  }
  return response(404, { 'Cache-Control': 'no-store' });
}
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const headers = new Headers(init.headers || (input && input.headers) || {});
  const method = (init.method || 'GET').toUpperCase();
  if (url.origin === DIRECTUS) {
    if (headers.get('authorization') !== AUTH) return response(401, { 'Content-Type': 'application/json' });
    if (url.hostname !== '127.0.0.1' || url.port !== '8055') throw new Error('directus host blocked');
    return dhandler(url, { method, headers, body: init.body });
  }
  if (url.origin === STOREFRONT) return shandler(url, { method, headers, body: init.body });
  throw new Error('network denied: ' + url.origin);
};
process.on('beforeExit', () => {
  if (state.versions.size || state.page) process.exitCode = 42;
  else console.log('offline_fixture_cleanup=ok');
});

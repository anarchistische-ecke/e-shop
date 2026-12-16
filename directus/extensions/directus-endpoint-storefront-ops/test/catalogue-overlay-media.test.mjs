import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublishedCatalogueOverlayMedia } from '../src/catalogue-overlay-media.js';

const ID = '00000000-0000-4000-8000-000000000001';

function makeContext(rows = [{ kind: 'product', key: 'slug' }]) {
  return {
    database: { raw: async () => ({ rows }) },
    env: {
      STOREFRONT_OPS_BACKEND_URL: 'http://127.0.0.1:18080',
      STOREFRONT_OPS_BACKEND_TOKEN: 'synthetic-bridge',
    },
  };
}

function mockFetch(t, impl) {
  return t.mock.method(globalThis, 'fetch', impl);
}

test('returns true for active owner via one bridge POST', async (t) => {
  const context = makeContext();
  context.database.raw = async (_sql, bindings) => {
    assert.deepEqual(bindings, [...Array(9).fill(ID), 33]);
    return { rows: [{ kind: 'product', key: 'slug' }] };
  };
  const mock = mockFetch(t, async (url, init) => {
    assert.equal(url.href, 'http://127.0.0.1:18080/internal/directus/content/catalogue-media/owners/active');
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('x-directus-bridge-token'), 'synthetic-bridge');
    assert.deepEqual(JSON.parse(init.body), { owners: [{ kind: 'product', key: 'slug' }] });
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    return new Response(JSON.stringify({ active: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  assert.equal(await isPublishedCatalogueOverlayMedia(context, ID), true);
  assert.equal(mock.mock.callCount(), 1);
});

test('returns false for inactive owner', async (t) => {
  mockFetch(t, async () => new Response(JSON.stringify({ active: false }), { status: 200 }));
  assert.equal(await isPublishedCatalogueOverlayMedia(makeContext(), ID), false);
});

test('fails closed on wrong shape, status, and network error', async (t) => {
  mockFetch(t, async () => new Response(JSON.stringify({ active: 'true' }), { status: 200 }));
  await assert.rejects(() => isPublishedCatalogueOverlayMedia(makeContext(), ID));

  mockFetch(t, async () => new Response(JSON.stringify({ active: true }), { status: 500 }));
  await assert.rejects(() => isPublishedCatalogueOverlayMedia(makeContext(), ID));

  mockFetch(t, async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(() => isPublishedCatalogueOverlayMedia(makeContext(), ID));
});

test('returns false without fetch or config for zero candidates', async (t) => {
  const mock = mockFetch(t, async () => { throw new Error('fetch must not be called'); });
  const context = { database: { raw: async () => ({ rows: [] }) }, env: {} };
  assert.equal(await isPublishedCatalogueOverlayMedia(context, ID), false);
  assert.equal(mock.mock.callCount(), 0);
});

test('rejects 33 distinct valid candidates without fetch', async (t) => {
  const rows = Array.from({ length: 33 }, (_, i) => ({ kind: 'product', key: `slug-${i}` }));
  const mock = mockFetch(t, async () => { throw new Error('fetch must not be called'); });
  await assert.rejects(() => isPublishedCatalogueOverlayMedia(makeContext(rows), ID));
  assert.equal(mock.mock.callCount(), 0);
});


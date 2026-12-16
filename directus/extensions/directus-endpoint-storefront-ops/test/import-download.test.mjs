import assert from 'node:assert/strict';
import test from 'node:test';

import endpoint from '../src/index.js';

const job = '11111111-1111-4111-8111-111111111111';
const report = `/admin/imports/${job}/not-updated`;

function registerHandler() {
  let handler;
  endpoint.handler({
    get() {},
    all(path, registered) {
      assert.equal(path, '/*');
      handler = registered;
    },
  }, {
    env: {
      STOREFRONT_OPS_ADMIN_ROLE_IDS: 'admin-role',
      STOREFRONT_OPS_MANAGER_ROLE_IDS: 'manager-role',
      STOREFRONT_OPS_CONTENT_ROLE_IDS: 'content-role',
      STOREFRONT_OPS_BACKEND_URL: 'http://backend.test',
      STOREFRONT_OPS_BACKEND_TOKEN: 'test-token',
    },
  });
  return handler;
}

async function get(handler, path, role = 'content-role') {
  const headers = {};
  const res = {
    headers,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
  await handler({
    path, method: 'GET', query: {}, headers: {}, accountability: { user: 'test-user', role },
  }, res);
  return res;
}

test('import report GET preserves only the attachment header and body needed for download', async (t) => {
  const bodyByExtension = {
    txt: Buffer.from('sku\nfixture-sku\n'),
    xlsx: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  };
  const contentType = {
    txt: 'text/plain',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
  const upstream = t.mock.method(globalThis, 'fetch', async (url) => {
    const extension = url.pathname.endsWith('.xlsx') ? 'xlsx' : 'txt';
    assert.equal(url.pathname, `/internal/directus/admin/imports/${job}/not-updated.${extension}`);
    return new Response(bodyByExtension[extension], {
      headers: {
        'content-type': contentType[extension],
        'content-disposition': `attachment; filename="not-updated-products.${extension}"`,
        'x-arbitrary': 'do not forward',
      },
    });
  });
  const handler = registerHandler();

  for (const extension of ['txt', 'xlsx']) {
    const response = await get(handler, `${report}.${extension}`);
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], contentType[extension]);
    assert.equal(response.headers['content-disposition'], `attachment; filename="not-updated-products.${extension}"`);
    assert.equal(response.headers['x-arbitrary'], undefined);
    assert.deepEqual(response.body, bodyByExtension[extension]);
  }
  assert.equal(upstream.mock.callCount(), 2);
});

test('attachment forwarding excludes other routes, failed exports and disallowed roles', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async (url) =>
    new Response('response', {
      status: url.pathname.endsWith('.txt') ? 500 : 200,
      headers: { 'content-disposition': 'attachment; filename="not-forwarded.txt"' },
    })
  );
  const handler = registerHandler();

  const list = await get(handler, '/admin/imports');
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers['content-disposition'], undefined);
  const failed = await get(handler, `${report}.txt`);
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.headers['content-disposition'], undefined);
  const forbidden = await get(handler, `${report}.txt`, 'manager-role');
  assert.equal(forbidden.statusCode, 403);
  assert.equal(upstream.mock.callCount(), 2);
});

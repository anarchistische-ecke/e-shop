import assert from 'node:assert/strict';
import test from 'node:test';

import endpoint from '../src/index.js';
import {
  isInventoryPath,
  resolveStorefrontOpsRoleKind,
} from '../../storefront-ops-access-policy.js';

function createResponse() {
  return {
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader() {},
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('workspace inventory route enforces inventory access and forwards to backend', async (t) => {
  let handler;
  const router = {
    get() {},
    all(path, registered) {
      assert.equal(path, '/*');
      handler = registered;
    },
  };

  endpoint.handler(router, {
    env: {
      STOREFRONT_OPS_ADMIN_ROLE_IDS: 'admin-role',
      STOREFRONT_OPS_CATALOGUE_ROLE_IDS: 'catalogue-role',
      STOREFRONT_OPS_INVENTORY_ROLE_IDS: 'inventory-role',
      STOREFRONT_OPS_CONTENT_ROLE_IDS: 'content-role',
      STOREFRONT_OPS_BACKEND_URL: 'http://backend.test',
      STOREFRONT_OPS_BACKEND_TOKEN: 'test-token',
    },
  });

  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }));

  async function invoke(role) {
    const res = createResponse();
    await handler({
      path: '/workspace/inventory',
      method: 'GET',
      query: {},
      headers: {},
      accountability: { user: 'test-user', role },
    }, res);
    return res;
  }

  const inventory = await invoke('inventory-role');
  const catalogue = await invoke('catalogue-role');

  assert.equal(inventory.statusCode, 200);
  assert.deepEqual(inventory.body, { items: [] });
  assert.equal(catalogue.statusCode, 403);
  assert.equal(upstream.mock.callCount(), 1);
  assert.equal(upstream.mock.calls[0].arguments[0].pathname, '/internal/directus/catalogue/workspace/inventory');
});

test('workspace inventory route matching preserves neighboring catalogue routes', () => {
  assert.equal(isInventoryPath('/workspace/inventory'), true);
  assert.equal(isInventoryPath('/workspace/inventory/'), true);
  assert.equal(isInventoryPath('/workspace/inventory-history'), false);
  assert.equal(isInventoryPath('/workspace/products/inventory'), false);
});

test('an authoritative unknown role overrides a recognized default role ID', () => {
  const roleId = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10006';
  assert.equal(resolveStorefrontOpsRoleKind({ roleId, roleKind: 'unknown' }), 'unknown');
  assert.equal(resolveStorefrontOpsRoleKind({ roleId }), 'manager');
});

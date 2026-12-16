import { test, expect } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';

const BASE_URL = 'http://127.0.0.1:18555';
const BRIDGE = '/storefront-ops-bridge';
const ROLE_PREFIX = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f1000';

const ROLE_IDS = {
  editor: `${ROLE_PREFIX}2`,
  publisher: `${ROLE_PREFIX}3`,
  catalogue: `${ROLE_PREFIX}4`,
  inventory: `${ROLE_PREFIX}5`,
  manager: `${ROLE_PREFIX}6`,
  picker: `${ROLE_PREFIX}7`,
  content: `${ROLE_PREFIX}8`,
};

const ROUTES = [
  `${BRIDGE}/workspace/products`,
  `${BRIDGE}/workspace/inventory`,
  `${BRIDGE}/admin/orders`,
  `${BRIDGE}/admin/analytics/orders`,
  `${BRIDGE}/admin/tax-settings`,
  `${BRIDGE}/admin/promotions/active`,
];

const ADMIN_EXPECTED = [200, 200, 200, 200, 200, 200];
const CONTENT_LIKE_EXPECTED = [200, 200, 403, 403, 403, 200];
const PUBLISHER_EXPECTED = [403, 403, 403, 403, 403, 403];
const MANAGER_EXPECTED = [403, 403, 200, 200, 403, 200];
const PICKER_EXPECTED = [403, 403, 200, 403, 403, 200];

const CASES = [
  {
    name: 'editor roleKind and access matrix',
    role: ROLE_IDS.editor,
    expectedRoleKind: 'content',
    expectedAccess: CONTENT_LIKE_EXPECTED,
  },
  {
    name: 'catalogue operator roleKind and access matrix',
    role: ROLE_IDS.catalogue,
    expectedRoleKind: 'content',
    expectedAccess: CONTENT_LIKE_EXPECTED,
  },
  {
    name: 'inventory operator roleKind and access matrix',
    role: ROLE_IDS.inventory,
    expectedRoleKind: 'content',
    expectedAccess: CONTENT_LIKE_EXPECTED,
  },
  {
    name: 'content manager roleKind and access matrix',
    role: ROLE_IDS.content,
    expectedRoleKind: 'content',
    expectedAccess: CONTENT_LIKE_EXPECTED,
  },
  {
    name: 'publisher roleKind and access matrix',
    role: ROLE_IDS.publisher,
    expectedRoleKind: 'unknown',
    expectedAccess: PUBLISHER_EXPECTED,
  },
  {
    name: 'manager roleKind and access matrix',
    role: ROLE_IDS.manager,
    expectedRoleKind: 'manager',
    expectedAccess: MANAGER_EXPECTED,
  },
  {
    name: 'picker roleKind and access matrix',
    role: ROLE_IDS.picker,
    expectedRoleKind: 'picker',
    expectedAccess: PICKER_EXPECTED,
  },
];

async function jsonRequest(request, path, options = {}) {
  const response = await request.fetch(`${BASE_URL}${path}`, {
    maxRedirects: 0,
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { response, body };
}

async function loginAs(request, email, password) {
  const { response, body } = await jsonRequest(request, '/auth/login', {
    method: 'POST',
    data: { email, password, mode: 'json' },
  });
  expect(response.status(), `POST /auth/login for local account`).toBe(200);
  const token = body?.data?.access_token;
  expect(typeof token, `access token for local account`).toBe('string');
  return token;
}

async function fetchStatuses(request, token) {
  const statuses = [];
  for (const route of ROUTES) {
    const response = await request.get(`${BASE_URL}${route}`, {
      maxRedirects: 0,
      headers: { Authorization: `Bearer ${token}` },
    });
    statuses.push(response.status());
    await response.dispose();
  }
  return statuses;
}

test.describe('storefront ops live access', () => {
  test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');

  test('admin access matrix baseline', async ({ request }) => {
    const email = process.env.DIRECTUS_ADMIN_EMAIL;
    const password = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);
    const token = await loginAs(request, email, password);
    const statuses = await fetchStatuses(request, token);
    expect(statuses, `admin routes [${ROUTES.join(', ')}]`).toEqual(ADMIN_EXPECTED);
  });

  for (const testCase of CASES) {
    test(testCase.name, async ({ request }) => {
      const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
      const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
      expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);

      const adminToken = await loginAs(request, adminEmail, adminPassword);
      const headers = { Authorization: `Bearer ${adminToken}` };
      const userEmail = `sf-ops-${randomUUID()}@example.com`;
      const userPassword = randomBytes(24).toString('base64url');
      const { response, body } = await jsonRequest(request, '/users', {
        method: 'POST',
        headers,
        data: {
          email: userEmail,
          password: userPassword,
          role: testCase.role,
          status: 'active',
          provider: 'default',
        },
      });
      expect(response.status(), 'create synthetic Directus user').toBe(200);
      const userId = body?.data?.id;
      expect(userId, 'synthetic account id').toBeTruthy();

      try {
        const userToken = await loginAs(request, userEmail, userPassword);

        const { response: profileResponse, body: profileBody } = await jsonRequest(
          request,
          `${BRIDGE}/access-profile`,
          {
            method: 'GET',
            headers: { Authorization: `Bearer ${userToken}` },
          },
        );
        expect(profileResponse.status(), `GET ${BRIDGE}/access-profile`).toBe(200);
        expect(profileBody?.data?.roleKind, 'roleKind').toBe(testCase.expectedRoleKind);

        const statuses = await fetchStatuses(request, userToken);
        expect(statuses, `routes [${ROUTES.join(', ')}]`).toEqual(testCase.expectedAccess);
      } finally {
        const deleted = await request.delete(`${BASE_URL}/users/${userId}`, {
          maxRedirects: 0,
          headers,
        });
        expect(deleted.status(), 'remove synthetic Directus user').toBe(204);
      }
    });
  }
});


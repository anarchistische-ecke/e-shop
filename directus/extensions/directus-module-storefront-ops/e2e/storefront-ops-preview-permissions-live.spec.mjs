import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const BASE_URL = 'http://127.0.0.1:18555';
const BRIDGE = '/storefront-ops-bridge';
const PICKER_ROLE_ID = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10007';

const RUN = process.env.CMS_FUNCTIONAL_AUDIT === '1';

test.use({ trace: 'off' });

test.describe('storefront-ops preview permission regression (loopback only)', () => {
  test.skip(!RUN, 'Requires explicit CMS_FUNCTIONAL_AUDIT=1 gating.');

  test('picker cannot preview draft; admin can mint; unknown version denied', async ({ request }) => {
    const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
    const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(adminEmail && adminPassword), 'Local admin credentials are required').toBe(true);

    const requestJson = async (method, path, token, data) => {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await request.fetch(`${BASE_URL}${path}`, {
        method,
        headers,
        data,
        maxRedirects: 0,
      });
      const status = response.status();
      const location = response.headers()['location'];
      await response.dispose();
      return { status, location };
    };

    const login = async (email, password) => {
      const response = await request.post(`${BASE_URL}/auth/login`, {
        maxRedirects: 0,
        data: { email, password, mode: 'json' },
      });
      expect(response.status(), 'POST /auth/login').toBe(200);
      const body = await response.json().catch(() => null);
      await response.dispose();
      const token = body?.data?.access_token;
      expect(typeof token, 'access token').toBe('string');
      return token;
    };

    const adminToken = await login(adminEmail, adminPassword);

    const slug = `sf-ops-preview-${randomUUID()}`;
    const pageTitle = `Synthetic Preview Draft ${randomUUID()}`;
    const pickerEmail = `sf-ops-picker-${randomUUID()}@example.com`;
    const pickerPassword = randomUUID();

    let pageId = null;
    let pickerId = null;
    let versionId = null;

    try {
      const createdPage = await request.post(`${BASE_URL}/items/page`, {
        maxRedirects: 0,
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        data: { slug, title: pageTitle, path: `/${slug}`, status: 'draft' },
      });
      expect(createdPage.status(), 'admin create synthetic draft page').toBe(200);
      const pageBody = await createdPage.json().catch(() => null);
      await createdPage.dispose();
      pageId = pageBody?.data?.id;
      expect(pageId, 'synthetic draft page id').toBeTruthy();

      const createdUser = await request.post(`${BASE_URL}/users`, {
        maxRedirects: 0,
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        data: {
          email: pickerEmail,
          password: pickerPassword,
          role: PICKER_ROLE_ID,
          status: 'active',
          provider: 'default',
        },
      });
      expect(createdUser.status(), 'admin create synthetic picker user').toBe(200);
      const userBody = await createdUser.json().catch(() => null);
      await createdUser.dispose();
      pickerId = userBody?.data?.id;
      expect(pickerId, 'synthetic picker user id').toBeTruthy();

      const pickerToken = await login(pickerEmail, pickerPassword);

      const pickerRead = await requestJson(
        'GET',
        `/items/page/${pageId}`,
        pickerToken,
      );
      expect(pickerRead.status, 'picker cannot read synthetic draft page').toBe(403);

      const pickerPreview = await requestJson(
        'GET',
        `${BRIDGE}/cms-preview/page/${pageId}`,
        pickerToken,
      );
      expect(pickerPreview.status, 'picker cannot request signed preview').toBe(403);
      expect(pickerPreview.location, 'picker preview must not redirect').toBeFalsy();

      const adminPreview = await requestJson(
        'GET',
        `${BRIDGE}/cms-preview/page/${pageId}`,
        adminToken,
      );
      expect(adminPreview.status, 'admin can mint signed preview').toBe(307);

      const versionKey = 'audit-preview-version';
      const version = await request.post(`${BASE_URL}/versions`, {
        headers: { Authorization: `Bearer ${adminToken}` },
        data: { collection: 'page', item: String(pageId), key: versionKey, name: 'Synthetic preview version' },
        maxRedirects: 0,
      });
      expect(version.status(), 'create synthetic content version').toBe(200);
      versionId = (await version.json()).data.id;
      const namedPreview = await requestJson('GET', `${BRIDGE}/cms-preview/page/${pageId}?version=${versionKey}`, adminToken);
      expect(namedPreview.status, 'admin can mint an accessible named version').toBe(307);

      const adminUnknown = await requestJson(
        'GET',
        `${BRIDGE}/cms-preview/page/${pageId}?version=missing-audit-version`,
        adminToken,
      );
      expect(adminUnknown.status, 'unknown version request denied for admin').toBe(403);
      expect(adminUnknown.location, 'unknown version must not redirect').toBeFalsy();
    } finally {
      if (versionId) {
        expect((await requestJson('DELETE', `/versions/${versionId}`, adminToken)).status).toBe(204);
      }
      if (pageId) {
        const deletedPage = await request.delete(`${BASE_URL}/items/page/${pageId}`, {
          maxRedirects: 0,
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        expect(deletedPage.status(), 'remove synthetic draft page').toBe(204);
        await deletedPage.dispose();
      }
      if (pickerId) {
        const deletedUser = await request.delete(`${BASE_URL}/users/${pickerId}`, {
          maxRedirects: 0,
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        expect(deletedUser.status(), 'remove synthetic picker user').toBe(204);
        await deletedUser.dispose();
      }
    }
  });
});

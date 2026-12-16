import { expect, test } from '@playwright/test';

const DIRECTUS_URL = 'http://localhost:18555';
const STOREFRONT_URL = 'http://localhost:13080';
const VERSION_KEY = 'audit-named-preview';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT=1 required');

test.use({
  baseURL: DIRECTUS_URL,
  trace: 'off',
  viewport: { width: 1366, height: 900 },
});

test.describe('storefront-ops native preview live', () => {
  let adminEmail;
  let adminPassword;
  let adminToken;
  let pageId;
  let versionId;

  const uniqueSynthetic = () => {
    const slug = `audit-native-preview-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return { slug, title: `Synthetic native preview ${slug}` };
  };

  const adminCall = async (request, method, path, options = {}) => {
    const response = await request.fetch(`${DIRECTUS_URL}${path}`, {
      method,
      maxRedirects: 0,
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
      ...(options.data !== undefined ? { data: options.data } : {}),
    });
    return response;
  };

  const directusLogin = async (request) => {
    const response = await request.post(`${DIRECTUS_URL}/auth/login`, {
      maxRedirects: 0,
      data: { email: adminEmail, password: adminPassword, mode: 'json' },
    });
    expect(response.status(), 'POST /auth/login').toBe(200);
    const body = await response.json().catch(() => null);
    await response.dispose();
    const token = body?.data?.access_token;
    expect(typeof token, 'access token').toBe('string');
    return token;
  };

  test.beforeAll(async ({ request }) => {
    adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
    adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
    adminToken = await directusLogin(request);
  });

  test.afterEach(async ({ request }) => {
    if (versionId) {
      const deletedVersion = await adminCall(request, 'DELETE', `/versions/${versionId}`);
      expect(deletedVersion.status(), 'DELETE /versions/:id').toBe(204);
      await deletedVersion.dispose();
      versionId = undefined;
    }
    if (pageId) {
      const deletedPage = await adminCall(request, 'DELETE', `/items/page/${pageId}`);
      expect(deletedPage.status(), 'DELETE /items/page/:id').toBe(204);
      await deletedPage.dispose();
      pageId = undefined;
    }
  });

  test('admin opens native named-version preview in storefront iframe', async ({ page, request }) => {
    const { slug, title } = uniqueSynthetic();

    const createdPage = await adminCall(request, 'POST', '/items/page', {
      data: { title, path: `/${slug}`, slug, status: 'draft' },
    });
    expect(createdPage.status(), 'POST /items/page').toBe(200);
    const pageBody = await createdPage.json().catch(() => null);
    await createdPage.dispose();
    pageId = pageBody?.data?.id;
    expect(pageId, 'synthetic page id').toBeTruthy();

    const createdVersion = await adminCall(request, 'POST', '/versions', {
      data: {
        collection: 'page',
        item: String(pageId),
        key: VERSION_KEY,
        name: 'Synthetic named version',
      },
    });
    expect(createdVersion.status(), 'POST /versions').toBe(200);
    const versionBody = await createdVersion.json().catch(() => null);
    await createdVersion.dispose();
    versionId = versionBody?.data?.id;
    expect(versionId, 'synthetic version id').toBeTruthy();

    await page.goto(`${DIRECTUS_URL}/admin/login`);
    await page.locator('input[type=email]').fill(adminEmail);
    await page.locator('input[type=password]').fill(adminPassword);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30_000 });
    await page.context().addCookies([
      {
        name: 'license-banner-dismissed',
        value: 'true',
        domain: 'localhost',
        path: '/',
      },
    ]);

    const versionTitle = `${title} from the named version`;
    const savedVersion = await adminCall(request, 'POST', `/versions/${versionId}/save`, {
      data: { title: versionTitle },
    });
    expect(savedVersion.status(), 'save synthetic version title').toBe(200);

    await page.goto(`${DIRECTUS_URL}/admin/content/page/${pageId}?version=${VERSION_KEY}`);
    await expect(page.locator('.field[data-field="title"] input')).toHaveValue(versionTitle);

    const [mint, storefront] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/storefront-ops-bridge/cms-preview/page/${pageId}`
      ),
      page.waitForResponse((response) => response.url() === `${STOREFRONT_URL}/__cms-preview/view`),
      page.locator('.action-preview button').click(),
    ]);
    expect(mint.status(), 'signed preview redirect').toBe(307);
    expect(new URL(mint.url()).searchParams.get('version')).toBe(VERSION_KEY);
    expect(storefront.status(), 'storefront preview frame').toBe(200);
    expect(storefront.headers()['cache-control']).toContain('no-store');
    const frame = page.frameLocator('.live-preview iframe');
    await expect(frame.getByRole('heading', { name: versionTitle, exact: true })).toBeVisible();

  });
});

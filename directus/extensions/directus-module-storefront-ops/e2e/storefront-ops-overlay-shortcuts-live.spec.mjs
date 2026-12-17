import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const PREVIEW_ORIGINS = new Set(['http://localhost:13080', 'http://127.0.0.1:13080']);
const ALLOWED_ORIGINS = new Set([DIRECTUS, JAVA, ...PREVIEW_ORIGINS]);
const EDITOR_ROLE_ID = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10002';

test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });
test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');

async function uiLogin(page, { email, password }) {
  await page.context().addCookies([
    { name: 'license-banner-dismissed', value: 'true', url: DIRECTUS },
  ]);
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  const input = page.locator('input[type=password]');
  await input.fill(password);
  await input.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
}

for (const { kind, plural, asEditor } of [
  { kind: 'product', plural: 'products', asEditor: true },
  { kind: 'category', plural: 'categories', asEditor: false },
]) {
  test(`storefront ops ${kind} overlay shortcuts as ${asEditor ? 'Editor' : 'Admin'}`, async ({
    page, context, request,
  }) => {
    const admin = {
      email: process.env.DIRECTUS_ADMIN_EMAIL,
      password: process.env.DIRECTUS_ADMIN_PASSWORD,
    };
    expect(Boolean(admin.email && admin.password), 'Local audit credentials are required').toBe(true);
    const login = await request.post(`${DIRECTUS}/auth/login`, {
      maxRedirects: 0,
      data: { ...admin, mode: 'json' },
    });
    expect(login.status(), 'Admin API login').toBe(200);
    const token = (await login.json()).data.access_token;
    const directusRequest = (method, path, options = {}) => request.fetch(`${DIRECTUS}${path}`, {
      method,
      maxRedirects: 0,
      headers: { Authorization: `Bearer ${token}` },
      ...options,
    });

    const suffix = randomUUID();
    const slug = `synthetic-${kind}-${suffix}`;
    const name = `Synthetic ${kind} ${suffix}`;
    const collection = `${kind}_overlay`;
    const keyField = `${kind}_key`;
    const itemsPath = `/items/${collection}`;
    const fixturePath = `/storefront-ops-bridge/${plural}`;
    const getOverlays = async () => {
      const result = await directusRequest('GET', itemsPath, {
        params: {
          fields: `id,status,${keyField}`,
          filter: JSON.stringify({ [keyField]: { _eq: slug } }),
        },
      });
      expect(result.status(), 'Find overlays by exact synthetic key').toBe(200);
      return (await result.json()).data;
    };
    const cleanupPaths = [];
    let overlayMayExist = false;

    await context.route('**/*', (route) =>
      ALLOWED_ORIGINS.has(new URL(route.request().url()).origin) ? route.continue() : route.abort()
    );

    try {
      let identity = admin;
      if (asEditor) {
        identity = { email: `audit-editor-${suffix}@example.com`, password: randomUUID() };
        const editor = await directusRequest('POST', '/users', {
          data: { ...identity, role: EDITOR_ROLE_ID, status: 'active', provider: 'default' },
        });
        expect(editor.status(), 'Create temporary Editor').toBe(200);
        const editorId = (await editor.json()).data.id;
        cleanupPaths.push(`/users/${editorId}`);
      }

      const fixture = await directusRequest('POST', fixturePath, { data: { name, slug, isActive: true } });
      expect(fixture.status(), `Create synthetic ${kind}`).toBe(201);
      const fixtureId = (await fixture.json()).id;
      expect(fixtureId, 'Synthetic catalogue fixture ID').toBeTruthy();
      cleanupPaths.unshift(`${fixturePath}/${fixtureId}`);

      if (kind === 'product') {
        const variant = await directusRequest('POST', `${fixturePath}/${fixtureId}/variants`, {
          data: { sku: `SKU-${suffix}`, name, amount: 1000, currency: 'RUB', stock: 7 },
        });
        expect(variant.status(), 'Create variant for the storefront product').toBe(201);
      }

      await uiLogin(page, identity);
      const respondToProfile = page.waitForResponse(`${DIRECTUS}/storefront-ops-bridge/access-profile`);
      const panelQuery = kind === 'product' ? '&panel=merch' : '';
      await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=${plural}&${kind}=${fixtureId}${panelQuery}`);
      const profileResponse = await respondToProfile;
      expect(profileResponse.status(), 'Workspace access profile').toBe(200);
      const profile = (await profileResponse.json()).data;
      expect(profile.roleKind).toBe(asEditor ? 'content' : 'admin');
      expect(PREVIEW_ORIGINS.has(new URL(profile.preview.baseUrl).origin), 'Isolated preview origin').toBe(true);

      const card = page.locator('.merch-card');
      const createButton = card.getByRole('button', { name: 'Создать оверлей', exact: true });
      await expect(createButton).toBeVisible();
      expect(await getOverlays()).toEqual([]);

      overlayMayExist = true;
      const createdPagePromise = context.waitForEvent('page', { timeout: 15_000 }).catch(() => null);
      const [post] = await Promise.all([
        page.waitForResponse((response) =>
          response.url() === `${DIRECTUS}${itemsPath}` && response.request().method() === 'POST'
        ),
        createButton.click(),
      ]);
      expect(post.status(), 'Create draft overlay through Directus').toBe(200);
      const overlayId = (await post.json()).data.id;
      const editorUrl = `${DIRECTUS}/admin/content/${collection}/${overlayId}`;
      const createdPage = await createdPagePromise;
      expect(createdPage, 'Creating the overlay opens its native editor in a new tab').toBeTruthy();
      await expect(createdPage).toHaveURL(editorUrl);
      await expect(createdPage.locator('.field[data-field="marketing_title"] input')).toBeVisible();
      await createdPage.close();

      const [openedPage] = await Promise.all([
        context.waitForEvent('page', { timeout: 15_000 }),
        card.getByRole('button', { name: 'Открыть оверлей', exact: true }).click(),
      ]);
      await expect(openedPage).toHaveURL(editorUrl);
      await openedPage.close();
      expect(await getOverlays()).toEqual([{ id: overlayId, status: 'draft', [keyField]: slug }]);

      const marker = `Synthetic draft overlay ${suffix}`;
      const saved = await directusRequest('PATCH', `${itemsPath}/${overlayId}`, {
        data: { marketing_title: marker },
      });
      expect(saved.status(), 'Save a draft-only storefront title').toBe(200);
      expect((await saved.json()).data).toMatchObject({ status: 'draft', marketing_title: marker });

      const nativeMint = await directusRequest('GET', `/storefront-ops-bridge/cms-preview/${collection}/${overlayId}`);
      expect(nativeMint.status(), 'Native signed item preview does not support overlays').toBe(400);
      expect((await nativeMint.json()).error).toBe('Предпросмотр поддерживается для page, campaign и banner.');

      const anonymousDraft = await request.get(`${JAVA}/content/preview/catalogue/${plural}/${slug}`, {
        maxRedirects: 0,
      });
      expect([401, 403], 'Catalogue preview requires authorization').toContain(anonymousDraft.status());

      const storefrontButton = card.getByRole('button', { name: 'Открыть на витрине', exact: true });
      await expect(storefrontButton).toBeVisible();
      await expect(card.getByRole('button', { name: 'Предпросмотр витрины', exact: true })).toHaveCount(0);
      const [storefrontPage] = await Promise.all([
        context.waitForEvent('page', { timeout: 15_000 }),
        storefrontButton.click(),
      ]);
      await expect(page.getByRole('status').getByText('Страница витрины открыта в новой вкладке.', { exact: true }))
        .toBeVisible();
      const previewPath = kind === 'product' ? `/product/${fixtureId}/${slug}` : `/category/${slug}`;
      await expect(storefrontPage).toHaveURL((url) =>
        PREVIEW_ORIGINS.has(url.origin) && url.pathname === previewPath && url.searchParams.get('cmsPreview') === '1'
      );
      const destination = await request.get(storefrontPage.url(), { maxRedirects: 0 });
      expect(destination.status(), 'Public storefront destination').toBe(200);
      const html = await destination.text();
      expect(html.includes(marker), 'Draft title is absent in the public storefront HTML').toBe(false);
      await expect(storefrontPage.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
    } finally {
      if (overlayMayExist) {
        try {
          const overlays = await getOverlays();
          cleanupPaths.unshift(...overlays.filter((item) => item[keyField] === slug)
            .map((item) => `${itemsPath}/${item.id}`));
        } catch {
          console.warn('Could not look up the synthetic overlay for cleanup.');
        }
      }
      for (const path of cleanupPaths) {
        try {
          const response = await directusRequest('DELETE', path);
          if (response.status() !== 204) console.warn(`Synthetic cleanup failed with HTTP ${response.status()} for ${path}`);
        } catch {
          console.warn(`Synthetic cleanup request failed for ${path}`);
        }
      }
    }
  });
}

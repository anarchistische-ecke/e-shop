import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const BRIDGE = '/storefront-ops-bridge';
const DATABASE = 'eshop-cms-functional-database-1';
const ROLES = {
  catalogue: '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10004',
  inventory: '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10005',
};

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT=1 required');
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

async function login(request, email, password) {
  const response = await request.post(`${DIRECTUS}/auth/login`, {
    maxRedirects: 0,
    data: { email, password, mode: 'json' },
  });
  expect(response.status(), 'POST /auth/login').toBe(200);
  const body = await response.json();
  const token = body?.data?.access_token;
  expect(token, 'access token').toBeTruthy();
  return token;
}

async function bridge(request, token, path, opts = {}) {
  return request.fetch(`${DIRECTUS}${BRIDGE}${path}`, {
    maxRedirects: 0,
    ...opts,
    headers: { ...(opts.headers ?? {}), Authorization: `Bearer ${token}` },
  });
}

async function withOperator({ page, request }, role, tab, run) {
  const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
  const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(adminEmail && adminPassword), 'Admin credentials required').toBe(true);

  const adminToken = await login(request, adminEmail, adminPassword);
  const headers = { Authorization: `Bearer ${adminToken}` };
  const userEmail = `operator-write-${randomUUID()}@example.com`;
  const userPassword = randomBytes(24).toString('base64url');
  const created = await request.post(`${DIRECTUS}/users`, {
    maxRedirects: 0,
    headers,
    data: { email: userEmail, password: userPassword, role, status: 'active', provider: 'default' },
  });
  expect(created.status(), 'create synthetic Directus user').toBe(200);
  const userId = (await created.json())?.data?.id;
  expect(userId, 'synthetic account id').toBeTruthy();

  try {
    const account = await request.get(`${DIRECTUS}/users/${userId}?fields=role`, { headers, maxRedirects: 0 });
    expect(account.status(), 'read synthetic operator role').toBe(200);
    expect((await account.json())?.data?.role, 'dedicated Directus role').toBe(role);

    const userToken = await login(request, userEmail, userPassword);
    const profile = await bridge(request, userToken, '/access-profile', { method: 'GET' });
    expect(profile.status(), 'GET bridge access-profile').toBe(200);
    const profileBody = await profile.json();
    expect(profileBody?.data?.roleKind, 'operator role bucket').toBe('content');
    const denied = await bridge(request, userToken, '/admin/tax-settings', {
      method: 'POST',
      data: {},
    });
    expect(denied.status(), 'POST denied admin/tax-settings').toBe(403);

    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(userEmail);
    const passwordInput = page.locator('input[type=password]');
    await passwordInput.fill(userPassword);
    await passwordInput.press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));
    await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=${tab}`);
    const workspace = page.locator('.storefront-ops.workspace');
    const nav = workspace.locator('.storefront-nav-desktop');
    const activeTab = role === ROLES.catalogue ? 'Товары' : 'Остатки';
    await expect(nav.getByRole('button', { name: activeTab, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('button', { name: 'Налоги', exact: true })).toHaveCount(0);

    await run(adminToken, workspace);
  } finally {
    const deleted = await request.delete(`${DIRECTUS}/users/${userId}`, { headers, maxRedirects: 0 });
    expect(deleted.status(), `remove synthetic Directus user ${userId}`).toBe(204);
  }
}

async function waitForBridgeWrite(page, path, method, action) {
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.origin === DIRECTUS && url.pathname === `${BRIDGE}${path}` && response.request().method() === method;
    }),
    action(),
  ]);
  return response;
}

async function readProduct(request, productId) {
  const response = await request.get(`${JAVA}/products/${productId}`, { maxRedirects: 0 });
  expect(response.status(), `Java product ${productId}`).toBe(200);
  return response.json();
}

function verifyAuditDatabase() {
  const project = execFileSync('docker', [
    'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DATABASE,
  ], { encoding: 'utf8', timeout: 10_000 }).trim();
  expect(project, 'use only the disposable audit database').toBe('eshop-cms-functional');
}

function cleanupStockAdjustment({ productId, variantId, sku, key }) {
  execFileSync('docker', [
    'exec', '-i', DATABASE, 'psql', '-X', '-U', 'directus', '-d', 'eshop', '-v', 'ON_ERROR_STOP=1', '-Atq',
    '-v', `product=${productId}`, '-v', `variant=${variantId}`, '-v', `sku=${sku}`, '-v', `key=${key}`,
  ], {
    input: `
      DELETE FROM stock_adjustment AS adjustment
      USING product_variant AS variant
      WHERE adjustment.variant_id = variant.id
        AND variant.id = :'variant'::uuid
        AND variant.product_id = :'product'::uuid
        AND variant.sku = :'sku'
        AND adjustment.idempotency_key = :'key';
    `,
    encoding: 'utf8',
    timeout: 10_000,
  });
}

test('Catalogue Operator writes a product through Studio and Java returns the saved changes', async ({ page, request }) => {
  const marker = randomUUID();
  const slug = `operator-product-${marker}`;
  const name = `Operator product ${marker}`;
  await withOperator({ page, request }, ROLES.catalogue, 'products', async (adminToken, workspace) => {
    let productId;
    try {
      const form = workspace.locator('#storefront-ops-product-form');
      await workspace.getByRole('button', { name: 'Новый товар', exact: true }).click();
      await form.getByLabel('Название', { exact: true }).fill(name);
      await form.getByLabel('Слаг', { exact: true }).fill(slug);
      await form.getByLabel('Описание', { exact: true }).fill('Initial synthetic description');

      const created = await waitForBridgeWrite(page, '/products', 'POST', () =>
        workspace.getByRole('button', { name: 'Создать товар', exact: true }).click());
      expect(created.status(), 'operator product create').toBe(201);
      productId = (await created.json()).id;
      expect(productId, 'synthetic product ID').toBeTruthy();
      await expect(workspace.getByText('Товар создан.', { exact: true })).toBeVisible();
      expect(await readProduct(request, productId)).toMatchObject({
        name, slug, description: 'Initial synthetic description',
      });

      await form.getByLabel('Описание', { exact: true }).fill('Updated synthetic description');
      const updated = await waitForBridgeWrite(page, `/products/${productId}`, 'PUT', () =>
        workspace.getByRole('button', { name: 'Сохранить товар', exact: true }).click());
      expect(updated.status(), 'operator product update').toBe(200);
      await expect(workspace.getByText('Товар сохранён.', { exact: true })).toBeVisible();
      expect(await readProduct(request, productId)).toMatchObject({
        name, slug, description: 'Updated synthetic description',
      });
    } finally {
      if (!productId) {
        const bySlug = await bridge(request, adminToken, `/products/${slug}`);
        if (bySlug.ok()) productId = (await bySlug.json()).id;
      }
      if (productId) {
        const deleted = await bridge(request, adminToken, `/products/${productId}`, { method: 'DELETE' });
        expect(deleted.status(), `remove synthetic product ${productId}`).toBe(204);
      }
    }
  });
});

test('Inventory Operator adjusts a SKU through Studio and Java returns the new stock', async ({ page, request }) => {
  verifyAuditDatabase();
  const marker = randomUUID();
  const sku = `E2E-OP-${marker}`;
  const key = `operator-adjust-${marker}`;

  await withOperator({ page, request }, ROLES.inventory, 'inventory', async (adminToken, workspace) => {
    let productId;
    let variantId;
    try {
      const product = await bridge(request, adminToken, '/products', {
        method: 'POST',
        data: { name: `Inventory role fixture ${marker}`, slug: sku.toLowerCase(), isActive: true },
      });
      expect(product.status(), 'fixture product create').toBe(201);
      productId = (await product.json()).id;
      expect(productId, 'synthetic product ID').toBeTruthy();
      const variant = await bridge(request, adminToken, `/products/${productId}/variants`, {
        method: 'POST',
        data: { sku, name: 'Role fixture variant', stock: 7, amount: 123000, currency: 'RUB' },
      });
      expect(variant.status(), 'fixture variant create').toBe(201);
      variantId = (await variant.json()).id;
      expect(variantId, 'synthetic variant ID').toBeTruthy();
      expect((await readProduct(request, productId)).variants).toContainEqual(
        expect.objectContaining({ id: variantId, sku, stock: 7 }));

      await page.reload();
      await workspace.getByPlaceholder('SKU, товар, бренд').fill(sku);
      const card = workspace.locator('button.list-card').filter({ hasText: sku });
      await expect(card).toHaveCount(1);
      await card.click();
      const form = workspace.locator('#storefront-ops-inventory-form');
      await form.getByLabel('Изменение', { exact: true }).fill('2');
      await form.getByLabel('Причина', { exact: true }).fill('Synthetic inventory operator adjustment');
      await form.getByLabel('Ключ идемпотентности', { exact: true }).fill(key);

      const adjusted = await waitForBridgeWrite(page, '/inventory/adjust', 'POST', () =>
        workspace.getByRole('button', { name: 'Применить корректировку', exact: true }).click());
      expect(adjusted.status(), 'operator stock write').toBe(201);
      expect(new URL(adjusted.url()).searchParams.get('idempotencyKey')).toBe(key);
      expect(await adjusted.json()).toMatchObject({ variantId, stock: 9, applied: true });
      await expect(workspace.getByText('Корректировка применена.', { exact: true })).toBeVisible();
      expect((await readProduct(request, productId)).variants).toContainEqual(
        expect.objectContaining({ id: variantId, sku, stock: 9 }));
    } finally {
      if (productId && variantId) cleanupStockAdjustment({ productId, variantId, sku, key });
      if (productId) {
        const deleted = await bridge(request, adminToken, `/products/${productId}`, { method: 'DELETE' });
        expect(deleted.status(), `remove synthetic product ${productId}`).toBe(204);
      }
    }
  });
});

import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';

test.describe('storefront-ops inventory live', () => {
  test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT=1 required');

  test('inventory adjust flow, idempotency and validation', async ({ page, request }) => {
    const email = process.env.DIRECTUS_ADMIN_EMAIL;
    const password = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);

    const loginRes = await request.post(`${DIRECTUS}/auth/login`, {
      data: { email, password, mode: 'json' },
    });
    expect(loginRes.ok(), 'directus login').toBeTruthy();
    const loginBody = await loginRes.json();
    const token = loginBody?.data?.access_token ?? loginBody?.access_token;
    expect(token, 'access token').toBeTruthy();

    const bridge = async (path, opts = {}) => {
      const res = await request.fetch(`${DIRECTUS}/storefront-ops-bridge${path}`, {
        ...opts,
        headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) },
        maxRedirects: 0,
      });
      return res;
    };

    // Create synthetic product + variant
    let productId;
    let variantId;
    const sku = `E2E-${Date.now()}`;
    let hasAdjustmentHistory = false;
    try {
      const pRes = await bridge('/products', {
        method: 'POST',
        data: { name: 'E2E Inventory Product', slug: sku.toLowerCase(), description: 'e2e', isActive: true },
      });
      expect(pRes.status(), 'product create').toBe(201);
      productId = (await pRes.json()).id;

      const vRes = await bridge(`/products/${productId}/variants`, {
        method: 'POST',
        data: { sku, name: 'E2E Variant', stock: 7, amount: 123000, currency: 'RUB' },
      });
      expect(vRes.status(), 'variant create').toBe(201);
      variantId = (await vRes.json()).id;
      expect(variantId).toBeTruthy();

      // Java product public API returns product
      const jRes = await request.get(`${JAVA}/products/${productId}`, { maxRedirects: 0 });
      expect(jRes.status(), 'public Java product').toBe(200);
      expect((await jRes.json()).variants).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: variantId, sku, stock: 7 }),
      ]));

      async function readStock() {
        const response = await bridge('/workspace/inventory');
        expect(response.status(), 'workspace inventory').toBe(200);
        const row = (await response.json()).items.find((item) => item.variantId === variantId);
        return row?.stock;
      }

      expect(await readStock()).toBe(7);

      // Browser login
      await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
      await page.goto(`${DIRECTUS}/admin/login`);
      await page.locator('input[type=email]').fill(email);
      const pw = page.locator('input[type=password]');
      await pw.fill(password);
      await pw.press('Enter');
      await expect(page).not.toHaveURL(/login/);

      // Navigate to inventory workspace
      await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=inventory`);
      const search = page.getByPlaceholder(/SKU, товар, бренд/);
      await search.fill(sku);

      const card = page.locator('.list-card', { hasText: sku });
      await expect(card).toHaveCount(1);
      await card.click();

      const form = page.locator('#storefront-ops-inventory-form');
      await expect(form).toBeVisible();

      const deltaInput = form.getByLabel('Изменение', { exact: true });
      const keyInput = form.getByLabel('Ключ идемпотентности', { exact: true });
      const reasonInput = form.getByLabel('Причина', { exact: true });
      const newKeyBtn = page.getByRole('button', { name: 'Новый ключ' });
      const applyBtn = page.getByRole('button', { name: 'Применить корректировку' });

      // New key button generates distinct nonempty value
      const key0 = await keyInput.inputValue();
      expect(key0).toBeTruthy();
      await newKeyBtn.click();
      const key1 = await keyInput.inputValue();
      expect(key1).toBeTruthy();
      expect(key1).not.toBe(key0);

      await keyInput.clear();
      await applyBtn.click();
      await expect(page.getByRole('alert')).toContainText('Укажите ключ идемпотентности');
      expect(await readStock()).toBe(7);
      await newKeyBtn.click();

      async function adjust(delta, key) {
        await expect(applyBtn).toBeEnabled();
        await deltaInput.fill(String(delta));
        await reasonInput.fill('Synthetic inventory audit');
        await keyInput.fill(key);
        const [response] = await Promise.all([
          page.waitForResponse((response) =>
            new URL(response.url()).pathname === '/storefront-ops-bridge/inventory/adjust' &&
            response.request().method() === 'POST'
          ),
          applyBtn.click(),
        ]);
        expect(new URL(response.url()).searchParams.get('idempotencyKey')).toBe(key);
        return response;
      }

      const key = await keyInput.inputValue();
      const first = await adjust(2, key);
      expect(first.status(), 'first adjustment').toBe(201);
      expect((await first.json()).applied).toBe(true);
      hasAdjustmentHistory = true;
      expect(await readStock()).toBe(9);

      const repeated = await adjust(2, key);
      expect(repeated.status(), 'idempotent repeat').toBe(200);
      expect((await repeated.json()).applied).toBe(false);
      expect(await readStock()).toBe(9);

      await newKeyBtn.click();
      const negative = await adjust(-100, await keyInput.inputValue());
      expect(negative.ok(), 'insufficient stock must be rejected').toBe(false);
      await expect(page.getByRole('alert')).toContainText('Недостаточно запаса');
      expect(await readStock()).toBe(9);

      const blockedVariant = await bridge(`/products/${productId}/variants/${variantId}`, { method: 'DELETE' });
      expect(blockedVariant.status(), 'variant delete with history').toBe(409);
      const blockedProduct = await bridge(`/products/${productId}`, { method: 'DELETE' });
      expect(blockedProduct.status(), 'product delete with history').toBe(409);
      expect((await blockedProduct.json()).message).toContain('Снимите его с продажи');
      expect(await readStock()).toBe(9);

      const importTab = page.getByRole('button', { name: 'Импорт' });
      await importTab.click();

      const dryRunBtn = page.getByRole('button', { name: 'Проверить файл' });
      const commitBtn = page.getByRole('button', { name: 'Обновить остатки' });
      await expect(dryRunBtn).toBeDisabled();
      await expect(commitBtn).toBeDisabled();

      const importFile = `audit-stock-${sku}.csv`;
      const importFileInput = page.locator('.storefront-ops.workspace input[type=file]');
      await importFileInput.setInputFiles({
        name: importFile,
        mimeType: 'text/csv',
        buffer: Buffer.from(
          `Номенклатура.Артикул;Номенклатура;stock\n${sku};Synthetic item;12\n`
        ),
      });

      await expect(dryRunBtn).toBeEnabled();
      const [dryRunResponse] = await Promise.all([
        page.waitForResponse((response) =>
          new URL(response.url()).pathname === '/storefront-ops-bridge/admin/imports/catalogue/dry-run' &&
          response.request().method() === 'POST'
        ),
        dryRunBtn.click(),
      ]);
      expect(dryRunResponse.ok(), 'catalogue import dry-run').toBeTruthy();
      const dryRunBody = await dryRunResponse.json();
      expect(dryRunBody.job?.validRows, 'dry-run valid rows').toBe(1);
      expect(dryRunBody.job?.invalidRows, 'dry-run invalid rows').toBe(0);
      expect(await readStock()).toBe(9);

      await expect(commitBtn).toBeEnabled();
      const [commitResponse] = await Promise.all([
        page.waitForResponse((response) =>
          new URL(response.url()).pathname === '/storefront-ops-bridge/admin/imports/catalogue/commit' &&
          response.request().method() === 'POST'
        ),
        commitBtn.click(),
      ]);
      expect(commitResponse.ok(), 'catalogue import commit').toBeTruthy();
      expect(await readStock()).toBe(12);

      const historyCard = page.locator('.list-card', { hasText: importFile });
      await expect(historyCard).toHaveCount(1);
    } finally {
      if (productId) {
        if (hasAdjustmentHistory) {
          const deactivateRes = await bridge(`/products/${productId}`, {
            method: 'PUT',
            data: { name: 'E2E Inventory Product', slug: sku.toLowerCase(), description: 'e2e', isActive: false },
          });
          expect(deactivateRes.ok(), 'product deactivate in cleanup').toBe(true);
        } else {
          expect((await bridge(`/products/${productId}`, { method: 'DELETE' })).status()).toBe(204);
        }
      }
    }
  });
});
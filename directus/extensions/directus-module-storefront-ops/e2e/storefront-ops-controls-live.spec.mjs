import { test, expect } from '@playwright/test';

const BASE = 'http://127.0.0.1:18555';
const AUDIT = process.env.CMS_FUNCTIONAL_AUDIT === '1';
const EMAIL = process.env.DIRECTUS_ADMIN_EMAIL || '';
const PASSWORD = process.env.DIRECTUS_ADMIN_PASSWORD || '';

test.describe('storefront-ops controls (live)', () => {
  test.skip(!AUDIT, 'requires CMS_FUNCTIONAL_AUDIT=1');

  test.use({ baseURL: BASE });

  async function login(page) {
    expect(Boolean(EMAIL && PASSWORD), 'Local audit credentials are required').toBe(true);
    await page.goto('/admin/login');
    await page.locator('input[type=email]').fill(EMAIL);
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/admin/login'));
    await page.context().addCookies([
      { name: 'license-banner-dismissed', value: 'true', url: BASE },
    ]);
  }

  test('alerts threshold and analytics calculator', async ({ page }) => {
    await login(page);

    const alertsBridge = page.waitForResponse(
      (r) => r.url().includes('/storefront-ops-bridge/admin/alerts/low-stock') &&
        !r.url().includes('/settings') && r.request().method() === 'GET',
    );
    await page.goto('/admin/storefront-ops?tab=alerts');
    const alertsResp = await alertsBridge;
    expect(alertsResp.status()).toBe(200);
    const alertsBody = await alertsResp.json();
    const original = alertsBody.threshold;
    expect(typeof original).toBe('number');
    const bumped = original + 1;

    const thresholdInput = page
      .locator('label.ops-field', { hasText: 'Глобальный порог' })
      .locator('input[type=number]');
    await expect(thresholdInput).toHaveValue(String(original));

    try {
      await thresholdInput.fill(String(bumped));
      const putResp = page.waitForResponse(
        (r) => r.url().includes('/storefront-ops-bridge/admin/alerts/low-stock/settings') &&
          r.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: 'Сохранить порог' }).click();
      const put = await putResp;
      expect(put.status()).toBeLessThan(300);
      expect(put.ok()).toBeTruthy();

      await page.reload();
      const afterInput = page
        .locator('label.ops-field', { hasText: 'Глобальный порог' })
        .locator('input[type=number]');
      await expect(afterInput).toHaveValue(String(bumped));
    } finally {
      // restore original via same UI
      const restoreInput = page
        .locator('label.ops-field', { hasText: 'Глобальный порог' })
        .locator('input[type=number]');
      await restoreInput.fill(String(original));
      const restorePut = page.waitForResponse(
        (r) => r.url().includes('/storefront-ops-bridge/admin/alerts/low-stock/settings') &&
          r.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: 'Сохранить порог' }).click();
      const rp = await restorePut;
      expect(rp.ok()).toBeTruthy();
    }

    await page.getByRole('button', { name: 'Аналитика', exact: true }).click();

    const fromInput = page.locator('label', { hasText: 'С' }).locator('input[type=datetime-local]');
    const toInput = page.locator('label', { hasText: 'По' }).locator('input[type=datetime-local]');
    await expect(fromInput).toBeVisible();
    await expect(toInput).toBeVisible();
    await fromInput.fill('2025-01-01T10:00');
    await toInput.fill('2025-02-01T10:00');

    const reports = ['managers', 'orders', 'payment-links', 'metrika'];
    async function captureAnalyticsReads(buttonName) {
      const [responses] = await Promise.all([
        Promise.all(reports.map((report) => page.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.pathname === `/storefront-ops-bridge/admin/analytics/${report}` &&
            url.searchParams.has('from') && url.searchParams.has('to');
        }))),
        page.getByRole('button', { name: buttonName, exact: true }).click(),
      ]);
      for (const response of responses) {
        expect(response.status(), new URL(response.url()).pathname).toBe(200);
        const params = new URL(response.url()).searchParams;
        for (const key of ['from', 'to']) {
          expect(Number.isFinite(Date.parse(params.get(key))), key).toBe(true);
        }
      }
      const orderConversion = await responses[1].json();
      const metric = page.locator('.metric-card').filter({
        has: page.getByText('Заказов создано', { exact: true }),
      });
      await expect(metric.locator('strong')).toHaveText(String(orderConversion.created));
    }

    await captureAnalyticsReads('Обновить аналитику');
    await captureAnalyticsReads('Рассчитать');

  });

  test('tax mode CRUD isolated INACTIVE only', async ({ page, request }) => {
    await login(page);

    const stamp = Date.now();
    const fixtureName = `E2E-Fixture-${stamp}`;
    const updatedName = `${fixtureName}-upd`;
    let createdId = null;

    await page.goto('/admin/storefront-ops?tab=tax');
    await page.getByRole('button', { name: 'Новый режим' }).click();

    const form = page.locator('#storefront-ops-tax-form');
    await expect(form).toBeVisible();
    await form.locator('label.ops-field', { hasText: 'Название' }).locator('input[type=text]').fill(fixtureName);
    await form.locator('label.ops-field', { hasText: 'Статус' }).locator('select').selectOption('INACTIVE');

    const activeBox = form.locator('input[type=checkbox]');
    await expect(activeBox).not.toBeChecked();

    try {
      const createResp = page.waitForResponse(
        (r) => r.url().includes('/storefront-ops-bridge/admin/tax-settings') &&
          r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: 'Создать режим' }).click();
      const created = await createResp;
      expect(created.status()).toBeGreaterThanOrEqual(200);
      expect(created.status()).toBeLessThan(300);
      const createdBody = await created.json();
      createdId = createdBody?.id ?? createdBody?.data?.id ?? null;

      const createdItem = page.locator('button.list-card', { hasText: fixtureName });
      await expect(createdItem).toBeVisible();
      expect(createdId).toBeTruthy();
      await createdItem.click();

      const editForm = page.locator('#storefront-ops-tax-form');
      const nameInput = editForm.locator('label.ops-field', { hasText: 'Название' }).locator('input[type=text]');
      await nameInput.fill(updatedName);

      const updateResp = page.waitForResponse(
        (r) => r.url().includes('/storefront-ops-bridge/admin/tax-settings/') &&
          r.request().method() === 'PUT',
      );
      await page.getByRole('button', { name: 'Сохранить режим' }).click();
      const updated = await updateResp;
      expect(updated.ok()).toBeTruthy();

      await page.reload();
      const updatedItem = page.locator('button.list-card', { hasText: updatedName });
      await updatedItem.click();
      await expect(nameInput).toHaveValue(updatedName);

      page.once('dialog', (d) => d.accept());
      const deleteResp = page.waitForResponse(
        (r) => r.url().includes('/storefront-ops-bridge/admin/tax-settings/') &&
          r.request().method() === 'DELETE',
      );
      await page.getByRole('button', { name: 'Удалить' }).click();
      const del = await deleteResp;
      expect(del.ok()).toBeTruthy();
      createdId = null;

      await expect(page.locator('button.list-card', { hasText: updatedName })).toHaveCount(0);
    } finally {
      if (createdId) {
        const login = await request.post(`${BASE}/auth/login`, {
          data: { email: EMAIL, password: PASSWORD, mode: 'json' },
          maxRedirects: 0,
        });
        expect(login.status()).toBe(200);
        const { data } = await login.json();
        const deleted = await request.delete(`${BASE}/storefront-ops-bridge/admin/tax-settings/${createdId}`, {
          headers: { Authorization: `Bearer ${data.access_token}` },
          maxRedirects: 0,
        });
        expect(deleted.ok(), 'cleanup inactive tax mode').toBe(true);
      }
    }
  });
});

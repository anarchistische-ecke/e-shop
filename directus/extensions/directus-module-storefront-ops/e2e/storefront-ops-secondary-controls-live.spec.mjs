import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const BASE = 'http://127.0.0.1:18555';
const AUDIT = process.env.CMS_FUNCTIONAL_AUDIT === '1';
const EMAIL = process.env.DIRECTUS_ADMIN_EMAIL || '';
const PASSWORD = process.env.DIRECTUS_ADMIN_PASSWORD || '';
const DB = 'eshop-cms-functional-database-1';
const BRIDGE = '/storefront-ops-bridge';
const ALERTS = `${BASE}${BRIDGE}/admin/alerts/low-stock`;

test.use({
  baseURL: BASE,
  actionTimeout: 10_000,
  timezoneId: 'UTC',
  screenshot: 'off',
  trace: 'off',
  video: 'off',
});

// Threshold/alerts tests share global state; run this file with --workers=1.
test.describe('storefront-ops secondary controls (live)', () => {
  test.skip(!AUDIT, 'requires CMS_FUNCTIONAL_AUDIT=1');

  async function login(page) {
    expect(Boolean(EMAIL && PASSWORD), 'Local audit credentials are required').toBe(true);
    await page.context().addCookies([
      { name: 'license-banner-dismissed', value: 'true', url: BASE },
    ]);
    await page.goto('/admin/login');
    await page.locator('input[type=email]').fill(EMAIL);
    await page.locator('input[type=password]').fill(PASSWORD);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/admin/login'));
  }

  async function tokenFor(request) {
    const response = await request.post(`${BASE}/auth/login`, {
      data: { email: EMAIL, password: PASSWORD, mode: 'json' },
      maxRedirects: 0,
    });
    expect(response.status(), 'Sign in audit admin').toBe(200);
    const { data } = await response.json();
    return { Authorization: `Bearer ${data.access_token}` };
  }

  function psql(sql, vars = {}) {
    const args = ['exec', '-i', DB, 'psql', '-X', '-U', 'directus', '-d', 'eshop', '-v', 'ON_ERROR_STOP=1'];
    for (const [name, value] of Object.entries(vars)) args.push('-v', `${name}=${value}`);
    execFileSync('docker', args, { input: sql, encoding: 'utf8' });
  }

  async function createFixture(request, headers) {
    const name = `Audit Synthetic ${randomUUID()}`;
    const slug = `audit-synthetic-${randomUUID()}`;
    const product = await request.post(`${BASE}${BRIDGE}/products`, {
      headers,
      data: { name, slug, description: 'audit', isActive: false },
      maxRedirects: 0,
    });
    expect(product.status(), 'Create synthetic product').toBe(201);
    const { id } = await product.json();
    const sku = `AUDIT-${randomUUID()}`;
    try {
      const variant = await request.post(`${BASE}${BRIDGE}/products/${id}/variants`, {
        headers,
        data: { sku, name, stock: 7, amount: 123000, currency: 'RUB' },
        maxRedirects: 0,
      });
      expect(variant.status(), 'Create synthetic variant').toBe(201);
      return { id, name, sku, variantId: (await variant.json()).id };
    } catch (error) {
      await deleteFixture(request, headers, id);
      throw error;
    }
  }

  async function deleteFixture(request, headers, id) {
    const response = await request.delete(`${BASE}${BRIDGE}/products/${id}`, { headers, maxRedirects: 0 });
    expect(response.status(), 'Delete synthetic product').toBe(204);
  }

  test('share link and denied clipboard copy', async ({ page, browser }) => {
    const headers = await tokenFor(page.request);
    const fixture = await createFixture(page.request, headers);
    let recipient;
    try {
      await login(page);
      await page.goto('/admin/storefront-ops?tab=products');
      const workspace = page.locator('.storefront-ops');
      await page.getByPlaceholder('Название, слаг, бренд').fill(fixture.name);
      const card = workspace.locator('button.list-card').filter({ hasText: fixture.name });
      await expect(card).toBeVisible();
      await card.click();
      const nav = page.getByRole('navigation', { name: 'Разделы товара' });
      await nav.getByRole('button', { name: 'Варианты', exact: true }).click();
      await expect(nav.getByRole('button', { name: 'Варианты', exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(page).toHaveURL(new RegExp(`tab=products.*product=${fixture.id}.*panel=variants`));

      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
      await page.getByRole('button', { name: 'Копировать ссылку', exact: true }).click();
      const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
      await expect.poll(readClipboard).toBe(page.url());
      const copied = await readClipboard();

      recipient = await browser.newContext({ baseURL: BASE });
      const rp = await recipient.newPage();
      await rp.addInitScript(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: () => Promise.reject(new DOMException('Clipboard blocked by audit fixture', 'NotAllowedError')),
        });
      });
      await login(rp);
      await rp.goto(copied);
      await expect(rp.getByRole('heading', { name: fixture.name })).toBeVisible();
      const rnav = rp.getByRole('navigation', { name: 'Разделы товара' });
      await expect(rnav.getByRole('button', { name: 'Варианты', exact: true })).toHaveAttribute('aria-current', 'page');

      await expect(rp.locator('.variant-card').getByText(fixture.sku, { exact: true })).toBeVisible();
      const before = rp.url();
      await rp.getByRole('button', { name: 'Копировать ссылку', exact: true }).click();
      await expect(rp.locator('.storefront-ops').getByRole('alert')).toContainText('Clipboard blocked by audit fixture');
      await expect(rp.locator('.storefront-ops').getByRole('status')).toHaveCount(0);
      expect(rp.url()).toBe(before);
    } finally {
      try {
        await recipient?.close();
      } finally {
        await deleteFixture(page.request, headers, fixture.id);
      }
    }
  });

  test('alerts list reflects actual stock threshold', async ({ page }) => {
    const headers = await tokenFor(page.request);
    const fixture = await createFixture(page.request, headers);
    let original;

    try {
      await login(page);
      const [alertsResponse] = await Promise.all([
        page.waitForResponse((response) =>
          response.url() === ALERTS && response.request().method() === 'GET',
        { timeout: 10_000 }),
        page.goto('/admin/storefront-ops?tab=alerts'),
      ]);
      expect(alertsResponse.status()).toBe(200);
      original = (await alertsResponse.json()).threshold;
      expect(typeof original).toBe('number');

      const input = page.getByLabel('Глобальный порог');
      const save = page.getByRole('button', { name: 'Сохранить порог', exact: true });
      const row = page.locator('.storefront-ops .workspace-list article.list-card')
        .filter({ hasText: fixture.sku });
      await expect(page.getByText('Проверяю остатки')).toBeHidden();
      await expect(input).toHaveValue(String(original));

      async function saveThreshold(threshold) {
        await input.fill(String(threshold));
        const [response] = await Promise.all([
          page.waitForResponse((response) =>
            response.url() === `${ALERTS}/settings` && response.request().method() === 'PUT',
          { timeout: 10_000 }),
          save.click(),
        ]);
        expect(response.status()).toBe(200);
        expect(response.request().postDataJSON().threshold).toBe(threshold);
        await expect(save).toBeEnabled();
        return response.json();
      }

      const atStock = await saveThreshold(7);
      expect(atStock.rows.some((item) => item.variantId === fixture.variantId)).toBe(false);
      await expect(row).toHaveCount(0);

      const aboveStock = await saveThreshold(8);
      expect(aboveStock.rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ variantId: fixture.variantId, stock: 7 }),
      ]));
      await expect(row).toBeVisible();
      await expect(row).toContainText('7 шт.');

      await page.reload();
      await expect(input).toHaveValue('8');
      await expect(row).toBeVisible();
    } finally {
      try {
        if (typeof original === 'number') {
          const restored = await page.request.put(`${ALERTS}/settings`, {
            headers,
            data: { threshold: original },
            maxRedirects: 0,
          });
          expect(restored.status(), 'Restore original global threshold').toBe(200);
          expect((await restored.json()).threshold).toBe(original);
        }
      } finally {
        await deleteFixture(page.request, headers, fixture.id);
      }
    }
  });

  test('rejects negative and fractional alert thresholds', async ({ page }) => {
    const headers = await tokenFor(page.request);
    await login(page);

    const originalResponse = await page.request.get(ALERTS, { headers, maxRedirects: 0 });
    expect(originalResponse.status(), 'Read original global threshold').toBe(200);
    const original = (await originalResponse.json()).threshold;
    expect(typeof original).toBe('number');

    const input = page.getByLabel('Глобальный порог');
    const save = page.getByRole('button', { name: 'Сохранить порог', exact: true });
    const puts = [];
    const onRequest = (request) => {
      if (request.url() === `${ALERTS}/settings` && request.method() === 'PUT') {
        puts.push(request);
      }
    };
    page.on('request', onRequest);

    try {
      await page.goto('/admin/storefront-ops?tab=alerts');
      await expect(page.getByText('Проверяю остатки')).toBeHidden();
      await expect(input).toHaveValue(String(original));

      const error = page.getByRole('alert').filter({ hasText: 'Укажите целый порог от 0 до 2147483647.' });
      const invalidValues = ['-1', '7.5'];
      for (const value of invalidValues) {
        puts.length = 0;
        await input.fill(value);
        await save.click();
        await expect.soft(error, `Visible message for invalid value ${value}`).toBeVisible({ timeout: 2_000 });
        await expect(save).toBeEnabled();
        const liveResponse = await page.request.get(ALERTS, { headers, maxRedirects: 0 });
        expect(liveResponse.status(), 'Read live global threshold').toBe(200);
        expect.soft((await liveResponse.json()).threshold, `Threshold unchanged for ${value}`).toBe(original);
        expect.soft(puts, `No PUT for invalid value ${value}`).toHaveLength(0);
        await expect.soft(input, `Invalid value ${value} remains for repair`).toHaveValue(value);
      }

      await input.fill(String(original));
      const [saved] = await Promise.all([
        page.waitForResponse((response) =>
          response.url() === `${ALERTS}/settings` && response.request().method() === 'PUT',
        { timeout: 10_000 }),
        save.click(),
      ]);
      expect(saved.status(), 'Valid threshold can be saved after validation').toBe(200);
      await expect(error).toBeHidden();
      await expect(page.getByText('Порог низких остатков сохранён.', { exact: true })).toBeVisible();
      await page.reload();
      await expect(input).toHaveValue(String(original));
    } finally {
      page.off('request', onRequest);
      const currentResponse = await page.request.get(ALERTS, { headers, maxRedirects: 0 });
      expect.soft(currentResponse.status(), 'Check current threshold before restore').toBe(200);
      const current = currentResponse.ok() ? (await currentResponse.json()).threshold : original;
      if (current !== original) {
        const restored = await page.request.put(`${ALERTS}/settings`, {
          headers,
          data: { threshold: original },
          maxRedirects: 0,
        });
        expect(restored.status(), 'Restore original global threshold').toBe(200);
      }
      const verifyResponse = await page.request.get(ALERTS, { headers, maxRedirects: 0 });
      expect(verifyResponse.status(), 'Verify original global threshold readback').toBe(200);
      expect((await verifyResponse.json()).threshold).toBe(original);
    }
  });

  test('known synthetic analytics', async ({ page }) => {
    const project = execFileSync('docker', [
      'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DB,
    ], { encoding: 'utf8' }).trim();
    expect(project, 'Use only the disposable audit database').toBe('eshop-cms-functional');

    const customerId = randomUUID();
    const email = `audit-analytics-${customerId}@fixture.invalid`;
    psql(`
      BEGIN;
      INSERT INTO customer (id, first_name, last_name, street, city, postal_code, country, email)
      VALUES (:'customer', 'Audit', 'Buyer', 'Fixture', 'Fixture', '00000', 'RU', :'email');
      INSERT INTO customer_order (id, customer_id, status, total_amount, total_currency, receipt_email, public_token, order_date)
      SELECT gen_random_uuid(), :'customer', fixture.status, 1000, 'RUB', :'email', gen_random_uuid()::text, fixture.order_date
      FROM (VALUES
        ('PAID', '2040-04-04T12:00:00Z'::timestamptz),
        ('PENDING', '2040-04-04T12:00:00Z'::timestamptz),
        ('CANCELLED', '2040-04-04T12:00:00Z'::timestamptz),
        ('REFUNDED', '2040-04-04T12:00:00Z'::timestamptz),
        ('PAID', '2040-04-06T12:00:00Z'::timestamptz)
      ) AS fixture(status, order_date);
      COMMIT;
    `, { customer: customerId, email });

    try {
      await login(page);
      await page.goto('/admin/storefront-ops?tab=analytics');
      const from = page.getByLabel('С', { exact: true });
      const to = page.getByLabel('По', { exact: true });
      await from.fill('2040-04-04T00:00');
      await to.fill('2040-04-05T00:00');

      const btn = page.getByRole('button', { name: 'Обновить аналитику', exact: true });
      const [resp] = await Promise.all([
        page.waitForResponse((r) => {
          const url = new URL(r.url());
          return url.pathname === `${BRIDGE}/admin/analytics/orders` &&
            r.request().method() === 'GET' && url.searchParams.has('from') && url.searchParams.has('to');
        }, { timeout: 10_000 }),
        btn.click(),
      ]);
      expect(resp.status()).toBe(200);
      const params = new URL(resp.url()).searchParams;
      expect(params.get('from')).toBe('2040-04-04T00:00:00.000Z');
      expect(params.get('to')).toBe('2040-04-05T00:00:00.000Z');
      const data = await resp.json();
      expect(data).toMatchObject({
        created: 4,
        paid: 2,
        pending: 1,
        cancelled: 1,
        refunded: 1,
        checkoutToPaidRate: 0.5,
      });

      const section = page.locator('section.section-block').filter({ has: page.getByRole('heading', { name: 'Заказ → оплата' }) });
      const expectations = [
        ['Заказов создано', '4'],
        ['Оплачено', '2'],
        ['Ожидают оплаты', '1'],
        ['Отменено', '1'],
        ['Возвраты', '1'],
        ['Конверсия заказ → оплата', '50.0%'],
      ];
      for (const [label, value] of expectations) {
        const card = section.locator('.metric-card').filter({ has: page.getByText(label, { exact: true }) });
        await expect(card.getByText(value, { exact: true })).toBeVisible();
      }
    } finally {
      psql(`
        BEGIN;
        DELETE FROM customer_order WHERE customer_id = :'customer';
        DELETE FROM customer WHERE id = :'customer';
        COMMIT;
      `, { customer: customerId });
    }
  });
});

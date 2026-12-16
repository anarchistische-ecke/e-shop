import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13080';
const DATABASE = 'eshop-cms-functional-database-1';
const BRIDGE = '/storefront-ops-bridge';
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const ZERO = '00000000-0000-0000-0000-000000000000';
const MONEY = (amount) => ({ amount, currency: 'RUB' });

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

function psql(sql, vars) {
  const args = ['exec', '-i', DATABASE, 'psql', '-X', '-U', 'directus', '-d', 'eshop',
    '-v', 'ON_ERROR_STOP=1', '-Atq', ...Object.entries(vars).flatMap(([key, value]) => ['-v', `${key}=${value ?? ZERO}`])];
  return execFileSync('docker', args, { input: sql, encoding: 'utf8', timeout: 10_000 }).trim();
}

function cleanup({ email, key, cartId, variantId, code }) {
  psql(`BEGIN;
CREATE TEMP TABLE audit_orders ON COMMIT DROP AS
  SELECT id FROM customer_order WHERE receipt_email = :'email'
    AND (promo_code = :'code' OR id IN (SELECT order_id FROM order_checkout_attempt WHERE key_value = :'key'));
DELETE FROM metrika_outbox WHERE order_id IN (SELECT id FROM audit_orders);
DELETE FROM notification_outbox WHERE aggregate_id IN (SELECT id FROM audit_orders);
DELETE FROM order_checkout_attempt WHERE order_id IN (SELECT id FROM audit_orders)
  OR (order_id IS NULL AND key_value = :'key');
DELETE FROM order_item WHERE order_id IN (SELECT id FROM audit_orders);
DELETE FROM customer_order WHERE id IN (SELECT id FROM audit_orders);
DELETE FROM cart_item WHERE cart_id = :'cart'::uuid;
DELETE FROM cart WHERE id = :'cart'::uuid;
DELETE FROM idempotency_key WHERE user_id IN (SELECT id FROM customer WHERE email = :'email');
DELETE FROM customer WHERE email = :'email';
DELETE FROM stock_adjustment WHERE variant_id = :'variant'::uuid;
COMMIT;`, { email, key, cart: cartId, variant: variantId, code });
}

for (const exhausted of [false, true]) {
  test(`promo checkout ${exhausted ? 'exhausted after review' : 'eligible'}`, async ({ request, page }) => {
    const project = execFileSync('docker', ['inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DATABASE], { encoding: 'utf8' }).trim();
    expect(project, 'use only the disposable audit database').toBe('eshop-cms-functional');
    const marker = randomUUID().slice(0, 12);
    const email = process.env.DIRECTUS_ADMIN_EMAIL;
    const password = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(email && password), 'local Directus credentials').toBe(true);
    const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
    expect(login.status(), 'Directus API login').toBe(200);
    const token = (await login.json()).data?.access_token;
    expect(Boolean(token), 'Directus login supplied a token').toBe(true);
    const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
    const productName = `E2E promo checkout ${marker}`;
    const code = `PROMO-${marker}`.toUpperCase();
    const receiptEmail = `e2e-${marker}@example.test`;
    const f = { email: receiptEmail, key: null, cartId: null, variantId: null, promoId: null, productId: null, code };

    async function create(path, data) {
      const response = await request.post(`${DIRECTUS}${BRIDGE}${path}`, { ...admin, data });
      expect(response.status(), `create ${path}`).toBe(201);
      const { id } = await response.json();
      expect(id, 'synthetic fixture ID').toBeTruthy();
      return id;
    }

    async function ensurePaymentsDisabled() {
      const config = await request.get(`${JAVA}/payments/public-config`, OPTIONS);
      expect(config.status(), 'public payment config').toBe(200);
      expect((await config.json()).enabled, 'Provider must be disabled on the shared audit runtime').toBe(false);
    }

    await ensurePaymentsDisabled();
    try {
      f.productId = await create('/products', {
        name: productName, slug: `e2e-promo-checkout-${marker}`, description: productName, isActive: true,
      });
      f.variantId = await create(`/products/${f.productId}/variants`, {
        sku: `CHK-${marker}`, name: `E2E variant ${marker}`, stock: 7, ...MONEY(123000),
      });
      f.promoId = await create('/admin/promo-codes', {
        code, status: 'ACTIVE', discountAmount: 12345, thresholdAmount: 123000, maxRedemptions: 1,
      });
      const cart = await request.post(`${JAVA}/carts`, { ...OPTIONS, data: {} });
      expect(cart.status(), 'create anonymous cart').toBe(201);
      f.cartId = (await cart.json()).id;
      expect(f.cartId, 'cart ID').toBeTruthy();
      const items = await request.post(`${JAVA}/carts/${f.cartId}/items`, { ...OPTIONS, data: { variantId: f.variantId, quantity: 1 } });
      expect(items.status(), 'add synthetic variant').toBe(201);
      const allowed = (req) => {
        const u = new URL(req.url());
        const method = req.method();
        return ([JAVA, STOREFRONT].includes(u.origin) && ['GET', 'HEAD', 'OPTIONS'].includes(method))
          || (u.origin === JAVA && method === 'PUT' && u.pathname === `/carts/${f.cartId}/promo-code`)
          || (u.origin === JAVA && method === 'POST' && u.pathname === '/orders/checkout');
      };
      await page.route('**/*', (route) => allowed(route.request()) ? route.continue() : route.abort('blockedbyclient'));
      await page.addInitScript((cartId) => {
        if (location.origin === 'http://localhost:13080') localStorage.setItem('cartId', cartId);
      }, f.cartId);

      await page.goto(`${STOREFRONT}/cart`);
      await expect(page.getByText(productName, { exact: true }).first()).toBeVisible();
      await page.getByRole('button', { name: /У меня есть промокод/ }).click();
      await page.getByLabel('Промокод', { exact: true }).fill(code);
      const [promoResponse] = await Promise.all([
        page.waitForResponse((r) => r.url() === `${JAVA}/carts/${f.cartId}/promo-code` && r.request().method() === 'PUT'),
        page.getByRole('button', { name: 'Применить', exact: true }).click(),
      ]);
      expect(promoResponse.status(), 'eligible promo applied from the cart UI').toBe(200);
      await expect(page.getByText(`Применён промокод ${code}`, { exact: true })).toBeVisible();
      const total = page.getByText('К оплате за товары', { exact: true }).locator('xpath=following-sibling::*[1]');
      await expect(total).toContainText(/1\s?106,55\s*₽/);
      await page.getByRole('button', { name: 'Оформить заказ', exact: true }).click();
      await page.waitForURL(/\/checkout$/);
      await page.getByLabel(/Электронная почта/i).fill(receiptEmail);
      await page.getByLabel(/^Имя/i).fill('Иван Петров');
      await page.getByLabel(/^Телефон/i).fill('+79990000000');
      await page.getByLabel(/Город/i).fill('Москва');
      await page.getByLabel(/Улица, дом/i).fill('Тестовая улица, 1');
      await page.locator('#checkout-form').getByRole('button', { name: 'Проверить заказ' }).click();
      await expect(page.locator('#checkout-form').getByRole('button', { name: 'Перейти к оплате' })).toBeVisible();

      if (exhausted) {
        const count = psql(`UPDATE promo_code SET redemption_count = max_redemptions
          WHERE id = :'id'::uuid AND code = :'code' AND redemption_count = 0 AND max_redemptions = 1
          RETURNING redemption_count;`, { id: f.promoId, code });
        expect(count, 'exhaust only the synthetic code after review').toBe('1');
        const view = await request.get(`${JAVA}/carts/${f.cartId}/view`, OPTIONS);
        expect(view.status(), 'public cart view after stale promo').toBe(200);
        expect(await view.json()).toMatchObject({
          promoCode: code,
          pricing: { promoCodeStatus: 'LIMIT_REACHED', promoCodeDiscount: MONEY(0), finalTotal: MONEY(123000) },
        });
      }
      await ensurePaymentsDisabled();
      page.on('request', (req) => {
        if (req.url() === `${JAVA}/orders/checkout` && req.method() === 'POST') {
          f.key = req.headers()['idempotency-key'] ?? req.postDataJSON().idempotencyKey;
        }
      });
      const [checkout] = await Promise.all([
        page.waitForResponse((r) => r.url() === `${JAVA}/orders/checkout` && r.request().method() === 'POST'),
        page.locator('#checkout-form').getByRole('button', { name: 'Перейти к оплате' }).click(),
      ]);
      expect(Boolean(f.key), 'checkout contained an idempotency key').toBe(true);
      const submitted = checkout.request().postDataJSON();
      expect(submitted.cartId === f.cartId && submitted.receiptEmail === receiptEmail,
        'checkout submitted the synthetic cart and email').toBe(true);
      if (exhausted) {
        expect(checkout.status(), 'exhausted promo checkout conflict').toBe(409);
        expect(await checkout.json()).toMatchObject({ code: 'CHECKOUT_PROMO_LIMIT_REACHED' });
        await expect(page.getByText('Лимит промокода исчерпан', { exact: true })).toBeVisible();
        expect(psql("SELECT count(*) FROM customer_order WHERE receipt_email = :'email';",
          { email: receiptEmail }), 'no order for the rejected checkout').toBe('0');
        const cart = await request.get(`${JAVA}/carts/${f.cartId}/view`, OPTIONS);
        expect(cart.status()).toBe(200);
        expect(await cart.json()).toMatchObject({ promoCode: code });
        return;
      }
      expect(checkout.status(), 'disabled payment service 409').toBe(409);
      expect(await checkout.json()).toMatchObject({
        code: 'STATE_CONFLICT', message: expect.stringContaining('YooKassa integration is disabled'),
      });
      const review = page.getByRole('region', { name: 'Проверка и оплата' });
      await expect(review.getByText('Заказ уже обрабатывается', { exact: true })).toBeVisible();
      const orderId = psql(`SELECT o.id FROM customer_order o
        JOIN order_checkout_attempt a ON a.order_id = o.id
        WHERE o.receipt_email = :'email' AND a.key_value = :'key';`, { email: receiptEmail, key: f.key });
      expect(orderId, 'one persisted order for the captured checkout attempt').toMatch(/^[a-f0-9-]{36}$/);
      const orderResponse = await request.get(`${DIRECTUS}${BRIDGE}/admin/orders/${orderId}`, admin);
      expect(orderResponse.status(), 'Java order snapshot through Directus bridge').toBe(200);
      const { order } = await orderResponse.json();
      expect(order).toMatchObject({
        promoCode: code,
        status: 'PENDING',
        paymentId: null,
        appliedCartDiscountType: 'PROMO_CODE',
        totalAmount: MONEY(110655),
        promoCodeDiscount: MONEY(12345),
        promoCodeRedemptionRecorded: false,
        items: [{ variantId: f.variantId, quantity: 1 }],
      });
      const effectCounts = psql(`SELECT redemption_count,
          (SELECT count(*) FROM payment WHERE order_id = :'order'::uuid),
          (SELECT count(*) FROM notification_outbox WHERE aggregate_id = :'order'::uuid)
        FROM promo_code WHERE id = :'promo'::uuid AND code = :'code';`,
      { order: orderId, promo: f.promoId, code });
      expect(effectCounts).toBe('0|0|0');

      const submittedKey = f.key;
      const [retry] = await Promise.all([
        page.waitForResponse((response) =>
          response.url() === `${JAVA}/orders/checkout` && response.request().method() === 'POST'
        ),
        review.getByRole('button', { name: 'Проверить ещё раз', exact: true }).click(),
      ]);
      expect(retry.status()).toBe(409);
      expect(f.key === submittedKey, 'checkout retry reused the original idempotency key').toBe(true);
      expect(psql(`SELECT count(*) FROM customer_order WHERE receipt_email = :'email';`, {
        email: receiptEmail,
      }), 'checkout retry did not write a second order').toBe('1');
    } finally {
      try {
        cleanup(f);
      } finally {
        const paths = [
          f.promoId && `/admin/promo-codes/${f.promoId}`,
          f.productId && `/products/${f.productId}`,
        ].filter(Boolean);
        for (const path of paths) {
          const response = await request.delete(`${DIRECTUS}${BRIDGE}${path}`, admin);
          expect.soft(response.status(), `delete synthetic fixture ${path}`).toBe(204);
        }
      }
    }
  });
}

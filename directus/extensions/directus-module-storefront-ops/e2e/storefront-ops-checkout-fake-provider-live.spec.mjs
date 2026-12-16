import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { devices, expect, test } from '@playwright/test';

const ENABLED = process.env.CMS_FUNCTIONAL_AUDIT === '1' && process.env.CMS_CHECKOUT_FAKE_AUDIT === '1';
const MOBILE = process.env.CMS_CHECKOUT_FAKE_MOBILE_AUDIT === '1';
const JAVA = 'http://127.0.0.1:18180';
const STOREFRONT = 'http://localhost:13180';
const NET = 'eshop-checkout-fake-net';
const OPTIONS = { maxRedirects: 0, timeout: 8_000 };
const MONEY = (v) => ({ amount: v, currency: 'RUB' });

function dockerOut(args, input) {
  return execFileSync('docker', args, { encoding: 'utf8', input, timeout: 10_000 }).trim();
}
function psql(sql, params) {
  const args = ['exec', '-i', 'eshop-checkout-fake-pg', 'psql', '-X', '-U', 'audit_fake', '-d', 'eshop',
    '-v', 'ON_ERROR_STOP=1', '-Atq', ...Object.entries(params).flatMap(([key, value]) => ['-v', `${key}=${value}`])];
  return dockerOut(args, sql);
}
function inspect(name) {
  return JSON.parse(dockerOut(['inspect', name]))[0];
}
function assertFakeStack() {
  const net = JSON.parse(dockerOut(['network', 'inspect', NET]))[0];
  expect(net.Internal, 'dedicated network is internal').toBe(true);
  expect(net.Labels?.['com.openai.audit']).toBe('checkout-fake');
  const prefix = 'eshop-checkout-fake-';
  for (const service of ['java', 'pg', 'redis', 'provider']) {
    const container = inspect(prefix + service);
    expect(container.Config.Labels['com.openai.audit']).toBe('checkout-fake');
    expect(Object.keys(container.NetworkSettings.Networks), `${service} has only the internal network`).toEqual([NET]);
    expect(Object.values(container.NetworkSettings.Ports).flat().filter(Boolean), `${service} has no host port`).toEqual([]);
  }
  const ingress = inspect(prefix + 'ingress');
  expect(ingress.Config.Labels['com.openai.audit']).toBe('checkout-fake');
  expect(ingress.Config.Cmd).toContain('http://java:8080');
  expect(dockerOut(['port', prefix + 'ingress', '8080/tcp'])).toBe('127.0.0.1:18180');
  const java = inspect(prefix + 'java');
  for (const entry of [
    'YOOKASSA_BASE_URL=http://provider:8080/v3',
    'SPRING_MAIL_HOST=127.0.0.1',
    'SPRING_MAIL_PORT=1',
    'AUTH_MAGIC_LINK_ENABLED=false',
    'NOTIFICATIONS_ENABLED=false',
    'NOTIFICATIONS_DISPATCHER_ENABLED=false',
  ]) {
    expect(java.Config.Env.includes(entry), `required sidecar setting ${entry.split('=')[0]}`).toBe(true);
  }
}
async function bridge(request, path, data, method = 'POST') {
  const res = await request.fetch(`${JAVA}${path}`, {
    ...OPTIONS,
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Directus-Bridge-Token': process.env.CHECKOUT_FAKE_BRIDGE_TOKEN,
      'X-Directus-User-Role': 'admin',
      'X-Directus-User-Id': randomUUID(),
      'X-Directus-User-Email': 'audit-admin@example.test',
    },
    data,
  });
  return res;
}

const { defaultBrowserType: iphoneBrowser, ...iphone } = devices['iPhone 13'];

const PENDING_PROMO_AUDIT = process.env.CMS_CHECKOUT_FAKE_PENDING_PROMO_AUDIT === '1';
const SCHEDULED_PROMO_AUDIT = process.env.CMS_CHECKOUT_FAKE_SCHEDULED_PROMO_AUDIT === '1';

test.use({
  trace: 'off',
  video: 'off',
  screenshot: 'off',
  serviceWorkers: 'block',
  ...(MOBILE ? { ...iphone, browserName: iphoneBrowser } : {}),
});

test.describe('checkout fake provider live', () => {
  test.skip(!ENABLED, 'opt-in via CMS_FUNCTIONAL_AUDIT=1 and CMS_CHECKOUT_FAKE_AUDIT=1');

  const scenarios = MOBILE
    ? [{ exhausted: false, chooseVariant: false }, { exhausted: false, chooseVariant: true }]
    : [{ exhausted: false, chooseVariant: false }, { exhausted: true, chooseVariant: false }];
  for (const { exhausted, chooseVariant } of scenarios) {
    const surface = MOBILE ? 'iPhone WebKit' : 'browser';
    const state = MOBILE ? (chooseVariant ? 'selected variant' : 'single default variant') : (exhausted ? 'exhausted' : 'eligible');
    test(`${surface} checkout ${state}`, async ({ browser, page, request }) => {
      assertFakeStack();
      if (MOBILE) {
        expect(browser.browserType().name(), 'actual browser engine').toBe('webkit');
        expect(page.viewportSize()).toEqual(iphone.viewport);
      }
      expect(Boolean(process.env.CHECKOUT_FAKE_BRIDGE_TOKEN), 'dedicated synthetic bridge token').toBe(true);
      const cfg = await request.get(`${JAVA}/payments/public-config`, OPTIONS);
      expect(cfg.status(), 'public payments config').toBe(200);
      expect((await cfg.json()).enabled, 'payments enabled').toBe(true);

      const tag = randomUUID().slice(0, 8);
      const productName = `Audit product ${tag}`;
      const code = `AUD${tag.toUpperCase()}`;
      const receiptEmail = `buyer-${tag}@checkout.test`;
      const prod = await bridge(request, '/internal/directus/catalogue/products', {
        name: productName, slug: `audit-product-${tag}`, isActive: true,
      });
      expect(prod.status(), 'create synthetic product').toBe(201);
      const { id: productId } = await prod.json();
      const variantName = `Variant ${tag}`;
      const variant = await bridge(request, `/internal/directus/catalogue/products/${productId}/variants`, {
        sku: `AUD-${tag}`, name: variantName, amount: 123000, currency: 'RUB', stock: 7,
      });
      expect(variant.status(), 'create synthetic variant').toBe(201);
      const { id: variantId } = await variant.json();
      const alternativeName = `Alternative ${tag}`;
      if (chooseVariant) {
        const alternative = await bridge(request, `/internal/directus/catalogue/products/${productId}/variants`, {
          sku: `AUD-ALT-${tag}`, name: alternativeName, amount: 119000, currency: 'RUB', stock: 5,
        });
        expect(alternative.status(), 'create the alternative variant').toBe(201);
      }
      const promo = await bridge(request, '/internal/directus/admin/promo-codes', {
        code, status: 'ACTIVE', discountAmount: 12345, thresholdAmount: 123000, maxRedemptions: 1,
      });
      expect(promo.status(), 'create synthetic promo').toBe(201);
      const { id: promoId } = await promo.json();

      const cart = await request.post(`${JAVA}/carts`, { ...OPTIONS, data: {} });
      expect(cart.status(), 'create anonymous cart').toBe(201);
      const { id: cartId } = await cart.json();
      if (!MOBILE) {
        const items = await request.post(`${JAVA}/carts/${cartId}/items`, { ...OPTIONS, data: { variantId, quantity: 1 } });
        expect(items.status(), 'add synthetic variant').toBe(201);
      }

      const allowed = (req) => {
        const u = new URL(req.url());
        const method = req.method();
        return ([JAVA, STOREFRONT].includes(u.origin) && ['GET', 'HEAD', 'OPTIONS'].includes(method))
          || (u.origin === JAVA && method === 'PUT' && u.pathname === `/carts/${cartId}/promo-code`)
          || (exhausted && u.origin === JAVA && method === 'DELETE' && u.pathname === `/carts/${cartId}/promo-code`)
          || (MOBILE && u.origin === JAVA && method === 'POST' && u.pathname === `/carts/${cartId}/items`)
          || (u.origin === JAVA && method === 'POST' && u.pathname === '/orders/checkout');
      };
      await page.route('**/*', (route) => allowed(route.request()) ? route.continue() : route.abort('blockedbyclient'));
      await page.addInitScript((cartId) => {
        if (location.origin === 'http://localhost:13180') localStorage.setItem('cartId', cartId);
      }, cartId);

      if (MOBILE) {
        const [product, cartView] = await Promise.all([
          page.goto(`${STOREFRONT}/product/${productId}/audit-product-${tag}`),
          page.waitForResponse((response) => response.url() === `${JAVA}/carts/${cartId}/view`
            && response.request().method() === 'GET', { timeout: 10_000 }),
        ]);
        expect(product.status(), 'the real product page renders').toBe(200);
        expect(cartView.status(), 'the hydrated storefront loaded the seeded cart').toBe(200);
        if (chooseVariant) {
          const option = (name) => page.getByRole('button', { name: new RegExp(`^${name} В наличии$`) });
          await option(alternativeName).tap();
          await expect(option(alternativeName)).toHaveAttribute('aria-pressed', 'true');
          await option(variantName).tap();
          await expect(option(variantName)).toHaveAttribute('aria-pressed', 'true');
          await expect(option(alternativeName)).toHaveAttribute('aria-pressed', 'false');
        }
        const [added] = await Promise.all([
          page.waitForResponse((response) => response.url() === `${JAVA}/carts/${cartId}/items`
            && response.request().method() === 'POST'),
          page.getByRole('button', { name: 'Добавить в корзину', exact: true }).tap(),
        ]);
        expect(added.status(), 'add the PDP variant to the real cart').toBe(201);
        expect(added.request().postDataJSON()).toMatchObject({ variantId, quantity: 1 });
        const view = await request.get(`${JAVA}/carts/${cartId}/view`, OPTIONS);
        expect(view.status()).toBe(200);
        const { items } = await view.json();
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ variantId, quantity: 1 });
      }
      await page.goto(`${STOREFRONT}/cart`);
      await expect(page.getByText(productName, { exact: true }).first()).toBeVisible();
      await page.getByRole('button', { name: /У меня есть промокод/ }).click();
      await page.getByLabel('Промокод', { exact: true }).fill(code);
      const [promoResponse] = await Promise.all([
        page.waitForResponse((r) => r.url() === `${JAVA}/carts/${cartId}/promo-code` && r.request().method() === 'PUT'),
        page.getByRole('button', { name: 'Применить', exact: true }).click(),
      ]);
      expect(promoResponse.status(), 'eligible promo applied from the cart UI').toBe(200);
      await expect(page.getByText(`Применён промокод ${code}`, { exact: true })).toBeVisible();
      const total = page.getByText('К оплате за товары', { exact: true }).locator('xpath=following-sibling::*[1]');
      await expect(total).toContainText(/1\s?106,55\s*₽/);
      const activate = (locator) => MOBILE ? locator.tap() : locator.click();
      const cartActions = MOBILE ? page.getByTestId('mobile-cart-checkout-bar') : page;
      await activate(cartActions.getByRole('button', { name: 'Оформить заказ', exact: true }));
      await page.waitForURL(/\/checkout$/);
      await page.getByLabel(/Электронная почта/i).fill(receiptEmail);
      await page.getByLabel(/^Имя/i).fill('Иван Петров');
      await page.getByLabel(/^Телефон/i).fill(`+7999${randomInt(1_000_000, 10_000_000)}`);
      await page.getByLabel(/Город/i).fill('Москва');
      await page.getByLabel(/Улица, дом/i).fill('Тестовая улица, 1');
      const reviewButton = page.locator('#checkout-form').getByRole('button', { name: 'Проверить заказ' });
      const paymentButton = page.locator('#checkout-form').getByRole('button', { name: 'Перейти к оплате' });
      await activate(reviewButton);
      await expect(paymentButton).toBeVisible();

      if (exhausted) {
        const count = psql(`UPDATE promo_code SET redemption_count = max_redemptions
          WHERE id = :'id'::uuid AND code = :'code' AND redemption_count = 0 AND max_redemptions = 1
          RETURNING redemption_count;`, { id: promoId, code });
        expect(count, 'exhaust only the synthetic code after review').toBe('1');
        const view = await request.get(`${JAVA}/carts/${cartId}/view`, OPTIONS);
        expect(view.status(), 'public cart view after stale promo').toBe(200);
        expect(await view.json()).toMatchObject({
          promoCode: code,
          pricing: { promoCodeStatus: 'LIMIT_REACHED', promoCodeDiscount: MONEY(0), finalTotal: MONEY(123000) },
        });
      }
      const [checkout] = await Promise.all([
        page.waitForResponse((r) => r.url() === `${JAVA}/orders/checkout` && r.request().method() === 'POST'),
        activate(paymentButton),
      ]);
      expect(Boolean(checkout.request().postDataJSON().idempotencyKey), 'checkout contained an idempotency key').toBe(true);
      if (exhausted) {
        expect(checkout.status(), 'exhausted promo checkout conflict').toBe(409);
        expect(await checkout.json()).toMatchObject({ code: 'CHECKOUT_PROMO_LIMIT_REACHED' });
        await expect(page.getByText('Лимит промокода исчерпан', { exact: true })).toBeVisible();
        expect(psql("SELECT count(*) FROM customer_order WHERE receipt_email = :'email';",
          { email: receiptEmail }), 'no order for the rejected checkout').toBe('0');
        const cart = await request.get(`${JAVA}/carts/${cartId}/view`, OPTIONS);
        expect(cart.status()).toBe(200);
        expect(await cart.json()).toMatchObject({ promoCode: code });
        await page.getByRole('link', { name: 'В корзину', exact: true }).click();
        const promoForm = page.locator('form').filter({ has: page.getByLabel('Промокод', { exact: true }) });
        await expect(promoForm.getByLabel('Промокод', { exact: true })).toHaveValue(code);
        await expect(promoForm.getByText(`Лимит промокода ${code} исчерпан`, { exact: true })).toBeVisible();
        const [removed] = await Promise.all([
          page.waitForResponse((res) => res.url() === `${JAVA}/carts/${cartId}/promo-code`
            && res.request().method() === 'DELETE'),
          promoForm.getByRole('button', { name: 'Удалить', exact: true }).click(),
        ]);
        expect(removed.status(), 'remove retained promo from original cart').toBe(200);
        await expect(promoForm.getByLabel('Промокод', { exact: true })).toHaveValue('');
        await expect(page.getByText('К оплате за товары', { exact: true }).locator('..')).toContainText(/1\s?230/);
        return;
      }
      expect(checkout.status(), 'real checkout').toBe(201);
      const body = await checkout.json();
      const order = body.order;
      expect(order.status, 'order pending').toBe('PENDING');
      expect(order.totalAmount, 'order total').toEqual(MONEY(110655));
      expect(order.promoCode, 'typed promo').toBe(code);
      expect(order.promoCodeDiscount).toEqual(MONEY(12345));
      expect(order.appliedCartDiscountType).toBe('PROMO_CODE');
      expect(body.payment.confirmationUrl.startsWith(`${STOREFRONT}/`), 'confirmation URL on separate storefront origin').toBe(true);
      const count = () => psql("SELECT redemption_count FROM promo_code WHERE id = :'id'::uuid AND code = :'code';", {
        id: promoId, code,
      });
      expect(count(), 'pending order leaves the redemption count unchanged').toBe('0');
      await expect(page).toHaveURL((url) =>
        url.origin === STOREFRONT && url.pathname === '/account' && url.searchParams.get('order') === order.id
      );

      const refresh1 = await request.post(`${JAVA}/orders/public/${order.publicToken}/refresh-payment`, OPTIONS);
      expect(refresh1.status()).toBe(200);
      const paid = await refresh1.json();
      expect(paid.status).toBe('PAID');
      expect(paid.totalAmount).toEqual(order.totalAmount);
      expect(Boolean(paid.promoCodeRedemptionRecorded)).toBe(true);
      const refresh2 = await request.post(`${JAVA}/orders/public/${order.publicToken}/refresh-payment`, OPTIONS);
      expect(refresh2.status()).toBe(200);
      expect((await refresh2.json()).status).toBe('PAID');
      expect(count(), 'settlement and replay recorded only an applied redemption').toBe('1');
      expect(psql("SELECT variant_id FROM order_item WHERE order_id = :'order'::uuid;", {
        order: order.id,
      }), 'the paid order persisted the selected product variant').toBe(variantId);
      expect(psql(`SELECT count(*) FROM payment
        WHERE order_id = :'order'::uuid AND status = 'COMPLETED' AND provider_payment_id LIKE 'fake-%';`,
      { order: order.id })).toBe('1');
      expect(psql(`SELECT count(*) FROM notification_outbox
        WHERE aggregate_id = :'order'::uuid
        AND (sent_at IS NOT NULL OR attempt_count > 0 OR status <> 'PENDING');`,
      { order: order.id }), 'no queued notification was attempted or sent').toBe('0');
    });
  }

  for (const expires of [false, true]) {
    test(`one promo slot under concurrent checkout and provider ${expires ? 'expiry' : 'settlement'}`, async ({ request }) => {
      test.skip(!PENDING_PROMO_AUDIT, 'opt-in via CMS_CHECKOUT_FAKE_PENDING_PROMO_AUDIT=1');
      assertFakeStack();
      expect(Boolean(process.env.CHECKOUT_FAKE_BRIDGE_TOKEN), 'dedicated synthetic bridge token').toBe(true);
      const cfg = await request.get(`${JAVA}/payments/public-config`, OPTIONS);
      expect(cfg.status(), 'public payments config').toBe(200);
      expect((await cfg.json()).enabled, 'payments enabled').toBe(true);

      const tag = randomUUID().slice(0, 8);
      const code = `AUD${tag.toUpperCase()}`;
      const prod = await bridge(request, '/internal/directus/catalogue/products', {
        name: `Audit product ${tag}`, slug: `audit-product-${tag}`, isActive: true,
      });
      expect(prod.status(), 'create synthetic product').toBe(201);
      const { id: productId } = await prod.json();
      const variant = await bridge(request, `/internal/directus/catalogue/products/${productId}/variants`, {
        sku: `AUD-${tag}`, name: `Variant ${tag}`, amount: 123000, currency: 'RUB', stock: 7,
      });
      expect(variant.status(), 'create synthetic variant').toBe(201);
      const { id: variantId } = await variant.json();
      const promo = await bridge(request, '/internal/directus/admin/promo-codes', {
        code, status: 'ACTIVE', discountAmount: 12345, thresholdAmount: 123000, maxRedemptions: 1,
      });
      expect(promo.status(), 'create synthetic promo').toBe(201);
      const { id: promoId } = await promo.json();
      const counts = () => psql(`SELECT redemption_count,
          (SELECT count(*) FROM customer_order WHERE applied_promo_code_id = promo.id AND promo_code_hold_active)
        FROM promo_code promo WHERE id = :'id'::uuid AND code = :'code';`, {
        id: promoId, code,
      });
      expect(counts(), 'promo starts unused').toBe('0|0');

      const stageCart = async (expectedPromoStatus = 200) => {
        const cart = await request.post(`${JAVA}/carts`, { ...OPTIONS, data: {} });
        expect(cart.status(), 'create anonymous cart').toBe(201);
        const { id: cartId } = await cart.json();
        const items = await request.post(`${JAVA}/carts/${cartId}/items`, { ...OPTIONS, data: { variantId, quantity: 1 } });
        expect(items.status(), 'add synthetic variant').toBe(201);
        const applied = await request.put(`${JAVA}/carts/${cartId}/promo-code`, { ...OPTIONS, data: { code } });
        expect(applied.status(), 'promo application for a fresh cart').toBe(expectedPromoStatus);
        return cartId;
      };

      const emailPrefix = expires ? 'promo-audit-expired' : SCHEDULED_PROMO_AUDIT ? 'promo-audit-delayed-paid' : 'buyer';
      const prepare = async (suffix) => ({
        cartId: await stageCart(),
        receiptEmail: `${emailPrefix}-${tag}-${suffix}@checkout.test`,
        customerName: `Buyer ${suffix}`,
        phone: `+7999${randomInt(1_000_000, 10_000_000)}`,
        homeAddress: 'Москва, Тестовая улица, 1',
        returnUrl: `${STOREFRONT}/account`,
        orderPageUrl: `${STOREFRONT}/order`,
        idempotencyKey: randomUUID(),
      });
      const checkout = (data) => request.post(`${JAVA}/orders/checkout`, { ...OPTIONS, data });
      const candidates = await Promise.all([prepare('a'), prepare('b')]);
      const results = await Promise.all(candidates.map(checkout));
      const statuses = await Promise.all(results.map(async (result) => {
        const body = await result.json();
        return { status: result.status(), error: body.code, fields: body.fieldErrors?.map(({ field }) => field) };
      }));
      expect(statuses.map(({ status }) => status).sort(), JSON.stringify(statuses)).toEqual([201, 409]);
      const winner = results.find((result) => result.status() === 201);
      const loser = results.findIndex((result) => result.status() === 409);
      const rejected = candidates[loser];
      expect(await results[loser].json()).toMatchObject({ code: 'CHECKOUT_PROMO_LIMIT_REACHED' });
      const { order, payment } = await winner.json();
      expect(order).toMatchObject({
        status: 'PENDING', promoCode: code, totalAmount: MONEY(110655), promoCodeDiscount: MONEY(12345),
      });
      expect(payment.confirmationUrl.startsWith(`${STOREFRONT}/`)).toBe(true);
      expect(counts(), 'one held slot and no redeemed slot').toBe('0|1');
      const adminPromoPath = `/internal/directus/admin/promo-codes/${promoId}`;
      const adminPromo = await bridge(request, adminPromoPath, undefined, 'GET');
      expect(adminPromo.status()).toBe(200);
      expect(await adminPromo.json()).toMatchObject({ redemptionCount: 0, activeHoldCount: 1 });
      const adminDelete = await bridge(request, adminPromoPath, undefined, 'DELETE');
      expect(adminDelete.status(), 'a held code cannot be deleted').toBe(409);
      expect(psql(`SELECT count(*) FROM customer_order WHERE receipt_email = :'email';`,
        { email: rejected.receiptEmail }), 'rejected checkout produced no order').toBe('0');
      const retained = await request.get(`${JAVA}/carts/${rejected.cartId}/view`, OPTIONS);
      expect(retained.status()).toBe(200);
      expect(await retained.json()).toMatchObject({ promoCode: code, pricing: { promoCodeStatus: 'LIMIT_REACHED' } });

      const refresh = async () => {
        const result = await request.post(`${JAVA}/orders/public/${order.publicToken}/refresh-payment`, OPTIONS);
        expect(result.status()).toBe(200);
        return result.json();
      };
      let reconciled;
      if (SCHEDULED_PROMO_AUDIT) {
        await expect.poll(counts, { timeout: 20_000 }).toBe(expires ? '0|0' : '1|0');
        const publicOrder = await request.get(`${JAVA}/orders/public/${order.publicToken}`, OPTIONS);
        expect(publicOrder.status()).toBe(200);
        reconciled = await publicOrder.json();
      } else {
        reconciled = await refresh();
      }
      expect(reconciled).toMatchObject({
        status: expires ? 'CANCELLED' : 'PAID',
        totalAmount: MONEY(110655),
        promoCodeRedemptionRecorded: !expires,
      });
      expect(counts()).toBe(expires ? '0|0' : '1|0');
      const adminReconciled = await bridge(request, adminPromoPath, undefined, 'GET');
      expect(adminReconciled.status()).toBe(200);
      expect(await adminReconciled.json()).toMatchObject({ redemptionCount: expires ? 0 : 1, activeHoldCount: 0 });
      const paidNotice = () => psql(`SELECT status, attempt_count FROM notification_outbox
        WHERE aggregate_id = :'orderId'::uuid AND type = 'ORDER_PAID';`, { orderId: order.id });
      if (SCHEDULED_PROMO_AUDIT) {
        await expect.poll(paidNotice, { message: 'only confirmed payment queues a paid notification' })
          .toBe(expires ? '' : 'PENDING|0');
      }

      if (expires) {
        const resumed = await checkout(rejected);
        expect(resumed.status(), 'released slot can be used by the previously rejected cart').toBe(201);
        expect((await resumed.json()).order).toMatchObject({ totalAmount: MONEY(110655) });
        expect(counts()).toBe('0|1');
      } else {
        expect((await refresh()).status).toBe('PAID');
        expect(counts(), 'replayed settlement consumes only one use').toBe('1|0');
        if (SCHEDULED_PROMO_AUDIT) {
          expect(paidNotice(), 'replayed settlement keeps exactly one untouched notification').toBe('PENDING|0');
        }
        await stageCart(400);
      }
    });
  }
});

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const STUDIO = 'http://127.0.0.1:18655';
const JAVA = 'http://127.0.0.1:18180';
const RECEIPT_RELAY = 'http://127.0.0.1:18182';
const ORDERS = '/storefront-ops-bridge/admin/orders';
const STACK = 'eshop-checkout-fake';
const OPTIONS = { maxRedirects: 0, timeout: 8000 };

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_RECEIPT_FAKE_AUDIT !== '1',
  'requires both CMS_FUNCTIONAL_AUDIT=1 and CMS_RECEIPT_FAKE_AUDIT=1');
test.use({ actionTimeout: 8000, screenshot: 'off', video: 'off', trace: 'off' });

function docker(args, input) {
  return execFileSync('docker', args, { encoding: 'utf8', input, timeout: 10_000 }).trim();
}

function psql(sql, vars = {}) {
  const args = ['exec', '-i', `${STACK}-pg`, 'psql', '-X', '-U', 'audit_fake', '-d', 'eshop', '-Atq', '-v', 'ON_ERROR_STOP=1'];
  for (const [key, value] of Object.entries(vars)) args.push('-v', `${key}=${value}`);
  return docker(args, sql);
}

function guardFakeStack() {
  const network = `${STACK}-net`;
  const [net] = JSON.parse(docker(['network', 'inspect', network]));
  expect(net.Internal && net.Labels?.['com.openai.audit'] === 'checkout-fake').toBe(true);
  for (const service of ['java', 'pg', 'provider', 'studio']) {
    const [container] = JSON.parse(docker(['inspect', `${STACK}-${service}`]));
    expect(container.Config.Labels['com.openai.audit']).toBe('checkout-fake');
    expect(Object.keys(container.NetworkSettings.Networks)).toEqual([network]);
    expect(Object.values(container.NetworkSettings.Ports).flat().filter(Boolean)).toEqual([]);
  }

  for (const [service, port] of [['ingress', 18180], ['studio-ingress', 18655], ['receipt-ingress', 18182]]) {
    const [ingress] = JSON.parse(docker(['inspect', `${STACK}-${service}`]));
    expect(ingress.Config.Labels['com.openai.audit']).toBe('checkout-fake');
    expect(docker(['port', `${STACK}-${service}`, '8080/tcp'])).toBe(`127.0.0.1:${port}`);
  }
  const [java] = JSON.parse(docker(['inspect', `${STACK}-java`]));
  for (const setting of [
    'YOOKASSA_BASE_URL=http://provider:8080/v3',
    'NOTIFICATIONS_ENABLED=false',
    'NOTIFICATIONS_DISPATCHER_ENABLED=false',
    'SPRING_MAIL_HOST=127.0.0.1',
    'SPRING_MAIL_PORT=1',
    'YOOKASSA_RECEIPT_RECONCILIATION_ENABLED=false',
  ]) {
    expect(java.Config.Env.includes(setting), setting).toBe(true);
  }
}

function providerAudit(providerId, makeReady = false) {
  expect(providerId).toMatch(/^fake-[a-f0-9]+$/);
  const control = makeReady ? '/receipt-ready' : '';
  const script = `
import base64, sys
from urllib.request import Request, urlopen
auth = "Basic " + base64.b64encode(b"synthetic:fake-checkout-only").decode()
request = Request(sys.argv[1], headers={"Authorization": auth}, method=sys.argv[2])
with urlopen(request, timeout=5) as response:
    print(response.read().decode())
`;
  return JSON.parse(docker([
    'exec', `${STACK}-provider`, 'python', '-c', script,
    `http://127.0.0.1:8080/audit/payments/${providerId}${control}`, makeReady ? 'POST' : 'GET',
  ]));
}

function seed(fixture) {
  psql(`
    BEGIN;
    INSERT INTO product (id, name, slug, is_active, created_at, updated_at)
      VALUES (:'product', :'productName', :'sku', true, NOW(), NOW());
    INSERT INTO product_variant (id, sku, name, product_id, stock_quantity, price_amount, price_currency, created_at, updated_at)
      VALUES (:'variant', :'sku', 'Receipt Variant', :'product', 10, 4500, 'RUB', NOW(), NOW());
    INSERT INTO customer (id, first_name, last_name, street, city, postal_code, country, email, created_at, updated_at)
      VALUES (:'customer', 'Audit', 'Buyer', 'Fixture', 'Fixture', '00000', 'RU', :'email', NOW(), NOW());
    INSERT INTO customer_order
      (id, customer_id, status, total_amount, total_currency, delivery_amount, delivery_currency,
       contact_phone, receipt_email, public_token, order_date, created_at, updated_at)
      VALUES (:'order', :'customer', 'PENDING', 10000, 'RUB', 1000, 'RUB',
       '+79990000000', :'email', :'token', NOW(), NOW(), NOW());
    INSERT INTO order_item
      (order_id, variant_id, product_name, quantity, unit_price_amount, unit_price_currency, created_at, updated_at)
      VALUES (:'order', :'variant', :'productName', 2, 4500, 'RUB', NOW(), NOW());
    COMMIT;
  `, fixture);
}

function cleanup(fixture) {
  psql(`
    BEGIN;
    DELETE FROM notification_outbox WHERE aggregate_id = :'order';
    DELETE FROM payment WHERE order_id = :'order';
    DELETE FROM order_item WHERE order_id = :'order';
    DELETE FROM customer_order WHERE id = :'order';
    DELETE FROM customer WHERE id = :'customer';
    DELETE FROM product_variant WHERE id = :'variant';
    DELETE FROM product WHERE id = :'product';
    COMMIT;
  `, fixture);
  expect(psql(`
    SELECT
      (SELECT count(*) FROM customer_order WHERE id = :'order') +
      (SELECT count(*) FROM order_item WHERE order_id = :'order') +
      (SELECT count(*) FROM customer WHERE id = :'customer') +
      (SELECT count(*) FROM product_variant WHERE id = :'variant') +
      (SELECT count(*) FROM product WHERE id = :'product') +
      (SELECT count(*) FROM payment WHERE order_id = :'order') +
      (SELECT count(*) FROM notification_outbox WHERE aggregate_id = :'order');
  `, fixture), 'No synthetic receipt rows remain').toBe('0');
}

function paymentRows(order) {
  return JSON.parse(psql(`
    SELECT coalesce(json_agg(json_build_object(
      'paymentId', p.id, 'providerPaymentId', p.provider_payment_id, 'status', p.status,
      'receiptRegistration', p.receipt_registration, 'receiptUrl', p.receipt_url, 'orderStatus', o.status
    )), '[]'::json)
    FROM payment p JOIN customer_order o ON o.id = p.order_id WHERE p.order_id = :'order';
  `, { order }));
}

test('Studio reconciles pending and ready receipts from a real Java payment with a fake provider', async ({ page, request }) => {
  test.setTimeout(65_000);
  guardFakeStack();
  const email = process.env.CHECKOUT_FAKE_STUDIO_EMAIL;
  const password = process.env.CHECKOUT_FAKE_STUDIO_PASSWORD;
  expect(Boolean(email && password), 'Disposable Studio credentials are required').toBe(true);
  const cfg = await request.get(`${JAVA}/payments/public-config`, OPTIONS);
  expect(cfg.status()).toBe(200);
  expect(await cfg.json()).toMatchObject({ enabled: true, fiscalConfig: null });

  const tag = randomUUID();
  const fixture = {
    order: randomUUID(), customer: randomUUID(), product: randomUUID(), variant: randomUUID(),
    token: randomUUID(), email: `receipt-audit-${tag}@example.test`,
    sku: `receipt-${tag}`, productName: 'Synthetic Receipt Product',
  };
  const publicOrder = `${JAVA}/orders/public/${fixture.token}`;
  const orderDetail = `${STUDIO}${ORDERS}/${fixture.order}`;
  async function studioDetail(action) {
    const [response] = await Promise.all([
      page.waitForResponse((response) =>
        response.url() === orderDetail && response.request().method() === 'GET', { timeout: 8000 }),
      action(),
    ]);
    expect(response.status(), 'Real Java order detail through Studio').toBe(200);
    return (await response.json()).order;
  }

  try {
    seed(fixture);
    const pay = await request.post(`${publicOrder}/pay`, {
      ...OPTIONS, data: { receiptEmail: fixture.email, returnUrl: 'http://localhost:13180/account', confirmationMode: 'REDIRECT' },
    });
    expect(pay.status(), 'Create synthetic payment through Java').toBe(201);
    const { paymentId } = await pay.json();
    const stored = paymentRows(fixture.order);
    expect(stored).toHaveLength(1);
    const [created] = stored;
    const { providerPaymentId } = created;
    const pending = { paymentId, providerPaymentId, receiptRegistration: 'pending', receiptUrl: null };
    expect(created).toEqual({ ...pending, status: 'PENDING', orderStatus: 'PENDING' });
    const initial = providerAudit(providerPaymentId);
    expect(initial).toMatchObject({ paymentReadCount: 0, receiptReady: false });
    expect(initial.receipt).toMatchObject({
      tax_system_code: 1,
      customer: { email: fixture.email, phone: '+79990000000' },
      items: [
        { description: fixture.productName, quantity: 2, amount: { value: '45.00', currency: 'RUB' },
          vat_code: 1, payment_mode: 'full_prepayment', payment_subject: 'commodity' },
        { description: 'Доставка', quantity: 1, amount: { value: '10.00', currency: 'RUB' },
          vat_code: 1, payment_mode: 'full_prepayment', payment_subject: 'service' },
      ],
    });

    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: STUDIO }]);
    await page.goto(`${STUDIO}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/admin/login'));
    await page.goto(`${STUDIO}/admin/storefront-ops?tab=orders`);
    const search = page.locator('.order-search');
    await search.getByRole('searchbox').fill(fixture.email);
    await search.getByRole('button', { name: 'Найти', exact: true }).click();
    const card = page.locator('button.list-card').filter({ has: page.getByText(fixture.email, { exact: true }) });
    const settled = await studioDetail(() => card.click());
    expect(settled).toMatchObject({ status: 'PAID', paymentSummary: { ...pending, status: 'COMPLETED' } });
    expect(paymentRows(fixture.order)).toEqual([{ ...pending, status: 'COMPLETED', orderStatus: 'PAID' }]);
    expect(providerAudit(providerPaymentId).paymentReadCount).toBe(1);

    const receipt = page.getByText('Чек 54-ФЗ', { exact: true }).locator('..');
    const link = receipt.getByRole('link', { name: 'Открыть чек', exact: true });
    await expect(receipt.locator('dd')).toHaveText('pending');
    await expect(link).toHaveCount(0);

    expect(providerAudit(providerPaymentId, true)).toMatchObject({ receiptReady: true });
    const refresh = page.getByRole('button', { name: 'Обновить', exact: true });
    const receiptUrl = `${RECEIPT_RELAY}/audit/fake-receipts/${providerPaymentId}`;
    const ready = { ...pending, status: 'COMPLETED', receiptRegistration: 'succeeded', receiptUrl };
    const reconciled = await studioDetail(() => refresh.click());
    expect(reconciled).toMatchObject({ status: 'PAID', paymentSummary: ready });
    expect(paymentRows(fixture.order)).toEqual([{ ...ready, orderStatus: 'PAID' }]);
    expect(providerAudit(providerPaymentId).paymentReadCount).toBe(2);

    await expect(link).toHaveAttribute('href', receiptUrl);
    const [popup, receiptDocument] = await Promise.all([
      page.waitForEvent('popup'),
      page.context().waitForEvent('response', {
        predicate: (response) => response.url() === receiptUrl && response.request().isNavigationRequest(),
        timeout: 8000,
      }),
      link.click(),
    ]);
    expect(receiptDocument.status(), 'Provider synthetic receipt document').toBe(200);
    await expect(popup).toHaveURL(receiptUrl);
    await expect(popup.getByRole('heading', { name: 'Synthetic YooKassa receipt', exact: true })).toBeVisible();
    await expect(popup.getByText(providerPaymentId, { exact: true })).toBeVisible();
    await popup.close();

    expect(await studioDetail(() => refresh.click())).toMatchObject({ status: 'PAID', paymentSummary: ready });
    expect(providerAudit(providerPaymentId).paymentReadCount, 'A ready receipt skips CMS reconciliation').toBe(2);
    const replay = await request.post(`${publicOrder}/refresh-payment`, OPTIONS);
    expect(replay.status()).toBe(200);
    expect(await replay.json()).toMatchObject({ status: 'PAID', paymentSummary: ready });
    expect(providerAudit(providerPaymentId).paymentReadCount).toBe(3);
    expect(paymentRows(fixture.order)).toEqual([{ ...ready, orderStatus: 'PAID' }]);
    expect(psql(`
      SELECT count(*) FROM notification_outbox WHERE aggregate_id = :'order'
        AND (sent_at IS NOT NULL OR attempt_count > 0 OR status <> 'PENDING');
    `, fixture), 'No synthetic notification was attempted or sent').toBe('0');
    expect(Number(psql(`
      SELECT count(*) FROM notification_outbox WHERE aggregate_id = :'order' AND type = 'ORDER_PAID';
    `, fixture))).toBeLessThanOrEqual(1);
  } finally {
    cleanup(fixture);
  }
});

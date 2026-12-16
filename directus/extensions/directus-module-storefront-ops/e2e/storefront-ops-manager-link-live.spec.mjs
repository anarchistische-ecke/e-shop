import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18088';
const MANAGER = 'http://localhost:13086';
const KEYCLOAK = 'http://127.0.0.1:18087';
const MAIL_CAPTURE = 'http://127.0.0.1:18025';
const SMTP_AUDIT = process.env.CMS_MANAGER_LINK_SMTP_AUDIT === '1';
const DATABASE = 'eshop-cms-functional-database-1';
const BRIDGE = '/storefront-ops-bridge';
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const ZERO = '00000000-0000-0000-0000-000000000000';
const MONEY = (amount) => ({ amount, currency: 'RUB' });

test.skip(process.env.CMS_MANAGER_LINK_AUDIT !== '1', 'CMS_MANAGER_LINK_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

function psql(sql, vars) {
  const args = ['exec', '-i', DATABASE, 'psql', '-X', '-U', 'directus', '-d', 'eshop',
    '-v', 'ON_ERROR_STOP=1', '-Atq', ...Object.entries(vars).flatMap(([key, value]) => ['-v', `${key}=${value ?? ZERO}`])];
  return execFileSync('docker', args, { input: sql, encoding: 'utf8', timeout: 10_000 }).trim();
}

function cleanup({ email, managerEmail, cartId, variantId }, browserCartIds) {
  psql(`BEGIN;
CREATE TEMP TABLE audit_orders ON COMMIT DROP AS
  SELECT id FROM customer_order WHERE receipt_email = :'email';
CREATE TEMP TABLE audit_carts ON COMMIT DROP AS
  SELECT id FROM cart WHERE id = ANY(string_to_array(:'carts', ',')::uuid[])
    OR customer_id IN (SELECT id FROM customer WHERE email = :'manager');
DELETE FROM manager_payment_link WHERE order_id IN (SELECT id FROM audit_orders);
DELETE FROM metrika_outbox WHERE order_id IN (SELECT id FROM audit_orders);
DELETE FROM notification_outbox WHERE aggregate_id IN (SELECT id FROM audit_orders);
DELETE FROM order_checkout_attempt WHERE order_id IN (SELECT id FROM audit_orders);
DELETE FROM order_item WHERE order_id IN (SELECT id FROM audit_orders);
DELETE FROM customer_order WHERE id IN (SELECT id FROM audit_orders);
DELETE FROM cart_item WHERE cart_id IN (SELECT id FROM audit_carts);
DELETE FROM cart WHERE id IN (SELECT id FROM audit_carts);
DELETE FROM idempotency_key WHERE user_id IN (SELECT id FROM customer WHERE email IN (:'email', :'manager'));
DELETE FROM customer WHERE email IN (:'email', :'manager');
DELETE FROM stock_adjustment WHERE variant_id = :'variant'::uuid;
COMMIT;`, { email, manager: managerEmail, carts: [cartId, ...browserCartIds].filter(Boolean).join(','), variant: variantId });
}

test(`manager payment link: real Java, Keycloak, ${SMTP_AUDIT ? 'SMTP receipt and replay' : 'SMTP refusal warning'}`, async ({ request, page }) => {
  const username = process.env.CMS_MANAGER_LINK_USERNAME;
  const password = process.env.CMS_MANAGER_LINK_PASSWORD;
  const managerEmail = process.env.CMS_MANAGER_LINK_EMAIL;
  expect(Boolean(username && password), 'local Keycloak manager credentials').toBe(true);
  expect(managerEmail, 'disposable Manager fixture identity').toMatch(/^manager-link-[a-f0-9]+@example\.test$/);
  const project = execFileSync('docker', ['inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DATABASE], { encoding: 'utf8' }).trim();
  expect(project, 'use only the disposable audit database').toBe('eshop-cms-functional');
  const marker = randomUUID().slice(0, 12);
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const directusPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && directusPassword), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password: directusPassword, mode: 'json' } });
  expect(login.status(), 'Directus API login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus login supplied a token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const productName = `E2E manager link ${marker}`;
  const receiptEmail = `manager-link-customer-${marker}@example.test`;
  const f = { email: receiptEmail, managerEmail, cartId: null, variantId: null, productId: null };
  if (SMTP_AUDIT) {
    const capture = await request.get(`${MAIL_CAPTURE}/api/v1/messages?limit=20`, OPTIONS);
    expect(capture.status(), 'Dedicated loopback SMTP capture is available').toBe(200);
  }
  const paymentConfig = await request.get(`${JAVA}/payments/public-config`, OPTIONS);
  expect(paymentConfig.status()).toBe(200);
  expect((await paymentConfig.json()).enabled).toBe(false);

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${BRIDGE}${path}`, { ...admin, data });
    expect(response.status(), `create ${path}`).toBe(201);
    const { id } = await response.json();
    expect(id, 'synthetic fixture ID').toBeTruthy();
    return id;
  }

  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (![JAVA, MANAGER, KEYCLOAK].includes(u.origin)) return route.abort();
    return route.continue();
  });
  const browserCarts = [];
  page.on('response', (response) => {
    if (response.status() === 201 && response.url() === `${JAVA}/carts` && response.request().method() === 'POST') {
      browserCarts.push(response.json().then((cart) => cart.id));
    }
  });
  try {
    f.productId = await create('/products', {
      name: productName, slug: `e2e-manager-link-${marker}`, description: productName, isActive: true,
    });
    f.variantId = await create(`/products/${f.productId}/variants`, {
      sku: `MLK-${marker}`, name: `E2E variant ${marker}`, stock: 7, ...MONEY(123000),
    });
    const cart = await request.post(`${JAVA}/carts`, { ...OPTIONS, data: {} });
    expect(cart.status(), 'create anonymous cart').toBe(201);
    f.cartId = (await cart.json()).id;
    expect(f.cartId, 'cart ID').toBeTruthy();
    const items = await request.post(`${JAVA}/carts/${f.cartId}/items`, { ...OPTIONS, data: { variantId: f.variantId, quantity: 1 } });
    expect(items.status(), 'add synthetic variant').toBe(201);
    await page.addInitScript((cartId) => {
      if (location.origin === 'http://localhost:13086' && !localStorage.getItem('cartId')) {
        localStorage.setItem('cartId', cartId);
      }
    }, f.cartId);
    await page.goto(`${MANAGER}/manager/payment-link`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Войти через Keycloak', exact: true }).click();
    await page.waitForURL(`${KEYCLOAK}/**`, { timeout: 15_000 });
    await page.fill('#username', username);
    await page.fill('#password', password);
    await page.click('#kc-login');
    await expect(page.getByPlaceholder('Иван Иванов')).toBeVisible({ timeout: 15_000 });
    await page.fill('input[placeholder="Иван Иванов"]', 'Иванов Иван');
    await page.fill('input[placeholder="+7 900 000-00-00"]', '+7 900 111-22-33');
    await page.fill('input[placeholder="Город, улица, дом, квартира"]', 'Москва, улица Тестовая, дом 1, квартира 1');
    await page.fill('input[placeholder="pochta@example.ru"]', receiptEmail);
    const [response] = await Promise.all([
      page.waitForResponse((response) =>
        response.url() === `${JAVA}/orders/manager-link` && response.request().method() === 'POST'),
      page.getByRole('button', { name: 'Отправить ссылку', exact: true }).click(),
    ]);
    expect(response.status(), 'real Java POST /orders/manager-link').toBe(201);
    const body = await response.json();
    expect(body.emailSent, 'Java reports the delivery outcome').toBe(SMTP_AUDIT);
    const statusMessage = SMTP_AUDIT
      ? 'Ссылка создана и отправлена клиенту.'
      : 'Ссылка создана, но письмо не отправлено.';
    await expect(page.getByText(statusMessage, { exact: false })).toBeVisible();
    const orderUrl = `${MANAGER}/order/${body.publicToken}`;
    expect(body.orderUrl).toBe(orderUrl);
    await expect(page.getByRole('link', { name: 'Открыть', exact: true }))
      .toHaveAttribute('href', orderUrl);
    const readPersistedLink = () => psql(`
      SELECT link.status, link.manager_email, link.public_token, link.sent_at IS NULL, o.total_amount,
        (SELECT count(*) FROM payment WHERE order_id = o.id),
        (SELECT count(*) FROM customer_order WHERE receipt_email = :'email'),
        (SELECT count(*) FROM order_checkout_attempt WHERE order_id = o.id)
      FROM manager_payment_link link JOIN customer_order o ON o.id = link.order_id
      WHERE o.id = :'order' AND o.receipt_email = :'email';`, { order: body.orderId, email: receiptEmail });
    const expected = `${SMTP_AUDIT ? 'SENT' : 'CREATED'}|${managerEmail}|${body.publicToken}|${SMTP_AUDIT ? 'f' : 't'}|123000|0|1|1`;
    expect(readPersistedLink(), 'Exactly one order, link and checkout attempt, with no payment').toBe(expected);

    if (SMTP_AUDIT) {
      const readCapturedMessages = async () => {
        const messages = await request.get(`${MAIL_CAPTURE}/api/v1/messages?limit=20`, OPTIONS);
        expect(messages.status(), 'Read captured loopback SMTP messages').toBe(200);
        return (await messages.json()).messages.filter((message) =>
          message.To.some(({ Address }) => Address === receiptEmail)
        );
      };
      const captured = await readCapturedMessages();
      expect(captured).toHaveLength(1);
      const [{ ID: messageId }] = captured;
      expect(messageId).toMatch(/^[a-zA-Z0-9_-]+$/);
      const message = await request.get(`${MAIL_CAPTURE}/api/v1/message/${encodeURIComponent(messageId)}`, OPTIONS);
      expect(message.status()).toBe(200);
      const detail = await message.json();
      expect(detail.To.map(({ Address }) => Address)).toEqual([receiptEmail]);
      expect(detail.Cc ?? []).toEqual([]);
      expect(detail.Bcc ?? []).toEqual([]);
      expect(detail.From.Address).toBe('audit-shop@example.test');
      expect(detail.Subject).toBe('Заказ создан');
      expect(detail.Text).toContain(`Оплатить заказ: ${orderUrl}`);
      expect(detail.HTML).toContain(`href="${orderUrl}"`);
      expect(detail.Text).toContain(body.orderId);

      const { authorization } = await response.request().allHeaders();
      expect(Boolean(authorization?.startsWith('Bearer ')), 'Replay uses the actual Manager authorization').toBe(true);
      const replay = await request.post(`${JAVA}/orders/manager-link`, {
        ...OPTIONS, headers: { authorization }, data: response.request().postDataJSON(),
      });
      expect(replay.status()).toBe(200);
      expect(await replay.json()).toEqual(body);
      expect(readPersistedLink(), 'Replay retained a single order and checkout attempt').toBe(expected);
      expect((await readCapturedMessages()).map(({ ID }) => ID), 'Replay sent no additional mail').toEqual([messageId]);
    }
    console.log(JSON.stringify({ status: SMTP_AUDIT ? 'SENT' : 'CREATED', paid: false, replay: SMTP_AUDIT }));
  } finally {
    try {
      cleanup(f, await Promise.all(browserCarts));
    } finally {
      if (f.productId) {
        const response = await request.delete(`${DIRECTUS}${BRIDGE}/products/${f.productId}`, admin);
        expect.soft(response.status(), 'delete synthetic product').toBe(204);
      }
    }
  }
});

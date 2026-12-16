import { execFileSync } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const STUDIO = 'http://127.0.0.1:18655';
const JAVA = 'http://127.0.0.1:18180';
const STOREFRONT = 'http://localhost:13180';
const NETWORK = 'eshop-checkout-fake-net';
const PREFIX = 'eshop-checkout-fake-';
const BRIDGE = '/storefront-ops-bridge';
const MANAGER_ROLE = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10006';
const MONEY = (amount) => ({ amount, currency: 'RUB' });

test.skip(
  process.env.CMS_FUNCTIONAL_AUDIT !== '1'
    || process.env.CMS_CHECKOUT_FAKE_AUDIT !== '1'
    || process.env.CMS_REFUND_LIVE_AUDIT !== '1',
  'Run only against the dedicated fake-payment audit stack.',
);
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

function assertIsolation() {
  const inspect = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  const [network] = JSON.parse(inspect('network', 'inspect', NETWORK));
  expect(network.Internal).toBe(true);
  expect(network.Labels['com.openai.audit']).toBe('checkout-fake');
  for (const service of ['java', 'pg', 'provider', 'studio']) {
    const [container] = JSON.parse(inspect('inspect', PREFIX + service));
    expect(container.Config.Labels['com.openai.audit']).toBe('checkout-fake');
    expect(Object.keys(container.NetworkSettings.Networks)).toEqual([NETWORK]);
    expect(Object.values(container.NetworkSettings.Ports).flat().filter(Boolean)).toEqual([]);
  }
  for (const service of ['studio-ingress', 'ingress']) {
    const [container] = JSON.parse(inspect('inspect', PREFIX + service));
    expect(container.Config.Labels['com.openai.audit']).toBe('checkout-fake');
    expect(Object.keys(container.NetworkSettings.Networks)).toContain(NETWORK);
  }
  expect(inspect('port', PREFIX + 'studio-ingress', '8080/tcp')).toBe('127.0.0.1:18655');
  expect(inspect('port', PREFIX + 'ingress', '8080/tcp')).toBe('127.0.0.1:18180');
  const [java] = JSON.parse(inspect('inspect', PREFIX + 'java'));
  const [studio] = JSON.parse(inspect('inspect', PREFIX + 'studio'));
  expect(studio.Config.Env.includes('STOREFRONT_OPS_BACKEND_URL=http://java:8080'),
    'Studio forwards to the isolated Java container').toBe(true);
  for (const env of [
    'YOOKASSA_BASE_URL=http://provider:8080/v3',
    'SPRING_DATASOURCE_URL=jdbc:postgresql://db:5432/eshop',
    'SPRING_MAIL_HOST=127.0.0.1',
    'SPRING_MAIL_PORT=1',
    'AUTH_MAGIC_LINK_ENABLED=false',
    'NOTIFICATIONS_DISPATCHER_ENABLED=false',
  ]) {
    expect(java.Config.Env.includes(env), `required isolation setting ${env.split('=')[0]}`).toBe(true);
  }
}

async function loginStudio(page, email, password) {
  await page.context().route('**/*', (route) =>
    new URL(route.request().url()).origin === STUDIO ? route.continue() : route.abort()
  );
  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: STUDIO }]);
  await page.goto(`${STUDIO}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  const passwordInput = page.locator('input[type=password]');
  await passwordInput.fill(password);
  await passwordInput.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
}

async function tokenFor(request, email, password) {
  const login = await request.post(`${STUDIO}/auth/login`, {
    maxRedirects: 0,
    data: { email, password, mode: 'json' },
  });
  expect(login.status(), 'isolated Studio login').toBe(200);
  return { Authorization: `Bearer ${(await login.json()).data.access_token}` };
}

function psql(database, sql, bindings = {}) {
  return execFileSync('docker', [
    'exec', '-i', PREFIX + 'pg', 'psql', '-X', '-U', 'audit_fake', '-d', database,
    '-Atq', '-v', 'ON_ERROR_STOP=1', ...Object.entries(bindings).flatMap(([key, value]) => ['-v', `${key}=${value}`]),
  ], { input: sql, encoding: 'utf8', timeout: 10_000 }).trim();
}

function providerRefundAudit(providerId) {
  expect(providerId).toMatch(/^fake-[a-f0-9]+$/);
  const script = `
import base64, sys
from urllib.request import Request, urlopen
auth = "Basic " + base64.b64encode(b"synthetic:fake-checkout-only").decode()
request = Request(sys.argv[1], headers={"Authorization": auth})
with urlopen(request, timeout=5) as response:
    print(response.read().decode())
`;
  return JSON.parse(execFileSync('docker', [
    'exec', PREFIX + 'provider', 'python', '-c', script,
    `http://127.0.0.1:8080/audit/payments/${providerId}/refunds`,
  ], { encoding: 'utf8', timeout: 10_000 }));
}

async function verifyManagerOwnership({ browser, request, headers, suffix, receiptEmail, detailUrl, refundUrl, order }) {
  const bindings = { role: MANAGER_ROLE, policy: randomUUID(), access: randomUUID() };
  psql('checkout_studio_live', `
    BEGIN;
    INSERT INTO directus_roles (id, name, icon) VALUES (:'role', 'Менеджер', 'support_agent');
    INSERT INTO directus_policies (id, name, app_access, admin_access)
      VALUES (:'policy', 'Synthetic refund audit manager', true, false);
    INSERT INTO directus_access (id, role, policy)
      VALUES (:'access', :'role', :'policy');
    COMMIT;
  `, bindings);
  const userIds = [];
  let context;
  try {
    async function manager(label) {
      const email = `refund-${label}-${suffix}@example.com`;
      const password = randomUUID();
      const response = await request.post(`${STUDIO}/users`, {
        headers, maxRedirects: 0, data: { email, password, role: MANAGER_ROLE, status: 'active', provider: 'default' },
      });
      expect(response.status(), `create synthetic ${label} Manager`).toBe(200);
      const { id } = (await response.json()).data;
      userIds.unshift(id);
      return { id, email, password, headers: await tokenFor(request, email, password) };
    }

    const owner = await manager('owner');
    const other = await manager('other');
    context = await browser.newContext({ serviceWorkers: 'block' });
    const ownerPage = await context.newPage();
    await loginStudio(ownerPage, owner.email, owner.password);
    await ownerPage.goto(`${STUDIO}/admin/storefront-ops?tab=orders`);
    await ownerPage.locator('button.list-card').filter({ hasText: receiptEmail }).click();
    const [claimed] = await Promise.all([
      ownerPage.waitForResponse((response) =>
        response.url() === `${detailUrl}/claim` && response.request().method() === 'POST'
      ),
      ownerPage.getByRole('button', { name: 'Взять в работу', exact: true }).click(),
    ]);
    expect(claimed.status(), 'native Manager claim').toBe(200);
    expect((await claimed.json()).order).toMatchObject({
      managerDirectusUserId: owner.id, status: 'PAID', paymentSummary: { status: 'COMPLETED' },
    });
    const section = ownerPage.locator('section.section-block').filter({
      has: ownerPage.getByRole('heading', { name: 'Оплата и возвраты', exact: true }),
    });
    await expect(section.getByText(order.paymentSummary.providerPaymentId, { exact: true })).toBeVisible();
    await expect(section.getByRole('button', { name: 'Создать частичный возврат', exact: true })).toHaveCount(0);
    await expect(section.getByRole('button', { name: 'Вернуть остаток', exact: true })).toHaveCount(0);
    expect((await request.get(detailUrl, { headers: owner.headers, maxRedirects: 0 })).status()).toBe(200);
    expect((await request.get(detailUrl, { headers: other.headers, maxRedirects: 0 })).status()).toBe(403);
    for (const actor of [owner, other]) {
      const denied = await request.post(refundUrl, { headers: actor.headers, maxRedirects: 0, data: { items: [] } });
      expect(denied.status(), 'Manager refund is denied regardless of ownership').toBe(403);
    }
    expect(providerRefundAudit(order.paymentSummary.providerPaymentId)).toEqual({ refundPostCount: 0, refunds: [] });
  } finally {
    await context?.close();
    for (const id of userIds) {
      const removed = await request.delete(`${STUDIO}/users/${id}`, { headers, maxRedirects: 0 });
      expect.soft(removed.status(), 'delete synthetic Manager').toBe(204);
    }
    psql('checkout_studio_live', `
      BEGIN;
      DELETE FROM directus_access WHERE id = :'access';
      DELETE FROM directus_policies WHERE id = :'policy';
      DELETE FROM directus_roles WHERE id = :'role';
      COMMIT;
    `, bindings);
  }
}

for (const mode of ['unpaid', 'partial', 'full', 'pending']) {
  test(`Studio ${mode} refund against the isolated fake provider`, async ({ browser, page, request }) => {
    assertIsolation();
    const email = process.env.CHECKOUT_FAKE_STUDIO_EMAIL;
    const password = process.env.CHECKOUT_FAKE_STUDIO_PASSWORD;
    expect(Boolean(email && password), 'dedicated synthetic Studio credentials').toBe(true);
    const headers = await tokenFor(request, email, password);
    await loginStudio(page, email, password);
    const suffix = randomUUID().slice(0, 12);
    const productName = `Refund audit ${suffix}`;
    const receiptEmail = `refund-audit-${mode}-${suffix}@example.test`;

    async function studioApi(method, path, status, data) {
      const response = await request.fetch(`${STUDIO}${BRIDGE}${path}`, { method, headers, maxRedirects: 0, data });
      expect(response.status(), `Studio bridge ${method} ${path}`).toBe(status);
      return response.json();
    }

    async function javaApi(method, path, status, data) {
      const response = await request.fetch(`${JAVA}${path}`, { method, maxRedirects: 0, data });
      expect(response.status(), `Java fixture API ${method}`).toBe(status);
      return response.json();
    }

    expect((await javaApi('GET', '/payments/public-config', 200)).enabled).toBe(true);
    const product = await studioApi('POST', '/products', 201, {
      name: productName, slug: `refund-audit-${suffix}`, isActive: true,
    });
    const variant = await studioApi('POST', `/products/${product.id}/variants`, 201, {
      sku: `REFUND-${suffix}`, name: 'Synthetic refund variant', amount: 20000, currency: 'RUB', stock: 7,
    });
    const cart = await javaApi('POST', '/carts', 201, {});
    await javaApi('POST', `/carts/${cart.id}/items`, 201, { variantId: variant.id, quantity: 2 });
    const created = await javaApi('POST', '/orders/checkout', 201, {
      cartId: cart.id,
      receiptEmail,
      customerName: 'Аудит Возврат',
      phone: `+7999${randomInt(1_000_000, 10_000_000)}`,
      homeAddress: 'Тестовая улица, 1',
      returnUrl: `${STOREFRONT}/order/{token}`,
      orderPageUrl: `${STOREFRONT}/order/{token}`,
      confirmationMode: 'REDIRECT',
      idempotencyKey: randomUUID(),
    });
    expect(created.order).toMatchObject({ status: 'PENDING', totalAmount: MONEY(40000) });
    if (mode !== 'unpaid') {
      const paid = await javaApi('POST', `/orders/public/${created.order.publicToken}/refresh-payment`, 200);
      expect(paid.status, 'fake provider payment settled').toBe('PAID');
    }

    const orderPath = `/admin/orders/${created.order.id}`;
    const detailUrl = `${STUDIO}${BRIDGE}${orderPath}`;
    const refundPath = `${orderPath}/refunds`;
    const refundUrl = `${STUDIO}${BRIDGE}${refundPath}`;
    await page.goto(`${STUDIO}/admin/storefront-ops?tab=orders`);
    const card = page.locator('button.list-card').filter({ hasText: receiptEmail });
    const [details] = await Promise.all([
      page.waitForResponse((response) =>
        response.url() === detailUrl && response.request().method() === 'GET'
      ),
      card.click(),
    ]);
    expect(details.status()).toBe(200);
    const { order } = await details.json();
    const payment = page.locator('section.section-block').filter({
      has: page.getByRole('heading', { name: 'Оплата и возвраты', exact: true }),
    });
    const partial = payment.getByRole('button', { name: 'Создать частичный возврат', exact: true });
    const remainder = payment.getByRole('button', { name: 'Вернуть остаток', exact: true });
    await expect(payment.getByRole('heading', { name: 'Оплата и возвраты', exact: true })).toBeVisible();

    if (mode === 'unpaid') {
      expect(order.paymentSummary.status).toBe('PENDING');
      await expect(partial).toHaveCount(0);
      await expect(remainder).toHaveCount(0);
      const denied = await studioApi('POST', refundPath, 409, { items: [] });
      expect(denied.message ?? denied.errors?.[0]?.message).toContain('Only completed payments can be refunded');
      const readback = await studioApi('GET', orderPath, 200);
      expect(readback.order.paymentSummary.refunds).toEqual([]);
      return;
    }

    expect(order.paymentSummary).toMatchObject({ status: 'COMPLETED', refundableAmount: MONEY(40000) });
    const pending = mode === 'pending';
    const partialRefund = mode === 'partial' || pending;
    if (pending) {
      await verifyManagerOwnership({ browser, request, headers, suffix, receiptEmail, detailUrl, refundUrl, order });
    }
    let items = [];
    if (partialRefund) {
      const submitted = [];
      page.on('request', (req) => {
        if (req.url() === refundUrl && req.method() === 'POST') submitted.push(req.postDataJSON());
      });
      await partial.click();
      await expect(page.getByText('Укажите хотя бы одну строку и количество для частичного возврата.', { exact: true }))
        .toBeVisible();
      expect(submitted).toEqual([]);
      const line = payment.locator('article').filter({ hasText: productName });
      await line.getByLabel('Количество к возврату').fill('1');
      await line.getByLabel('Сумма, ₽').fill('100.50');
      items = [{ orderItemId: order.items[0].id, quantity: 1, amount: 10050 }];
    }

    const [refund] = await Promise.all([
      page.waitForResponse((response) =>
        response.url() === refundUrl && response.request().method() === 'POST'
      ),
      (partialRefund ? partial : remainder).click(),
    ]);
    expect(refund.status(), 'refund passed through Studio to Java').toBe(200);
    expect(refund.request().postDataJSON()).toEqual({ items });

    const full = mode === 'full';
    const value = full ? 40000 : 10050;
    const returned = (await refund.json()).order;
    expect(returned).toMatchObject({
      status: full ? 'REFUNDED' : 'PAID',
      paymentSummary: {
        status: full ? 'REFUNDED' : 'COMPLETED',
        refundedAmount: MONEY(pending ? 0 : value),
        refundableAmount: MONEY(pending ? 40000 : 40000 - value),
        refunds: [{ status: pending ? 'PENDING' : 'SUCCEEDED', amount: MONEY(value) }],
      },
    });
    const [saved] = returned.paymentSummary.refunds;
    expect(saved.refundId).toMatch(/^fake-refund-/);
    expect(saved.items).toMatchObject([{
      orderItemId: order.items[0].id,
      quantity: full ? 2 : 1,
      amount: MONEY(value),
    }]);
    await expect(payment.getByText(saved.refundId, { exact: true })).toBeVisible();
    if (full || pending) {
      await expect(partial).toHaveCount(0);
      await expect(remainder).toHaveCount(0);
    }
    const reread = (await studioApi('GET', orderPath, 200)).order;
    expect(reread.paymentSummary).toEqual(returned.paymentSummary);
    if (pending) {
      const denied = await studioApi('POST', refundPath, 409, { items });
      expect(denied.message ?? denied.errors?.[0]?.message).toContain('A refund is already pending for this payment');
      expect(providerRefundAudit(order.paymentSummary.providerPaymentId)).toEqual({
        refundPostCount: 1,
        refunds: [{ id: saved.refundId, status: 'pending', amount: { value: '100.50', currency: 'RUB' } }],
      });
      const rows = JSON.parse(psql('eshop', `
        SELECT coalesce(json_agg(json_build_object(
          'orderStatus', o.status, 'paymentStatus', p.status, 'refundId', r.refund_id,
          'refundStatus', r.refund_status, 'amount', r.refund_amount,
          'itemId', i.order_item_id, 'quantity', i.quantity, 'itemStatus', i.refund_status
        )), '[]'::json)
        FROM customer_order o JOIN payment p ON p.order_id = o.id
        JOIN payment_refund r ON r.payment_id = p.id
        JOIN payment_refund_item i ON i.payment_id = p.id AND i.refund_id = r.refund_id
        WHERE o.id = :'order';
      `, { order: order.id }));
      expect(rows).toEqual([{
        orderStatus: 'PAID', paymentStatus: 'COMPLETED', refundId: saved.refundId,
        refundStatus: 'PENDING', amount: 10050, itemId: items[0].orderItemId, quantity: 1, itemStatus: 'PENDING',
      }]);
      console.log(JSON.stringify({ orderId: order.id, refundId: saved.refundId,
        managerOwnerRead: 200, otherManagerRead: 403, managerRefund: 403, duplicateRefund: 409, providerRefundPosts: 1 }));
    }
  });
}

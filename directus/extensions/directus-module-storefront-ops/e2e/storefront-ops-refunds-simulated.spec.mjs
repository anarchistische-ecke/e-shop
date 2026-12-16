import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const BRIDGE = '/storefront-ops-bridge';
const ORDERS = `${BRIDGE}/admin/orders`;
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const FIRST_LINE = '22222222-2222-4222-8222-222222222222';
const SECOND_LINE = '33333333-3333-4333-8333-333333333333';
const RECEIPT_URL = 'https://receipt.example.test/synthetic';
const REFUND_ID = 'synthetic-provider-refund';
const DATE = '2026-06-10T12:00:00Z';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local Studio.');
test.use({ trace: 'off', video: 'off' });

function money(amount) {
  return { amount, currency: 'RUB' };
}

async function openSimulatedOrder(page, { roleKind = 'admin', includeReceipt = true, full = false } = {}) {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);
  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  const passwordInput = page.locator('input[type=password]');
  await passwordInput.fill(password);
  await passwordInput.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));

  const summary = {
    id: ORDER_ID, receiptEmail: 'audit-refund@example.test', orderDate: DATE, status: 'PAID', totalAmount: money(45000),
  };
  const order = {
    ...summary,
    items: [
      { id: FIRST_LINE, productName: 'First synthetic line', quantity: 2, unitPrice: money(20000) },
      { id: SECOND_LINE, productName: 'Second synthetic line', quantity: 1, unitPrice: money(5000) },
    ],
    paymentSummary: {
      status: 'COMPLETED', providerPaymentId: 'fixture-payment', amount: money(45000), refundableAmount: money(45000),
      receiptUrl: includeReceipt ? RECEIPT_URL : null, receiptRegistration: includeReceipt ? 'succeeded' : 'pending',
      refunds: [],
    },
  };
  const detail = { order, history: [], rmaRequests: [] };
  const submitted = [];

  await page.context().route(RECEIPT_URL, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Synthetic receipt</h1>' })
  );
  await page.context().route('**/storefront-ops-bridge/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== DIRECTUS) return route.abort();

    const signature = `${request.method()} ${url.pathname}`;
    switch (signature) {
      case `GET ${BRIDGE}/access-profile`:
        return route.fulfill({ json: { data: { roleKind, role: { id: 'fixture-role', kind: roleKind } } } });
      case `GET ${ORDERS}`:
        return route.fulfill({ json: { items: [{ ...summary, status: order.status }] } });
      case `GET ${ORDERS}/${ORDER_ID}`:
        return route.fulfill({ json: detail });
      case `GET ${BRIDGE}/admin/promotions/active`:
        return route.fulfill({ json: [] });
      case `POST ${ORDERS}/${ORDER_ID}/refunds`:
        submitted.push(request.postDataJSON());
        if (roleKind !== 'admin') return route.fulfill({ status: 403, json: { error: 'Forbidden' } });
        order.paymentSummary.refunds = [{
          id: '44444444-4444-4444-8444-444444444444', refundId: REFUND_ID,
          status: full ? 'SUCCEEDED' : 'PENDING', amount: money(full ? 45000 : 15050), refundDate: DATE,
          items: [],
        }];
        if (full) {
          order.paymentSummary.refundableAmount = money(0);
          order.paymentSummary.status = 'REFUNDED';
          order.status = 'REFUNDED';
        }
        return route.fulfill({ json: detail });
      default:
        return route.abort();
    }
  });

  await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=orders`);
  await page.locator('button.list-card').filter({ hasText: summary.receiptEmail }).click();
  const payment = page.locator('section.section-block').filter({
    has: page.getByRole('heading', { name: 'Оплата и возвраты', exact: true }),
  });
  const partial = payment.getByRole('button', { name: 'Создать частичный возврат', exact: true });
  const remainder = payment.getByRole('button', { name: 'Вернуть остаток', exact: true });
  const receipt = payment.getByRole('link', { name: 'Открыть чек', exact: true });
  return { payment, partial, remainder, receipt, submitted };
}

test('simulated receipt opens and a pending partial refund blocks another refund', async ({ page }) => {
  const { payment, partial, remainder, receipt, submitted } = await openSimulatedOrder(page);
  await expect(receipt).toHaveAttribute('href', RECEIPT_URL);
  await expect(receipt).toHaveAttribute('target', '_blank');
  await expect(receipt).toHaveAttribute('rel', 'noreferrer');
  const [popup] = await Promise.all([page.waitForEvent('popup'), receipt.click()]);
  try {
    await expect(popup.getByRole('heading', { name: 'Synthetic receipt', exact: true })).toBeVisible();
  } finally {
    await popup.close();
  }

  await partial.click();
  await expect(page.getByText('Укажите хотя бы одну строку и количество для частичного возврата.', { exact: true })).toBeVisible();
  expect(submitted).toEqual([]);

  const first = payment.locator('article').filter({ hasText: 'First synthetic line' });
  const second = payment.locator('article').filter({ hasText: 'Second synthetic line' });
  await first.getByLabel('Количество к возврату').fill('1');
  await first.getByLabel('Сумма, ₽').fill('100.50');
  await second.getByLabel('Количество к возврату').fill('1');
  await partial.click();
  await expect(payment.getByText(REFUND_ID, { exact: true })).toBeVisible();
  expect(submitted).toEqual([{ items: [
    { orderItemId: FIRST_LINE, quantity: 1, amount: 10050 },
    { orderItemId: SECOND_LINE, quantity: 1, amount: null },
  ] }]);
  await expect(payment.getByText('PENDING', { exact: true })).toBeVisible();
  await expect(receipt).toBeVisible();
  await expect(partial).toHaveCount(0);
  await expect(remainder).toHaveCount(0);
});

test('simulated full refund submits the remainder and retains pending receipt text', async ({ page }) => {
  const { payment, partial, remainder, receipt, submitted } = await openSimulatedOrder(page, {
    includeReceipt: false, full: true,
  });
  await expect(payment.getByText('pending', { exact: true })).toBeVisible();
  await expect(receipt).toHaveCount(0);
  await remainder.click();
  await expect(payment.getByText('SUCCEEDED', { exact: true })).toBeVisible();
  expect(submitted).toEqual([{ items: [] }]);
  await expect(payment.getByText('REFUNDED', { exact: true })).toBeVisible();
  await expect(partial).toHaveCount(0);
  await expect(remainder).toHaveCount(0);
});

test('simulated Manager profile shows payment details but hides refund controls', async ({ page }) => {
  const { payment, partial, remainder, receipt, submitted } = await openSimulatedOrder(page, { roleKind: 'manager' });
  await expect(payment.getByText('fixture-payment', { exact: true })).toBeVisible();
  await expect(receipt).toBeVisible();
  await expect(payment.getByRole('spinbutton')).toHaveCount(0);
  await expect(partial).toHaveCount(0);
  await expect(remainder).toHaveCount(0);
  expect(submitted).toEqual([]);
});

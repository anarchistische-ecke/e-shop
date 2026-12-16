import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const BASE = 'http://127.0.0.1:18555';
const ANALYTICS = '/storefront-ops-bridge/admin/analytics';
const DB = 'eshop-cms-functional-database-1';
const MANAGER_ROLE = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10006';
const FROM = '2041-07-14T00:00:00.000Z';
const TO = '2041-07-15T00:00:00.000Z';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'requires CMS_FUNCTIONAL_AUDIT=1');
test.use({ baseURL: BASE, actionTimeout: 10_000, timezoneId: 'UTC', trace: 'off', screenshot: 'off', video: 'off' });

function psql(sql, vars) {
  const args = ['exec', '-i', DB, 'psql', '-X', '-U', 'directus', '-d', 'eshop', '-At', '-v', 'ON_ERROR_STOP=1'];
  for (const [key, value] of Object.entries(vars)) args.push('-v', `${key}=${value}`);
  return execFileSync('docker', args, { input: sql, encoding: 'utf8' });
}

async function tokenFor(request, email, password) {
  const response = await request.post(`${BASE}/auth/login`, {
    maxRedirects: 0,
    data: { email, password, mode: 'json' },
  });
  expect(response.status(), 'Sign in local Directus account').toBe(200);
  const { data } = await response.json();
  expect(data.access_token).toBeTruthy();
  return { Authorization: `Bearer ${data.access_token}` };
}

async function createManager(request, headers, label) {
  const email = `audit-mgr-${label}-${randomUUID()}@example.com`;
  const password = `Audit-${randomUUID()}!aA1`;
  const response = await request.post(`${BASE}/users`, {
    headers,
    maxRedirects: 0,
    data: { email, password, role: MANAGER_ROLE, status: 'active', provider: 'default' },
  });
  expect(response.status(), 'Create synthetic Manager').toBe(200);
  const { data } = await response.json();
  expect(data.id).toBeTruthy();
  return { id: data.id, email, password };
}

function seedOrders(customerId, managerEmail, otherEmail) {
  psql(`
    BEGIN;
    INSERT INTO customer (id, first_name, last_name, street, city, postal_code, country, email)
      VALUES (:'customer', 'Audit', 'Analytics', 'Fixture', 'Fixture', '00000', 'RU', :'buyer');
    INSERT INTO customer_order
      (id, customer_id, status, total_amount, total_currency, receipt_email, public_token, order_date, manager_email)
    SELECT gen_random_uuid(), :'customer', status, amount, 'RUB', :'buyer', gen_random_uuid()::text, order_date, manager
      FROM (VALUES
        ('PAID', 120000, '2041-07-14T10:00:00Z'::timestamptz, :'manager'),
        ('PENDING', 80000, '2041-07-14T11:00:00Z'::timestamptz, :'manager'),
        ('PAID', 300000, '2041-07-14T12:00:00Z'::timestamptz, :'other'),
        ('CANCELLED', 50000, '2041-07-14T13:00:00Z'::timestamptz, NULL),
        ('PAID', 200000, '2041-07-16T10:00:00Z'::timestamptz, :'manager')
      ) AS fixture(status, amount, order_date, manager);
    INSERT INTO manager_payment_link (id, order_id, manager_email, sent_at, paid_at, status, created_at)
      SELECT gen_random_uuid(), id, manager_email, order_date,
        CASE WHEN status = 'PAID' THEN order_date END,
        CASE WHEN status = 'PAID' THEN 'PAID' ELSE 'SENT' END, order_date
      FROM customer_order WHERE customer_id = :'customer' AND manager_email IS NOT NULL;
    COMMIT;
  `, { customer: customerId, buyer: `audit-analytics-buyer-${customerId}@fixture.invalid`, manager: managerEmail, other: otherEmail });
}

async function checkAnalytics(page, request, manager, otherEmail) {
  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: BASE }]);
  await page.goto('/admin/login');
  await page.locator('input[type=email]').fill(manager.email);
  await page.locator('input[type=password]').fill(manager.password);
  await page.locator('input[type=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.includes('/admin/login'));
  await page.goto('/admin/storefront-ops?tab=analytics');
  await expect(page.getByText('Только ваши показатели')).toBeVisible();
  await page.getByLabel('С', { exact: true }).fill('2041-07-14T00:00');
  await page.getByLabel('По', { exact: true }).fill('2041-07-15T00:00');

  const refresh = page.getByRole('button', { name: 'Обновить аналитику', exact: true });
  const panels = ['managers', 'orders', 'payment-links', 'metrika'];
  async function loadReports() {
    const [responses] = await Promise.all([
      Promise.all(panels.map((panel) => page.waitForResponse((response) => {
        const url = new URL(response.url());
        return response.request().method() === 'GET' &&
          url.pathname === `${ANALYTICS}/${panel}` && url.searchParams.has('from');
      }, { timeout: 10_000 }))),
      refresh.click(),
    ]);
    for (const response of responses) {
      expect(response.status()).toBe(200);
      const params = new URL(response.url()).searchParams;
      expect(params.get('from')).toBe(FROM);
      expect(params.get('to')).toBe(TO);
      expect(params.has('manager')).toBe(false);
    }
    return Promise.all(responses.map((response) => response.json()));
  }

  const expectedManagers = {
    rows: [{
      managerSubject: manager.email,
      totalOrders: 2,
      paidOrders: 1,
      paidAmount: { amount: 120000, currency: 'RUB' },
      commission: { amount: 3600, currency: 'RUB' },
    }],
  };
  const expectedOrders = { created: 2, paid: 1, pending: 1, cancelled: 0, refunded: 0, checkoutToPaidRate: 0.5 };
  function assertReports([managers, orders, links]) {
    expect(managers).toEqual(expectedManagers);
    expect(orders).toEqual(expectedOrders);
    expect(links).toMatchObject({ sent: 2, paid: 1, conversionRate: 0.5 });
    expect(links.rows.map((row) => row.managerEmail)).toEqual([manager.email, manager.email]);
  }

  const cards = page.locator('.workspace-list article.list-card');
  async function assertReportDisplay() {
    await expect(cards).toHaveCount(1);
    await expect(cards.getByText(manager.email, { exact: true })).toBeVisible();
    await expect(cards.locator('.pill')).toHaveText('1/2');
    for (const [label, expected] of [['Заказов создано', '2'], ['Ссылок отправлено', '2'], ['Оплачено по ссылкам', '1']]) {
      const card = page.locator('.metric-card').filter({ has: page.getByText(label, { exact: true }) });
      await expect(card.locator('strong')).toHaveText(expected);
    }
    await expect(page.getByText(otherEmail, { exact: true })).toHaveCount(0);
  }

  assertReports(await loadReports());
  await assertReportDisplay();

  const headers = await tokenFor(request, manager.email, manager.password);
  const params = { from: FROM, to: TO, manager: otherEmail };
  for (const [panel, expected] of [['managers', expectedManagers], ['orders', expectedOrders]]) {
    const probe = await request.get(`${BASE}${ANALYTICS}/${panel}`, { params, headers, maxRedirects: 0 });
    expect(probe.status(), `Keep caller scope for ${panel}`).toBe(200);
    expect(await probe.json()).toEqual(expected);
  }

  const paymentLinksPath = `${BASE}${ANALYTICS}/payment-links?**`;
  const failureMessage = 'Audit payment links unavailable';
  const alert = page.getByRole('alert');
  await page.route(paymentLinksPath, (route) => route.fulfill({
    status: 503,
    json: { errors: [{ message: failureMessage }] },
  }), { times: 1 });
  await refresh.click();
  await expect(alert).toContainText(failureMessage);
  await assertReportDisplay();

  assertReports(await loadReports());
  await expect(alert).toBeHidden();
  await assertReportDisplay();
}

test('Manager analytics is scoped and recovers after a report failure', async ({ page, request }) => {
  const project = execFileSync('docker', [
    'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DB,
  ], { encoding: 'utf8' }).trim();
  expect(project, 'Use only the disposable audit database').toBe('eshop-cms-functional');
  const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
  const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
  const headers = await tokenFor(request, adminEmail, adminPassword);
  const accounts = [];
  const customerId = randomUUID();
  try {
    accounts.push(await createManager(request, headers, 'own'));
    accounts.push(await createManager(request, headers, 'other'));
    const [manager, other] = accounts;
    seedOrders(customerId, manager.email, other.email);
    await checkAnalytics(page, request, manager, other.email);
  } finally {
    try {
      psql(`
        BEGIN;
        DELETE FROM customer_order WHERE customer_id = :'customer';
        DELETE FROM customer WHERE id = :'customer';
        COMMIT;
      `, { customer: customerId });
    } finally {
      const removed = await Promise.all(accounts.map(({ id }) =>
        request.delete(`${BASE}/users/${id}`, { headers, maxRedirects: 0 })));
      for (const response of removed) expect(response.status(), 'Delete synthetic Manager').toBe(204);
    }
  }
});

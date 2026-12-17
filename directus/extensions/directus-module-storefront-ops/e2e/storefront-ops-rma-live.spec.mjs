import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const MAIL_CAPTURE = 'http://127.0.0.1:18025';
const DB = 'eshop-cms-functional-database-1';
const MANAGER_ROLE = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10006';
const ORDERS = '/storefront-ops-bridge/admin/orders';
const RMA = '/storefront-ops-bridge/admin/rma-requests';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off' });

function psql(sql, values) {
  const variables = Object.entries(values).flatMap(([name, value]) => ['-v', `${name}=${value}`]);
  return execFileSync('docker', [
    'exec', '-i', DB, 'psql', '-XAt', '-U', 'directus', '-d', 'eshop', '-v', 'ON_ERROR_STOP=1', ...variables,
  ], { input: sql, encoding: 'utf8' }).trim();
}

async function tokenFor(request, email, password) {
  const response = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' }, maxRedirects: 0,
  });
  expect(response.status(), 'Sign in disposable audit user').toBe(200);
  const { data } = await response.json();
  return { Authorization: `Bearer ${data.access_token}` };
}

async function openOrders(page, email, password) {
  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  const input = page.locator('input[type=password]');
  await input.fill(password);
  await input.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=orders`);
}

const scenarios = [
  {
    name: 'Manager creates and decides an RMA with no payment or eligible email recipient',
    paid: false, decision: 'REJECTED', decisionLabel: 'Отклонен',
    comment: 'Synthetic rejection comment',
  },
  {
    name: 'Manager creates and approves an RMA for a paid order with synthetic receipt email',
    paid: true, decision: 'APPROVED', decisionLabel: 'Одобрен',
    comment: 'Synthetic approval comment',
  },
];

scenarios.forEach((scenario) => test(scenario.name, async ({ page, request }) => {
  const project = execFileSync('docker', [
    'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DB,
  ], { encoding: 'utf8' }).trim();
  expect(project, 'Use only the disposable audit database').toBe('eshop-cms-functional');
  const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
  const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
  const admin = await tokenFor(request, adminEmail, adminPassword);
  const orderId = randomUUID();
  const customerEmail = `audit-rma-${orderId}@fixture.invalid`;
  const fixture = {
    order: orderId, customer: randomUUID(), email: customerEmail, token: randomUUID(),
    payment: randomUUID(),
    order_status: scenario.paid ? 'PAID' : 'PENDING',
    receipt_email: scenario.paid ? customerEmail : '',
  };
  const managerEmail = `audit-rma-manager-${randomUUID()}@example.com`;
  const managerPassword = randomBytes(24).toString('base64url');

  const created = await request.post(`${DIRECTUS}/users`, {
    headers: admin,
    data: { email: managerEmail, password: managerPassword, role: MANAGER_ROLE, status: 'active', provider: 'default' },
    maxRedirects: 0,
  });
  expect(created.status(), 'Create synthetic Manager').toBe(200);
  const { data: { id: managerId } } = await created.json();

  async function selectOrder() {
    const search = page.locator('.order-search');
    await search.getByRole('searchbox').fill(orderId);
    await search.getByRole('button', { name: 'Найти', exact: true }).click();
    await page.locator('button.list-card').filter({ hasText: orderId }).click();
    await expect(page.getByRole('heading', {
      name: scenario.paid ? customerEmail : orderId, exact: true,
    })).toBeVisible();
  }

  async function submit(path, status, button) {
    const [response] = await Promise.all([
      page.waitForResponse(
        (response) => response.url() === `${DIRECTUS}${path}` && response.request().method() === 'POST',
        { timeout: 10_000 },
      ),
      button.click(),
    ]);
    expect(response.status(), `POST ${path}`).toBe(status);
    return response.json();
  }

  try {
    psql(`
      BEGIN;
      INSERT INTO customer (id, first_name, last_name, street, city, postal_code, country, email)
      VALUES (:'customer', 'Audit', 'Buyer', 'Fixture', 'Fixture', '00000', 'RU', :'email');
      INSERT INTO customer_order (id, customer_id, status, total_amount, total_currency, public_token, receipt_email)
      VALUES (:'order', :'customer', :'order_status', 1000, 'RUB', :'token', NULLIF(:'receipt_email', ''));
      ${scenario.paid ? `
      INSERT INTO payment (id, order_id, amount, currency, method, status)
      VALUES (:'payment', :'order', 1000, 'RUB', 'YOOKASSA', 'COMPLETED');
      UPDATE customer_order SET payment_id = :'payment' WHERE id = :'order';
      ` : ''}
      COMMIT;
    `, fixture);

    const manager = await tokenFor(request, managerEmail, managerPassword);
    await openOrders(page, managerEmail, managerPassword);
    await selectOrder();
    const section = page.locator('section.section-block').filter({
      has: page.getByRole('heading', { name: 'RMA', exact: true }),
    });
    const reason = 'Synthetic reason';
    const desiredResolution = 'Synthetic desired resolution';
    await section.getByLabel('Причина', { exact: true }).fill(reason);
    await section.getByLabel('Решение клиента', { exact: true }).fill(desiredResolution);
    const rma = await submit(RMA, 201, section.getByRole('button', { name: 'Создать RMA', exact: true }));
    expect(rma).toMatchObject({ orderId, reason, desiredResolution, status: 'REQUESTED', decisionVersion: 0 });
    expect(rma.customerEmail ?? null).toBe(scenario.paid ? customerEmail : null);

    const row = section.locator('.list-card').filter({ hasText: rma.rmaNumber });
    const decide = row.getByRole('button', { name: 'Записать решение', exact: true });
    await expect(row.getByText('Запрошен', { exact: true })).toBeVisible();
    await expect(decide).toHaveCount(0);

    const decisionPath = `${RMA}/${rma.id}/decision`;
    const denial = await request.post(`${DIRECTUS}${decisionPath}`, {
      headers: manager, data: { status: scenario.decision }, maxRedirects: 0,
    });
    expect(denial.status(), 'Manager must claim the order before deciding').toBe(403);

    await submit(`${ORDERS}/${orderId}/claim`, 200, page.getByRole('button', { name: 'Взять в работу', exact: true }));
    const comment = scenario.comment;
    await row.getByRole('combobox').selectOption(scenario.decision);
    await row.getByLabel('Комментарий', { exact: true }).fill(comment);
    const decided = await submit(decisionPath, 200, decide);
    expect(decided).toMatchObject({ id: rma.id, status: scenario.decision, managerComment: comment, decisionVersion: 1 });
    await expect(row.getByText(scenario.decisionLabel, { exact: true })).toBeVisible();
    expect((await submit(decisionPath, 200, decide)).decisionVersion).toBe(1);

    await page.reload();
    await selectOrder();
    await expect(row.getByText(scenario.decisionLabel, { exact: true })).toBeVisible();
    await expect(row.getByText(comment, { exact: true })).toBeVisible();

    const persisted = await request.get(`${DIRECTUS}${RMA}?orderId=${orderId}`, { headers: manager, maxRedirects: 0 });
    expect(persisted.status(), 'Read RMA through Java bridge').toBe(200);
    expect((await persisted.json()).items).toMatchObject([
      { id: rma.id, orderId, reason, desiredResolution, status: scenario.decision, managerComment: comment, decisionVersion: 1 },
    ]);
    if (scenario.paid) {
      const auditSmtp = process.env.CMS_NOTIFICATION_SMTP_AUDIT === '1';
      const outboxQuery = `
        SELECT status, recipient, event_key, payload::jsonb->>'decisionStatus', payload::jsonb->>'rmaNumber',
               payload::jsonb->>'managerComment', sent_at IS NULL
        FROM notification_outbox
        WHERE aggregate_type = 'RMA_REQUEST' AND aggregate_id = :'rma';
      `;
      const expectedOutbox = auditSmtp
        ? `SENT|${customerEmail}|RMA_DECISION:${rma.id}:1|${scenario.decision}|${rma.rmaNumber}|${comment}|f`
        : `PENDING|${customerEmail}|RMA_DECISION:${rma.id}:1|${scenario.decision}|${rma.rmaNumber}|${comment}|t`;
      if (auditSmtp) {
        await expect.poll(() => psql(outboxQuery, { rma: rma.id }), {
          message: 'Exactly one sent RMA notification with synthetic recipient',
          timeout: 15_000,
          intervals: [250, 500, 1_000],
        }).toBe(expectedOutbox);
      } else {
        expect(psql(outboxQuery, { rma: rma.id }), 'Exactly one pending RMA notification with synthetic recipient')
          .toBe(expectedOutbox);
      }
      if (auditSmtp) {
        const listResponse = await request.get(`${MAIL_CAPTURE}/api/v1/messages?limit=250`, {
          maxRedirects: 0, timeout: 5_000,
        });
        expect(listResponse.status(), 'List loopback SMTP capture messages').toBe(200);
        const listed = await listResponse.json();
        const matches = listed.messages.filter((message) => message.To?.[0]?.Address === customerEmail);
        expect(matches, 'Unique captured mail for the synthetic recipient').toHaveLength(1);
        const messageId = matches[0].ID;
        expect(typeof messageId, 'Captured message ID').toBe('string');
        expect(messageId, 'Captured message ID must be a simple path segment').toMatch(/^[A-Za-z0-9_-]+$/);
        const detailResponse = await request.get(`${MAIL_CAPTURE}/api/v1/message/${encodeURIComponent(messageId)}`, {
          maxRedirects: 0, timeout: 5_000,
        });
        expect(detailResponse.status(), 'Read loopback SMTP capture detail').toBe(200);
        const detail = await detailResponse.json();
        expect(detail.To.map((entry) => entry.Address)).toEqual([customerEmail]);
        expect(detail.From.Address).toBe('audit-shop@example.test');
        expect(detail.Subject).toBe(`Решение по возврату ${rma.rmaNumber}: ${scenario.decisionLabel}`);
        const text = detail.Text ?? '';
        const html = detail.HTML ?? '';
        for (const [label, body] of [['Text', text], ['HTML', html]]) {
          expect(body, `${label} includes RMA number`).toContain(rma.rmaNumber);
          expect(body, `${label} includes manager comment`).toContain(comment);
        }
        console.log(JSON.stringify({ decisionVersion: decided.decisionVersion, outbox: 'SENT', mailCopies: matches.length }));
      }
      expect(psql(`
        SELECT status FROM payment WHERE id = :'payment';
      `, fixture), 'Approval preserves the paid payment').toBe('COMPLETED');
      expect(psql(`
        SELECT count(*) FROM payment_refund WHERE payment_id = :'payment';
      `, fixture), 'Approval must not create a payment refund').toBe('0');
    } else {
      expect(psql(`
        SELECT status, recipient IS NULL, sent_at IS NULL
        FROM notification_outbox
        WHERE aggregate_type = 'RMA_REQUEST' AND aggregate_id = :'rma';
      `, { rma: rma.id }), 'The only RMA notification was skipped for lack of a recipient').toBe('SKIPPED|t|t');
    }
  } finally {
    try {
      psql(`
        BEGIN;
        DELETE FROM payment_refund WHERE payment_id = :'payment';
        DELETE FROM notification_outbox
          WHERE aggregate_type = 'RMA_REQUEST'
          AND aggregate_id IN (SELECT id FROM rma_request WHERE order_id = :'order');
        DELETE FROM rma_request WHERE order_id = :'order';
        UPDATE customer_order SET payment_id = NULL WHERE id = :'order';
        DELETE FROM payment WHERE id = :'payment' AND order_id = :'order';
        DELETE FROM customer_order WHERE id = :'order' AND customer_id = :'customer';
        DELETE FROM customer WHERE id = :'customer' AND email = :'email';
        COMMIT;
      `, fixture);
    } finally {
      const cleanup = await request.delete(`${DIRECTUS}/users/${managerId}`, { headers: admin, maxRedirects: 0 });
      expect(cleanup.status(), 'Delete synthetic Manager').toBe(204);
    }
  }
}));

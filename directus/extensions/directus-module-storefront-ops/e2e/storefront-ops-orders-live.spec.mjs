import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { devices, expect, test, webkit } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const DB = 'eshop-cms-functional-database-1';
const MANAGER_ROLE = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10006';
const ORDERS = '/storefront-ops-bridge/admin/orders';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off' });

function psql(sql, { customerId, orderId, receiptEmail, publicToken }) {
  return execFileSync('docker', [
    'exec', '-i', DB, 'psql', '-X', '-U', 'directus', '-d', 'eshop', '-Atq',
    '-v', 'ON_ERROR_STOP=1', '-v', `customer=${customerId}`, '-v', `order=${orderId}`,
    '-v', `email=${receiptEmail}`, '-v', `token=${publicToken}`,
  ], { input: sql, encoding: 'utf8' });
}

async function tokenFor(request, email, password) {
  const response = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' },
    maxRedirects: 0,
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

async function searchOrders(page, query) {
  const search = page.locator('.order-search');
  await search.getByRole('searchbox').fill(query);
  const [response] = await Promise.all([
    page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.origin === DIRECTUS && url.pathname === ORDERS && url.searchParams.get('q') === query;
    }, { timeout: 10_000 }),
    search.getByRole('button', { name: 'Найти', exact: true }).click(),
  ]);
  expect(response.status(), 'Search orders').toBe(200);
}

test('Manager claims and updates an order, then Admin archives and restores it', async ({ browser, page, request }) => {
  const project = execFileSync('docker', [
    'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DB,
  ], { encoding: 'utf8' }).trim();
  expect(project, 'Use only the disposable audit database').toBe('eshop-cms-functional');

  const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
  const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
  const admin = await tokenFor(request, adminEmail, adminPassword);
  const orderId = randomUUID();
  const receiptEmail = `audit-order-${orderId}@fixture.invalid`;
  const fixture = { orderId, receiptEmail, customerId: randomUUID(), publicToken: randomUUID() };
  const managerEmail = `audit-manager-${randomUUID()}@example.com`;
  const managerPassword = randomBytes(24).toString('base64url');
  const path = `${ORDERS}/${orderId}`;

  async function detail() {
    const response = await request.get(`${DIRECTUS}${path}`, { headers: admin, maxRedirects: 0 });
    expect(response.status(), 'Read order detail through Java bridge').toBe(200);
    return response.json();
  }

  async function write(browserPage, method, suffix, button) {
    const [response] = await Promise.all([
      browserPage.waitForResponse((response) =>
        response.url() === `${DIRECTUS}${path}${suffix}` && response.request().method() === method,
      { timeout: 10_000 }),
      button.click(),
    ]);
    expect(response.status(), `${method} order ${suffix}`).toBe(200);
  }

  const created = await request.post(`${DIRECTUS}/users`, {
    headers: admin,
    data: { email: managerEmail, password: managerPassword, role: MANAGER_ROLE, status: 'active', provider: 'default' },
    maxRedirects: 0,
  });
  expect(created.status(), 'Create synthetic Manager').toBe(200);
  const { data: { id: managerId } } = await created.json();

  try {
    psql(`
      BEGIN;
      INSERT INTO customer (id, first_name, last_name, street, city, postal_code, country, email)
      VALUES (:'customer', 'Audit', 'Buyer', 'Fixture', 'Fixture', '00000', 'RU', :'email');
      INSERT INTO customer_order (id, customer_id, status, total_amount, total_currency, receipt_email, public_token)
      VALUES (:'order', :'customer', 'PENDING', 1000, 'RUB', :'email', :'token');
      COMMIT;
    `, fixture);

    const manager = await tokenFor(request, managerEmail, managerPassword);
    const deniedStatus = await request.post(`${DIRECTUS}${path}/status`, {
      headers: manager, data: { status: 'PROCESSING' }, maxRedirects: 0,
    });
    expect(deniedStatus.status(), 'Unassigned order is read-only for Manager').toBe(403);

    await openOrders(page, managerEmail, managerPassword);
    const managerCard = page.locator('button.list-card').filter({ hasText: receiptEmail });
    const saveStatus = page.getByRole('button', { name: 'Сохранить статус', exact: true });
    const claim = page.getByRole('button', { name: 'Взять в работу', exact: true });
    const status = page.getByLabel('Новый статус');
    await searchOrders(page, `missing-${orderId}`);
    await expect(page.getByText('Заказы не найдены', { exact: true })).toBeVisible();
    await searchOrders(page, receiptEmail);
    await managerCard.click();
    await expect(page.getByRole('heading', { name: receiptEmail, exact: true })).toBeVisible();
    await expect(saveStatus).toBeDisabled();
    await expect(page.getByRole('button', { name: 'В архив', exact: true })).toHaveCount(0);

    const filters = page.locator('.workspace-list details').filter({
      has: page.locator('summary').filter({ hasText: 'Фильтры' }),
    });
    await filters.locator('summary').click();
    await filters.getByLabel('Оплачен', { exact: true }).check();
    await filters.getByRole('button', { name: 'Применить фильтры', exact: true }).click();
    await expect(managerCard).toHaveCount(0);
    await page.getByRole('button', { name: 'Сбросить фильтры', exact: true }).click();
    await expect(filters.getByLabel('Оплачен', { exact: true })).not.toBeChecked();
    await expect(managerCard).toBeVisible();

    await write(page, 'POST', '/claim', claim);
    await expect(claim).toHaveCount(0);
    await expect(saveStatus).toBeEnabled();
    expect((await detail()).order).toMatchObject({ id: orderId, managerDirectusUserId: managerId });
    const note = `Audit status ${orderId}`;
    await status.selectOption('PROCESSING');
    await page.getByLabel('Комментарий', { exact: true }).fill(note);
    await write(page, 'POST', '/status', saveStatus);
    const updated = await detail();
    expect(updated.order).toMatchObject({ status: 'PROCESSING' });
    expect(updated.history).toEqual(expect.arrayContaining([
      expect.objectContaining({ previousStatus: 'PENDING', nextStatus: 'PROCESSING', note }),
    ]));

    await page.reload();
    await searchOrders(page, receiptEmail);
    await managerCard.click();
    await expect(status).toHaveValue('PROCESSING');
    const deniedArchive = await request.delete(`${DIRECTUS}${path}`, { headers: manager, maxRedirects: 0 });
    expect(deniedArchive.status(), 'Manager cannot archive an order').toBe(403);

    const adminContext = await browser.newContext();
    try {
      const adminPage = await adminContext.newPage();
      adminPage.setDefaultTimeout(10_000);
      await openOrders(adminPage, adminEmail, adminPassword);
      await searchOrders(adminPage, receiptEmail);
      const adminCard = adminPage.locator('button.list-card').filter({ hasText: receiptEmail });
      await adminCard.click();
      await expect(adminPage.getByText('Заказ ожидает создания платёжной сессии.', { exact: true })).toBeVisible();
      await expect(adminPage.getByRole('link', { name: 'Открыть чек', exact: true })).toHaveCount(0);
      await expect(adminPage.getByRole('button', { name: 'Вернуть остаток', exact: true })).toHaveCount(0);
      await write(adminPage, 'POST', '/unclaim', adminPage.getByRole('button', { name: 'Снять менеджера', exact: true }));
      await expect(adminPage.getByRole('button', { name: 'Взять в работу', exact: true })).toBeVisible();
      expect((await detail()).order.managerDirectusUserId ?? null).toBeNull();

      const filters = adminPage.locator('.workspace-list details').filter({
        has: adminPage.locator('summary').filter({ hasText: 'Фильтры' }),
      });
      await filters.locator('summary').click();
      const archiveFilter = filters.getByRole('combobox', { name: 'Архив' });
      await expect(archiveFilter).toHaveValue('all');
      const applyArchive = async value => {
        await archiveFilter.selectOption(value);
        await filters.getByRole('button', { name: 'Применить фильтры' }).click();
      };
      await Promise.all([
        adminPage.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.origin === DIRECTUS && url.pathname === ORDERS && url.searchParams.get('archived') === 'active';
        }, { timeout: 10_000 }),
        applyArchive('active'),
      ]);
      await expect(adminCard).toBeVisible();

      const reason = `Audit archive ${orderId}`;
      const acceptArchive = (dialog) => dialog.accept(dialog.type() === 'prompt' ? reason : undefined);
      adminPage.on('dialog', acceptArchive);
      try {
        await write(adminPage, 'DELETE', '', adminPage.getByRole('button', { name: 'В архив', exact: true }));
      } finally {
        adminPage.off('dialog', acceptArchive);
      }
      await expect(adminCard).toHaveCount(0);
      await expect(adminPage.getByRole('button', { name: 'Сохранить статус', exact: true })).toHaveCount(0);
      expect((await detail()).order).toMatchObject({ archiveReason: reason });
      const archivedForManager = await request.get(`${DIRECTUS}${path}`, { headers: manager, maxRedirects: 0 });
      expect(archivedForManager.status(), 'Archived orders are hidden from Manager').toBe(403);

      await filters.locator('summary').click();
      await applyArchive('archived');
      await expect(adminCard.getByText('В архиве', { exact: true })).toBeVisible();
      await write(adminPage, 'POST', '/restore', adminPage.getByRole('button', { name: 'Восстановить', exact: true }));
      await expect(adminCard).toHaveCount(0);
      const restored = await detail();
      expect(restored.order.archivedAt ?? null).toBeNull();
      expect(restored.history.map((event) => event.note)).toEqual([
        'claimed', note, 'assignment-cleared', 'archived', 'archive-restored',
      ]);
      const restoredForManager = await request.get(`${DIRECTUS}${path}`, { headers: manager, maxRedirects: 0 });
      expect(restoredForManager.status(), 'Restored and unassigned orders are visible to Manager').toBe(200);
    } finally {
      await adminContext.close();
    }
  } finally {
    try {
      psql(`
        BEGIN;
        DELETE FROM customer_order WHERE id = :'order' AND receipt_email = :'email';
        DELETE FROM customer WHERE id = :'customer' AND email = :'email';
        COMMIT;
      `, fixture);
    } finally {
      const cleanup = await request.delete(`${DIRECTUS}/users/${managerId}`, { headers: admin, maxRedirects: 0 });
      expect(cleanup.status(), 'Delete synthetic Manager').toBe(204);
    }
  }
});

test.describe('iPhone WebKit Order Workspace', () => {
  test.skip(process.env.CMS_MOBILE_WEBKIT_AUDIT !== '1', 'Run with CMS_MOBILE_WEBKIT_AUDIT=1.');
  const iphone = devices['iPhone 13'];

  test('Manager handles an order by touch and Admin archives and restores it', async ({ request }) => {
    test.setTimeout(90_000);
    const project = execFileSync('docker', [
      'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DB,
    ], { encoding: 'utf8' }).trim();
    expect(project, 'Use only the disposable audit database').toBe('eshop-cms-functional');
    const config = await request.get('http://127.0.0.1:18080/payments/public-config', { maxRedirects: 0 });
    expect(config.status()).toBe(200);
    expect((await config.json()).enabled, 'Payments disabled in the shared audit Java').toBe(false);

    const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
    const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
    const admin = await tokenFor(request, adminEmail, adminPassword);
    const orderId = randomUUID();
    const receiptEmail = `audit-phone-order-${orderId}@example.test`;
    const fixture = { orderId, receiptEmail, customerId: randomUUID(), publicToken: randomUUID() };
    const managerEmail = `audit-phone-${randomUUID()}@example.com`;
    const managerPassword = randomBytes(24).toString('base64url');
    const path = `${ORDERS}/${orderId}`;
    const note = `Phone status ${orderId}`;
    const reason = `Phone archive ${orderId}`;
    const list = (p) => p.locator('.storefront-ops .workspace-list');
    const detail = (p) => p.locator('.storefront-ops .workspace-detail');
    const card = (p) => list(p).locator('button.list-card').filter({
      has: p.getByText(receiptEmail, { exact: true }),
    });

    async function mobileAction(p, method, pathname, action, params = {}) {
      const [response] = await Promise.all([
        p.waitForResponse((response) => {
          const url = new URL(response.url());
          return url.origin === DIRECTUS && url.pathname === pathname && response.request().method() === method &&
            Object.entries(params).every(([key, value]) => url.searchParams.get(key) === value);
        }, { timeout: 8000 }),
        action(),
      ]);
      if (method === 'GET') {
        expect([200, 304], `GET ${pathname}`).toContain(response.status());
        return;
      }
      expect(response.status(), `${method} ${pathname}`).toBe(200);
      return response.json();
    }

    async function openPhoneOrders(p, email, password) {
      p.setDefaultTimeout(8000);
      await openOrders(p, email, password);
      await expect(list(p).getByRole('heading', { name: 'Заказы', exact: true })).toBeVisible();
      const drawers = p.locator('#dialog-outlet .container:is(.left, .right):visible');
      for (const _ of [1, 2]) {
        const drawer = drawers.last();
        if (!(await drawer.isVisible())) break;
        const onRight = await drawer.evaluate((element) => element.classList.contains('right'));
        const backdrop = drawer.locator('.overlay');
        const bounds = await backdrop.boundingBox();
        await backdrop.tap({ position: { x: onRight ? 24 : bounds.width - 24, y: 120 } });
      }
      await expect(drawers).toHaveCount(0);
    }

    async function searchPhoneOrders(p, query) {
      const search = p.locator('.order-search');
      await search.getByRole('searchbox').fill(query);
      await mobileAction(p, 'GET', ORDERS,
        () => search.getByRole('button', { name: 'Найти', exact: true }).tap(), { q: query });
    }

    async function backToList(p) {
      await p.getByRole('button', { name: 'К списку', exact: true }).tap();
      await expect(list(p)).toBeVisible();
      await expect(detail(p)).toBeHidden();
      await expect(p.getByRole('searchbox')).toHaveValue(receiptEmail);
    }

    const created = await request.post(`${DIRECTUS}/users`, {
      headers: admin,
      data: { email: managerEmail, password: managerPassword, role: MANAGER_ROLE, status: 'active', provider: 'default' },
      maxRedirects: 0,
    });
    expect(created.status(), 'Create synthetic Manager').toBe(200);
    const { data: { id: managerId } } = await created.json();
    let browser;
    try {
      psql(`
        BEGIN;
        INSERT INTO customer (id, first_name, last_name, street, city, postal_code, country, email)
        VALUES (:'customer', 'Audit', 'Buyer', 'Fixture', 'Fixture', '00000', 'RU', :'email');
        INSERT INTO customer_order (id, customer_id, status, total_amount, total_currency, receipt_email, public_token)
        VALUES (:'order', :'customer', 'PENDING', 1000, 'RUB', :'email', :'token');
        COMMIT;
      `, fixture);

      browser = await webkit.launch();
      expect(browser.browserType().name()).toBe('webkit');
      const page = await browser.newPage(iphone);
      expect(page.viewportSize()).toEqual(iphone.viewport);
      await openPhoneOrders(page, managerEmail, managerPassword);
      await expect(detail(page)).toBeHidden();
      await searchPhoneOrders(page, `missing-${orderId}`);
      await expect(list(page).getByText('Заказы не найдены', { exact: true })).toBeVisible();
      await searchPhoneOrders(page, receiptEmail);
      await page.evaluate(() => {
        document.addEventListener('touchstart', (event) => {
          window.auditOrderCardTouch = event.isTrusted && Boolean(event.target.closest('button.list-card'));
        }, { capture: true, once: true });
      });
      await mobileAction(page, 'GET', path, () => card(page).tap());
      expect(await page.evaluate(() => window.auditOrderCardTouch), 'WebKit delivered a trusted touch event').toBe(true);
      await expect(list(page)).toBeHidden();
      await expect(detail(page).getByRole('heading', { name: receiptEmail, exact: true })).toBeVisible();
      const back = page.getByRole('button', { name: 'К списку', exact: true });
      await expect(back).toBeFocused();
      expect((await back.boundingBox()).height).toBeGreaterThanOrEqual(44);
      const save = page.getByRole('button', { name: 'Сохранить статус', exact: true });
      await expect(save).toBeDisabled();
      await expect(page.getByRole('button', { name: 'В архив', exact: true })).toHaveCount(0);
      const claim = await mobileAction(page, 'POST', `${path}/claim`,
        () => page.getByRole('button', { name: 'Взять в работу', exact: true }).tap());
      expect(claim.order.managerDirectusUserId).toBe(managerId);
      await expect(save).toBeEnabled();
      const status = page.getByRole('combobox', { name: 'Новый статус' });
      await status.selectOption('PROCESSING');
      await page.getByLabel('Комментарий', { exact: true }).fill(note);
      const statusUrl = `${DIRECTUS}${path}/status`;
      const intercepted = Promise.withResolvers();
      const release = Promise.withResolvers();
      const holdStatus = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        intercepted.resolve();
        await release.promise;
        await route.continue();
      };
      await page.route(statusUrl, holdStatus);
      const updated = mobileAction(page, 'POST', `${path}/status`, () => save.tap());
      try {
        await Promise.race([
          intercepted.promise,
          updated.then(() => { throw new Error('Status POST returned before reaching the test gate.'); }),
        ]);
        await backToList(page);
        await expect(card(page)).toBeVisible();
        await mobileAction(page, 'GET', path, () => card(page).tap());
        await expect(status).toHaveValue('PENDING');
        release.resolve();
        const result = await updated;
        expect(result.order.status).toBe('PROCESSING');
        expect(result.history).toEqual(expect.arrayContaining([
          expect.objectContaining({ previousStatus: 'PENDING', nextStatus: 'PROCESSING', note }),
        ]));
        await expect(detail(page)).toBeVisible();
        await expect(detail(page).getByRole('heading', { name: receiptEmail, exact: true })).toBeVisible();
        await expect(status).toHaveValue('PROCESSING');
      } finally {
        release.resolve();
        await updated.catch(() => {});
        await page.unroute(statusUrl, holdStatus);
      }
      await backToList(page);
      await expect(card(page)).toBeVisible();
      await expect.poll(() => list(page).evaluate((element) => element.contains(document.activeElement))).toBe(true);
      await mobileAction(page, 'GET', path, () => card(page).tap());
      await expect(status).toHaveValue('PROCESSING');
      const managerHeaders = await tokenFor(request, managerEmail, managerPassword);
      const denied = await request.delete(`${DIRECTUS}${path}`, { headers: managerHeaders, maxRedirects: 0 });
      expect(denied.status(), 'Manager archive denied').toBe(403);

      const adminContext = await browser.newContext(iphone);
      try {
        const adminPage = await adminContext.newPage();
        await openPhoneOrders(adminPage, adminEmail, adminPassword);
        await searchPhoneOrders(adminPage, receiptEmail);
        await list(adminPage).locator('summary').filter({ hasText: 'Фильтры' }).tap();
        const archiveFilter = list(adminPage).getByRole('combobox', { name: 'Архив' });
        const applyArchive = async value => {
          await archiveFilter.selectOption(value);
          await list(adminPage).getByRole('button', { name: 'Применить фильтры' }).tap();
        };
        await mobileAction(adminPage, 'GET', ORDERS, () => applyArchive('active'), { archived: 'active' });
        await mobileAction(adminPage, 'GET', path, () => card(adminPage).tap());
        await expect(detail(adminPage).getByText('Заказ ожидает создания платёжной сессии.', { exact: true })).toBeVisible();
        await expect(detail(adminPage).getByRole('link', { name: 'Открыть чек', exact: true })).toHaveCount(0);
        const confirmArchive = (dialog) => dialog.accept(dialog.type() === 'prompt' ? reason : undefined);
        adminPage.on('dialog', confirmArchive);
        try {
          const archived = await mobileAction(adminPage, 'DELETE', path,
            () => adminPage.getByRole('button', { name: 'В архив', exact: true }).tap());
          expect(archived.order.archiveReason).toBe(reason);
        } finally {
          adminPage.off('dialog', confirmArchive);
        }
        await expect(adminPage.getByRole('button', { name: 'Сохранить статус', exact: true })).toHaveCount(0);
        await backToList(adminPage);
        await expect(card(adminPage)).toHaveCount(0);
        await list(adminPage).locator('summary').filter({ hasText: 'Фильтры' }).tap();
        await mobileAction(adminPage, 'GET', ORDERS,
          () => applyArchive('archived'), { archived: 'archived' });
        await expect(card(adminPage).getByText('В архиве', { exact: true })).toBeVisible();
        await mobileAction(adminPage, 'GET', path, () => card(adminPage).tap());
        await expect(detail(adminPage).getByText(`Заказ в архиве: ${reason}.`, { exact: false })).toBeVisible();
        const restored = await mobileAction(adminPage, 'POST', `${path}/restore`,
          () => adminPage.getByRole('button', { name: 'Восстановить', exact: true }).tap());
        expect(restored.order.archivedAt ?? null).toBeNull();
        expect(restored.history.map((event) => event.note)).toEqual(['claimed', note, 'archived', 'archive-restored']);
        await backToList(adminPage);
        await expect(card(adminPage)).toHaveCount(0);
      } finally {
        await adminContext.close();
      }
      const noSideEffects = psql(`
        SELECT (SELECT count(*) FROM payment WHERE order_id = :'order') +
               (SELECT count(*) FROM notification_outbox WHERE aggregate_id = :'order');
      `, fixture);
      expect(noSideEffects.trim(), 'Unpaid order has no payment or notification records').toBe('0');
    } finally {
      try {
        await browser?.close();
      } finally {
        try {
          const remaining = psql(`
            BEGIN;
            DELETE FROM customer_order WHERE id = :'order' AND receipt_email = :'email';
            DELETE FROM customer WHERE id = :'customer' AND email = :'email';
            COMMIT;
            SELECT (SELECT count(*) FROM customer_order WHERE id = :'order') +
                   (SELECT count(*) FROM customer WHERE id = :'customer');
          `, fixture);
          expect(remaining.trim()).toBe('0');
        } finally {
          const deleted = await request.delete(`${DIRECTUS}/users/${managerId}`, { headers: admin, maxRedirects: 0 });
          expect(deleted.status(), 'Delete synthetic phone Manager').toBe(204);
        }
      }
    }
  });
});

test.describe('Picker order queue browser', () => {
  test.skip(
    process.env.CMS_PICKER_WORKFLOW_AUDIT !== '1',
    'Run with CMS_PICKER_WORKFLOW_AUDIT=1 against the isolated local stack.',
  );
  const PICKER_ROLE = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10007';

  test('Picker updates a paid order to PROCESSING and cannot cancel, claim, archive or create RMA', async ({ page, request }) => {
    test.setTimeout(45_000);
    const project = execFileSync('docker', [
      'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DB,
    ], { encoding: 'utf8' }).trim();
    expect(project, 'Use only the disposable audit database').toBe('eshop-cms-functional');

    const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
    const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
    const admin = await tokenFor(request, adminEmail, adminPassword);
    const orderId = randomUUID();
    const receiptEmail = `audit-picker-${orderId}@fixture.invalid`;
    const fixture = { orderId, receiptEmail, customerId: randomUUID(), publicToken: randomUUID() };
    const pickerEmail = `audit-picker-${randomUUID()}@example.com`;
    const pickerPassword = randomBytes(24).toString('base64url');
    const path = `${ORDERS}/${orderId}`;

    const created = await request.post(`${DIRECTUS}/users`, {
      headers: admin,
      data: { email: pickerEmail, password: pickerPassword, role: PICKER_ROLE, status: 'active', provider: 'default' },
      maxRedirects: 0,
    });
    expect(created.status(), 'Create synthetic Picker').toBe(200);
    const { data: { id: pickerId } } = await created.json();

    try {
      psql(`
        BEGIN;
        INSERT INTO customer (id, first_name, last_name, street, city, postal_code, country, email)
        VALUES (:'customer', 'Audit', 'Picker', 'Fixture', 'Fixture', '00000', 'RU', :'email');
        INSERT INTO customer_order (id, customer_id, status, total_amount, total_currency, receipt_email, public_token)
        VALUES (:'order', :'customer', 'PAID', 1000, 'RUB', :'email', :'token');
        COMMIT;
      `, fixture);

      const picker = await tokenFor(request, pickerEmail, pickerPassword);
      const detailPath = `${DIRECTUS}${path}`;

      async function detail() {
        const response = await request.get(detailPath, { headers: admin, maxRedirects: 0 });
        expect(response.status(), 'Read order detail through Java bridge').toBe(200);
        return response.json();
      }

      async function write(browserPage, method, suffix, action) {
        const [response] = await Promise.all([
          browserPage.waitForResponse((response) =>
            response.url() === `${detailPath}${suffix}` && response.request().method() === method,
          { timeout: 10_000 }),
          action(),
        ]);
        expect(response.status(), `${method} order ${suffix}`).toBe(200);
      }

      const forbiddenCancel = await request.post(`${detailPath}/status`, {
        headers: picker, data: { status: 'CANCELLED' }, maxRedirects: 0,
      });
      expect(forbiddenCancel.status(), 'Picker cannot cancel a paid order').toBe(403);
      expect((await detail()).order).toMatchObject({ id: orderId, status: 'PAID' });

      const forbiddenClaim = await request.post(`${detailPath}/claim`, {
        headers: picker, maxRedirects: 0,
      });
      expect(forbiddenClaim.status(), 'Picker cannot claim an unassigned order').toBe(403);

      await page.context().route('**/*', (route) =>
        new URL(route.request().url()).origin === DIRECTUS ? route.continue() : route.abort(),
      );

      await openOrders(page, pickerEmail, pickerPassword);
      await searchOrders(page, receiptEmail);
      await page.locator('button.list-card').filter({ hasText: receiptEmail }).click();
      await expect(page.getByRole('heading', { name: receiptEmail, exact: true })).toBeVisible();

      const status = page.getByRole('combobox', { name: /^Новый статус/ });
      const saveStatus = page.getByRole('button', { name: 'Сохранить статус', exact: true });
      await expect(status).toBeVisible();
      expect(await status.locator('option').evaluateAll((options) => options.map((option) => option.value)))
        .toEqual(['PROCESSING', 'READY_FOR_PICKUP', 'SHIPPED']);
      await expect(status.locator('option[value="CANCELLED"]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Взять в работу', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'В архив', exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Создать RMA', exact: true })).toHaveCount(0);

      const note = `Picker audit ${orderId}`;
      await status.selectOption('PROCESSING');
      await page.getByLabel('Комментарий', { exact: true }).fill(note);
      await write(page, 'POST', '/status', () => saveStatus.click());

      const updated = await detail();
      expect(updated.order).toMatchObject({ id: orderId, status: 'PROCESSING' });
      expect(updated.order.managerDirectusUserId ?? null).toBeNull();
      expect(updated.history).toHaveLength(1);
      expect(updated.history[0]).toMatchObject({ previousStatus: 'PAID', nextStatus: 'PROCESSING', note });

      await page.reload();
      await searchOrders(page, receiptEmail);
      await page.locator('button.list-card').filter({ hasText: receiptEmail }).click();
      await expect(page.getByRole('heading', { name: receiptEmail, exact: true })).toBeVisible();
      await expect(status).toHaveValue('PROCESSING');
    } finally {
      try {
        psql(`
          BEGIN;
          DELETE FROM customer_order WHERE id = :'order' AND receipt_email = :'email';
          DELETE FROM customer WHERE id = :'customer' AND email = :'email';
          COMMIT;
        `, fixture);
      } finally {
        const cleanup = await request.delete(`${DIRECTUS}/users/${pickerId}`, { headers: admin, maxRedirects: 0 });
        expect(cleanup.status(), 'Delete synthetic Picker').toBe(204);
      }
    }
  });
});

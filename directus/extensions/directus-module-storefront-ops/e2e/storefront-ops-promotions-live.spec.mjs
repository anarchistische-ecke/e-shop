import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');
test.use({ timezoneId: 'UTC', trace: 'off', video: 'off' });

async function withEditor(page, request, resource, identity, exercise) {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' },
    maxRedirects: 0,
  });
  expect(login.status(), 'Directus API login').toBe(200);
  const { data } = await login.json();
  const headers = { Authorization: `Bearer ${data.access_token}` };
  const path = `/storefront-ops-bridge/admin/${resource}`;

  async function stored() {
    const response = await request.get(`${DIRECTUS}${path}`, { headers, maxRedirects: 0 });
    expect(response.status(), `Admin list for ${resource}`).toBe(200);
    return (await response.json()).find((row) => (row.name ?? row.code) === identity);
  }

  async function published() {
    const response = await request.get(`${JAVA}/promotions/active`, { maxRedirects: 0 });
    expect(response.status(), 'Active public promotions list').toBe(200);
    const body = await response.json();
    const rows = resource === 'promotions' ? body.promotions : body.promoCodes;
    return rows.find((row) => (row.name ?? row.code) === identity);
  }

  async function write(method, button, id = '') {
    const url = `${DIRECTUS}${path}${id ? `/${id}` : ''}`;
    const [response] = await Promise.all([
      page.waitForResponse((response) =>
        response.url() === url && response.request().method() === method
      ),
      button.click(),
    ]);
    expect(response.ok(), `${method} for ${resource} returned ${response.status()}`).toBe(true);
  }

  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  const passwordField = page.locator('input[type=password]');
  await passwordField.fill(password);
  await passwordField.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=promotions`);
  const workspace = page.locator('.storefront-ops.workspace');
  const form = workspace.locator('form.editor-form');
  const card = workspace.locator('.list-card').filter({ has: page.getByText(identity, { exact: true }) });
  await expect(workspace.getByRole('heading', { name: 'Акции', exact: true })).toBeVisible();

  expect(await stored()).toBeUndefined();
  try {
    await workspace.getByRole('button', { name: 'Новая акция', exact: true }).click();
    await exercise({ workspace, form, card, stored, published, write });
  } finally {
    const remaining = await stored();
    if (remaining) {
      const cleanup = await request.delete(`${DIRECTUS}${path}/${remaining.id}`, { headers, maxRedirects: 0 });
      expect(cleanup.status(), `Delete synthetic ${resource} fixture`).toBe(204);
    }
  }
}

test('creates a scoped sale, activates it and removes it', async ({ page, request }) => {
  const marker = randomUUID().slice(0, 12);
  const name = `Audit Sale ${marker}`;
  const targetKey = `audit-product-${marker}`;
  await withEditor(page, request, 'promotions', name, async ({ form, card, stored, published, write }) => {
    await form.getByLabel('Название').fill(name);
    await form.getByLabel('Статус').selectOption('DRAFT');
    await form.getByLabel('Скидка, %').fill('14');
    const addTarget = form.getByRole('button', { name: 'Добавить цель', exact: true });
    const targets = form.locator('.spec-item-row');
    await addTarget.click();
    await targets.first().getByLabel('Тип цели').selectOption('PRODUCT');
    await targets.first().getByLabel('Ключ цели').fill(targetKey);
    await addTarget.click();
    await targets.last().getByLabel('Ключ цели').fill(`audit-extra-${marker}`);
    await targets.last().getByRole('button', { name: 'Удалить', exact: true }).click();

    await write('POST', form.getByRole('button', { name: 'Создать акцию', exact: true }));
    const draft = await stored();
    expect(draft).toMatchObject({
      name, status: 'DRAFT', discountPercent: 14, activeNow: false,
      targets: [{ targetKind: 'PRODUCT', targetKey }],
    });
    expect(await published()).toBeUndefined();

    await page.reload();
    await card.click();
    await expect(form.getByLabel('Скидка, %')).toHaveValue('14');
    await expect(targets).toHaveCount(1);
    await expect(targets.first().getByLabel('Ключ цели')).toHaveValue(targetKey);
    await form.getByLabel('Статус').selectOption('ACTIVE');
    await form.getByLabel('Скидка, %').fill('17');
    const start = new Date(Date.now() - 3_600_000).toISOString().slice(0, 16);
    const end = new Date(Date.now() + 3_600_000).toISOString().slice(0, 16);
    await form.getByLabel('Начало').fill(start);
    await form.getByLabel('Окончание').fill(end);
    await write('PUT', form.getByRole('button', { name: 'Сохранить акцию', exact: true }), draft.id);
    const active = await stored();
    expect(active).toMatchObject({ status: 'ACTIVE', discountPercent: 17, activeNow: true,
      targets: [{ targetKind: 'PRODUCT', targetKey }] });
    expect(Date.parse(active.startsAt)).toBe(Date.parse(`${start}Z`));
    expect(Date.parse(active.endsAt)).toBe(Date.parse(`${end}Z`));
    expect(await published()).toMatchObject({ id: draft.id, name, discountPercent: 17 });

    const remove = form.locator('.sticky-actions').getByRole('button', { name: 'Удалить', exact: true });
    page.once('dialog', (dialog) => dialog.dismiss());
    await remove.click();
    expect(await stored()).toMatchObject({ id: draft.id });
    page.once('dialog', (dialog) => dialog.accept());
    await write('DELETE', remove, draft.id);
    await expect(card).toHaveCount(0);
    expect(await stored()).toBeUndefined();
    expect(await published()).toBeUndefined();
  });
});

test('creates an inactive promo code, activates it and removes it', async ({ page, request }) => {
  const code = `AUDIT-${randomUUID().slice(0, 12).toUpperCase()}`;
  await withEditor(page, request, 'promo-codes', code, async ({ workspace, form, card, stored, published, write }) => {
    await workspace.getByRole('button', { name: 'Промокод', exact: true }).click();
    await form.getByLabel('Код', { exact: true }).fill(code);
    await form.getByLabel('Статус').selectOption('INACTIVE');
    await form.getByLabel('Скидка суммой, ₽').fill('123.45');
    await form.getByLabel('Порог, ₽').fill('400.25');
    await form.getByLabel('Лимит').fill('3');
    await write('POST', form.getByRole('button', { name: 'Создать промокод', exact: true }));
    const inactive = await stored();
    expect(inactive).toMatchObject({
      code, status: 'INACTIVE', discountAmount: 12345, thresholdAmount: 40025,
      maxRedemptions: 3, redemptionCount: 0, activeNow: false,
    });
    expect(await published()).toBeUndefined();

    await page.reload();
    await card.click();
    await expect(form.getByLabel('Скидка суммой, ₽')).toHaveValue('123.45');
    await expect(form.getByLabel('Порог, ₽')).toHaveValue('400.25');
    await expect(form.getByLabel('Лимит')).toHaveValue('3');
    await form.getByLabel('Статус').selectOption('ACTIVE');
    await form.getByLabel('Лимит').fill('5');
    await write('PUT', form.getByRole('button', { name: 'Сохранить промокод', exact: true }), inactive.id);
    expect(await stored()).toMatchObject({ status: 'ACTIVE', maxRedemptions: 5, activeNow: true });
    expect(await published()).toMatchObject({ id: inactive.id, code, discountAmount: 12345, thresholdAmount: 40025 });

    page.once('dialog', (dialog) => dialog.accept());
    await write('DELETE', form.locator('.sticky-actions').getByRole('button', { name: 'Удалить', exact: true }), inactive.id);
    await expect(card).toHaveCount(0);
    expect(await stored()).toBeUndefined();
    expect(await published()).toBeUndefined();
  });
});

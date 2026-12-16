import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const CMS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const AUDIT_ONLY = process.env.CMS_FUNCTIONAL_AUDIT === '1';

test.use({ screenshot: 'off', trace: 'off', video: 'off' });
test.skip(!AUDIT_ONLY, 'requires CMS_FUNCTIONAL_AUDIT=1');

const cfg = () => ({
  email: process.env.DIRECTUS_ADMIN_EMAIL,
  password: process.env.DIRECTUS_ADMIN_PASSWORD,
});

const relevant = (list) =>
  list
    .map((r) => ({ id: r.id, ...mutable(r) }))
    .sort((a, b) => a.id.localeCompare(b.id));

async function token() {
  const { email, password } = cfg();
  if (!email || !password) throw new Error('audit credentials missing');
  const res = await fetch(`${CMS}/auth/login`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password, mode: 'json' }),
  });
  if (!res.ok) throw new Error(`login ${res.status}`);
  const json = await res.json();
  expect(json?.data?.access_token).toBeTruthy();
  return json.data.access_token;
}

async function api(method, path, bearer, body) {
  const res = await fetch(`${CMS}${path}`, {
    method,
    redirect: 'error',
    headers: {
      authorization: `Bearer ${bearer}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return res;
}

const mutable = (o) => ({
  name: o.name,
  status: o.status,
  taxSystemCode: o.taxSystemCode,
  vatCode: o.vatCode,
  vatRatePercent: o.vatRatePercent,
  active: o.active,
});

async function listTax(bearer) {
  const res = await api('GET', '/storefront-ops-bridge/admin/tax-settings', bearer);
  if (!res.ok) throw new Error(`list ${res.status}`);
  return res.json();
}

async function publicConfig() {
  const res = await fetch(`${JAVA}/payments/public-config`, { redirect: 'error' });
  if (!res.ok) throw new Error(`public ${res.status}`);
  return res.json();
}

async function seed(bearer, name, taxSystemCode, vatCode, vatRatePercent) {
  const res = await api('POST', '/storefront-ops-bridge/admin/tax-settings', bearer, {
    name,
    status: 'ACTIVE',
    taxSystemCode,
    vatCode,
    vatRatePercent,
    active: false,
  });
  if (res.status !== 201) throw new Error(`seed ${res.status}`);
  return res.json();
}

async function signIn(page) {
  const { email, password } = cfg();
  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: CMS }]);
  await page.goto(`${CMS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.locator('input[type=password]').press('Enter');
  await page.waitForURL((u) => !u.pathname.startsWith('/admin/login'), { timeout: 30000 });
}

function taxCard(page, name) {
  return page.locator('button.list-card').filter({ has: page.getByText(name, { exact: true }) });
}

async function openCard(page, name) {
  await taxCard(page, name).click();
  const form = page.locator('#storefront-ops-tax-form');
  await expect(form.locator('input[type=text]')).toHaveValue(name);
  return form.locator('input[type=checkbox]');
}

async function clickSaveMode(page, fixture) {
  const put = page.waitForResponse(
    (r) => r.request().method() === 'PUT' &&
      new URL(r.url()).pathname === `/storefront-ops-bridge/admin/tax-settings/${fixture.id}`,
  );
  await page.getByRole('button', { name: 'Сохранить режим' }).click();
  return put;
}

async function setActive(page, fixture, on) {
  const box = await openCard(page, fixture.name);
  await expect(box).toBeChecked({ checked: !on });
  await box.setChecked(on);
  const res = await clickSaveMode(page, fixture);
  expect(res.status(), `save fixture with active=${on}`).toBe(200);
  expect(await res.json()).toMatchObject({ id: fixture.id, ...mutable(fixture), active: on });
  await expect(page.getByText('Налоговый режим сохранён.', { exact: true })).toBeVisible();
  await expect(taxCard(page, fixture.name).locator('.pill')).toHaveText(on ? 'Активен' : 'ACTIVE');
}

async function persistedUi(page, name, on) {
  await page.reload();
  const box = await openCard(page, name);
  await expect(box).toBeChecked({ checked: on });
}

async function teardown(bearer, originalList, originalPublic, seedNames, originalActive) {
  const fresh = await listTax(bearer);
  const fixtureIds = fresh.filter((record) => seedNames.includes(record.name)).map((record) => record.id);
  const deletes = await Promise.all(fixtureIds.map((id) =>
    api('DELETE', `/storefront-ops-bridge/admin/tax-settings/${id}`, bearer),
  ));
  if (originalActive && !fresh.some((record) => record.id === originalActive.id && record.active)) {
    const restored = await api('PUT', `/storefront-ops-bridge/admin/tax-settings/${originalActive.id}`, bearer, mutable(originalActive));
    expect(restored.status(), 'restore original tax configuration').toBe(200);
  }
  expect(deletes.every((res) => res.status === 204), 'delete audit fixtures').toBe(true);
  const after = await listTax(bearer);
  expect(relevant(after)).toEqual(relevant(originalList));
  expect(await publicConfig()).toEqual(originalPublic);
}

async function run(page, fn) {
  const bearer = await token();
  const originalList = await listTax(bearer);
  const originalPublic = await publicConfig();
  expect(originalPublic.enabled, 'payment provider must be disabled in the audit stack').toBe(false);
  const originalActive = originalList.find((r) => r.active);
  const uuid = randomUUID();
  const seedNames = [`Tax audit ${uuid} A`, `Tax audit ${uuid} B`];
  await signIn(page);
  try {
    if (originalActive) {
      const disabled = await api('PUT', `/storefront-ops-bridge/admin/tax-settings/${originalActive.id}`, bearer, {
        ...mutable(originalActive),
        active: false,
      });
      expect(disabled.status(), 'temporarily disable original tax configuration').toBe(200);
    }
    const first = await seed(bearer, seedNames[0], 1, 4, 12.5);
    const second = await seed(bearer, seedNames[1], 6, 2, 10.25);
    await page.goto(`${CMS}/admin/storefront-ops?tab=tax`);
    await fn(first, second, bearer, originalPublic);
  } finally {
    await teardown(bearer, originalList, originalPublic, seedNames, originalActive);
  }
}

test('tax active/deactivate live', async ({ page }) => {
  test.setTimeout(90000);
  await run(page, async (first, _second, bearer, originalPublic) => {
    await setActive(page, first, true);
    const active = (await listTax(bearer)).filter((r) => r.active);
    expect(active.map((r) => r.id)).toEqual([first.id]);
    expect(await publicConfig()).toEqual({
      ...originalPublic,
      fiscalConfig: { id: first.id, ...mutable(first), active: true },
    });
    await persistedUi(page, first.name, true);
    await setActive(page, first, false);
    const active2 = (await listTax(bearer)).filter((r) => r.active);
    expect(active2).toEqual([]);
    expect(await publicConfig()).toEqual({ ...originalPublic, fiscalConfig: null });
    await persistedUi(page, first.name, false);
  });
});

test('tax single-active replacement', async ({ page }) => {
  test.setTimeout(90000);
  await run(page, async (first, second, bearer, originalPublic) => {
    await setActive(page, first, true);

    const box = await openCard(page, second.name);
    await expect(box).toBeChecked({ checked: false });
    const vatRateInput = page.locator('#storefront-ops-tax-form')
      .getByLabel('Ставка НДС, %', { exact: true });
    await vatRateInput.fill('1e100');
    await box.setChecked(true);
    const rejected = await clickSaveMode(page, second);
    expect(rejected.request().postDataJSON()).toMatchObject({ vatRatePercent: 1e100, active: true });
    expect(rejected.status(), 'VAT rate exceeds database precision').toBe(503);
    await expect(page.getByRole('alert')).toBeVisible();
    const afterFailure = await listTax(bearer);
    expect(afterFailure.filter((r) => r.active).map((r) => r.id)).toEqual([first.id]);
    expect(afterFailure.find((r) => r.id === second.id)).toMatchObject(mutable(second));
    expect(await publicConfig()).toEqual({
      ...originalPublic,
      fiscalConfig: { id: first.id, ...mutable(first), active: true },
    });

    await page.reload();
    await setActive(page, second, true);
    const list = await listTax(bearer);
    expect(list.filter((r) => r.active).map((r) => r.id)).toEqual([second.id]);
    expect(list.find((r) => r.id === first.id).active).toBe(false);
    await expect(taxCard(page, first.name).locator('.pill')).toHaveText('ACTIVE');
    expect(await publicConfig()).toEqual({
      ...originalPublic,
      fiscalConfig: { id: second.id, ...mutable(second), active: true },
    });
    await persistedUi(page, second.name, true);
  });
});

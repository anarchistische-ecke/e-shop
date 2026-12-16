import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13080';
const DATABASE = 'eshop-cms-functional-database-1';
const BRIDGE = '/storefront-ops-bridge';
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const MONEY = (amount) => ({ amount, currency: 'RUB' });

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off' });

function deleteSyntheticCart(cartId) {
  const args = ['exec', '-i', DATABASE, 'psql', '-X', '-U', 'directus', '-d', 'eshop',
    '-v', 'ON_ERROR_STOP=1', '-v', `cart=${cartId}`];
  execFileSync('docker', args, {
    input: `BEGIN;
DELETE FROM cart_item WHERE cart_id = :'cart'::uuid;
DELETE FROM cart WHERE id = :'cart'::uuid;
COMMIT;`,
    encoding: 'utf8',
    timeout: 10_000,
  });
}

test('storefront cart and campaign picker enforce promo eligibility', async ({ request, page }) => {
  const project = execFileSync('docker', [
    'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DATABASE,
  ], { encoding: 'utf8' }).trim();
  expect(project, 'use only the disposable audit database').toBe('eshop-cms-functional');
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, {
    ...OPTIONS,
    data: { email, password, mode: 'json' },
  });
  expect(login.status(), 'Directus API login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus login supplied a token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const fixtures = [];
  const marker = randomUUID().slice(0, 12);
  const productName = `E2E promo cart ${marker}`;
  const code = `PROMO-${marker}`.toUpperCase();
  const inactive = `INACTIVE-${marker}`.toUpperCase();
  const expired = `EXPIRED-${marker}`.toUpperCase();
  const exhausted = `EXHAUSTED-${marker}`.toUpperCase();
  let cartId;
  let campaignId;

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${BRIDGE}${path}`, { ...admin, data });
    expect(response.status(), `create ${path}`).toBe(201);
    const { id } = await response.json();
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    fixtures.unshift(`${path}/${id}`);
    return id;
  }

  async function view() {
    const response = await request.get(`${JAVA}/carts/${cartId}/view`, OPTIONS);
    expect(response.status(), 'public cart view').toBe(200);
    return response.json();
  }

  try {
    const productId = await create('/products', {
      name: productName, slug: `e2e-promo-cart-${marker}`, description: productName, isActive: true,
    });
    const variantId = await create(`/products/${productId}/variants`, {
      sku: `CART-${marker}`, name: `E2E variant ${marker}`, stock: 7, ...MONEY(123000),
    });
    const promoPath = '/admin/promo-codes';
    const promo = { discountAmount: 12345, thresholdAmount: 246000, maxRedemptions: 2 };
    const promoId = await create(promoPath, { code, status: 'ACTIVE', ...promo });
    await create(promoPath, { code: inactive, status: 'INACTIVE', ...promo });
    await create(promoPath, {
      code: expired, status: 'ACTIVE', ...promo, endsAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    const exhaustedId = await create(promoPath, {
      code: exhausted, status: 'ACTIVE', ...promo, maxRedemptions: 1,
    });
    const redemptionCount = execFileSync('docker', [
      'exec', '-i', DATABASE, 'psql', '-X', '-U', 'directus', '-d', 'eshop',
      '-Atq', '-v', 'ON_ERROR_STOP=1', '-v', `promo=${exhaustedId}`, '-v', `code=${exhausted}`,
    ], {
      encoding: 'utf8',
      timeout: 10_000,
      input: `UPDATE promo_code SET redemption_count = max_redemptions
        WHERE id = :'promo'::uuid AND code = :'code' AND redemption_count = 0 AND max_redemptions = 1
        RETURNING redemption_count;`,
    }).trim();
    expect(redemptionCount, 'fixture-only exhausted redemption count').toBe('1');
    const campaign = await request.post(`${DIRECTUS}/items/campaign`, {
      ...admin, data: { status: 'draft', operational_link_type: 'promo_code',
        internal_name: `E2E promo cart ${marker}`, slug: `e2e-promo-cart-campaign-${marker}` },
    });
    expect(campaign.status(), 'create synthetic draft campaign').toBe(200);
    campaignId = (await campaign.json()).data?.id;
    expect(campaignId, 'synthetic draft campaign ID').toBeTruthy();

    const cart = await request.post(`${JAVA}/carts`, { ...OPTIONS, data: {} });
    expect(cart.status(), 'create anonymous cart').toBe(201);
    cartId = (await cart.json()).id;
    expect(cartId, 'cart ID').toBeTruthy();
    console.log(JSON.stringify({ cartId, marker, productId, variantId, promoId }));
    const items = await request.post(`${JAVA}/carts/${cartId}/items`, {
      ...OPTIONS, data: { variantId, quantity: 1 },
    });
    expect(items.status(), 'add synthetic variant').toBe(201);
    const { id: itemId } = await items.json();
    expect(itemId, 'cart item ID').toBeTruthy();

    const promoCodeRoute = `/carts/${cartId}/promo-code`;
    await page.context().route('**/*', (route) => {
      const { origin, pathname } = new URL(route.request().url());
      const method = route.request().method();
      const storefrontRead = origin === STOREFRONT && ['GET', 'HEAD'].includes(method);
      const javaRead = origin === JAVA && ['GET', 'HEAD', 'OPTIONS'].includes(method);
      const cartPromoWrite = origin === JAVA && pathname === promoCodeRoute && ['PUT', 'DELETE'].includes(method);
      return storefrontRead || javaRead || cartPromoWrite ? route.continue() : route.abort();
    });
    await page.addInitScript((id) => {
      if (location.origin === 'http://localhost:13080') localStorage.setItem('cartId', id);
    }, cartId);
    await page.goto(`${STOREFRONT}/cart`);
    await expect(page.getByText(productName, { exact: true }).first()).toBeVisible();

    const promoInput = page.getByLabel('Промокод', { exact: true });
    const apply = page.getByRole('button', { name: 'Применить', exact: true });
    const total = page.getByText('К оплате за товары', { exact: true }).locator('xpath=following-sibling::*[1]');
    const openPromo = () => page.getByRole('button', { name: /У меня есть промокод/ }).click();
    const waitForPromo = (method) => page.waitForResponse((response) =>
      response.url() === `${JAVA}${promoCodeRoute}` && response.request().method() === method,
    );
    async function applyCode(value) {
      await promoInput.fill(value);
      const [response] = await Promise.all([waitForPromo('PUT'), apply.click()]);
      return response;
    }

    await openPromo();
    for (const [phase, invalidCode, message] of [
      ['unknown code', `UNKNOWN-${marker}`, /Promo code not found/],
      ['inactive code', inactive, /Promo code is not active/],
      ['expired code', expired, /Promo code is not active/],
      ['exhausted code', exhausted, /Promo code redemption limit reached/],
      ['below minimum', code, /Cart total is below promo code threshold/],
    ]) {
      const response = await applyCode(invalidCode);
      expect(response.status(), phase).toBe(400);
      expect((await response.json()).message).toMatch(message);
      await expect(page.getByText(message).first()).toBeVisible();
      expect(await view()).toMatchObject({
        promoCode: null,
        pricing: { cartDiscount: MONEY(0), finalTotal: MONEY(123000), promoCodeStatus: 'NOT_PROVIDED' },
      });
      console.log(JSON.stringify({ phase, status: response.status(), totalMinor: 123000 }));
    }

    const increase = await request.put(`${JAVA}/carts/${cartId}/items/${itemId}`, {
      ...OPTIONS, data: { quantity: 2 },
    });
    expect(increase.status(), 'set quantity at the exact minimum').toBe(204);
    await page.reload();
    await expect(total).toContainText(/2\s?460\s*₽/);
    await openPromo();
    expect((await applyCode(code)).status(), 'active code at the exact minimum').toBe(200);
    expect(await view()).toMatchObject({
      promoCode: code,
      pricing: {
        saleSubtotal: MONEY(246000), cartDiscount: MONEY(12345), finalTotal: MONEY(233655),
        promoCodeDiscount: MONEY(12345), appliedCartDiscountType: 'PROMO_CODE',
        promoCodeStatus: 'VALID', promoCodeApplied: true,
      },
    });
    const applied = page.getByText(`Применён промокод ${code}`, { exact: true });
    await expect(applied).toBeVisible();
    await expect(total).toContainText(/2\s?336,55\s*₽/);
    await page.reload();
    await expect(applied).toBeVisible();
    await expect(total).toContainText(/2\s?336,55\s*₽/);
    console.log(JSON.stringify({ phase: 'applied and verified after reload', subtotalMinor: 246000, discountMinor: 12345, totalMinor: 233655 }));

    const remove = page.locator('form').filter({ has: promoInput }).getByRole('button', { name: 'Удалить', exact: true });
    const [removed] = await Promise.all([waitForPromo('DELETE'), remove.click()]);
    expect(removed.status(), 'remove promo from cart').toBe(200);
    await expect(applied).toHaveCount(0);
    await expect(total).toContainText(/2\s?460\s*₽/);
    expect(await view()).toMatchObject({
      promoCode: null,
      pricing: { promoCodeStatus: 'NOT_PROVIDED', promoCodeDiscount: MONEY(0), finalTotal: MONEY(246000) },
    });
    const codes = await request.get(`${DIRECTUS}${BRIDGE}${promoPath}`, admin);
    expect(codes.status(), 'admin promo code readback').toBe(200);
    expect((await codes.json()).find((entry) => entry.id === promoId)).toMatchObject({
      redemptionCount: 0, maxRedemptions: 2,
    });
    console.log(JSON.stringify({ phase: 'removed', totalMinor: 246000, redemptions: 0 }));

    const studio = await page.context().newPage();
    await studio.route('**/*', (route) =>
      new URL(route.request().url()).origin === DIRECTUS ? route.continue() : route.abort()
    );
    await studio.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await studio.goto(`${DIRECTUS}/admin/login`);
    await studio.locator('input[type=email]').fill(email);
    const passwordInput = studio.locator('input[type=password]');
    await passwordInput.fill(password);
    await passwordInput.press('Enter');
    await studio.waitForURL((url) => !url.pathname.endsWith('/login'));
    await studio.goto(`${DIRECTUS}/admin/content/campaign/${campaignId}`);
    const picker = studio.locator('.field[data-field="promo_code_id"]');
    const search = picker.locator('input[type=search]');
    async function findOption(value) {
      await search.fill(value);
      return picker.locator('.entity-picker-option').filter({
        has: studio.getByText(value, { exact: true }),
      });
    }
    for (const [value, label] of [
      [expired, 'Срок действия завершён.'], [exhausted, 'Лимит использований исчерпан.'],
    ]) {
      const option = await findOption(value);
      await expect(option).toBeDisabled();
      await expect(option).toContainText(label);
      await expect(picker.locator('.entity-picker-selected')).toHaveCount(0);
    }
    const activeOption = await findOption(code);
    await expect(activeOption).toBeEnabled();
    await activeOption.click();
    await expect(picker.locator('.entity-picker-selected')).toHaveText(code);
    const [saved] = await Promise.all([
      studio.waitForResponse((response) => response.url() === `${DIRECTUS}/items/campaign/${campaignId}`
        && response.request().method() === 'PATCH'),
      studio.locator('header button').filter({ has: studio.locator('[data-icon=check]') }).click(),
    ]);
    expect(saved.status(), 'campaign save').toBe(200);
    const persisted = await request.get(`${DIRECTUS}/items/campaign/${campaignId}`, admin);
    expect(persisted.status(), 'campaign readback').toBe(200);
    expect((await persisted.json()).data?.promo_code_id, 'persisted promo code').toBe(promoId);
  } finally {
    if (cartId) {
      try {
        deleteSyntheticCart(cartId);
      } catch (error) {
        expect.soft(error, 'remove synthetic cart and line').toBeUndefined();
      }
    }
    if (campaignId) {
      try {
        const deleted = await request.delete(`${DIRECTUS}/items/campaign/${campaignId}`, admin);
        expect.soft(deleted.status(), 'remove synthetic campaign').toBe(204);
      } catch (error) {
        expect.soft(error, 'remove synthetic campaign').toBeUndefined();
      }
    }
    for (const path of fixtures) {
      try {
        const deleted = await request.delete(`${DIRECTUS}${BRIDGE}${path}`, admin);
        expect.soft(deleted.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

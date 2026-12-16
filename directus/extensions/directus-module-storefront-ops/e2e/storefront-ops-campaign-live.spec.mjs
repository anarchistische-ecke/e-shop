import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13080';

const EMAIL = process.env.DIRECTUS_ADMIN_EMAIL;
const PASSWORD = process.env.DIRECTUS_ADMIN_PASSWORD;

test.use({ actionTimeout: 10_000, trace: 'off' });

function marker() {
  return `E2E Campaign ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function slugFor(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

async function api(request, method, path, { token, data } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  return request.fetch(`${DIRECTUS}${path}`, {
    method,
    headers,
    data,
    maxRedirects: 0,
    failOnStatusCode: false,
  });
}

async function javaGet(request, path) {
  return request.get(`${JAVA}${path}`, { maxRedirects: 0, failOnStatusCode: false });
}

async function storefrontGet(request, path) {
  return request.get(`${STOREFRONT}${path}`, { maxRedirects: 0, failOnStatusCode: false });
}

test.describe('storefront-ops campaign live lifecycle', () => {
  test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');

  test('native campaign links an active offer, follows its CTA, and archives', async ({ page, request }) => {
    expect(Boolean(EMAIL && PASSWORD), 'Local audit credentials are required').toBe(true);

    let token;
    let campaignId;
    let bannerId;
    let promoCodeId;
    const promotionIds = [];
    const name = marker();
    const slug = slugFor(name) + '-' + Date.now();
    const ctaCaption = `Browse from ${name}`;
    const now = Date.now();
    const startsAt = new Date(now - 3_600_000).toISOString();
    const endsAt = new Date(now + 3_600_000).toISOString();
    const draftPromotionName = `${name} Draft Promo`;
    const activePromotionName = `${name} Active Promo`;
    const promoCode = `CODE-${slug.toUpperCase()}`;

    await page.context().route('**/*', (route) =>
      [DIRECTUS, JAVA, STOREFRONT].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort()
    );

    try {
      const loginRes = await api(request, 'POST', '/auth/login', {
        data: { email: EMAIL, password: PASSWORD, mode: 'json' },
      });
      expect(loginRes.status(), 'auth login').toBe(200);
      const loginJson = await loginRes.json();
      token = loginJson?.data?.access_token;
      expect(token, 'access token').toBeTruthy();

      async function createPromotion(promotionName, status) {
        const response = await api(request, 'POST', '/storefront-ops-bridge/admin/promotions', {
          token,
          data: {
            name: promotionName,
            type: 'PRODUCT_SALE',
            status,
            discountPercent: 17,
            currency: 'RUB',
            startsAt,
            endsAt,
            targets: [{ targetKind: 'PRODUCT', targetKey: `e2e-nonexistent-${slug}` }],
          },
        });
        expect(response.status(), `create ${status} promotion`).toBe(201);
        const { id } = await response.json();
        expect(id, `${status} promotion ID`).toBeTruthy();
        promotionIds.push(id);
        return id;
      }

      await createPromotion(draftPromotionName, 'DRAFT');
      const activePromotionId = await createPromotion(activePromotionName, 'ACTIVE');

      const promoRes = await api(request, 'POST', '/storefront-ops-bridge/admin/promo-codes', {
        token,
        data: {
          code: promoCode,
          status: 'ACTIVE',
          discountPercent: 23,
          maxRedemptions: 2,
        },
      });
      expect(promoRes.status(), 'create promo code').toBe(201);
      promoCodeId = (await promoRes.json())?.id;
      expect(promoCodeId, 'promo code id').toBeTruthy();

      const campaignRes = await api(request, 'POST', '/items/campaign', {
        token,
        data: {
          internal_name: name,
          slug,
          status: 'draft',
          operational_link_type: 'none',
        },
      });
      expect(campaignRes.status(), 'create campaign').toBe(200);
      campaignId = (await campaignRes.json())?.data?.id;
      expect(campaignId, 'campaign id').toBeTruthy();

      const bannerRes = await api(request, 'POST', '/items/banner', {
        token,
        data: {
          internal_name: name,
          title: name,
          campaign: campaignId,
          placement: 'home_promo',
          status: 'published',
          banner_type: 'promo_card',
          primary_cta_url: '/catalog',
          primary_cta_label: ctaCaption,
          secondary_cta_url: null,
        },
      });
      expect(bannerRes.status(), 'create banner').toBe(200);
      bannerId = (await bannerRes.json())?.data?.id;
      expect(bannerId, 'banner id').toBeTruthy();

      const draftFacade = await javaGet(request, `/content/campaigns/${slug}`);
      expect(draftFacade.status(), 'draft facade 404').toBe(404);
      const draftSsr = await storefrontGet(request, `/promo/${slug}`);
      expect(draftSsr.status(), 'draft ssr 404').toBe(404);

      await page.context().addCookies([
        {
          name: 'license-banner-dismissed',
          value: 'true',
          domain: '127.0.0.1',
          path: '/',
        },
      ]);

      await page.goto(`${DIRECTUS}/admin/login`);
      await page.locator('input[type=email]').fill(EMAIL);
      await page.locator('input[type=password]').fill(PASSWORD);
      await page.locator('input[type=password]').press('Enter');
      await page.waitForURL((url) => !url.pathname.includes('/login'));

      await page.goto(`${DIRECTUS}/admin/content/campaign/${campaignId}`);

      const statusField = page.locator('.field[data-field="status"] input');
      await expect(statusField).toHaveValue('Черновик');
      await page.locator('.field[data-field="status"] .v-select').click();
      await page.getByText('Опубликовано', { exact: true }).click();

      await page.locator('.field[data-field="operational_link_type"] .v-select').click();
      await page.getByRole('button', { name: 'Акция из коммерческого модуля', exact: true }).click();

      const promotionPicker = page.locator('.field[data-field="promotion_id"]');
      const promotionSearch = promotionPicker.locator('input[type=search]');
      await promotionSearch.fill(draftPromotionName);
      const draftOption = promotionPicker.locator('.entity-picker-option').filter({ hasText: draftPromotionName });
      await expect(draftOption).toBeDisabled();
      await promotionSearch.fill(activePromotionName);
      const activeOption = promotionPicker
        .locator('.entity-picker-option')
        .filter({ has: page.locator('code').getByText(activePromotionId, { exact: true }) });
      await activeOption.click();

      const saveButton = page.locator('header button').filter({ has: page.locator('[data-icon=check]') });
      const patchPromise = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname === `/items/campaign/${campaignId}`,
        { timeout: 10_000 },
      );
      await saveButton.click();
      const publishResponse = await patchPromise;
      expect(publishResponse.status(), 'publish save status').toBe(200);
      const publishedCampaignBody = await publishResponse.json();
      expect(publishedCampaignBody?.data?.promotion_id, 'publish promotion_id').toBe(activePromotionId);

      const publishedFacade = await javaGet(request, `/content/campaigns/${slug}`);
      expect(publishedFacade.status(), 'published facade 200').toBe(200);
      const facadeBody = await publishedFacade.json();
      expect(facadeBody.promotion).toMatchObject({ id: activePromotionId, kind: 'promotion', discountPercent: 17 });
      expect(facadeBody.creatives).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: name, primaryCtaLabel: ctaCaption, primaryCtaUrl: '/catalog' }),
      ]));

      const publishedSsr = await storefrontGet(request, `/promo/${slug}`);
      expect(publishedSsr.status(), 'published ssr 200').toBe(200);
      expect(await publishedSsr.text()).toContain(name);

      await page.goto(`${STOREFRONT}/promo/${slug}`);
      await expect(page.getByText('Скидка 17%', { exact: true })).toBeVisible();
      const ctaLink = page.getByRole('link', { name: ctaCaption, exact: true });
      await expect(ctaLink).toBeVisible();
      await expect(ctaLink).toHaveAttribute('href', '/catalog');
      await ctaLink.click();
      await page.waitForURL(`${STOREFRONT}/catalog`);

      await page.goto(`${DIRECTUS}/admin/content/campaign/${campaignId}`);
      await page.locator('.field[data-field="operational_link_type"] .v-select').click();
      await page.getByRole('button', { name: 'Промокод из коммерческого модуля', exact: true }).click();

      const promoPicker = page.locator('.field[data-field="promo_code_id"]');
      const promoSearch = promoPicker.locator('input[type=search]');
      await promoSearch.fill(promoCode);
      const promoOption = promoPicker
        .locator('.entity-picker-option')
        .filter({ has: page.locator('code').getByText(promoCodeId, { exact: true }) });
      await promoOption.click();
      await expect(promoPicker.locator('.entity-picker-selected')).toHaveText(promoCode);

      await promoPicker.getByRole('button', { name: 'Очистить выбранную запись', exact: true }).click();
      await expect(promoPicker.locator('.entity-picker-selected')).toHaveCount(0);
      await expect(promoSearch).toBeFocused();

      await promoSearch.press('Escape');
      await expect(promoPicker.getByRole('button', { name: 'Закрыть список' })).toHaveCount(0);
      await promoSearch.fill(promoCode);
      await promoOption.click();

      const promoPatch = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname === `/items/campaign/${campaignId}`,
        { timeout: 10_000 },
      );
      await saveButton.click();
      const promoResponse = await promoPatch;
      expect(promoResponse.status(), 'promo save status').toBe(200);
      const promoBody = await promoResponse.json();
      expect(promoBody?.data?.promo_code_id, 'saved promo_code_id').toBe(promoCodeId);

      const promoFacade = await javaGet(request, `/content/campaigns/${slug}`);
      expect(promoFacade.status(), 'promo facade 200').toBe(200);
      const promoFacadeBody = await promoFacade.json();
      expect(promoFacadeBody.promotion).toMatchObject({
        id: promoCodeId,
        kind: 'promo_code',
        code: promoCode,
        discountPercent: 23,
      });

      const promoPage = await page.goto(`${STOREFRONT}/promo/${slug}`);
      expect(promoPage.status(), 'promo ssr 200').toBe(200);
      await expect(page.getByText('Скидка 23%', { exact: true })).toBeVisible();

      await page.goto(`${DIRECTUS}/admin/content/campaign/${campaignId}`);
      const archiveStatus = page.locator('.field[data-field="status"] input');
      await expect(archiveStatus).toHaveValue('Опубликовано');
      await page.locator('.field[data-field="status"] .v-select').click();
      await page.getByText('В архиве', { exact: true }).click();

      const archivePatch = page.waitForResponse(
        (res) =>
          res.request().method() === 'PATCH' &&
          new URL(res.url()).pathname === `/items/campaign/${campaignId}`,
        { timeout: 10_000 },
      );
      await saveButton.click();
      expect((await archivePatch).status(), 'archive save status').toBe(200);

      const archivedFacade = await javaGet(request, `/content/campaigns/${slug}`);
      expect(archivedFacade.status(), 'archived facade 404').toBe(404);
      const archivedSsr = await storefrontGet(request, `/promo/${slug}`);
      expect(archivedSsr.status(), 'archived ssr 404').toBe(404);
    } finally {
      if (token) {
        if (bannerId) {
          await api(request, 'DELETE', `/items/banner/${bannerId}`, { token });
        }
        if (campaignId) {
          await api(request, 'DELETE', `/items/campaign/${campaignId}`, { token });
        }
        if (promoCodeId) {
          const removed = await api(request, 'DELETE', `/storefront-ops-bridge/admin/promo-codes/${promoCodeId}`, { token });
          expect.soft(removed.status(), 'clean synthetic promo code').toBe(204);
        }
        for (const id of promotionIds) {
          const removed = await api(request, 'DELETE', `/storefront-ops-bridge/admin/promotions/${id}`, { token });
          expect.soft(removed.status(), 'clean synthetic promotion').toBe(204);
        }
      }
    }
  });
});

import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const ORIGINS = new Set([DIRECTUS, JAVA, STOREFRONT]);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');
const OTHER_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIUlEQVR4nGN4++QcVRDDqEFvR8Po7Wg6ejKaRZ6QX4wAAM2Y7q6KPctuAAAAAElFTkSuQmCC', 'base64');

test.skip(
  process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_PUBLISHED_MEDIA_AUDIT !== '1',
  'Run the published media audit on the disposable stack.',
);
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

test('published marketing media is exact-byte gated and revokes with reference state', async ({ browser, request }) => {
  test.setTimeout(90_000);
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Isolated Directus admin credentials are required').toBe(true);
  const options = { maxRedirects: 0, timeout: 8_000 };
  const login = await request.post(`${DIRECTUS}/auth/login`, {
    ...options, data: { email, password, mode: 'json' },
  });
  expect(login.status(), 'Directus administrative login').toBe(200);
  const headers = { Authorization: `Bearer ${(await login.json()).data.access_token}` };
  const cleanups = [];

  const admin = async (method, path, status, params = {}) => {
    const response = await request.fetch(`${DIRECTUS}${path}`, { ...options, ...params, method, headers });
    expect(response.status(), `${method} ${path}`).toBe(status);
    if (status !== 204) return (await response.json()).data;
  };
  const create = async (path, params) => {
    const item = await admin('POST', path, 200, params);
    cleanups.unshift(() => admin('DELETE', `${path}/${item.id}`, 204));
    return item;
  };
  const get = (url) => request.fetch(url, { ...options, method: 'GET' });
  const publishedUrl = (file) => `${DIRECTUS}/storefront-ops-bridge/published-media/${file.id}`;
  const verifyPng = async (response, expected) => {
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('image/png');
    expect((await response.body()).equals(expected), 'Returned the exact synthetic PNG').toBe(true);
  };
  const denied = async (file) => {
    for (const method of ['GET', 'HEAD']) {
      const response = await request.fetch(publishedUrl(file), { ...options, method });
      expect(response.status(), `${method} publication denial`).toBe(404);
      expect(response.headers()['cache-control']).toBe('no-store');
    }
  };
  const marker = `audit-pubmedia-${randomUUID().slice(0, 12)}`;
  const anchor = `${marker}-anchor`;
  const campaignSlug = `${marker}-campaign`;
  const promoCampaignSlug = `${marker}-promo`;
  const alt = `Synthetic marketing image ${marker}`;

  try {
    const folder = await create('/folders', { data: { name: marker } });
    const upload = async (kind, buffer) => {
      const file = await create('/files', { multipart: { folder: folder.id, file: { name: `${marker}-${kind}.png`, mimeType: 'image/png', buffer } } });
      expect(file.folder).toBe(folder.id);
      expect((await request.fetch(`${DIRECTUS}/assets/${file.id}`, { ...options, method: 'GET' })).status(), 'original is private').toBe(403);
      await denied(file);
      return file;
    };
    const bannerFile = await upload('banner', PNG);
    const campaignFile = await upload('campaign', OTHER_PNG);
    const promoFile = await upload('promo', PNG);
    const unlinkedFile = await upload('unlinked', OTHER_PNG);

    const [page] = await admin('GET', '/items/page', 200, {
      params: { filter: JSON.stringify({ slug: { _eq: 'payment' }, status: { _eq: 'published' } }), fields: 'id' },
    });
    expect(page?.id, 'published payment page').toBeTruthy();

    const banner = await create('/items/banner', {
      data: { status: 'published', placement: 'page_inline', banner_type: 'promo_card',
        internal_name: `Banner ${marker}`, title: `Banner ${marker}`, mobile_image: bannerFile.id, mobile_image_alt: alt },
    });
    const slot = await create('/items/page_sections', {
      data: { page: page.id, status: 'published', section_type: 'banner_group', internal_name: anchor,
        title: anchor, anchor_id: anchor, sort: 990 },
    });
    const junction = await create('/items/page_section_banners', {
      data: { page_section: slot.id, banner: banner.id, sort: 990, status: 'published' },
    });
    const campaign = await create('/items/campaign', {
      data: { status: 'published', internal_name: campaignSlug, slug: campaignSlug,
        priority: 999999, operational_link_type: 'none' },
    });
    const campaignBanner = await create('/items/banner', {
      data: { status: 'published', placement: 'page_inline', banner_type: 'promo_card', internal_name: campaignSlug,
        title: `Campaign banner ${marker}`, image: campaignFile.id, image_alt: alt, campaign: campaign.id },
    });
    await create('/items/page_sections', {
      data: { page: page.id, status: 'published', section_type: 'campaign_slot', internal_name: campaignSlug,
        anchor_id: campaignSlug, title: campaignSlug, sort: 991, campaign_placement: 'page_inline', item_limit: 1 },
    });
    const promoPath = '/storefront-ops-bridge/admin/promo-codes';
    const createPromo = async (code) => {
      const definition = { code, discountAmount: 1000, maxRedemptions: 1 };
      const created = await request.post(`${DIRECTUS}${promoPath}`, {
        ...options, headers, data: { ...definition, status: 'INACTIVE' },
      });
      expect(created.status(), 'create synthetic promo definition').toBe(201);
      const { id } = await created.json();
      expect(id).toBeTruthy();
      const itemPath = `${promoPath}/${id}`;
      cleanups.unshift(() => admin('DELETE', itemPath, 204));
      return { id, itemPath, definition };
    };
    const promo = await createPromo(marker.toUpperCase());
    const inactivePromo = await createPromo(`${marker.toUpperCase()}-B`);
    const promoCampaign = await create('/items/campaign', {
      data: { status: 'published', internal_name: promoCampaignSlug, slug: promoCampaignSlug,
        priority: 999998, operational_link_type: 'promo_code', promo_code_id: promo.id },
    });
    const promoBanner = await create('/items/banner', {
      data: { status: 'published', placement: 'page_inline', banner_type: 'promo_card', internal_name: promoCampaignSlug,
        title: `Promo banner ${marker}`, image: promoFile.id, image_alt: alt, campaign: promoCampaign.id },
    });
    console.log(JSON.stringify({ marker, banner: banner.id, slot: slot.id, junction: junction.id, campaign: campaign.id,
      bannerFile: bannerFile.id, campaignFile: campaignFile.id, promoFile: promoFile.id, unlinkedFile: unlinkedFile.id,
      promoCodeId: promo.id, inactivePromoCodeId: inactivePromo.id }));

    await verifyPng(await get(publishedUrl(bannerFile)), PNG);
    await verifyPng(await get(publishedUrl(campaignFile)), OTHER_PNG);
    await denied(unlinkedFile);
    await denied(promoFile);
    const noToken = await request.post(`${JAVA}/internal/directus/content/campaign-media/eligible`, {
      ...options, data: { mediaId: promoFile.id },
    });
    expect([401, 403], 'eligibility verifier requires a bridge token').toContain(noToken.status());

    const facade = await get(`${JAVA}/content/pages/payment`);
    expect(facade.status()).toBe(200);
    const sections = (await facade.json()).sections;
    expect(sections.find(({ anchorId }) => anchorId === anchor)?.banners).toMatchObject([
      { mobileImage: { id: bannerFile.id, alt, url: publishedUrl(bannerFile) } },
    ]);
    expect(sections.find(({ anchorId }) => anchorId === campaignSlug)?.campaigns).toMatchObject([
      { slug: campaignSlug, creatives: [{ image: { id: campaignFile.id, alt, url: publishedUrl(campaignFile) } }] },
    ]);
    const campaignFacade = await get(`${JAVA}/content/campaigns/${campaignSlug}`);
    expect(campaignFacade.status()).toBe(200);
    expect((await campaignFacade.json()).creatives).toMatchObject([
      { image: { id: campaignFile.id, url: publishedUrl(campaignFile) } },
    ]);

    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
    try {
      await context.route('**/*', (route) => ORIGINS.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
      const output = await context.newPage();
      expect((await output.goto(`${STOREFRONT}/info/payment`)).status()).toBe(200);
      for (const [sectionAnchor, file] of [[anchor, bannerFile], [campaignSlug, campaignFile]]) {
        const image = output.locator(`#${sectionAnchor} img`);
        await expect(image).toHaveAttribute('src', publishedUrl(file));
        await expect.poll(() => image.evaluate((img) => img.naturalWidth), sectionAnchor).toBeGreaterThan(0);
      }
    } finally {
      await context.close();
    }

    await admin('PATCH', `/items/page_section_banners/${junction.id}`, 200, { data: { status: 'draft' } });
    await denied(bannerFile);
    await admin('PATCH', `/items/page_section_banners/${junction.id}`, 200, { data: { status: 'published' } });
    await verifyPng(await get(publishedUrl(bannerFile)), PNG);
    await admin('PATCH', `/items/page_sections/${slot.id}`, 200, { data: { section_type: 'image_banner' } });
    await verifyPng(await get(publishedUrl(bannerFile)), PNG);
    await admin('PATCH', `/items/page_sections/${slot.id}`, 200, { data: { section_type: 'rich_text' } });
    await denied(bannerFile);
    await admin('PATCH', `/items/campaign/${campaign.id}`, 200, { data: { active_from: '2999-01-01T00:00:00Z' } });
    await denied(campaignFile);
    await admin('PATCH', `/items/campaign/${campaign.id}`, 200, { data: { active_from: null } });
    await verifyPng(await get(publishedUrl(campaignFile)), OTHER_PNG);
    await admin('PATCH', `/items/banner/${campaignBanner.id}`, 200, { data: { active_to: '2000-01-01T00:00:00Z' } });
    await denied(campaignFile);

    await admin('PUT', promo.itemPath, 200, { data: { ...promo.definition, status: 'ACTIVE' } });
    const activePromo = await get(`${JAVA}/content/campaigns/${promoCampaignSlug}`);
    expect(activePromo.status()).toBe(200);
    expect((await activePromo.json()).creatives).toMatchObject([
      { image: { id: promoFile.id, url: publishedUrl(promoFile) } },
    ]);
    await verifyPng(await get(publishedUrl(promoFile)), PNG);
    expect((await get(`${DIRECTUS}/assets/${promoFile.id}`)).status(), 'published original is still private').toBe(403);
    await denied(unlinkedFile);

    const bridgeToken = process.env.DIRECTUS_BRIDGE_TOKEN;
    expect(Boolean(bridgeToken), 'isolated Java bridge token for exact request controls').toBe(true);
    const reference = { creativeId: promoBanner.id, campaignId: promoCampaign.id, kind: 'promo_code', definitionId: promo.id };
    const checkBinding = (mediaId, references) => request.post(`${JAVA}/internal/directus/content/campaign-media/eligible`, {
      ...options, headers: { 'X-Directus-Bridge-Token': bridgeToken }, data: { mediaId, references },
    });
    const exact = await checkBinding(promoFile.id, [reference]);
    expect(exact.status()).toBe(200);
    expect(exact.headers()['cache-control']).toBe('no-store');
    expect(await exact.json()).toEqual({ active: true });
    expect((await checkBinding(promoFile.id, [reference, reference])).status(), 'duplicate references').toBe(400);
    for (const [file, binding] of [
      [promoFile, { ...reference, definitionId: inactivePromo.id }],
      [promoFile, { ...reference, creativeId: banner.id }],
      [unlinkedFile, reference],
    ]) {
      const wrongIdentity = await checkBinding(file.id, [binding]);
      expect(wrongIdentity.status()).toBe(200);
      expect(await wrongIdentity.json()).toEqual({ active: false });
    }

    await admin('PATCH', `/items/campaign/${promoCampaign.id}`, 200, { data: { promo_code_id: inactivePromo.id } });
    await denied(promoFile);
    await admin('PATCH', `/items/campaign/${promoCampaign.id}`, 200, { data: { promo_code_id: promo.id } });
    await verifyPng(await get(publishedUrl(promoFile)), PNG);
    await admin('PUT', promo.itemPath, 200, { data: { ...promo.definition, status: 'INACTIVE' } });
    await denied(promoFile);
    expect((await get(`${JAVA}/content/campaigns/${promoCampaignSlug}`)).status(), 'campaign disappears when the definition is inactive').toBe(404);
    console.log(JSON.stringify({ marker, activePromoMediaStatus: 200, relinkedInactiveMediaStatus: 404, inactivePromoMediaStatus: 404 }));
  } finally {
    for (const cleanup of cleanups) {
      try {
        await cleanup();
      } catch (error) {
        expect.soft(error, 'remove synthetic marketing fixture').toBeUndefined();
      }
    }
  }
});

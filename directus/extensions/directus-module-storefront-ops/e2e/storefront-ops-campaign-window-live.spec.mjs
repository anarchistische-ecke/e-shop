import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = `http://127.0.0.1:${Number(process.env.CMS_CAMPAIGN_TEST_API_PORT) || 18080}`;
const STOREFRONT = `http://localhost:${Number(process.env.CMS_CAMPAIGN_TEST_STOREFRONT_PORT) || 13080}`;
const OPTIONS = { failOnStatusCode: false, maxRedirects: 0, timeout: 5_000 };

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off' });

test('native campaign becomes publicly visible and expires on its saved UTC schedule', async ({ page, request }) => {
  test.setTimeout(75_000);
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);

  await page.context().route('**/*', (route) =>
    [DIRECTUS, JAVA, STOREFRONT].includes(new URL(route.request().url()).origin)
      ? route.continue()
      : route.abort()
  );
  await page.context().addCookies([
    { name: 'license-banner-dismissed', value: 'true', domain: '127.0.0.1', path: '/' },
  ]);

  const login = await request.post(`${DIRECTUS}/auth/login`, {
    ...OPTIONS,
    data: { email, password, mode: 'json' },
  });
  expect(login.status(), 'Directus API login').toBe(200);
  const token = (await login.json())?.data?.access_token;
  expect(Boolean(token), 'Directus login supplied a token').toBe(true);
  const adminOptions = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };

  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.locator('input[type=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.includes('/login'));

  const suffix = randomUUID();
  const slug = `e2e-window-${suffix}`;
  const title = `E2E campaign creative ${suffix}`;
  const startsAt = Date.now() + 20_000;
  const endsAt = startsAt + 12_000;
  const fixtures = [];

  async function create(collection, data) {
    const response = await request.post(`${DIRECTUS}/items/${collection}`, { ...adminOptions, data });
    expect(response.status(), `create ${collection}`).toBe(200);
    const id = (await response.json())?.data?.id;
    expect(id, `created ${collection} ID`).toBeTruthy();
    const itemPath = `/items/${collection}/${id}`;
    fixtures.unshift(itemPath);
    return { id, itemPath };
  }

  async function snapshot() {
    const [detail, list, storefront, home] = await Promise.all([
      request.get(`${JAVA}/content/campaigns/${slug}`, OPTIONS),
      request.get(`${JAVA}/content/campaigns/active?placement=home_promo&limit=12`, OPTIONS),
      request.get(`${STOREFRONT}/promo/${slug}`, OPTIONS),
      request.get(`${STOREFRONT}/`, OPTIONS),
    ]);
    expect(list.status(), 'Java active campaigns list HTTP status').toBe(200);
    expect(home.status(), 'storefront home HTTP status').toBe(200);
    expect([200, 404], 'Java campaign detail HTTP statuses').toContain(detail.status());
    expect([200, 404], 'storefront campaign HTTP statuses').toContain(storefront.status());
    const [campaign, campaigns, html, homeHtml] = await Promise.all([detail.json(), list.json(), storefront.text(), home.text()]);
    expect(Array.isArray(campaigns), 'Java active campaigns list JSON').toBe(true);
    if (detail.status() === 404) expect(campaign.code).toBe('CONTENT_NOT_FOUND');
    return {
      campaign,
      at: Date.now(),
      detailStatus: detail.status(),
      listStatus: list.status(),
      storefrontStatus: storefront.status(),
      listed: campaigns.some((entry) => entry.slug === slug),
      rendered: html.includes(title),
      homeRendered: homeHtml.includes(`${title}</h3>`),
      homeCache: home.headers()['cache-control'],
      nextHomeBoundary: list.headers()['x-cms-campaign-next-boundary'],
      detailCache: detail.headers()['cache-control'] ?? null,
      listCache: list.headers()['cache-control'],
      storefrontCache: storefront.headers()['cache-control'],
    };
  }

  function record(phase, observed) {
    const { campaign, at, ...facts } = observed;
    console.log(JSON.stringify({ phase, msFromStart: at - startsAt, msFromEnd: at - endsAt, ...facts }));
  }

  function assertHomeBoundary(sample, expectedBoundary) {
    expect(Date.parse(sample.nextHomeBoundary), 'Java advertises the next exact homepage transition').toBe(expectedBoundary);
    expect(sample.homeCache, 'shared cache cannot serve stale HTML across the transition')
      .not.toContain('stale-while-revalidate');
    if (sample.homeCache.includes('no-store')) return;
    const maxAge = sample.homeCache.match(/(?:^|,\s*)s-maxage=(\d+)/);
    expect(maxAge, 'home has a finite shared cache lifetime').not.toBeNull();
    expect(Number(maxAge[1])).toBeLessThanOrEqual(Math.ceil((expectedBoundary - sample.at) / 1000) + 1);
  }

  const hidden = { detailStatus: 404, storefrontStatus: 404, listed: false, rendered: false, homeRendered: false };
  const visible = { detailStatus: 200, storefrontStatus: 200, listed: true, rendered: true, homeRendered: true };
  const intervals = [300, 500, 750];

  try {
    const pages = await request.get(`${DIRECTUS}/items/page`, {
      ...adminOptions,
      params: { 'filter[slug][_eq]': 'home', 'filter[status][_eq]': 'published', fields: 'id' },
    });
    expect(pages.status(), 'isolated published homepage').toBe(200);
    const [homepage] = (await pages.json()).data;
    expect(homepage?.id).toBeTruthy();
    await create('page_sections', {
      page: homepage.id, status: 'published', sort: 9999, section_type: 'campaign_slot',
      campaign_placement: 'home_promo', internal_name: `E2E scheduled slot ${suffix}`,
    });
    const campaign = await create('campaign', {
      internal_name: `E2E scheduled campaign ${suffix}`,
      slug,
      priority: 999999,
      status: 'draft',
      operational_link_type: 'none',
      active_from: new Date(startsAt).toISOString(),
      active_to: new Date(endsAt).toISOString(),
    });
    await create('banner', {
      internal_name: `E2E scheduled banner ${suffix}`,
      title,
      campaign: campaign.id,
      placement: 'home_promo',
      status: 'published',
      banner_type: 'promo_card',
    });

    await page.goto(`${DIRECTUS}/admin/content/campaign/${campaign.id}`);
    await expect(page.locator('.field[data-field="status"] input')).toHaveValue('Черновик');
    await page.locator('.field[data-field="status"] .v-select').click();
    await page.getByText('Опубликовано', { exact: true }).click();
    const publish = page.waitForResponse((response) =>
      response.request().method() === 'PATCH' && new URL(response.url()).pathname === campaign.itemPath,
    );
    await page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click();
    const published = await publish;
    expect(published.status(), 'native campaign publish').toBe(200);
    const saved = (await published.json()).data;
    expect(saved.status).toBe('published');
    expect(Date.parse(saved.active_from)).toBe(startsAt);
    expect(Date.parse(saved.active_to)).toBe(endsAt);
    console.log(JSON.stringify({ phase: 'published', slug, startsAt: saved.active_from, endsAt: saved.active_to }));

    const before = await snapshot();
    expect(before.at, 'future campaign checked before its saved start').toBeLessThan(startsAt);
    expect(before, 'future campaign visibility').toMatchObject(hidden);
    expect(before.listCache).toContain('no-store');
    expect(before.storefrontCache).toContain('no-store');
    assertHomeBoundary(before, startsAt);
    record('before start', before);

    let live;
    await expect.poll(async () => {
      live = await snapshot();
      return live;
    }, { timeout: 25_000, intervals, message: 'visibility at the live start' }).toMatchObject(visible);
    expect(live.at, 'public activation uses the saved start').toBeGreaterThanOrEqual(startsAt);
    expect(live.at, 'public activation appears within five seconds of the saved start').toBeLessThan(startsAt + 5_000);
    expect(live.detailCache).toContain('no-store');
    expect(live.listCache).toContain('no-store');
    expect(live.storefrontCache).toContain('no-store');
    assertHomeBoundary(live, endsAt);
    expect(live.campaign.slug).toBe(slug);
    expect(Date.parse(live.campaign.activeFrom)).toBe(startsAt);
    expect(Date.parse(live.campaign.activeTo)).toBe(endsAt);
    expect(live.campaign.creatives).toEqual(expect.arrayContaining([expect.objectContaining({ title })]));
    record('active', live);

    let after;
    await expect.poll(async () => {
      after = await snapshot();
      return after;
    }, { timeout: 17_000, intervals, message: 'visibility at expiry' }).toMatchObject(hidden);
    expect(after.at, 'public expiry uses the saved end').toBeGreaterThanOrEqual(endsAt);
    expect(after.at, 'public expiry appears within five seconds of the saved end').toBeLessThan(endsAt + 5_000);
    expect(after.listCache).toContain('no-store');
    expect(after.storefrontCache).toContain('no-store');
    record('after end', after);

    const cmsAfter = await request.get(`${DIRECTUS}${campaign.itemPath}`, adminOptions);
    expect(cmsAfter.status(), 'expired campaign is still available to CMS editors').toBe(200);
    const expired = (await cmsAfter.json()).data;
    expect(expired.status).toBe('published');
    expect(Date.parse(expired.active_from)).toBe(startsAt);
    expect(Date.parse(expired.active_to)).toBe(endsAt);
  } finally {
    for (const path of fixtures) {
      try {
        const removed = await request.delete(`${DIRECTUS}${path}`, adminOptions);
        expect.soft(removed.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

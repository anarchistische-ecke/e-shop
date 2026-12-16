import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const OPTIONS = { maxRedirects: 0, timeout: 8_000 };
const CASES = [
  { placement: 'home_hero', label: 'Главный экран главной', url: '/catalog' },
  { placement: 'home_highlight', label: 'Выделенная зона главной', url: 'https://example.invalid/audit-cta' },
];

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off' });

test('native banner placement and secondary actions reach the correct storefront campaign slots', async ({ request, page }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, {
    ...OPTIONS, data: { email, password, mode: 'json' },
  });
  expect(login.status(), 'API login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const marker = randomUUID().slice(0, 12);
  const slug = 'payment';
  const fixtures = [];
  const cases = [];

  async function create(collection, data) {
    const path = `/items/${collection}`;
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
    expect(response.status(), `create ${collection}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${collection} ID`).toBeTruthy();
    fixtures.unshift(`${path}/${id}`);
    return id;
  }

  async function getJava(path) {
    const response = await request.get(`${JAVA}${path}`, OPTIONS);
    expect(response.status(), `Java GET ${path}`).toBe(200);
    return response.json();
  }

  try {
    const mappedPage = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: slug }, status: { _eq: 'published' } }) },
    });
    expect(mappedPage.status(), 'mapped isolated page').toBe(200);
    const [existingPage] = (await mappedPage.json()).data;
    expect(existingPage?.id).toBeTruthy();
    const pageId = existingPage.id;
    for (const [index, fixture] of CASES.entries()) {
      const { placement } = fixture;
      const campaignSlug = `e2e-${placement.replace('_', '-')}-${marker}`;
      const title = `E2E ${placement} banner ${marker}`;
      const primary = `Primary ${placement} ${marker}`;
      const secondary = `Secondary ${placement} ${marker}`;
      const anchor = `slot-${campaignSlug}`;
      const campaign = await create('campaign', {
        internal_name: title, slug: campaignSlug, status: 'published', priority: 999999, operational_link_type: 'none',
      });
      const banner = await create('banner', {
        internal_name: title, title, campaign, status: 'published', placement: 'page_inline', banner_type: 'promo_card',
        primary_cta_label: primary, primary_cta_url: '/catalog',
      });
      await create('page_sections', {
        page: pageId, internal_name: anchor, title: `E2E slot ${placement}`, status: 'published',
        section_type: 'campaign_slot', anchor_id: anchor, sort: index + 951, campaign_placement: placement, item_limit: 1,
      });
      cases.push({ ...fixture, campaignSlug, title, primary, secondary, anchor, banner });
    }

    await page.context().route('**/*', (route) =>
      [DIRECTUS, JAVA, STOREFRONT].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort()
    );
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/login'));

    const field = (name) => page.locator(`.field[data-field="${name}"]`);
    for (const { banner, placement, label, secondary, url } of cases) {
      await page.goto(`${DIRECTUS}/admin/content/banner/${banner}`);
      await expect(field('placement').locator('input')).toHaveValue('Внутри страницы');
      await field('placement').locator('.v-select').click();
      await page.getByText(label, { exact: true }).click();
      await field('secondary_cta_label').locator('input').fill(secondary);
      await field('secondary_cta_url').locator('input').fill(url);
      const [response] = await Promise.all([
        page.waitForResponse((response) =>
          response.request().method() === 'PATCH' && response.url() === `${DIRECTUS}/items/banner/${banner}`,
        ),
        page.locator('#main-content header button').filter({ has: page.locator('[data-icon=check]') }).click(),
      ]);
      expect(response.status(), `native ${placement} banner save`).toBe(200);
      expect((await response.json()).data).toMatchObject({
        placement, secondary_cta_label: secondary, secondary_cta_url: url,
      });
    }

    const source = await getJava(`/content/pages/${slug}`);
    for (const { placement, campaignSlug, title, primary, secondary, anchor, url } of cases) {
      const expected = [{
        slug: campaignSlug,
        creatives: [{ title, placement, primaryCtaLabel: primary, secondaryCtaLabel: secondary, secondaryCtaUrl: url }],
      }];
      expect(await getJava(`/content/campaigns/active?placement=${placement}&limit=1`)).toMatchObject(expected);
      const section = source.sections.find((entry) => entry.anchorId === anchor);
      expect(section).toMatchObject({ campaignPlacement: placement, campaigns: expected });
    }

    const response = await page.goto(`${STOREFRONT}/info/${slug}`);
    expect(response.status(), 'storefront campaign slots').toBe(200);
    for (const { title, primary, secondary, anchor, url } of cases) {
      const slot = page.locator(`#${anchor}`);
      await expect(slot.getByTestId('cms-campaign-card')).toHaveCount(1);
      await expect(slot.getByRole('heading', { name: title, exact: true })).toBeVisible();
      await expect(slot.getByRole('link', { name: primary, exact: true })).toHaveAttribute('href', '/catalog');
      const link = slot.getByRole('link', { name: secondary, exact: true });
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute('href', url);
      if (url.startsWith('https:')) {
        await expect(link).toHaveAttribute('target', '_blank');
        await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      }
    }

    const [hero, highlight] = cases;
    await page.locator(`#${hero.anchor}`).getByRole('link', { name: hero.secondary, exact: true }).click();
    await expect(page).toHaveURL(`${STOREFRONT}/catalog`);
    const standalone = await page.goto(`${STOREFRONT}/promo/${hero.campaignSlug}`);
    expect(standalone.status(), 'standalone campaign route').toBe(200);
    await expect(page.getByRole('link', { name: hero.secondary, exact: true })).toHaveAttribute('href', hero.url);
    console.log(JSON.stringify({ slug, campaignSlugs: [hero.campaignSlug, highlight.campaignSlug],
      placements: cases.map(({ placement }) => placement), internalDestination: hero.url, externalTarget: '_blank' }));
  } finally {
    for (const path of fixtures) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, admin);
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

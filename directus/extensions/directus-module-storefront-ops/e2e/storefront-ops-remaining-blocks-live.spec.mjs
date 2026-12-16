import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const PORT = process.env.CMS_EDITORIAL_SSR_PORT || '13081';
const STORE = `http://localhost:${PORT}`;
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const SECTIONS = '/items/page_sections';
const ITEMS = '/items/page_section_items';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 1100 }, trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

function guard(route) {
  return [DIRECTUS, JAVA, STORE].includes(new URL(route.request().url()).origin)
    ? route.continue()
    : route.abort();
}

test('native hero, standalone CTA, teaser and product reference reach the server-rendered storefront', async ({ browser, page, request }) => {
  test.setTimeout(75_000);
  expect(['13081', '13084'], 'use a disposable storefront port').toContain(PORT);
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
  expect(login.status(), 'isolated admin login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const marker = randomUUID().slice(0, 12);
  const hero = { type: 'hero', anchor: `e2e-hero-${marker}`, title: `E2E hero title ${marker}`,
    accent: `E2E hero accent ${marker}`, primary: `E2E hero action ${marker}`, body: `E2E hero copy ${marker}` };
  const cta = { type: 'cta', anchor: `e2e-cta-${marker}`, title: `E2E standalone action ${marker}`,
    body: `E2E standalone copy ${marker}`, primary: `E2E browse ${marker}`, secondary: `E2E delivery details ${marker}` };
  const teaser = { type: 'collection_teaser', anchor: `e2e-teaser-${marker}`, title: `E2E selection teaser ${marker}` };
  const product = { type: 'product_reference_list', anchor: `e2e-product-list-${marker}`, title: `E2E product reference ${marker}` };
  const collectionTitle = `E2E curated collection ${marker}`;
  const collectionKey = `e2e-teaser-collection-${marker}`;
  const referenceTitle = `E2E reference child ${marker}`;
  const targetRoute = `${STORE}/info/payment`;
  const paths = [];
  const field = (name) => page.locator(`.field[data-field="${name}"]`);
  const fill = (name, value) => field(name).locator('input').fill(value);
  const body = (value) => field('body').frameLocator('iframe').locator('body[contenteditable]').fill(value);
  const open = ({ id }) => page.goto(`${DIRECTUS}/admin/content/page_sections/${id}`);

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
    expect(response.status(), `create ${path}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    paths.unshift(`${path}/${id}`);
    return id;
  }

  async function save({ id }) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${DIRECTUS}${SECTIONS}/${id}` && response.request().method() === 'PATCH'),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon="check"]') }).click(),
    ]);
    expect(response.status(), 'native section save').toBe(200);
    return (await response.json()).data;
  }

  try {
    const lookup = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'payment' }, status: { _eq: 'published' } }) },
    });
    expect(lookup.status(), 'mapped payment page lookup').toBe(200);
    const [mapped] = (await lookup.json()).data;
    expect(mapped?.id).toBeTruthy();
    const catalogue = await request.get(`${JAVA}/products`, { ...OPTIONS, params: { size: 12 } });
    expect(catalogue.status()).toBe(200);
    const candidates = (await catalogue.json()).filter(({ id, slug, name, variants }) => id && slug && name && variants?.length);
    const [first] = candidates;
    const replacement = candidates.find(({ slug, name }) => slug !== first?.slug && name !== first?.name);
    expect(Boolean(first && replacement), 'two existing catalogue products with distinct titles').toBe(true);
    const firstHref = `/product/${first.id}/${first.slug}`;
    const replacementHref = `/product/${replacement.id}/${replacement.slug}`;

    const collection = await create('/items/storefront_collection', { status: 'published', title: collectionTitle, key: collectionKey, mode: 'manual' });
    await create('/items/storefront_collection_item', {
      status: 'published', storefront_collection: collection, entity_kind: 'product', product_key: first.slug, behavior: 'pin', sort: 1,
    });
    for (const [index, section] of [hero, cta, teaser, product].entries()) {
      section.id = await create(SECTIONS, { page: mapped.id, status: 'published', section_type: section.type,
        title: `E2E initial ${section.type} ${marker}`, internal_name: section.anchor, anchor_id: section.anchor, sort: 995 + index });
    }
    await create(ITEMS, { status: 'published', page_section: product.id, title: referenceTitle,
      reference_kind: 'product_slug', product_key: first.slug, sort: 1 });
    console.log(JSON.stringify({ marker, port: PORT, first: first.slug, replacement: replacement.slug, sectionIds: [hero.id, cta.id, teaser.id, product.id] }));

    await page.context().route('**/*', guard);
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/login'));

    await open(hero);
    await fill('title', hero.title);
    await fill('eyebrow', `E2E eyebrow ${marker}`);
    await fill('accent', hero.accent);
    await body(hero.body);
    await fill('primary_cta_label', hero.primary);
    await fill('primary_cta_url', '/catalog');
    expect(await save(hero)).toMatchObject({ title: hero.title, accent: hero.accent, primary_cta_url: '/catalog' });

    await open(cta);
    await fill('title', cta.title);
    await body(cta.body);
    await fill('primary_cta_label', cta.primary);
    await fill('primary_cta_url', '/catalog');
    await fill('secondary_cta_label', cta.secondary);
    await fill('secondary_cta_url', '/info/delivery');
    expect(await save(cta)).toMatchObject({ title: cta.title, secondary_cta_url: '/info/delivery' });

    await open(teaser);
    await fill('title', teaser.title);
    await field('storefront_collection').locator('.many-to-one .placeholder').click();
    const drawer = page.locator('#dialog-outlet');
    await drawer.getByRole('button', { name: 'search', exact: true }).click();
    await drawer.getByRole('searchbox').fill(collectionTitle);
    await drawer.getByRole('row').filter({ hasText: collectionTitle }).click();
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    expect(await save(teaser)).toMatchObject({ storefront_collection: collection });

    await open(product);
    await fill('title', product.title);
    await field('items').getByRole('button', { name: new RegExp(referenceTitle) }).click();
    const picker = drawer.locator('.field[data-field="product_key"]');
    await picker.locator('input[type=search]').fill(replacement.slug);
    await picker.locator('.entity-picker-option').filter({ has: page.locator('code').getByText(replacement.slug, { exact: true }) }).click();
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    expect(await save(product)).toMatchObject({ title: product.title });

    const [facade, publicCollection] = await Promise.all([
      request.get(`${JAVA}/content/pages/payment`, OPTIONS),
      request.get(`${JAVA}/content/collections/${collectionKey}`, OPTIONS),
    ]);
    expect(facade.status()).toBe(200);
    expect(publicCollection.status()).toBe(200);
    expect((await publicCollection.json()).items).toMatchObject([{ entityKey: first.slug, href: firstHref }]);
    const sections = (await facade.json()).sections;
    const view = (block) => sections.find(({ anchorId }) => anchorId === block.anchor);
    expect(view(hero)).toMatchObject({ sectionType: 'hero', title: hero.title, accent: hero.accent, primaryCtaUrl: '/catalog', body: expect.stringContaining(hero.body) });
    expect(view(cta)).toMatchObject({ sectionType: 'cta', title: cta.title, secondaryCtaUrl: '/info/delivery', body: expect.stringContaining(cta.body) });
    expect(view(teaser)).toMatchObject({ sectionType: 'collection_teaser', storefrontCollectionKey: collectionKey });
    expect(view(product)).toMatchObject({ sectionType: 'product_reference_list', items: [{ productKey: replacement.slug, referenceKind: 'product_slug', referenceKey: replacement.slug }] });

    const ssr = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
    try {
      await ssr.route('**/*', guard);
      const output = await ssr.newPage();
      expect((await output.goto(targetRoute)).status(), 'mapped storefront SSR').toBe(200);
      const section = (block) => output.locator(`#${block.anchor}`);
      const heroHeading = section(hero).getByRole('heading', { name: `${hero.title} ${hero.accent}` });
      await expect(heroHeading).toBeVisible();
      await expect(section(hero).getByRole('link', { name: hero.primary, exact: true })).toHaveAttribute('href', '/catalog');
      await expect(section(cta).getByText(cta.body, { exact: true })).toBeVisible();
      await expect(section(cta).getByRole('link', { name: cta.secondary, exact: true })).toHaveAttribute('href', '/info/delivery');
      const teaserLink = section(teaser).locator(`a[href="${firstHref}"]`);
      const productLink = section(product).locator(`a[href="${replacementHref}"]`);
      console.log(JSON.stringify({ marker, ssrTeaserLinkCount: await teaserLink.count(), ssrProductLinkCount: await productLink.count() }));
      await expect.soft(teaserLink.first(), 'parent-linked teaser must render its curated card before hydration').toBeVisible({ timeout: 1000 });
      await expect.soft(productLink.first(), 'typed product reference must render its catalogue card before hydration').toBeVisible({ timeout: 1000 });
    } finally {
      await ssr.close();
    }

    const response = await page.goto(targetRoute);
    expect(response.status()).toBe(200);
    await expect(page.locator(`#${teaser.anchor} a[href="${firstHref}"]`).first()).toBeVisible();
    await expect(page.locator(`#${product.anchor} a[href="${replacementHref}"]`).first()).toBeVisible();
    await page.locator(`#${cta.anchor}`).getByRole('link', { name: cta.secondary, exact: true }).click();
    await expect(page).toHaveURL(`${STORE}/info/delivery`);
    console.log(JSON.stringify({ marker, hydratedTeaser: firstHref, hydratedProduct: replacementHref, ctaDestination: '/info/delivery' }));
  } finally {
    for (const path of paths) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, admin);
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

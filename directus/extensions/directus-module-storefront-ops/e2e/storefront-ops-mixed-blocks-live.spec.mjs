import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STORE = 'http://localhost:13081';
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const SECTIONS = '/items/page_sections';
const ITEMS = '/items/page_section_items';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off' });

test('native nested feature cards and mixed page-block order reach the storefront', async ({ page, request }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
  expect(login.status(), 'isolated admin login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const marker = randomUUID().slice(0, 12);
  const featureAnchor = `e2e-mixed-feature-${marker}`;
  const richAnchor = `e2e-mixed-rich-${marker}`;
  const categoryAnchor = `e2e-mixed-category-${marker}`;
  const firstTitle = `E2E first feature ${marker}`;
  const secondTitle = `E2E second feature ${marker}`;
  const categoryTitle = `E2E selected category ${marker}`;
  const richText = `E2E formatted content ${marker}`;
  const originalOrder = [featureAnchor, richAnchor, categoryAnchor];
  const finalOrder = [categoryAnchor, featureAnchor, richAnchor];
  const fixtureAnchors = new Set(originalOrder);
  const fixtures = new Set();
  const storePath = `${STORE}/info/delivery`;
  let feature;

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
    expect(response.status(), `create ${path}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    fixtures.add(`${path}/${id}`);
    return id;
  }

  async function children() {
    const response = await request.get(`${DIRECTUS}${ITEMS}`, {
      ...admin, params: { filter: JSON.stringify({ page_section: { _eq: feature } }), sort: 'sort,id' },
    });
    expect(response.status(), 'Directus read feature children').toBe(200);
    return (await response.json()).data;
  }

  async function javaSections() {
    const response = await request.get(`${JAVA}/content/pages/delivery`, OPTIONS);
    expect(response.status(), 'Java mapped delivery page').toBe(200);
    return (await response.json()).sections;
  }

  async function save(path) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${DIRECTUS}${path}` && response.request().method() === 'PATCH'),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon="check"]') }).click(),
    ]);
    expect(response.status(), `native save ${path}`).toBe(200);
    return (await response.json()).data;
  }

  async function storefrontOrder(order) {
    expect((await page.goto(storePath)).status(), 'mapped production-mode storefront page').toBe(200);
    const blocks = page.locator(originalOrder.map((anchor) => `#${anchor}`).join(','));
    await expect(blocks).toHaveCount(3);
    expect(await blocks.evaluateAll((elements) => elements.map((element) => element.id))).toEqual(order);
  }

  const seedOrder = (sections) => sections.filter(({ sort }) => sort < 900).map(({ anchorId, sort }) => ({ anchorId, sort }));

  try {
    const lookup = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'delivery' }, status: { _eq: 'published' } }) },
    });
    expect(lookup.status(), 'mapped page lookup').toBe(200);
    const [delivery] = (await lookup.json()).data;
    expect(delivery?.id).toBeTruthy();
    const catalog = await request.get(`${JAVA}/categories`, OPTIONS);
    expect(catalog.status(), 'Java category list').toBe(200);
    const category = (await catalog.json()).find((entry) => entry.slug && entry.name);
    expect(category, 'read-only existing category').toBeTruthy();
    const existing = seedOrder(await javaSections());
    const createSection = (section_type, anchor_id, sort, extra = {}) => create(SECTIONS, {
      page: delivery.id, status: 'published', title: anchor_id, internal_name: anchor_id, section_type, anchor_id, sort, ...extra,
    });
    feature = await createSection('feature_list', featureAnchor, 981);
    await createSection('rich_text', richAnchor, 982, { body: `<p><strong>${richText}</strong></p>` });
    const categorySection = await createSection('category_reference_list', categoryAnchor, 983);
    await create(ITEMS, { page_section: feature, status: 'published', title: firstTitle, url: '/info/payment', sort: 1 });
    await create(ITEMS, {
      page_section: categorySection, status: 'published', title: categoryTitle, sort: 1,
      reference_kind: 'category_slug', category_key: category.slug,
    });
    console.log(JSON.stringify({ marker, category: category.slug, originalOrder }));
    expect((await javaSections()).filter(({ anchorId }) => fixtureAnchors.has(anchorId)).map(({ anchorId }) => anchorId)).toEqual(originalOrder);

    await page.context().route('**/*', (route) =>
      [DIRECTUS, JAVA, STORE].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort()
    );
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await storefrontOrder(originalOrder);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/login'));

    const featureUrl = `${DIRECTUS}/admin/content/page_sections/${feature}`;
    await page.goto(featureUrl);
    const items = page.locator('.field[data-field="items"]');
    await items.getByRole('button', { name: 'Создать', exact: true }).click();
    const drawer = page.locator('#dialog-outlet');
    await drawer.locator('.field[data-field="title"] input').fill(secondTitle);
    await drawer.locator('.field[data-field="description"] textarea').fill(`E2E child description ${marker}`);
    await drawer.locator('.field[data-field="url"] input').fill('/catalog');
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    await save(`${SECTIONS}/${feature}`);
    const second = (await children()).find(({ title }) => title === secondTitle);
    expect(second).toMatchObject({ status: 'draft', url: '/catalog' });
    expect((await javaSections()).find(({ anchorId }) => anchorId === featureAnchor).items.map(({ title }) => title)).toEqual([firstTitle]);
    await storefrontOrder(originalOrder);
    await expect(page.locator(`#${featureAnchor}`).getByRole('heading', { name: secondTitle, exact: true })).toHaveCount(0);

    await page.goto(featureUrl);
    const firstRow = items.getByRole('button', { name: new RegExp(firstTitle) });
    const secondRow = items.getByRole('button', { name: new RegExp(secondTitle) });
    await secondRow.click();
    await drawer.locator('.field[data-field="status"] .v-select').click();
    await page.getByText('Опубликовано', { exact: true }).click();
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    await save(`${SECTIONS}/${feature}`);
    expect((await children()).find(({ id }) => id === second.id)).toMatchObject({ status: 'published' });
    await page.goto(featureUrl);
    const secondHandle = secondRow.locator('[data-icon="drag_handle"]');
    await secondHandle.scrollIntoViewIfNeeded();
    const target = await firstRow.boundingBox();
    expect(target, 'first feature row is visible').toBeTruthy();
    await secondHandle.hover();
    await page.mouse.down();
    await page.mouse.move(target.x + 30, target.y + 5, { steps: 12 });
    await page.mouse.move(target.x + 31, target.y + 5);
    await page.mouse.up();
    await expect(items.getByRole('button', { name: /drag_handle E2E/ }).first()).toContainText(secondTitle);
    await save(`${SECTIONS}/${feature}`);
    expect((await children()).map(({ title }) => title)).toEqual([secondTitle, firstTitle]);

    await page.goto(`${DIRECTUS}/admin/content/page_sections/${categorySection}`);
    await page.locator('.field[data-field="sort"] input').fill('980');
    expect(await save(`${SECTIONS}/${categorySection}`)).toMatchObject({ sort: 980 });
    const sections = await javaSections();
    expect(seedOrder(sections)).toEqual(existing);
    expect(sections.filter(({ anchorId }) => fixtureAnchors.has(anchorId)).map(({ anchorId }) => anchorId)).toEqual(finalOrder);
    expect(sections.find(({ anchorId }) => anchorId === categoryAnchor).items).toMatchObject([
      { title: categoryTitle, referenceKind: 'category_slug', referenceKey: category.slug },
    ]);
    expect(sections.find(({ anchorId }) => anchorId === featureAnchor).items.map(({ title }) => title)).toEqual([secondTitle, firstTitle]);

    await storefrontOrder(finalOrder);
    const featureBlock = page.locator(`#${featureAnchor}`);
    await expect(featureBlock.getByRole('heading', { level: 3 })).toHaveText([secondTitle, firstTitle]);
    await expect(featureBlock.getByRole('link')).toHaveCount(2);
    await expect(featureBlock.getByRole('link').nth(0)).toHaveAttribute('href', '/catalog');
    await expect(featureBlock.getByRole('link').nth(1)).toHaveAttribute('href', '/info/payment');
    await expect(page.locator(`#${richAnchor} strong`)).toHaveText(richText);
    await expect(page.locator(`#${categoryAnchor}`).getByRole('link', { name: new RegExp(categoryTitle) })).toHaveAttribute('href', `/category/${category.slug}`);
    console.log(JSON.stringify({ marker, finalOrder, featureOrder: [secondTitle, firstTitle], existingSectionCount: existing.length }));
  } finally {
    if (feature) {
      try {
        for (const { id } of await children()) fixtures.add(`${ITEMS}/${id}`);
      } catch (error) {
        expect.soft(error, 'locate native nested fixtures for cleanup').toBeUndefined();
      }
    }
    for (const path of [...fixtures].reverse()) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, admin);
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

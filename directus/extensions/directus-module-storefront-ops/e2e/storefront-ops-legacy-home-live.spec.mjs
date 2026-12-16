import { expect, test } from '@playwright/test';
import { adminLogin, guardAndSnapshot, restore, selectProductFixture } from './legacy-home-audit-fixtures.mjs';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';

test.skip(
  process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_LEGACY_HOME_LIVE_AUDIT !== '1',
  'Run exclusively on the disposable stack with CMS_FUNCTIONAL_AUDIT=1 and CMS_LEGACY_HOME_LIVE_AUDIT=1',
);
test.use({
  viewport: { width: 1440, height: 900 },
  actionTimeout: 7000,
  screenshot: 'off',
  trace: 'off',
  video: 'off',
});

async function readJson(request, url, options = {}) {
  const response = await request.get(url, { maxRedirects: 0, ...options });
  expect(response.status(), url).toBe(200);
  return response.json();
}

function formGroup(container, page, label) {
  return container.locator('.form-grid').filter({ has: page.getByRole('combobox', { name: label, exact: true }) });
}

test('legacy Home saves a linked banner and ordered collection rules to the live storefront', async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const fixture = await guardAndSnapshot(request);
  const [first, second, excluded, backendProduct] = selectProductFixture();
  const expectedOrder = [second.slug, first.slug];
  const homeUrl = `${JAVA}/content/pages/home`;
  const siteSettingsUrl = `${JAVA}/content/site-settings`;
  const collectionUrl = `${JAVA}/content/collections/${fixture.key}`;
  const originalHome = await readJson(request, homeUrl);
  const originalSettings = await readJson(request, siteSettingsUrl);
  let reader;
  try {
    await adminLogin(page);
    let servedLegacyProfile = false;
    await page.route((url) =>
      url.origin === DIRECTUS && url.pathname === '/storefront-ops-bridge/access-profile', async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      expect(response.status(), 'Real audit admin profile').toBe(200);
      const profile = await response.json();
      expect(profile.data.roleKind).toBe('admin');
      expect(profile.data.features.legacyHomeEnabled).toBe(false);
      profile.data.features.legacyHomeEnabled = true;
      servedLegacyProfile = true;
      await route.fulfill({ response, json: profile });
    });
    await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=home`);
    const home = page.locator('#storefront-ops-home-form');
    await expect(home).toBeVisible();
    expect(servedLegacyProfile).toBe(true);
    const banner = home.locator(':scope > section.section-block').filter({
      has: page.getByRole('heading', { name: 'Баннер в шапке', exact: true }),
    });
    await banner.getByLabel('Название для редактора', { exact: true }).fill(fixture.bannerName);
    await banner.getByLabel('Текст баннера', { exact: true }).fill(fixture.bannerText);
    await banner.getByRole('combobox', { name: 'Статус', exact: true }).selectOption('published');

    const active = home.locator('.section-block-active');
    const outline = page.locator('.home-outline article.list-card');
    for (const name of ['Главная — бестселлеры', 'Главная — browse support']) {
      const row = outline.filter({ has: page.getByText(name, { exact: true }) });
      await row.click();
      await active.getByRole('button', { name: 'Архив', exact: true }).click();
      await expect(active.getByRole('combobox', { name: 'Статус секции', exact: true })).toHaveValue('archived');
    }

    const addSection = page.locator('.home-add-section');
    await addSection.getByRole('combobox', { name: 'Добавить секцию', exact: true }).selectOption('collection_teaser');
    await addSection.getByRole('button', { name: 'Добавить', exact: true }).click();
    const sectionFields = active.locator(':scope > .form-grid').first();
    await sectionFields.getByLabel('Название для редактора', { exact: true }).fill(fixture.sectionName);
    await sectionFields.getByLabel('Заголовок', { exact: true }).fill(fixture.sectionName);
    await active.getByRole('button', { name: 'Новая подборка', exact: true }).click();
    const collection = active.locator('.section-block-compact');
    const collectionFields = collection.locator(':scope > .form-grid').first();
    await collectionFields.getByLabel('Ключ', { exact: true }).fill(fixture.key);
    await collectionFields.getByLabel('Название', { exact: true }).fill(fixture.collectionTitle);
    await collectionFields.getByRole('combobox', { name: 'Статус', exact: true }).selectOption('published');
    await collectionFields.getByRole('combobox', { name: 'Режим', exact: true }).selectOption('manual');
    const addProduct = formGroup(collection, page, 'Добавить товар');
    for (const { slug } of [first, second, excluded]) {
      await addProduct.getByRole('combobox', { name: 'Добавить товар', exact: true }).selectOption(slug);
      await addProduct.getByRole('button', { name: 'Добавить', exact: true }).click();
    }
    const rules = collection.locator('article.list-card');
    await expect(rules).toHaveCount(3);
    await rules.nth(2).getByRole('combobox', { name: 'Поведение', exact: true }).selectOption('exclude');
    await rules.nth(1).getByRole('button', { name: '↑', exact: true }).click();
    await expect(rules.locator('.list-card-slug')).toHaveText([...expectedOrder, excluded.slug].map((slug) => `product · ${slug}`));
    await collection.getByRole('button', { name: 'Сохранить подборку', exact: true }).click();
    await expect(page.getByText('Подборка сохранена.', { exact: true })).toBeVisible();

    const savedCollections = await readJson(request, `${DIRECTUS}/items/storefront_collection`, {
      headers: fixture.headers, params: { 'filter[key][_eq]': fixture.key },
    });
    expect(savedCollections.data).toHaveLength(1);
    const [savedCollection] = savedCollections.data;
    expect(savedCollection).toMatchObject({ title: fixture.collectionTitle, mode: 'manual', status: 'published' });
    const savedRules = await readJson(request, `${DIRECTUS}/items/storefront_collection_item`, {
      headers: fixture.headers, params: { 'filter[storefront_collection][_eq]': savedCollection.id, sort: 'sort,id' },
    });
    expect(savedRules.data.map(({ entity_key, behavior, sort, status }) => ({ entity_key, behavior, sort, status }))).toEqual([
      { entity_key: second.slug, behavior: 'pin', sort: 1, status: 'published' },
      { entity_key: first.slug, behavior: 'pin', sort: 2, status: 'published' },
      { entity_key: excluded.slug, behavior: 'exclude', sort: 3, status: 'published' },
    ]);
    const publicCollection = await readJson(request, collectionUrl);
    expect(publicCollection).toMatchObject({ title: fixture.collectionTitle, mode: 'manual' });
    expect(publicCollection.items.map(({ slug }) => slug)).toEqual(expectedOrder);

    await collectionFields.getByRole('combobox', { name: 'Режим', exact: true }).selectOption('hybrid');
    await collectionFields.getByRole('combobox', { name: 'Правило', exact: true }).selectOption('new');
    await collection.getByRole('button', { name: 'Сохранить подборку', exact: true }).click();
    await expect(page.getByText('Подборка сохранена.', { exact: true })).toBeVisible();
    const savedHybrid = await readJson(request, `${DIRECTUS}/items/storefront_collection/${savedCollection.id}`, {
      headers: fixture.headers,
    });
    expect(savedHybrid.data).toMatchObject({ mode: 'hybrid', rule_type: 'new', status: 'published' });
    const publicHybrid = await readJson(request, collectionUrl);
    expect(publicHybrid).toMatchObject({ title: fixture.collectionTitle, mode: 'hybrid', ruleType: 'new' });
    expect(publicHybrid.items.slice(0, 2).map(({ slug, source }) => ({ slug, source })))
      .toEqual(expectedOrder.map((slug) => ({ slug, source: 'manual_pin' })));
    expect(publicHybrid.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ slug: backendProduct.slug, source: 'backend_rule' }),
    ]));
    expect(publicHybrid.items.map(({ slug }) => slug)).not.toContain(excluded.slug);

    await collection.getByRole('button', { name: 'Закрыть', exact: true }).click();
    const addCollection = formGroup(active.locator('.selector-card'), page, 'Добавить подборку');
    await addCollection.getByRole('combobox', { name: 'Добавить подборку', exact: true }).selectOption(fixture.key);
    await addCollection.getByRole('button', { name: 'Добавить', exact: true }).click();
    await page.locator('.detail-header > .detail-header-actions')
      .getByRole('button', { name: 'Сохранить и опубликовать', exact: true }).click();
    await expect(page.getByText('Главная сохранена, опубликована и проверена на витрине.', { exact: true })).toBeVisible();

    const relationship = await readJson(request, `${DIRECTUS}/items/site_settings`, {
      headers: fixture.headers, params: { fields: 'announcement_banner.*' },
    });
    expect(relationship.data.announcement_banner).toMatchObject({
      internal_name: fixture.bannerName, short_text: fixture.bannerText, status: 'published',
    });
    const publicSettings = await readJson(request, siteSettingsUrl);
    expect(publicSettings.announcementBanner.shortText).toBe(fixture.bannerText);
    const publicHome = await readJson(request, homeUrl);
    const rail = publicHome.sections.find(({ title }) => title === fixture.sectionName);
    expect(rail?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ referenceKind: 'storefront_collection', referenceKey: fixture.key }),
    ]));

    reader = await browser.newContext();
    const storefront = await reader.newPage();
    await expect.poll(async () => {
      const response = await storefront.goto(`${STOREFRONT}/`);
      return response?.status() === 200 && (await response.text()).includes(fixture.sectionName);
    }, { timeout: 15_000 }).toBe(true);
    await expect(storefront.getByText(fixture.bannerText, { exact: true })).toBeVisible();
    await expect(storefront.getByRole('heading', { name: fixture.sectionName, exact: true })).toBeVisible();
    const curated = storefront.locator('section').filter({
      has: storefront.getByRole('heading', { name: fixture.sectionName, exact: true }),
    }).last();
    const hrefs = publicHybrid.items.map(({ href }) => href);
    await expect.poll(async () => {
      const links = await curated.locator('a[href]').evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href')));
      return [...new Set(links.filter((href) => hrefs.includes(href)))];
    }).toEqual(hrefs);
    await expect(curated.locator(`a[href$="/${excluded.slug}"]`)).toHaveCount(0);
  } finally {
    try {
      await reader?.close();
    } finally {
      await restore(request, fixture);
      expect(await readJson(request, homeUrl)).toEqual(originalHome);
      expect(await readJson(request, siteSettingsUrl)).toEqual(originalSettings);
    }
  }
});

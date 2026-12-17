import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const ALLOWED = new Set([DIRECTUS, JAVA, STOREFRONT]);

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');
test.use({ actionTimeout: 10_000, trace: 'off' });

test('category and brand pickers persist and render', async ({ page, request }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);

  await page.context().route('**/*', (route) =>
    ALLOWED.has(new URL(route.request().url()).origin) ? route.continue() : route.abort()
  );

  const login = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' },
    maxRedirects: 0,
  });
  expect(login.status(), 'Directus API login').toBe(200);
  const headers = { Authorization: `Bearer ${(await login.json()).data.access_token}` };

  const categoryResponse = await request.get(`${JAVA}/categories`, { maxRedirects: 0 });
  expect(categoryResponse.status(), 'Java categories').toBe(200);
  const category = (await categoryResponse.json()).find((item) => item.isActive && item.slug && item.name);
  expect(category, 'known active category').toBeTruthy();

  const prefix = randomUUID().slice(0, 8);
  const brandSlug = `synthetic-brand-${prefix}`;
  const brandResponse = await request.post(`${DIRECTUS}/storefront-ops-bridge/brands`, {
    headers,
    maxRedirects: 0,
    data: { name: `Synthetic brand ${prefix}`, slug: brandSlug },
  });
  expect(brandResponse.status(), 'seed brand').toBe(201);
  const brand = await brandResponse.json();
  expect(brand.id, 'seeded brand id').toBeTruthy();

  const created = [];
  async function create(resource, data) {
    const response = await request.post(`${DIRECTUS}/items/${resource}`, { headers, maxRedirects: 0, data });
    expect(response.status(), `create ${resource}`).toBe(200);
    const body = await response.json();
    created.push({ resource, id: body.data.id });
    return body.data;
  }

  try {
    const pageLookup = await request.get(`${DIRECTUS}/items/page`, {
      headers,
      maxRedirects: 0,
      params: { fields: 'id,slug', filter: JSON.stringify({ slug: { _eq: 'payment' }, status: { _eq: 'published' } }) },
    });
    expect(pageLookup.status(), 'published payment page lookup').toBe(200);
    const [paymentPage] = (await pageLookup.json()).data;
    expect(paymentPage, 'published payment page').toBeTruthy();

    const baseSection = {
      page: paymentPage.id,
      status: 'published',
      sort: 901,
      internal_name: `Synthetic section ${prefix}`,
      title: `Synthetic title ${prefix}`,
    };
    const categorySection = await create('page_sections', {
      ...baseSection,
      section_type: 'category_reference_list',
      anchor_id: `category-${prefix}`,
    });
    const brandSection = await create('page_sections', {
      ...baseSection,
      sort: 902,
      section_type: 'brand_reference_list',
      anchor_id: `brand-${prefix}`,
    });

    const categoryItem = await create('page_section_items', {
      page_section: categorySection.id,
      status: 'published',
      reference_kind: 'none',
      sort: 1,
    });
    const brandItem = await create('page_section_items', {
      page_section: brandSection.id,
      status: 'published',
      reference_kind: 'none',
      sort: 1,
    });

    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    const passwordInput = page.locator('input[type=password]');
    await passwordInput.fill(password);
    await passwordInput.press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));

    async function pickOption(field, slug) {
      await field.locator('input[type=search]').fill(slug);
      await field.locator('.entity-picker-option').filter({
        has: page.locator('code').getByText(slug, { exact: true }),
      }).click();
    }

    await page.goto(`${DIRECTUS}/admin/content/page_section_items/${categoryItem.id}`);
    const categoryPicker = page.locator('.field[data-field="category_key"]');
    const categorySearch = categoryPicker.locator('input[type=search]');
    await categorySearch.click();
    await expect(categoryPicker.getByRole('button', { name: 'Закрыть список' })).toBeVisible();
    await categorySearch.press('Escape');
    await expect(categoryPicker.getByRole('button', { name: 'Закрыть список' })).toHaveCount(0);
    await expect(categorySearch).toBeFocused();
    await pickOption(categoryPicker, category.slug);
    const categoryItemUrl = `${DIRECTUS}/items/page_section_items/${categoryItem.id}`;
    const [categorySaved] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url() === categoryItemUrl),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(categorySaved.status(), 'native category save').toBe(200);
    expect((await categorySaved.json()).data.category_key).toBe(category.slug);

    await page.route(
      `${DIRECTUS}/storefront-ops-bridge/workspace/brands`,
      (route) => route.abort('failed'),
      { times: 1 },
    );

    await page.goto(`${DIRECTUS}/admin/content/page_section_items/${brandItem.id}`);
    const brandPicker = page.locator('.field[data-field="brand_key"]');
    await brandPicker.locator('input[type=search]').click();
    const [reloadedBrands] = await Promise.all([
      page.waitForResponse(`${DIRECTUS}/storefront-ops-bridge/workspace/brands`),
      brandPicker.getByRole('button', { name: 'Повторить', exact: true }).click(),
    ]);
    expect(reloadedBrands.status(), 'picker retry reaches Java through the bridge').toBe(200);
    await pickOption(brandPicker, brandSlug);
    const brandItemUrl = `${DIRECTUS}/items/page_section_items/${brandItem.id}`;
    const [brandSaved] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url() === brandItemUrl),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(brandSaved.status(), 'native brand save').toBe(200);
    expect((await brandSaved.json()).data.brand_key).toBe(brandSlug);

    async function javaSection(anchorId) {
      const response = await request.get(`${JAVA}/content/pages/payment`, { maxRedirects: 0 });
      expect(response.status(), 'Java payment page').toBe(200);
      return (await response.json()).sections.find((section) => section.anchorId === anchorId);
    }

    await expect.poll(async () => (await javaSection(categorySection.anchor_id))?.items, { timeout: 8_000 }).toMatchObject([
      { referenceKind: 'category_slug', referenceKey: category.slug },
    ]);
    await expect.poll(async () => (await javaSection(brandSection.anchor_id))?.items, { timeout: 8_000 }).toMatchObject([
      { referenceKind: 'brand_slug', referenceKey: brandSlug },
    ]);

    const rendered = await page.goto(`${STOREFRONT}/info/payment`);
    expect(rendered.status(), 'public payment page').toBe(200);
    const categoryScope = page.locator(`[id="${categorySection.anchor_id}"]`);
    await expect(categoryScope.locator(`a[href="/category/${category.slug}"]`).getByRole('heading', {
      name: category.name, exact: true,
    })).toBeVisible();
    const brandScope = page.locator(`[id="${brandSection.anchor_id}"]`);
    await expect(brandScope.locator(`a[href="/catalog?brand=${brandSlug}"]`).getByRole('heading', {
      name: brand.name, exact: true,
    })).toBeVisible();

    await page.goto(`${DIRECTUS}/admin/content/page_section_items/${brandItem.id}`);
    await expect(brandPicker.locator('.entity-picker-selected')).toContainText(brand.name);
    await brandPicker.getByRole('button', { name: 'Очистить выбранную запись', exact: true }).click();
    await expect(brandPicker.locator('.entity-picker-selected')).toHaveCount(0);
    await expect(brandPicker.locator('input[type=search]')).toBeFocused();
    const [brandCleared] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url() === brandItemUrl),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(brandCleared.status(), 'native brand clear save').toBe(200);
    expect((await brandCleared.json()).data.brand_key).toBeNull();

    await expect.poll(async () => (await javaSection(brandSection.anchor_id))?.items, { timeout: 8_000 }).toMatchObject([
      { referenceKind: 'none', referenceKey: '' },
    ]);

    const rerendered = await page.goto(`${STOREFRONT}/info/payment`);
    expect(rerendered.status(), 'public payment page after clear').toBe(200);
    await expect(brandScope).toBeVisible();
    await expect(brandScope.locator(`a[href="/catalog?brand=${brandSlug}"]`)).toHaveCount(0);
  } finally {
    for (const entry of [...created].reverse()) {
      const response = await request.delete(`${DIRECTUS}/items/${entry.resource}/${entry.id}`, { headers, maxRedirects: 0 });
      expect.soft(response.status(), `delete ${entry.resource}`).toBe(204);
    }
    const brandDelete = await request.delete(`${DIRECTUS}/storefront-ops-bridge/brands/${brand.id}`, {
      headers, maxRedirects: 0,
    });
    expect.soft(brandDelete.status(), 'delete seeded brand').toBe(204);
  }
});

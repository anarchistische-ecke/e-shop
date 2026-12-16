import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const SLUG = 'delivery';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');
test.use({ trace: 'off' });

test('native FAQ and collection edits reach Java and the storefront', async ({ page, request }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);

  const login = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' },
    maxRedirects: 0,
  });
  expect(login.status(), 'Directus API login').toBe(200);
  const headers = { Authorization: `Bearer ${(await login.json()).data.access_token}` };

  const pageLookup = await request.get(`${DIRECTUS}/items/page`, {
    headers,
    maxRedirects: 0,
    params: { fields: 'id', filter: JSON.stringify({ slug: { _eq: SLUG }, status: { _eq: 'published' } }) },
  });
  expect(pageLookup.status(), 'published delivery page lookup').toBe(200);
  const [delivery] = (await pageLookup.json()).data;
  expect(delivery, 'published delivery page').toBeTruthy();

  const productLookup = await request.get(`${JAVA}/products?size=2`, { maxRedirects: 0 });
  expect(productLookup.status(), 'Java product list').toBe(200);
  const [product, replacement] = (await productLookup.json()).filter((item) => item.slug && item.variants?.length > 0);
  expect(Boolean(product && replacement && product.slug !== replacement.slug), 'two active Java products with variants').toBe(true);

  const prefix = randomUUID().slice(0, 8);
  const faqQuestion = `Synthetic FAQ question ${prefix}`;
  const answerText = `Synthetic answer ${prefix}`;
  const faqAnswer = `<p>${answerText}</p>`;
  const faqTitle = `FAQ section ${prefix}`;
  const faqAnchor = `faq-${prefix}`;
  const collectionKey = `synthetic-collection-${prefix}`;
  const collectionInitialTitle = `Synthetic collection ${prefix}`;
  const collectionTitle = `Synthetic collection ${prefix} updated`;
  const railTitle = `Collection rail ${prefix}`;
  const railAnchor = `rail-${prefix}`;

  const created = [];
  async function create(resource, data) {
    const response = await request.post(`${DIRECTUS}/items/${resource}`, { headers, maxRedirects: 0, data });
    expect(response.status(), `create ${resource}`).toBe(200);
    const body = await response.json();
    expect(body.data.id, `${resource} id`).toBeTruthy();
    created.push({ resource, id: body.data.id });
    return body.data;
  }

  async function javaSection(anchorId) {
    const response = await request.get(`${JAVA}/content/pages/${SLUG}`, { maxRedirects: 0 });
    expect(response.status(), 'Java delivery page').toBe(200);
    const body = await response.json();
    return (body.sections ?? []).find((section) => section.anchorId === anchorId);
  }

  async function javaCollection() {
    const response = await request.get(`${JAVA}/content/collections/${collectionKey}`, { maxRedirects: 0 });
    expect(response.status(), 'Java collection').toBe(200);
    return response.json();
  }

  async function pickProduct(field, slug) {
    await field.locator('input[type=search]').fill(slug);
    await field.locator('.entity-picker-option').filter({
      has: page.locator('code').getByText(slug, { exact: true }),
    }).click();
  }

  try {
    const faq = await create('faq', { status: 'published', question: faqQuestion, answer: faqAnswer, sort: 1 });
    const faqSection = await create('page_sections', {
      page: delivery.id, status: 'published', internal_name: faqTitle,
      section_type: 'faq', title: faqTitle, anchor_id: faqAnchor, sort: 901,
    });
    await create('page_section_faqs', {
      status: 'published', page_section: faqSection.id, faq: faq.id, sort: 1,
    });
    const collection = await create('storefront_collection', {
      key: collectionKey, title: collectionInitialTitle, status: 'published', mode: 'manual',
    });
    const pinned = await create('storefront_collection_item', {
      status: 'published', storefront_collection: collection.id, entity_kind: 'product',
      entity_key: product.slug, behavior: 'pin', sort: 1,
    });
    await create('page_sections', {
      page: delivery.id, status: 'published', internal_name: railTitle, section_type: 'collection_rail', title: railTitle,
      anchor_id: railAnchor, storefront_collection: collection.id, sort: 902,
    });

    await expect.poll(async () => (await javaSection(faqAnchor))?.faqs).toMatchObject([
      { question: faqQuestion, answer: faqAnswer },
    ]);
    expect((await javaSection(railAnchor))?.storefrontCollectionKey).toBe(collectionKey);
    const collectionBefore = await javaCollection();
    expect(collectionBefore.title).toBe(collectionInitialTitle);
    expect(collectionBefore.items).toMatchObject([{ entityKey: product.slug }]);

    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    const passwordInput = page.locator('input[type=password]');
    await passwordInput.fill(password);
    await passwordInput.press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));

    await page.goto(`${DIRECTUS}/admin/content/faq/${faq.id}`);
    const questionField = page.locator('.field[data-field="question"] input');
    await expect(questionField).toHaveValue(faqQuestion);
    const updatedQuestion = `${faqQuestion} updated`;
    await questionField.fill(updatedQuestion);
    const faqItemUrl = `${DIRECTUS}/items/faq/${faq.id}`;
    const [faqSaved] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url() === faqItemUrl),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(faqSaved.status(), 'native FAQ save').toBe(200);

    await page.goto(`${DIRECTUS}/admin/content/storefront_collection/${collection.id}`);
    const titleField = page.locator('.field[data-field="title"] input');
    await expect(titleField).toHaveValue(collectionInitialTitle);
    await titleField.fill(collectionTitle);
    const collectionItemUrl = `${DIRECTUS}/items/storefront_collection/${collection.id}`;
    const [collectionSaved] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url() === collectionItemUrl),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(collectionSaved.status(), 'native collection save').toBe(200);

    await expect.poll(async () => (await javaSection(faqAnchor))?.faqs, { timeout: 8_000 }).toMatchObject([
      { question: updatedQuestion, answer: faqAnswer },
    ]);
    await expect.poll(async () => (await javaCollection()).title, { timeout: 8_000 }).toBe(collectionTitle);

    await page.goto(`${DIRECTUS}/admin/content/storefront_collection_item/${pinned.id}`);
    await pickProduct(page.locator('.field[data-field="product_key"]'), replacement.slug);
    const pinUrl = `${DIRECTUS}/items/storefront_collection_item/${pinned.id}`;
    const [pinSaved] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === 'PATCH' && response.url() === pinUrl),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(pinSaved.status(), 'native pinned product save').toBe(200);
    expect((await pinSaved.json()).data).toMatchObject({
      product_key: replacement.slug,
      entity_key: product.slug,
    });
    await expect.poll(async () => (await javaCollection()).items, { timeout: 8_000 }).toMatchObject([
      { entityKey: replacement.slug },
    ]);
    const collectionAfter = await javaCollection();
    await page.goto(`${DIRECTUS}/admin/content/storefront_collection_item/${pinned.id}`);
    await expect(page.locator('.field[data-field="product_key"] .entity-picker-selected')).toHaveText(replacement.name);

    await page.context().route('**/*', (route) =>
      [DIRECTUS, JAVA, STOREFRONT].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort()
    );
    const rendered = await page.goto(`${STOREFRONT}/info/${SLUG}`);
    expect(rendered.status(), 'public delivery page').toBe(200);
    const faqBlock = page.locator(`#${faqAnchor}`);
    const updatedSummary = faqBlock.locator('summary').getByText(updatedQuestion, { exact: true });
    const renderedAnswer = faqBlock.getByText(answerText, { exact: true });
    await expect(updatedSummary).toBeVisible();
    await expect(renderedAnswer).toBeHidden();
    await updatedSummary.click();
    await expect(renderedAnswer).toBeVisible();
    const railBlock = page.locator(`#${railAnchor}`);
    await expect(railBlock.getByRole('heading', { name: collectionTitle, exact: true })).toBeVisible();
    await expect(railBlock.locator(`a[href="${collectionBefore.items[0].href}"]`)).toHaveCount(0);
    const productLink = railBlock.locator(`a[href="${collectionAfter.items[0].href}"]`);
    await expect(productLink).toBeVisible();
    await expect(productLink.getByRole('heading', { name: collectionAfter.items[0].title, exact: true })).toBeVisible();

    await page.goto(`${DIRECTUS}/admin/content/storefront_collection/${collection.id}`);
    const itemsAlias = page.locator('.field[data-field="items"]');
    await expect(itemsAlias, 'native collection membership editor').toBeVisible();
    await itemsAlias.getByRole('button', { name: /создать/i }).click();
    const drawer = page.locator('#dialog-outlet');
    await drawer.locator('.field[data-field="entity_kind"] .v-select').click();
    await page.getByRole('button', { name: 'Товар', exact: true }).click();
    await pickProduct(drawer.locator('.field[data-field="product_key"]'), product.slug);
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    const [parentSaved] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'PATCH' && response.url() === collectionItemUrl),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(parentSaved.status(), 'native collection membership save').toBe(200);
    const childLookup = await request.get(`${DIRECTUS}/items/storefront_collection_item`, {
      headers,
      maxRedirects: 0,
      params: {
        fields: 'id,status,product_key,entity_key',
        filter: JSON.stringify({ storefront_collection: { _eq: collection.id }, id: { _neq: pinned.id } }),
      },
    });
    expect(childLookup.status(), 'persisted new collection member lookup').toBe(200);
    const [newChild] = (await childLookup.json()).data;
    expect(newChild, 'new persisted collection member').toBeTruthy();
    created.push({ resource: 'storefront_collection_item', id: newChild.id });
    expect(newChild).toMatchObject({ status: 'draft', product_key: product.slug, entity_key: null });
    expect((await javaCollection()).items).toMatchObject([{ entityKey: replacement.slug }]);

    await page.goto(`${DIRECTUS}/admin/content/storefront_collection_item/${newChild.id}`);
    await page.locator('.field[data-field="status"] .v-select').click();
    await page.getByRole('button', { name: 'Опубликовано', exact: true }).click();
    const [itemPublished] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'PATCH' &&
        response.url() === `${DIRECTUS}/items/storefront_collection_item/${newChild.id}`),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(itemPublished.status(), 'native collection member publish').toBe(200);
    await expect.poll(async () => (await javaCollection()).items.map((item) => item.entityKey).sort(), {
      timeout: 8_000,
    }).toEqual([replacement.slug, product.slug].sort());
    const collectionWithBoth = await javaCollection();
    const railReloaded = await page.goto(`${STOREFRONT}/info/${SLUG}`);
    expect(railReloaded.status(), 'public delivery page reload').toBe(200);
    for (const item of collectionWithBoth.items) {
      await expect(railBlock.locator(`a[href="${item.href}"]`)).toBeVisible();
    }
  } finally {
    for (const item of [...created].reverse()) {
      const response = await request.delete(`${DIRECTUS}/items/${item.resource}/${item.id}`, { headers, maxRedirects: 0 });
      expect.soft(response.status(), `cleanup ${item.resource}`).toBe(204);
    }
  }
});

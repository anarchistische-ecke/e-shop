import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const OPTIONS = { maxRedirects: 0, timeout: 8_000 };
const MEMBERS = '/items/storefront_collection_item';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off' });

test('native FAQ answer formatting and curated category membership reach the storefront', async ({ page, request }) => {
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
  const created = [];
  const marker = randomUUID().slice(0, 12);
  const slug = 'delivery';
  const collectionKey = `e2e-category-rail-${marker}`;
  const faqAnchor = `faq-${marker}`;
  const railAnchor = `rail-${marker}`;
  const question = `E2E FAQ question ${marker}`;
  const baseline = `E2E original answer ${marker}`;
  const edit = `E2E formatted answer ${marker}`;
  const richAnswer = new RegExp(`<(strong|b)>${edit}</\\1>`);
  let collectionId;

  async function create(collection, data) {
    const path = `/items/${collection}`;
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
    expect(response.status(), `create ${collection}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${collection} ID`).toBeTruthy();
    created.unshift(`${path}/${id}`);
    return id;
  }

  async function save(path) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${DIRECTUS}${path}` && response.request().method() === 'PATCH'),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(response.status(), `native save ${path}`).toBe(200);
    return (await response.json()).data;
  }

  async function members() {
    const response = await request.get(`${DIRECTUS}${MEMBERS}`, {
      ...admin, params: { filter: JSON.stringify({ storefront_collection: { _eq: collectionId } }) },
    });
    expect(response.status(), 'collection membership readback').toBe(200);
    return (await response.json()).data;
  }

  async function getCollection() {
    const response = await request.get(`${JAVA}/content/collections/${collectionKey}`, OPTIONS);
    expect(response.status(), 'Java collection').toBe(200);
    return response.json();
  }

  try {
    const categories = await request.get(`${JAVA}/categories`, OPTIONS);
    expect(categories.status(), 'public Java catalogue categories').toBe(200);
    const category = (await categories.json()).find((entry) => entry.slug && entry.name);
    expect(category, 'use an existing public category read-only').toBeTruthy();
    const mappedPage = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: slug }, status: { _eq: 'published' } }) },
    });
    expect(mappedPage.status(), 'mapped isolated page').toBe(200);
    const [existingPage] = (await mappedPage.json()).data;
    expect(existingPage?.id).toBeTruthy();
    const pageId = existingPage.id;
    const faq = await create('faq', { status: 'published', question, answer: `<p>${baseline}</p>` });
    const faqSection = await create('page_sections', {
      page: pageId, status: 'published', section_type: 'faq', anchor_id: faqAnchor,
      title: 'E2E FAQ block', internal_name: faqAnchor, sort: 951,
    });
    await create('page_section_faqs', { status: 'published', page_section: faqSection, faq, sort: 1 });
    collectionId = await create('storefront_collection', {
      key: collectionKey, status: 'published', title: `E2E category rail ${marker}`, mode: 'manual',
    });
    await create('page_sections', {
      page: pageId, status: 'published', section_type: 'collection_rail', anchor_id: railAnchor,
      title: 'E2E rail block', internal_name: railAnchor, sort: 952, storefront_collection: collectionId,
    });
    console.log(JSON.stringify({ slug, collectionKey, categorySlug: category.slug }));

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

    const faqPath = `/items/faq/${faq}`;
    await page.goto(`${DIRECTUS}/admin/content/faq/${faq}`);
    const answer = page.locator('.field[data-field="answer"]').frameLocator('iframe').locator('body[contenteditable]');
    await expect(answer).toContainText(baseline);
    await answer.fill(edit);
    await answer.press('ControlOrMeta+a');
    await answer.press('ControlOrMeta+b');
    await expect(answer.locator('strong, b')).toHaveText(edit);
    const savedFaq = await save(faqPath);
    expect(savedFaq.answer).toMatch(richAnswer);
    expect(savedFaq.answer).not.toContain(baseline);

    await page.goto(`${DIRECTUS}/admin/content/storefront_collection/${collectionId}`);
    await page.locator('.field[data-field="items"]').getByRole('button', { name: /создать/i }).click();
    const drawer = page.locator('#dialog-outlet');
    await drawer.locator('.field[data-field="entity_kind"] .v-select').click();
    await page.getByRole('button', { name: 'Категория', exact: true }).click();
    const categoryPicker = drawer.locator('.field[data-field="category_key"]');
    await categoryPicker.locator('input[type=search]').fill(category.slug);
    await categoryPicker.locator('.entity-picker-option').filter({
      has: page.locator('code').getByText(category.slug, { exact: true }),
    }).click();
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    await save(`/items/storefront_collection/${collectionId}`);
    const found = await members();
    expect(found).toHaveLength(1);
    const [draft] = found;
    expect(draft).toMatchObject({ status: 'draft', category_key: category.slug, entity_key: null });
    expect((await getCollection()).items).toEqual([]);

    await page.goto(`${DIRECTUS}/admin/content/storefront_collection_item/${draft.id}`);
    await expect(page.locator('.field[data-field="category_key"] .entity-picker-selected')).toHaveText(category.name);
    await page.locator('.field[data-field="status"] .v-select').click();
    await page.getByText('Опубликовано', { exact: true }).click();
    const published = await save(`${MEMBERS}/${draft.id}`);
    expect(published).toMatchObject({ status: 'published', category_key: category.slug, entity_key: null });
    await expect.poll(async () => (await getCollection()).items).toMatchObject([
      { entityKind: 'category', entityKey: category.slug, title: category.name },
    ]);
    const [entry] = (await getCollection()).items;
    expect(entry.href).toContain(category.slug);

    await expect.poll(async () => {
      const response = await request.get(`${JAVA}/content/pages/${slug}`, OPTIONS);
      expect(response.status(), 'Java editorial page').toBe(200);
      const section = (await response.json()).sections.find((item) => item.anchorId === faqAnchor);
      return section?.faqs;
    }).toEqual([expect.objectContaining({ question, answer: expect.stringMatching(richAnswer) })]);

    const response = await page.goto(`${STOREFRONT}/info/${slug}`);
    expect(response.status(), 'storefront editorial page').toBe(200);
    const faqBlock = page.locator(`#${faqAnchor}`);
    const answerText = faqBlock.locator('strong, b').getByText(edit, { exact: true });
    await expect(answerText).toBeHidden();
    await faqBlock.locator('summary').getByText(question, { exact: true }).click();
    await expect(answerText).toBeVisible();
    await expect(faqBlock.getByText(baseline, { exact: true })).toHaveCount(0);
    const categoryLink = page.locator(`#${railAnchor}`).getByRole('link', { name: category.name });
    await expect(categoryLink).toHaveAttribute('href', entry.href);
    console.log(JSON.stringify({ faqAnswer: 'formatted and expanded', categoryItem: 'draft hidden, published visible', href: entry.href }));
  } finally {
    if (collectionId) {
      try {
        created.unshift(...(await members()).map(({ id }) => `${MEMBERS}/${id}`));
      } catch (error) {
        expect.soft(error, 'locate native child for cleanup').toBeUndefined();
      }
    }
    for (const path of created) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, admin);
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

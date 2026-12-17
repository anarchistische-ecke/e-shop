import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const SHOP = 'http://localhost:13081';
const CONTENT_MANAGER = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10008';
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const CASES = [
  { type: 'faq', alias: 'faqs', target: 'faq', key: 'faq', titleKey: 'question', javaKey: 'faqs' },
  { type: 'banner_group', alias: 'banners', target: 'banner', key: 'banner', titleKey: 'title', javaKey: 'banners' },
  { type: 'legal_document_list', alias: 'legal_documents', target: 'legal_documents', key: 'legal_document', titleKey: 'title', javaKey: 'legalDocuments' },
];

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off' });
test.describe.configure({ mode: 'parallel' });

async function login(request, email, password) {
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const response = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
  expect(response.status(), 'isolated API login').toBe(200);
  const token = (await response.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  return { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
}

for (const [index, fixture] of CASES.entries()) {
  test(`Content Manager links and removes an existing ${fixture.target} item in native Studio`, async ({ page, request }) => {
    const admin = await login(request, process.env.DIRECTUS_ADMIN_EMAIL, process.env.DIRECTUS_ADMIN_PASSWORD);
    const marker = randomUUID().slice(0, 12);
    const anchor = `e2e-m2m-${marker}`;
    const title = `E2E existing ${fixture.target} ${marker}`;
    const sectionTitle = `E2E section ${marker}`;
    const junction = `/items/page_section_${fixture.alias}`;
    const targets = `/items/${fixture.target}`;
    const fixtures = [];
    let sectionId;

    async function create(path, data) {
      const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
      expect(response.status(), `create ${path}`).toBe(200);
      const { id } = (await response.json()).data;
      expect(id, `synthetic ${path} ID`).toBeTruthy();
      fixtures.unshift(`${path}/${id}`);
      return id;
    }

    async function rows() {
      const response = await request.get(`${DIRECTUS}${junction}`, {
        ...admin, params: { filter: JSON.stringify({ page_section: { _eq: sectionId } }) },
      });
      expect(response.status(), 'read synthetic junction rows').toBe(200);
      return (await response.json()).data;
    }

    async function publicItems() {
      const response = await request.get(`${JAVA}/content/pages/delivery`, OPTIONS);
      expect(response.status(), 'Java delivery page').toBe(200);
      const section = (await response.json()).sections.find((entry) => entry.anchorId === anchor);
      return section?.[fixture.javaKey];
    }

    async function save(path) {
      const [response] = await Promise.all([
        page.waitForResponse((response) => response.url() === `${DIRECTUS}${path}` && response.request().method() === 'PATCH'),
        page.locator('#main-content header button').filter({ has: page.locator('[data-icon="check"]') }).click(),
      ]);
      expect(response.status(), `native save ${path}`).toBe(200);
      return (await response.json()).data;
    }

    try {
      const staffEmail = `e2e-cm-${marker}@example.com`;
      const password = randomBytes(24).toString('base64url');
      const staffId = await create('/users', { email: staffEmail, password, role: CONTENT_MANAGER, provider: 'default', status: 'active' });
      const staff = await login(request, staffEmail, password);
      const me = await request.get(`${DIRECTUS}/users/me`, { ...staff, params: { fields: 'id,role' } });
      expect(me.status()).toBe(200);
      expect((await me.json()).data).toMatchObject({ id: staffId, role: CONTENT_MANAGER });

      const delivery = await request.get(`${DIRECTUS}/items/page`, {
        ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'delivery' }, status: { _eq: 'published' } }) },
      });
      expect(delivery.status()).toBe(200);
      const [mapped] = (await delivery.json()).data;
      expect(mapped?.id).toBeTruthy();
      const base = { status: 'published', [fixture.titleKey]: title };
      const payload = {
        faq: { ...base, answer: '<p>Synthetic FAQ answer</p>' },
        banner: { ...base, internal_name: title, placement: 'page_inline', banner_type: 'promo_card' },
        legal_documents: { ...base, slug: anchor, document_key: anchor, path: `/legal/${anchor}`, body_html: '<p>Synthetic legal fixture</p>' },
      }[fixture.target];
      const targetId = await create(targets, payload);
      sectionId = await create('/items/page_sections', {
        page: mapped.id, status: 'published', section_type: fixture.type, title: sectionTitle,
        anchor_id: anchor, internal_name: anchor, sort: 971 + index,
      });
      const sectionPath = `/items/page_sections/${sectionId}`;
      const studioUrl = `${DIRECTUS}/admin/content/page_sections/${sectionId}`;
      console.log(JSON.stringify({ role: 'Content Manager', fixture: fixture.target, marker, sectionId, targetId }));
      await expect.poll(publicItems).toEqual([]);

      await page.context().route('**/*', (route) =>
        [DIRECTUS, JAVA, SHOP].includes(new URL(route.request().url()).origin)
          ? route.continue()
          : route.abort()
      );
      await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
      await page.goto(`${DIRECTUS}/admin/login`);
      await page.locator('input[type=email]').fill(staffEmail);
      await page.locator('input[type=password]').fill(password);
      await page.locator('input[type=password]').press('Enter');
      await page.waitForURL((url) => !url.pathname.includes('/login'));
      await page.goto(studioUrl);
      const field = page.locator(`.field[data-field="${fixture.alias}"]`);
      await field.getByRole('button', { name: 'Добавить существующий', exact: true }).click();
      const drawer = page.locator('#dialog-outlet');
      await drawer.getByRole('button', { name: 'search', exact: true }).click();
      await drawer.getByRole('searchbox').fill(title);
      const row = drawer.getByRole('row').filter({ hasText: title });
      await expect(row).toHaveCount(1);
      await row.getByRole('checkbox').click();
      await drawer.getByRole('button', { name: 'check', exact: true }).click();
      await save(sectionPath);

      const linked = await rows();
      expect(linked).toMatchObject([{ page_section: sectionId, status: 'draft', [fixture.key]: targetId }]);
      const linkId = linked[0].id;
      await expect.poll(publicItems).toEqual([]);
      console.log(JSON.stringify({ fixture: fixture.target, phase: 'native Add Existing creates a private draft', linkId }));

      await page.goto(`${DIRECTUS}/admin/content/page_section_${fixture.alias}/${linkId}`);
      await page.locator('.field[data-field="status"] .v-select').click();
      await page.getByText('Опубликовано', { exact: true }).click();
      expect(await save(`${junction}/${linkId}`)).toMatchObject({ status: 'published', [fixture.key]: targetId });
      await expect.poll(publicItems).toMatchObject([{ [fixture.titleKey]: title }]);
      expect((await page.goto(`${SHOP}/info/delivery`)).status(), 'mapped storefront page').toBe(200);
      const display = page.locator(`#${anchor}`).getByText(title, { exact: true });
      await expect(display).toBeVisible();
      console.log(JSON.stringify({ fixture: fixture.target, phase: 'native publication visible in Java and storefront' }));

      await page.goto(studioUrl);
      const linkedRow = field.getByRole('button', { name: new RegExp(title) });
      await linkedRow.locator('[data-icon="delete"], [data-icon="close"]').click();
      await save(sectionPath);
      expect(await rows()).toEqual([]);
      await expect.poll(publicItems).toEqual([]);
      expect((await page.goto(`${SHOP}/info/delivery`)).status(), 'mapped storefront after unlink').toBe(200);
      await expect(display).toHaveCount(0);
      const original = await request.get(`${DIRECTUS}${targets}/${targetId}`, admin);
      expect(original.status(), 'unlink preserves the referenced item').toBe(200);
      expect((await original.json()).data).toMatchObject({ status: 'published', [fixture.titleKey]: title });
      console.log(JSON.stringify({ fixture: fixture.target, phase: 'native unlink removes only the junction' }));
    } finally {
      if (sectionId) {
        try {
          fixtures.unshift(...(await rows()).map(({ id }) => `${junction}/${id}`));
        } catch (error) {
          expect.soft(error, 'locate native junction fixtures for cleanup').toBeUndefined();
        }
      }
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
}

test('Editor can remove a draft FAQ link and Publisher can remove a published link without deleting FAQ records', async ({ request }) => {
  const admin = await login(request, process.env.DIRECTUS_ADMIN_EMAIL, process.env.DIRECTUS_ADMIN_PASSWORD);
  const fixtures = new Set();
  const marker = randomUUID().slice(0, 12);

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
    expect(response.status(), `create ${path}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    const item = { id, path: `${path}/${id}` };
    fixtures.add(item.path);
    return item;
  }

  async function staff(role, roleId) {
    const email = `e2e-${role}-${marker}@example.com`;
    const password = randomBytes(24).toString('base64url');
    const user = await create('/users', { email, password, role: roleId, provider: 'default', status: 'active' });
    const auth = await login(request, email, password);
    const me = await request.get(`${DIRECTUS}/users/me`, { ...auth, params: { fields: 'id,role' } });
    expect(me.status()).toBe(200);
    expect((await me.json()).data).toMatchObject({ id: user.id, role: roleId });
    return auth;
  }

  async function remove(item, auth, status) {
    const response = await request.delete(`${DIRECTUS}${item.path}`, auth);
    if (response.status() === 204) fixtures.delete(item.path);
    expect(response.status(), `remove ${item.path}`).toBe(status);
  }

  async function read(item) {
    const response = await request.get(`${DIRECTUS}${item.path}`, admin);
    expect(response.status(), `read original ${item.path}`).toBe(200);
    return (await response.json()).data;
  }

  try {
    const editor = await staff('editor', '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10002');
    const publisher = await staff('publisher', '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10003');
    const delivery = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'delivery' }, status: { _eq: 'published' } }) },
    });
    expect(delivery.status()).toBe(200);
    const [page] = (await delivery.json()).data;
    expect(page?.id).toBeTruthy();
    const markerName = `e2e-m2m-auth-${marker}`;
    const section = await create('/items/page_sections', {
      page: page.id, status: 'draft', section_type: 'faq', anchor_id: markerName, internal_name: markerName,
    });
    const first = await create('/items/faq', { status: 'published', question: `E2E source ${marker}`, answer: 'First fixture' });
    const second = await create('/items/faq', { status: 'published', question: `E2E other ${marker}`, answer: 'Other fixture' });
    const published = await create('/items/page_section_faqs', { status: 'published', page_section: section.id, faq: first.id, sort: 1 });
    const draft = await create('/items/page_section_faqs', { status: 'draft', page_section: section.id, faq: second.id, sort: 2 });
    const other = await create('/items/page_section_faqs', { status: 'published', page_section: section.id, faq: second.id, sort: 3 });

    await remove(published, editor, 403);
    expect(await read(published)).toMatchObject({ status: 'published', faq: first.id });
    await remove(draft, editor, 204);
    await remove(published, publisher, 204);
    await remove(first, publisher, 403);
    expect(await read(first)).toMatchObject({ status: 'published' });
    expect(await read(second)).toMatchObject({ status: 'published' });
    expect(await read(other)).toMatchObject({ status: 'published', faq: second.id });
    console.log(JSON.stringify({ marker, editorPublishedUnlink: 403, editorDraftUnlink: 204,
      publisherPublishedUnlink: 204, publisherSourceDelete: 403, unrelatedLink: 'preserved' }));
  } finally {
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

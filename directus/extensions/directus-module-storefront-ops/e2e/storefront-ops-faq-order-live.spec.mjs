import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const LINKS = '/items/page_section_faqs';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off', screenshot: 'off' });

test('native FAQ child drag order persists through Java and storefront', async ({ request, page }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
  expect(login.status(), 'API login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const fixtures = [];
  const marker = randomUUID().slice(0, 12);
  const anchor = `e2e-faq-order-${marker}`;
  const first = `E2E first question ${marker}`;
  const second = `E2E second question ${marker}`;
  const storePath = `${STOREFRONT}/info/delivery`;

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
    expect(response.status(), `create ${path}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    fixtures.unshift(`${path}/${id}`);
    return id;
  }

  async function javaOrder() {
    const response = await request.get(`${JAVA}/content/pages/delivery`, OPTIONS);
    expect(response.status(), 'Java delivery page').toBe(200);
    const section = (await response.json()).sections.find((item) => item.anchorId === anchor);
    return section?.faqs.map((item) => item.question);
  }

  try {
    const delivery = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'delivery' }, status: { _eq: 'published' } }) },
    });
    expect(delivery.status()).toBe(200);
    const [existingPage] = (await delivery.json()).data;
    expect(existingPage?.id).toBeTruthy();
    const section = await create('/items/page_sections', {
      page: existingPage.id, status: 'published', title: `E2E FAQ order ${marker}`,
      section_type: 'faq', anchor_id: anchor, internal_name: anchor, sort: 953,
    });
    const faqIds = [];
    for (const [index, question] of [first, second].entries()) {
      const faq = await create('/items/faq', { status: 'published', question, answer: `<p>Answer ${index + 1}</p>` });
      faqIds.push(faq);
      await create(LINKS, { status: 'published', page_section: section, faq, sort: index + 1 });
    }

    await page.context().route('**/*', (route) =>
      [DIRECTUS, JAVA, STOREFRONT].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort()
    );
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await expect.poll(javaOrder).toEqual([first, second]);
    const summaries = page.locator(`#${anchor} summary > span:first-child`);
    expect((await page.goto(storePath)).status(), 'mapped storefront page before reorder').toBe(200);
    await expect(summaries).toHaveText([first, second]);
    console.log(JSON.stringify({ anchor, before: [first, second] }));

    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/login'));
    await page.goto(`${DIRECTUS}/admin/content/page_sections/${section}`);

    const junctionList = page.locator('.field[data-field="faqs"]');
    const handles = junctionList.locator('[data-icon="drag_handle"]');
    await expect(handles).toHaveCount(2);
    const firstRow = junctionList.getByRole('button', { name: new RegExp(first) });
    const secondHandle = junctionList.getByRole('button', { name: new RegExp(second) })
      .locator('[data-icon="drag_handle"]');
    await secondHandle.hover();
    await expect(firstRow).toBeInViewport();
    const target = await firstRow.boundingBox();
    expect(target, 'first FAQ junction row is visible').toBeTruthy();
    await page.mouse.down();
    await page.mouse.move(target.x + 30, target.y + 5, { steps: 12 });
    await page.mouse.move(target.x + 31, target.y + 5);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    await page.mouse.up();
    const faqRows = junctionList.getByRole('button', { name: /drag_handle E2E/ });
    await expect(faqRows.first()).toContainText(second);
    const [saved] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'PATCH' && response.url() === `${DIRECTUS}/items/page_sections/${section}`,
      ),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(saved.status(), 'native FAQ relation reorder save').toBe(200);

    const ordered = await request.get(`${DIRECTUS}${LINKS}`, {
      ...admin, params: { filter: JSON.stringify({ page_section: { _eq: section } }), sort: 'sort' },
    });
    expect(ordered.status(), 'Directus FAQ junction order').toBe(200);
    expect((await ordered.json()).data.map((row) => row.faq)).toEqual([...faqIds].reverse());
    await expect.poll(javaOrder).toEqual([second, first]);
    expect((await page.goto(storePath)).status(), 'mapped storefront page after reorder').toBe(200);
    await expect(summaries).toHaveText([second, first]);
    console.log(JSON.stringify({ anchor, after: [second, first], storefront: 'delivery', junctionSort: 'saved' }));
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

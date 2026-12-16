import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const sidecar = process.env.CMS_DYNAMIC_EDITORIAL_SIDECAR === '1';
const JAVA = `http://127.0.0.1:${sidecar ? '18093' : '18080'}`;
const STORE = `http://localhost:${sidecar ? '13093' : '13081'}`;
const origins = new Set([DIRECTUS, JAVA, STORE]);
const options = { timeout: 8000, maxRedirects: 0 };

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_DYNAMIC_EDITORIAL_AUDIT !== '1',
  'Use the isolated stack for the native page path audit.');
test.use({ actionTimeout: 10000, trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

test('native published page reaches its exact authored storefront path', async ({ browser, page, request }) => {
  test.setTimeout(120_000);
  const bindings = execFileSync('docker', ['port', 'eshop-cms-functional-directus-1', '8055/tcp'], { encoding: 'utf8' });
  expect(bindings.trim()).toBe('127.0.0.1:18555');
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Isolated Directus admin credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...options, data: { email, password, mode: 'json' } });
  expect(login.status(), 'Directus administrative login').toBe(200);
  const admin = { ...options, headers: { Authorization: `Bearer ${(await login.json()).data.access_token}` } };
  const cleanups = [];

  async function create(collection, data) {
    const url = `${DIRECTUS}/items/${collection}`;
    const response = await request.post(url, { ...admin, data });
    expect(response.status(), `create ${collection}`).toBe(200);
    const item = (await response.json()).data;
    cleanups.unshift(`${url}/${item.id}`);
    return item.id;
  }

  const marker = randomUUID().slice(0, 12);
  const slug = `audit-dynamic-${marker}`;
  const originalPath = `/info/уход-${marker}`;
  const newPath = `/editorial-${marker}/guide/`;
  const title = `Synthetic editorial ${marker}`;
  const body = `Synthetic editorial text ${marker}`;
  const navLabel = `Synthetic guide ${marker}`;
  const publicUrl = (path) => new URL(path, STORE).href;
  const lookup = (path) => request.get(`${JAVA}/content/editorial-page`, { ...options, params: { path } });
  const document = (path) => request.get(publicUrl(path), options);
  const auditSitemap = process.env.CMS_EDITORIAL_SITEMAP_AUDIT === '1';
  async function expectSitemapPath(path, included) {
    if (!auditSitemap) return;
    const response = await request.get(`${STORE}/sitemap.xml`, options);
    expect(response.status(), 'public sitemap').toBe(200);
    expect(response.headers()['content-type']).toContain('application/xml');
    const exactEntry = `<loc>${publicUrl(path)}</loc>`;
    expect((await response.text()).includes(exactEntry), `sitemap membership of ${path}`).toBe(included);
  }
  const routeLocally = (route) => origins.has(new URL(route.request().url()).origin)
    ? route.continue() : route.abort();
  const withoutJs = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });

  try {
    await page.context().route('**/*', routeLocally);
    await withoutJs.route('**/*', routeLocally);
    const id = await create('page', { slug, path: originalPath, status: 'draft', title, summary: 'Synthetic summary' });
    await create('page_sections', {
      page: id, internal_name: slug, status: 'published', section_type: 'rich_text', title, body: `<p>${body}</p>`, sort: 1,
    });
    expect((await lookup(originalPath)).status(), 'Java must hide the draft path').toBe(404);
    expect((await document(originalPath)).status(), 'storefront must hide the draft path').toBe(404);
    await expectSitemapPath('/catalog', true);
    await expectSitemapPath(originalPath, false);

    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));

    const itemPath = `/items/page/${id}`;
    const editPage = () => page.goto(`${DIRECTUS}/admin/content/page/${id}`);
    async function save() {
      const [response] = await Promise.all([
        page.waitForResponse((result) => result.request().method() === 'PATCH'
          && new URL(result.url()).pathname === itemPath, { timeout: 10000 }),
        page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
      ]);
      expect(response.status(), 'native page save').toBe(200);
      return (await response.json()).data;
    }
    async function selectStatus(label) {
      await page.locator('.field[data-field="status"] .v-select').click();
      await page.getByText(label, { exact: true }).click();
      return save();
    }

    await editPage();
    expect(await selectStatus('Опубликовано')).toMatchObject({ status: 'published', path: originalPath });
    const ssrPage = await withoutJs.newPage();
    expect((await ssrPage.goto(publicUrl(originalPath))).status(), 'published exact path renders as a document').toBe(200);
    await expect(ssrPage.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(ssrPage.getByText(body, { exact: true })).toBeVisible();
    const canonical = await ssrPage.locator('link[rel=canonical]').getAttribute('href');
    expect(new URL(canonical, STORE).href).toBe(publicUrl(originalPath));
    const resolved = await lookup(originalPath);
    expect(resolved.status()).toBe(200);
    expect(await resolved.json()).toMatchObject({ slug, path: originalPath, title });
    expect((await document(`/info/${slug}`)).status(), 'the slug is distinct from the authored path').toBe(404);
    await expectSitemapPath(originalPath, true);
    if (auditSitemap) {
      async function changeRobots(label, robots) {
        await page.setViewportSize({ width: 1440, height: 1400 });
        await editPage();
        await page.locator('.field[data-field="robots"] .v-select .input').click();
        await page.getByText(label, { exact: true }).click();
        expect(await save()).toMatchObject({ robots });
      }
      await changeRobots('Не индексировать, переходить по ссылкам', 'noindex,follow');
      expect((await ssrPage.reload()).status(), 'noindex keeps the page available').toBe(200);
      await expect(ssrPage.locator('meta[name=robots]')).toHaveAttribute('content', 'noindex,follow');
      await expectSitemapPath(originalPath, false);
      await changeRobots('Индексировать и переходить по ссылкам', 'index,follow');
      await expectSitemapPath(originalPath, true);
    }

    const nav = await request.get(`${DIRECTUS}/items/navigation`, {
      ...admin, params: { fields: 'id', filter: JSON.stringify({ placement: { _eq: 'header' }, status: { _eq: 'published' } }), limit: 1 },
    });
    expect(nav.status()).toBe(200);
    const [header] = (await nav.json()).data;
    expect(header?.id).toBeTruthy();
    await create('navigation_items', { navigation: header.id, page: id, label: navLabel, url: null, status: 'published', sort: 9000 });
    const shopper = await page.context().newPage();
    expect((await shopper.goto(`${STORE}/info/delivery`)).status()).toBe(200);
    const link = shopper.getByRole('navigation', { name: 'Сервис магазина' }).getByRole('link', { name: navLabel, exact: true });
    await expect(link).toBeVisible();
    const documentRequests = [];
    shopper.on('request', (pending) => {
      if (pending.resourceType() === 'document') documentRequests.push(pending.url());
    });
    await link.click();
    await expect(shopper).toHaveURL(publicUrl(originalPath));
    await expect(shopper.getByText(body, { exact: true })).toBeVisible();
    expect(documentRequests, 'the native navigation item uses the client router').toEqual([]);

    await editPage();
    await page.locator('.field[data-field="path"] input').fill(newPath);
    expect(await save()).toMatchObject({ path: newPath });
    expect((await document(originalPath)).status(), 'the renamed path responds with 404').toBe(404);
    expect((await document(newPath)).status(), 'the new exact path is public').toBe(200);
    await expectSitemapPath(originalPath, false);
    await expectSitemapPath(newPath, true);

    const duplicate = await create('page', {
      slug: `${slug}-duplicate`, path: newPath, title: `${title} duplicate`, status: 'published', robots: 'noindex,follow',
    });
    expect((await lookup(newPath)).status(), 'ambiguous paths fail closed in Java').toBe(404);
    expect((await document(newPath)).status(), 'ambiguous paths fail closed on the storefront').toBe(404);
    await expectSitemapPath(newPath, false);
    const duplicateUrl = `${DIRECTUS}/items/page/${duplicate}`;
    expect((await request.delete(duplicateUrl, admin)).status()).toBe(204);
    cleanups.splice(cleanups.indexOf(duplicateUrl), 1);
    expect((await document(newPath)).status()).toBe(200);
    await expectSitemapPath(newPath, true);

    await create('page', { slug: `${slug}-reserved`, path: '/checkout', title: `${title} reserved`, status: 'published' });
    const checkout = await document('/checkout');
    expect(checkout.status()).toBe(200);
    expect(await checkout.text()).not.toContain(`${title} reserved`);
    await expectSitemapPath('/checkout', false);

    await editPage();
    expect(await selectStatus('Черновик')).toMatchObject({ status: 'draft' });
    expect((await lookup(newPath)).status()).toBe(404);
    expect((await document(newPath)).status()).toBe(404);
    await expectSitemapPath(newPath, false);
  } finally {
    const rejected = [];
    for (const url of cleanups) {
      try {
        const response = await request.delete(url, admin);
        if (response.status() !== 204) rejected.push(`${new URL(url).pathname}: ${response.status()}`);
      } catch (error) {
        rejected.push(`${new URL(url).pathname}: ${error.message}`);
      }
    }
    await withoutJs.close();
    expect(rejected, 'synthetic editorial fixture cleanup').toEqual([]);
  }
});

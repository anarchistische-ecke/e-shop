import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const ORIGINS = new Set([DIRECTUS, JAVA, STOREFRONT]);
const CONTAINER = 'eshop-cms-functional-directus-1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');

test.skip(
  process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_MEDIA_POLICY_PROOF !== '1',
  'Run the publication and revocation proof on the disposable audit stack.',
);
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

test('native publication media for default OG, page SEO, and section items with optimistic restore', async ({ request, browser }) => {
  const docker = (args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  expect(docker(['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', CONTAINER]))
    .toBe('eshop-cms-functional');
  expect(docker(['port', CONTAINER, '8055/tcp'])).toBe('127.0.0.1:18555');

  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Isolated Directus admin credentials are required').toBe(true);
  const options = { maxRedirects: 0, timeout: 8_000 };
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...options, data: { email, password, mode: 'json' } });
  expect(login.status(), 'Directus administrative login').toBe(200);
  const headers = { Authorization: `Bearer ${(await login.json()).data.access_token}` };
  const cleanups = [];

  async function admin(method, path, status, params = {}) {
    const response = await request.fetch(`${DIRECTUS}${path}`, { ...options, ...params, method, headers });
    expect(response.status(), `${method} ${path}`).toBe(status);
    if (status !== 204) return (await response.json()).data;
  }
  async function create(path, params) {
    const item = await admin('POST', path, 200, params);
    cleanups.unshift(`${path}/${item.id}`);
    return item;
  }
  async function verifyPng(response) {
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('image/png');
    expect((await response.body()).equals(PNG), 'Returned the exact synthetic PNG').toBe(true);
  }
  async function upload(name) {
    const file = await create('/files', {
      multipart: { file: { name: `${name}.png`, mimeType: 'image/png', buffer: PNG } },
    });
    return file.id;
  }

  const slug = `audit-page-og-${randomUUID().slice(0, 12)}`;
  const sitePath = '/items/site_settings';
  const siteFields = { params: { fields: 'status,default_og_image' } };
  const pagePath = '/items/page';
  const sectionPath = '/items/page_sections';
  const itemPath = '/items/page_section_items';
  const gateway = (id) => `${DIRECTUS}/storefront-ops-bridge/published-media/${id}`;
  const readAsset = (id) => request.get(gateway(id), options);
  const readPage = () => request.get(`${JAVA}/content/pages/${slug}`, options);
  async function denied(id) {
    const response = await readAsset(id);
    expect(response.status()).toBe(404);
    expect(response.headers()['cache-control']).toBe('no-store');
  }

  const initial = await admin('GET', sitePath, 200, siteFields);
  expect(initial.status).toBe('published');
  const delivery = await admin('GET', pagePath, 200, { params: {
    filter: JSON.stringify({ slug: { _eq: 'delivery' }, status: { _eq: 'published' } }),
    fields: 'seo_image',
  } });
  expect(delivery).toEqual([{ seo_image: null }]);

  const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
  let ogFile;
  try {
    await context.route('**/*', (route) =>
      ORIGINS.has(new URL(route.request().url()).origin) ? route.continue() : route.abort()
    );
    ogFile = await upload(`${slug}-site`);
    await denied(ogFile);
    await admin('PATCH', sitePath, 200, { data: { default_og_image: ogFile } });
    await expect.poll(async () => {
      const facade = await request.get(`${JAVA}/content/site-settings`, options);
      return facade.ok() ? (await facade.json()).defaultOgImage?.url : null;
    }).toBe(gateway(ogFile));
    const storefront = await context.newPage();
    expect((await storefront.goto(`${STOREFRONT}/info/delivery`)).status()).toBe(200);
    await expect(storefront.locator('meta[property="og:image"]')).toHaveAttribute('content', gateway(ogFile));
    await verifyPng(await readAsset(ogFile));

    const pageFile = await upload(`${slug}-page`);
    const itemFile = await upload(`${slug}-item`);
    const page = await create(pagePath, { data: {
      slug, title: slug, path: `/info/${slug}`, status: 'draft', seo_image: pageFile,
    } });
    const section = await create(sectionPath, { data: {
      page: page.id, status: 'published', section_type: 'feature_cards', internal_name: slug, title: slug,
    } });
    const item = await create(itemPath, { data: {
      page_section: section.id, title: slug, status: 'published', image: itemFile,
    } });
    expect((await readPage()).status()).toBe(404);
    await denied(pageFile);
    await denied(itemFile);

    await admin('PATCH', `${pagePath}/${page.id}`, 200, { data: { status: 'published' } });
    const response = await readPage();
    expect(response.status()).toBe(200);
    const facade = await response.json();
    expect(facade.seoImage.url).toBe(gateway(pageFile));
    expect(facade.sections[0].items[0].image.url).toBe(gateway(itemFile));
    for (const id of [ogFile, pageFile, itemFile]) {
      await verifyPng(await readAsset(id));
      expect((await request.get(`${DIRECTUS}/assets/${id}`, options)).status()).toBe(403);
    }

    await admin('PATCH', `${sectionPath}/${section.id}`, 200, { data: { status: 'draft' } });
    await denied(itemFile);
    await verifyPng(await readAsset(pageFile));
    await admin('PATCH', `${sectionPath}/${section.id}`, 200, { data: { status: 'published' } });
    await verifyPng(await readAsset(itemFile));
    await admin('PATCH', `${itemPath}/${item.id}`, 200, { data: { status: 'draft' } });
    await denied(itemFile);
    await admin('PATCH', `${itemPath}/${item.id}`, 200, { data: { status: 'published' } });
    await admin('PATCH', `${pagePath}/${page.id}`, 200, { data: { status: 'draft' } });
    await denied(pageFile);
    await denied(itemFile);
  } finally {
    try {
      if (ogFile) {
        const latest = await admin('GET', sitePath, 200, siteFields);
        if (latest.default_og_image === ogFile) {
          await admin('PATCH', sitePath, 200, { data: { default_og_image: initial.default_og_image } });
        }
        await denied(ogFile);
      }
    } catch (error) {
      expect.soft(error, 'Restore isolated site default OG').toBeUndefined();
    } finally {
      for (const path of cleanups) {
        try {
          const removed = await request.delete(`${DIRECTUS}${path}`, { ...options, headers });
          expect.soft(removed.status(), `remove synthetic fixture ${path}`).toBe(204);
        } catch (error) {
          expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
        }
      }
      await context.close();
    }
  }
});

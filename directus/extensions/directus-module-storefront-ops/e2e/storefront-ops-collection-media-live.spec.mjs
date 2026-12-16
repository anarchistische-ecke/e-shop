import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const CONTAINER = 'eshop-cms-functional-directus-1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');
const OPTIONS = { maxRedirects: 0, timeout: 8_000 };

test.skip(
  process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_MEDIA_POLICY_PROOF !== '1',
  'Run the publication and revocation proof on the disposable audit stack.',
);
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

async function openFixtures(request) {
  const docker = (args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  expect(docker(['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', CONTAINER]))
    .toBe('eshop-cms-functional');
  expect(docker(['port', CONTAINER, '8055/tcp'])).toBe('127.0.0.1:18555');

  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Isolated Directus admin credentials are required').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, {
    ...OPTIONS, data: { email, password, mode: 'json' },
  });
  expect(login.status()).toBe(200);
  const headers = { Authorization: `Bearer ${(await login.json()).data.access_token}` };
  const cleanups = [];

  async function admin(method, path, status, params = {}) {
    const response = await request.fetch(`${DIRECTUS}${path}`, { ...OPTIONS, ...params, method, headers });
    expect(response.status(), `${method} ${path}`).toBe(status);
    if (status !== 204) return (await response.json()).data;
  }

  async function create(path, params) {
    const item = await admin('POST', path, 200, params);
    cleanups.unshift(`${path}/${item.id}`);
    return item;
  }

  async function cleanup() {
    for (const path of cleanups) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, { ...OPTIONS, headers });
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }

  return { admin, create, cleanup };
}

test('collection media publication and revocation proof', async ({ request, browser }) => {
  const { admin, create, cleanup } = await openFixtures(request);
  const key = `audit-collection-media-${randomUUID().slice(0, 12)}`;
  const facadeUrl = `${JAVA}/content/collections/${key}`;
  try {
    const files = [];
    for (const kind of ['seo', 'hero', 'mobile']) {
      const file = await create('/files', {
        multipart: { file: { name: `${key}-${kind}.png`, mimeType: 'image/png', buffer: PNG } },
      });
      files.push(file.id);
    }
    const [seoId, heroId, mobileId] = files;
    const collection = await create('/items/storefront_collection', {
      data: {
        key, title: `Media audit ${key}`, status: 'draft', mode: 'manual',
        seo_image: seoId, hero_image: heroId, hero_mobile_image: mobileId,
      },
    });
    const collectionPath = `/items/storefront_collection/${collection.id}`;
    const publicUrls = files.map((id) => `${DIRECTUS}/storefront-ops-bridge/published-media/${id}`);

    async function verifyDenied() {
      for (const url of publicUrls) {
        for (const method of ['GET', 'HEAD']) {
          const denied = await request.fetch(url, { ...OPTIONS, method });
          expect(denied.status()).toBe(404);
          expect(denied.headers()['cache-control']).toBe('no-store');
        }
      }
    }

    await verifyDenied();
    expect((await request.get(facadeUrl, OPTIONS)).status()).toBe(404);
    await admin('PATCH', collectionPath, 200, { data: { status: 'published' } });

    await expect.poll(async () => (await request.get(facadeUrl, OPTIONS)).status()).toBe(200);
    const facade = await (await request.get(facadeUrl, OPTIONS)).json();
    expect([facade.seoImage.url, facade.hero.image.url, facade.hero.mobileImage.url]).toEqual(publicUrls);

    const context = await browser.newContext({ serviceWorkers: 'block' });
    try {
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === DIRECTUS ? route.continue() : route.abort()
      );
      const page = await context.newPage();
      for (const url of publicUrls) {
        const response = await page.goto(url);
        expect(response?.status()).toBe(200);
        expect(await page.locator('img').evaluate((image) => image.naturalWidth)).toBe(24);

        const original = await request.get(url, OPTIONS);
        expect(original.status()).toBe(200);
        expect(original.headers()['content-type']).toBe('image/png');
        expect(original.headers()['cache-control']).toBe('no-store');
        expect((await original.body()).equals(PNG)).toBe(true);

        const head = await request.head(url, OPTIONS);
        expect(head.status()).toBe(200);
        expect(head.headers()['content-length']).toBe(String(PNG.length));
        expect((await head.body()).length).toBe(0);
      }
    } finally {
      await context.close();
    }

    for (const id of files) {
      expect((await request.get(`${DIRECTUS}/assets/${id}`, OPTIONS)).status()).toBe(403);
    }
    await admin('PATCH', collectionPath, 200, { data: { status: 'draft' } });
    await verifyDenied();
  } finally {
    await cleanup();
  }
});

test('SSR collection rail introduces authored desktop and mobile images', async ({ request, browser }) => {
  test.skip(process.env.CMS_COLLECTION_RAIL_SSR !== '1', 'Run with the isolated patched SSR at localhost:13085.');
  const { admin, create, cleanup } = await openFixtures(request);
  const storefront = 'http://localhost:13085';
  try {
    const [delivery] = await admin('GET', '/items/page', 200, { params: {
      filter: JSON.stringify({ slug: { _eq: 'delivery' }, status: { _eq: 'published' } }),
      fields: 'id',
    } });
    expect(delivery?.id).toBeTruthy();
    const products = await request.get(`${JAVA}/products?size=6`, OPTIONS);
    expect(products.status()).toBe(200);
    const product = (await products.json()).find((item) => item.slug && item.variants?.length > 0);
    expect(product?.slug).toBeTruthy();

    const key = `audit-collection-media-rail-${randomUUID().slice(0, 12)}`;
    const alt = `Synthetic rail image ${key}`;
    const files = [];
    for (const kind of ['desktop', 'mobile', 'seo']) {
      const file = await create('/files', {
        multipart: { file: { name: `${key}-${kind}.png`, mimeType: 'image/png', buffer: PNG } },
      });
      files.push(file.id);
    }
    const [desktop, mobile, seo] = files;
    const collection = await create('/items/storefront_collection', { data: {
      key, title: `Collection ${key}`, status: 'published', mode: 'manual', hero_title: `Hero ${key}`,
      hero_image: desktop, hero_mobile_image: mobile, hero_image_alt: alt, seo_image: seo,
    } });
    await create('/items/storefront_collection_item', { data: {
      status: 'published', storefront_collection: collection.id, entity_kind: 'product',
      product_key: product.slug, behavior: 'pin', sort: 1,
    } });
    await create('/items/page_sections', { data: {
      page: delivery.id, status: 'published', internal_name: key, section_type: 'collection_rail',
      title: key, anchor_id: key, storefront_collection: collection.id, sort: 903,
    } });

    await expect.poll(async () => {
      const response = await request.get(`${JAVA}/content/pages/delivery`, OPTIONS);
      if (!response.ok()) return null;
      return (await response.json()).sections.find((section) => section.anchorId === key)?.storefrontCollectionKey;
    }).toBe(key);
    const collectionResponse = await request.get(`${JAVA}/content/collections/${key}`, OPTIONS);
    expect(collectionResponse.status()).toBe(200);
    const [entry] = (await collectionResponse.json()).items;
    expect(entry?.entityKey).toBe(product.slug);

    const gateway = (id) => `${DIRECTUS}/storefront-ops-bridge/published-media/${id}`;
    for (const [width, id] of [[1280, desktop], [390, mobile]]) {
      const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: 900 } });
      try {
        await context.route('**/*', (route) =>
          [DIRECTUS, storefront].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort()
        );
        const page = await context.newPage();
        expect((await page.goto(`${storefront}/info/delivery`, { waitUntil: 'domcontentloaded' })).status()).toBe(200);
        const rail = page.locator(`#${key}`);
        const image = rail.getByRole('img', { name: alt, exact: true });
        await image.scrollIntoViewIfNeeded();
        await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBe(24);
        expect(await image.evaluate((img) => img.currentSrc)).toBe(gateway(id));
        expect((await (await request.get(gateway(id), OPTIONS)).body()).equals(PNG)).toBe(true);
        await expect(rail.locator(`a[href="${entry.href}"]`)).toBeVisible();
        const og = await page.locator('meta[property="og:image"]').evaluateAll((tags) => tags.map((tag) => tag.content));
        expect(og).not.toContain(gateway(seo));
      } finally {
        await context.close();
      }
    }
  } finally {
    await cleanup();
  }
});

test('published collection media serves genuine AVIF and blocks mislabeled PNG', async ({ request, browser }) => {
  test.skip(process.env.CMS_MEDIA_AVIF_PROOF !== '1', 'Run the AVIF proof on the disposable audit stack.');
  const avif = Buffer.from(
    'AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAD6AAEAAAAAAAAAHgAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGF2MDEAAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAABgAAAAQAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAmbWRhdBIACgg4EO/sICGg0jIQGAAAAEARP5FpDu60XsU9YA==',
    'base64',
  );
  const { admin, create, cleanup } = await openFixtures(request);
  const marker = `audit-collection-media-avif-${randomUUID().slice(0, 12)}`;
  const gateway = (id) => `${DIRECTUS}/storefront-ops-bridge/published-media/${id}`;
  try {
    const original = await create('/files', { multipart: {
      file: { name: `${marker}.avif`, mimeType: 'image/avif', buffer: avif },
    } });
    expect(original.type).toBe('image/avif');
    const disguised = await create('/files', { multipart: {
      file: { name: `${marker}.png`, mimeType: 'image/png', buffer: PNG },
    } });
    const mislabeled = await admin('PATCH', `/files/${disguised.id}`, 200, { data: { type: 'image/avif' } });
    expect(mislabeled.type).toBe('image/avif');

    const collection = await create('/items/storefront_collection', { data: {
      key: marker, title: marker, status: 'published', mode: 'manual',
      hero_image: original.id, hero_mobile_image: disguised.id,
    } });
    const url = gateway(original.id);
    const get = await request.get(url, OPTIONS);
    expect(get.status()).toBe(200);
    expect(get.headers()['content-type']).toBe('image/avif');
    expect(get.headers()['cache-control']).toBe('no-store');
    expect((await get.body()).equals(avif)).toBe(true);
    const head = await request.head(url, OPTIONS);
    expect(head.status()).toBe(200);
    expect(head.headers()['content-type']).toBe('image/avif');
    expect(head.headers()['cache-control']).toBe('no-store');
    expect((await head.body()).length).toBe(0);
    expect((await request.get(`${DIRECTUS}/assets/${original.id}`, OPTIONS)).status()).toBe(403);

    async function denied(id) {
      for (const method of ['GET', 'HEAD']) {
        const response = await request.fetch(gateway(id), { ...OPTIONS, method });
        expect(response.status()).toBe(404);
        expect(response.headers()['cache-control']).toBe('no-store');
      }
    }

    await denied(disguised.id);
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
    try {
      await context.route('**/*', (route) =>
        new URL(route.request().url()).origin === DIRECTUS ? route.continue() : route.abort()
      );
      const page = await context.newPage();
      expect((await page.goto(url)).status()).toBe(200);
      await expect.poll(() => page.locator('img').evaluate((image) => image.naturalWidth)).toBe(24);
    } finally {
      await context.close();
    }

    await admin('PATCH', `/items/storefront_collection/${collection.id}`, 200, { data: { status: 'draft' } });
    await denied(original.id);
  } finally {
    await cleanup();
  }
});

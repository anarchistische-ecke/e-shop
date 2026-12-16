import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const CONTAINER = 'eshop-cms-functional-directus-1';
const ORIGINS = new Set([DIRECTUS, JAVA, STOREFRONT]);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');
const OTHER_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIUlEQVR4nGN4++QcVRDDqEFvR8Po7Wg6ejKaRZ6QX4wAAM2Y7q6KPctuAAAAAElFTkSuQmCC', 'base64');

test.skip(
  process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_MEDIA_POLICY_PROOF !== '1',
  'Run the publication and revocation proof on the disposable audit stack.',
);
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

test('native editorial media is public while any published reference remains', async ({ browser, request }) => {
  test.setTimeout(90_000);
  const docker = (args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  expect(docker(['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', CONTAINER]))
    .toBe('eshop-cms-functional');
  expect(docker(['port', CONTAINER, '8055/tcp'])).toBe('127.0.0.1:18555');

  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Isolated Directus admin credentials are required').toBe(true);
  const options = { maxRedirects: 0, timeout: 8_000 };
  const login = await request.post(`${DIRECTUS}/auth/login`, {
    ...options, data: { email, password, mode: 'json' },
  });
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
    cleanups.unshift(() => admin('DELETE', `${path}/${item.id}`, 204));
    return item;
  }

  async function verifyPng(response, expected = PNG) {
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type']).toContain('image/png');
    expect((await response.body()).equals(expected), 'Returned the exact synthetic PNG').toBe(true);
  }

  const get = (url) => request.get(url, options);
  const assetUrl = (file) => `${DIRECTUS}/assets/${file.id}`;
  const publishedUrl = (file) => `${DIRECTUS}/storefront-ops-bridge/published-media/${file.id}`;
  const marker = `audit-pubmedia-${randomUUID().slice(0, 12)}`;
  const storePath = `${STOREFRONT}/info/delivery`;
  const facadePath = `${JAVA}/content/pages/delivery`;
  const anchor = `${marker}-main`;
  const alt = `Synthetic editorial image ${marker}`;
  const ssr = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });

  async function denied(file) {
    for (const method of ['GET', 'HEAD']) {
      const response = await request.fetch(publishedUrl(file), { ...options, method });
      expect(response.status(), `${method} publication denial for ${file.filename_download}`).toBe(404);
      expect(response.headers()['cache-control']).toBe('no-store');
    }
    expect((await get(assetUrl(file))).status(), 'Unauthenticated native file read').toBe(403);
  }

  try {
    await ssr.route('**/*', (route) =>
      ORIGINS.has(new URL(route.request().url()).origin) ? route.continue() : route.abort()
    );
    const folder = await create('/folders', { data: { name: marker } });
    const files = [];
    for (const kind of ['main', 'wrong-parent', 'unrelated-a', 'unrelated-b']) {
      const buffer = kind === 'main' ? PNG : OTHER_PNG;
      const file = await create('/files', {
        multipart: {
          folder: folder.id,
          file: { name: `${marker}-${kind}.png`, mimeType: 'image/png', buffer },
        },
      });
      expect(file.folder).toBe(folder.id);
      await verifyPng(await request.get(assetUrl(file), { ...options, headers }), buffer);
      await denied(file);
      files.push(file);
    }
    expect(new Set(files.map(({ id }) => id)).size).toBe(4);
    const [main, wrongParent, unrelatedA, unrelatedB] = files;

    const [publishedPage] = await admin('GET', '/items/page', 200, {
      params: { filter: JSON.stringify({ slug: { _eq: 'delivery' }, status: { _eq: 'published' } }), fields: 'id' },
    });
    expect(publishedPage?.id).toBeTruthy();
    const draftPage = await create('/items/page', {
      data: { title: marker, slug: marker, path: `/info/${marker}`, status: 'draft' },
    });

    function createHero(parentId, status, anchorId, file) {
      return create('/items/page_sections', {
        data: {
          page: parentId, status, section_type: 'hero', sort: 982, title: anchorId, internal_name: anchorId,
          anchor_id: anchorId, image: file.id, image_alt: alt, layout_variant: 'media_left',
        },
      });
    }
    const changeHero = (id, data) => admin('PATCH', `/items/page_sections/${id}`, 200, { data });

    await createHero(draftPage.id, 'published', `${marker}-wrong-parent`, wrongParent);
    const hero = await createHero(publishedPage.id, 'draft', anchor, main);
    await denied(wrongParent);
    await denied(main);
    expect((await get(`${JAVA}/content/pages/${marker}`)).status(), 'Draft parent is absent from the facade').toBe(404);

    const mainUrl = publishedUrl(main);
    await changeHero(hero.id, { status: 'published' });
    async function readHero() {
      const facade = await get(facadePath);
      expect(facade.status()).toBe(200);
      return (await facade.json()).sections.find(({ anchorId }) => anchorId === anchor);
    }
    await expect.poll(async () => (await readHero())?.image?.url).toBe(mainUrl);
    const original = await get(mainUrl);
    await verifyPng(original);
    expect(original.headers()['cache-control']).toBe('no-store');
    const head = await request.head(mainUrl, options);
    expect(head.status()).toBe(200);
    expect(head.headers()['content-type']).toContain('image/png');
    expect(head.headers()['cache-control']).toBe('no-store');
    expect(await head.body()).toHaveLength(0);
    expect((await get(assetUrl(main))).status()).toBe(403);
    for (const file of [wrongParent, unrelatedA, unrelatedB]) await denied(file);

    const storefront = await ssr.newPage();
    const image = storefront.locator(`#${anchor}`).getByRole('img', { name: alt, exact: true });
    const [loaded] = await Promise.all([
      storefront.waitForResponse((response) => response.url() === mainUrl && response.request().method() === 'GET'),
      (async () => {
        const html = await storefront.goto(storePath, { waitUntil: 'domcontentloaded' });
        expect(html.status()).toBe(200);
        await expect(image).toHaveAttribute('src', mainUrl);
        await image.scrollIntoViewIfNeeded();
      })(),
    ]);
    await verifyPng(loaded);
    await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBe(24);

    const second = await createHero(publishedPage.id, 'published', `${marker}-second`, main);
    await changeHero(hero.id, { image: null });
    await verifyPng(await get(mainUrl));
    expect((await request.head(mainUrl, options)).status(), 'The second published reference still qualifies').toBe(200);
    await expect.poll(async () => (await readHero())?.image ?? null).toBeNull();

    await changeHero(second.id, { image: null });
    await denied(main);
    const conditional = await request.get(mainUrl, {
      ...options, headers: { 'If-None-Match': original.headers().etag ?? '*' },
    });
    expect(conditional.status(), 'Cache revalidation after the final reference is cleared').toBe(404);
    expect(conditional.headers()['cache-control']).toBe('no-store');
    await storefront.reload({ waitUntil: 'domcontentloaded' });
    await expect(image).toHaveCount(0);

    await changeHero(hero.id, { image: main.id });
    await verifyPng(await get(mainUrl));
    const unpublished = await changeHero(hero.id, { status: 'draft' });
    expect(unpublished).toMatchObject({ status: 'draft', image: main.id });
    await denied(main);
    for (const file of [wrongParent, unrelatedA, unrelatedB]) await denied(file);
    console.log(JSON.stringify({ marker, registeredFiles: files.length, publishedReferences: 2 }));
  } finally {
    const cleanupFailures = [];
    for (const cleanup of cleanups) {
      try {
        await cleanup();
      } catch (error) {
        cleanupFailures.push(error);
      }
    }
    await ssr.close();
    if (cleanupFailures.length) throw new AggregateError(cleanupFailures, 'Isolated native-media fixture cleanup failed');
  }
});

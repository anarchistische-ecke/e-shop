import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const PDP_HERO_PROOF = process.env.CMS_PDP_HERO_PROOF === '1';
const STOREFRONT = PDP_HERO_PROOF ? 'http://localhost:13092' : 'http://localhost:13081';
const STORAGE = 'http://127.0.0.1:19000';
const BRIDGE = '/storefront-ops-bridge';
const CONTAINER = 'eshop-cms-functional-directus-1';
const ORIGINS = new Set([DIRECTUS, JAVA, STOREFRONT]);
if (PDP_HERO_PROOF) ORIGINS.add(STORAGE);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');

test.skip(
  process.env.CMS_FUNCTIONAL_AUDIT !== '1' || process.env.CMS_MEDIA_POLICY_PROOF !== '1',
  'Run the catalogue media proof on the disposable audit stack.',
);
test.use({ trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

test('catalogue media depends on a current published overlay and its exact active commerce owner', async ({ browser, request }) => {
  test.setTimeout(90_000);
  const docker = (args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
  expect(docker(['inspect', '-f', '{{index .Config.Labels "com.docker.compose.project"}}', CONTAINER]))
    .toBe('eshop-cms-functional');
  expect(docker(['port', CONTAINER, '8055/tcp'])).toBe('127.0.0.1:18555');

  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Isolated Directus admin credentials are required').toBe(true);
  const options = { timeout: 8_000, maxRedirects: 0 };
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...options, data: { email, password, mode: 'json' } });
  expect(login.status(), 'Directus administrative login').toBe(200);
  const headers = { Authorization: `Bearer ${(await login.json()).data.access_token}` };
  const slug = `audit-overlay-media-${randomUUID().slice(0, 12)}`;
  const cleanups = [];

  async function admin(method, path, status, params = {}) {
    const response = await request.fetch(`${DIRECTUS}${path}`, { ...options, ...params, method, headers });
    expect(response.status(), `${method} ${path}`).toBe(status);
    if (status !== 204) return response.json();
  }

  async function create(path, params, status = 200) {
    const body = await admin('POST', path, status, params);
    const item = body.data ?? body;
    expect(item.id).toBeTruthy();
    cleanups.unshift(() => admin('DELETE', `${path}/${item.id}`, 204));
    return item;
  }

  async function upload(label) {
    const filename = `${slug}-${label}.png`;
    const { id } = await create('/files', {
      multipart: { file: { name: filename, mimeType: 'image/png', buffer: PNG } },
    });
    return id;
  }

  const mediaUrl = (id) => `${DIRECTUS}${BRIDGE}/published-media/${id}`;
  async function uploadGallery(ownerId) {
    const uploads = `${BRIDGE}/media/uploads`;
    const { batchId, items: [upload] } = await admin('POST', uploads, 201, {
      data: {
        targetType: 'PRODUCT', entityId: ownerId,
        files: [{ filename: `${slug}-gallery.png`, contentType: 'image/png', size: PNG.length }],
      },
    });
    expect(upload.uploadMethod).toBe('SINGLE');
    expect(new URL(upload.putUrl).origin).toBe(STORAGE);
    const put = await request.put(upload.putUrl, { ...options, headers: upload.putHeaders, data: PNG });
    expect(put.ok(), 'Store the synthetic gallery original in local MinIO').toBe(true);
    await admin('POST', `${uploads}/${upload.id}/complete`, 202, { data: {} });
    await expect.poll(async () => (await admin('GET', `${uploads}/batches/${batchId}`, 200)).items[0].status)
      .toBe('READY');
    const path = `${BRIDGE}/products/${ownerId}/images`;
    const images = await request.get(`${JAVA}/products/${ownerId}/images`, options);
    expect(images.status(), 'Read the persisted commerce gallery image from Java').toBe(200);
    const [image] = await images.json();
    expect(image?.id).toBeTruthy();
    cleanups.unshift(() => admin('DELETE', `${path}/${image.id}`, 204));
    expect(new URL(image.url).origin).toBe(STORAGE);
    const original = await request.get(image.url, options);
    expect(original.status()).toBe(200);
    expect((await original.body()).equals(PNG)).toBe(true);
    console.log(JSON.stringify({ galleryProduct: ownerId, galleryUpload: upload.id, galleryBatch: batchId }));
    return image;
  }

  async function verifyMedia(url, status) {
    const get = await request.get(url, options);
    expect(get.status(), `GET ${url}`).toBe(status);
    expect(get.headers()['cache-control']).toBe('no-store');
    const head = await request.head(url, options);
    expect(head.status(), `HEAD ${url}`).toBe(status);
    expect(head.headers()['cache-control']).toBe('no-store');
    if (status === 200) {
      expect(get.headers()['content-type']).toContain('image/png');
      expect((await get.body()).equals(PNG), 'Returned the exact synthetic original').toBe(true);
      expect(await head.body()).toHaveLength(0);
    }
  }

  async function fixtures(kind, isActive) {
    const name = `${slug}-${kind}`;
    const path = `${BRIDGE}/${kind === 'category' ? 'categories' : 'products'}`;
    const owner = await create(path, { data: { name, slug, isActive } }, 201);
    if (kind === 'product') {
      await create(`${path}/${owner.id}/variants`, {
        data: { sku: slug, name, amount: 1000, currency: 'RUB', stock: 7 },
      }, 201);
    }
    const ids = [];
    for (const field of ['seo', 'hero', 'hero-mobile', 'block', 'block-mobile', 'block-item']) {
      ids.push(await upload(`${kind}-${field}`));
    }
    const [seo, hero, heroMobile, blockImage, blockMobile, itemImage] = ids;
    const overlay = await create(`/items/${kind}_overlay`, {
      data: {
        [`${kind}_key`]: slug, status: 'published', hero_title: name,
        seo_image: seo, hero_image: hero, hero_mobile_image: heroMobile, hero_image_alt: name,
      },
    });
    const block = await create('/items/catalogue_overlay_block', {
      data: {
        owner_kind: kind, owner_key: slug, block_type: 'hero', title: name,
        internal_name: name, anchor_id: name, status: 'published', image: blockImage, mobile_image: blockMobile,
        image_alt: name, layout_variant: 'media_left',
      },
    });
    await create('/items/catalogue_overlay_block_item', {
      data: { overlay_block: block.id, image: itemImage, title: name, status: 'published' },
    });
    return { owner, ids, name, overlay, setActive: (next) => admin('PUT', `${path}/${owner.id}`, 200, { data: { name, slug, isActive: next } }) };
  }

  async function projection(path, fixture) {
    const response = await request.get(`${JAVA}${path}`, options);
    expect(response.status(), `Published Java response ${path}`).toBe(200);
    const { presentation } = await response.json();
    const [section] = presentation.blocks;
    const urls = [
      presentation.seoImage.url, presentation.hero.image.url, presentation.hero.mobileImage.url,
      section.image.url, section.mobileImage.url, section.items[0].image.url,
    ];
    expect(urls).toEqual(fixture.ids.map(mediaUrl));
    return urls;
  }

  const output = await browser.newContext({
    javaScriptEnabled: false, serviceWorkers: 'block', viewport: { width: 1280, height: 900 },
  });
  try {
    await output.route('**/*', (route) =>
      ORIGINS.has(new URL(route.request().url()).origin) ? route.continue() : route.abort()
    );
    const product = await fixtures('product', true);
    const category = await fixtures('category', false);
    const gallery = PDP_HERO_PROOF ? await uploadGallery(product.owner.id) : null;
    const orphanImage = await upload('orphan');
    const orphanBlock = await create('/items/catalogue_overlay_block', {
      data: {
        owner_kind: 'product', owner_key: `${slug}-missing`, block_type: 'feature_list',
        internal_name: `${slug}-orphan`, status: 'published',
      },
    });
    await create('/items/catalogue_overlay_block_item', {
      data: { overlay_block: orphanBlock.id, image: orphanImage, title: slug, status: 'published' },
    });

    const productUrls = await projection(`/products/${product.owner.id}`, product);
    const categoryUrls = await projection(`/categories/${slug}`, category);
    for (const url of productUrls) await verifyMedia(url, 200);
    for (const url of categoryUrls) await verifyMedia(url, 404);
    await verifyMedia(mediaUrl(orphanImage), 404);
    expect((await request.get(`${DIRECTUS}/assets/${product.ids[1]}`, options)).status()).toBe(403);

    const storefront = await output.newPage();
    const editorialResponses = [];
    storefront.on('response', (response) => {
      if (response.url() === productUrls[1] && response.request().method() === 'GET') {
        editorialResponses.push(response);
      }
    });
    const [imageResponse] = await Promise.all([
      storefront.waitForResponse(
        (response) => response.url() === productUrls[3] && response.request().method() === 'GET',
        { timeout: 10_000 },
      ),
      (async () => {
        const html = await storefront.goto(`${STOREFRONT}/product/${product.owner.id}/${slug}`);
        expect(html.status()).toBe(200);
        await expect(storefront.locator('meta[property="og:image"]')).toHaveAttribute('content', productUrls[0]);
        const hero = storefront.locator(`#${product.name}`).getByRole('img', { name: product.name, exact: true });
        await hero.scrollIntoViewIfNeeded({ timeout: 8_000 });
        await expect.poll(() => hero.evaluate((img) => img.naturalWidth)).toBe(24);
      })(),
    ]);
    expect(imageResponse.status()).toBe(200);
    expect((await imageResponse.body()).equals(PNG)).toBe(true);

    if (PDP_HERO_PROOF) {
      const hero = storefront.locator('#hero');
      await expect(hero.getByRole('heading', { level: 2 })).toHaveText(product.name);
      await expect(hero.getByRole('heading', { level: 1 })).toHaveCount(0);
      await expect(storefront.getByTestId('product-purchase-card').getByRole('heading', { level: 1 }))
        .toHaveText(product.name);
      const picture = hero.locator('picture');
      const editorial = picture.getByRole('img', { name: product.name, exact: true });
      await expect(editorial).toHaveAttribute('src', productUrls[1]);
      await expect(picture.locator('source[media]')).toHaveAttribute('srcset', productUrls[2]);
      await expect.poll(() => editorial.evaluate((image) => image.naturalWidth)).toBe(24);
      const [editorialResponse] = editorialResponses;
      expect(editorialResponse?.status()).toBe(200);
      expect((await editorialResponse.body()).equals(PNG)).toBe(true);

      const galleryCard = storefront.getByTestId('product-gallery-card');
      const commerceImage = galleryCard.locator('img:visible').first();
      await expect(commerceImage).toBeVisible();
      await expect.poll(() => commerceImage.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
      const derivativeUrls = Object.values(gallery.media.sources).flat().map(({ url }) => url);
      expect(derivativeUrls).toContain(await commerceImage.evaluate((image) => image.currentSrc));
      const followsGalleryAndPrecedesBlocks = await hero.evaluate((section, blockId) => {
        const gallery = document.querySelector('[data-testid="product-gallery-card"]');
        const block = document.getElementById(blockId);
        const comesAfter = (left, right) => Boolean(left?.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING);
        return comesAfter(gallery, section) && comesAfter(section, block);
      }, product.name);
      expect(followsGalleryAndPrecedesBlocks).toBe(true);
    }

    const verifier = await request.post(`${JAVA}/internal/directus/content/catalogue-media/owners/active`, {
      ...options, data: { owners: [{ kind: 'product', key: slug }] },
    });
    expect([401, 403]).toContain(verifier.status());
    const anonymousPreview = await request.get(`${JAVA}/content/preview/catalogue/products/${slug}`, options);
    expect([401, 403]).toContain(anonymousPreview.status());
    await admin('GET', `${BRIDGE}/cms-preview/product_overlay/${product.overlay.id}`, 400);

    await category.setActive(true);
    for (const url of categoryUrls) await verifyMedia(url, 200);
    await product.setActive(false);
    for (const url of productUrls) await verifyMedia(url, 404);
    for (const url of categoryUrls) await verifyMedia(url, 200);
    await verifyMedia(mediaUrl(orphanImage), 404);
    console.log(JSON.stringify({ slug, productOverlay: product.overlay.id, categoryOverlay: category.overlay.id }));
  } finally {
    const errors = [];
    for (const cleanup of cleanups) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    await output.close();
    if (errors.length) throw new AggregateError(errors, 'Catalogue overlay fixture cleanup failed');
  }
});

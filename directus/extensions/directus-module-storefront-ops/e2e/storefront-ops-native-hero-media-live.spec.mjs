import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STORE = 'http://localhost:13081';
const ORIGINS = [DIRECTUS, JAVA, STORE];
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const DESKTOP_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');
const MOBILE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIUlEQVR4nGN4++QcVRDDqEFvR8Po7Wg6ejKaRZ6QX4wAAM2Y7q6KPctuAAAAAElFTkSuQmCC', 'base64');

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 1100 },
  screenshot: 'off', trace: 'off', video: 'off', serviceWorkers: 'block' });

function loopback(route) {
  return ORIGINS.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort();
}

test('native hero media reaches Java and responsive SSR, and collection SEO can select a file', async ({ browser, page, request }) => {
  test.setTimeout(90_000);
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
  expect(login.status(), 'isolated admin login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const marker = randomUUID().slice(0, 12);
  const banner = { anchor: `e2e-hero-media-${marker}`, title: `E2E hero media ${marker}`,
    desktopAlt: `E2E hero landscape alt ${marker}`, mobileAlt: `E2E hero mobile alt ${marker}` };
  const cleanups = [];
  const field = (name) => page.locator(`.field[data-field="${name}"]`);
  const storePath = `${STORE}/info/payment`;

  async function create(path, options) {
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, ...options });
    expect(response.status(), `create ${path}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    cleanups.unshift(`${path}/${id}`);
    return id;
  }

  async function saveItem(collection, id) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${DIRECTUS}/items/${collection}/${id}` && response.request().method() === 'PATCH'),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon="check"]') }).click(),
    ]);
    expect(response.status(), `native ${collection} save`).toBe(200);
    return (await response.json()).data;
  }

  async function selectImage(kind, fieldName, bytes) {
    const title = `E2E hero ${kind} ${marker}`;
    const id = await create('/files', {
      multipart: { title, file: { name: `e2e-hero-${kind}-${marker}.png`, mimeType: 'image/png', buffer: bytes } },
    });
    await field(fieldName).getByRole('button', { name: 'folder_open', exact: true }).click();
    const drawer = page.locator('#dialog-outlet');
    await drawer.getByRole('button', { name: 'search', exact: true }).click();
    await drawer.getByRole('searchbox').fill(title);
    await drawer.getByText(title, { exact: true }).click();
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    await expect(field(fieldName).getByText(title, { exact: true })).toBeVisible();
    return id;
  }

  try {
    const target = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'payment' }, status: { _eq: 'published' } }) },
    });
    expect(target.status(), 'mapped payment page').toBe(200);
    const [mapped] = (await target.json()).data;
    expect(mapped?.id).toBeTruthy();
    const heroId = await create('/items/page_sections', {
      data: { page: mapped.id, status: 'published', section_type: 'hero', anchor_id: banner.anchor,
        title: banner.title, internal_name: banner.anchor, sort: 982 },
    });

    await page.context().route('**/*', loopback);
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/login'));

    await page.goto(`${DIRECTUS}/admin/content/page_sections/${heroId}`);
    const desktop = await selectImage('desktop', 'image', DESKTOP_PNG);
    const mobile = await selectImage('mobile', 'mobile_image', MOBILE_PNG);
    console.log(JSON.stringify({ marker, heroId, desktop, mobile }));
    expect(mobile).not.toBe(desktop);
    await field('image_alt').locator('input').fill(banner.desktopAlt);
    await field('mobile_image_alt').locator('input').fill(banner.mobileAlt);
    await field('layout_variant').locator('.v-select .v-input').click();
    await page.getByText('Медиа слева', { exact: true }).click();
    const saved = await saveItem('page_sections', heroId);
    expect(saved).toMatchObject({ image: desktop, mobile_image: mobile, image_alt: banner.desktopAlt,
      mobile_image_alt: banner.mobileAlt, layout_variant: 'media_left' });

    const facade = await request.get(`${JAVA}/content/pages/payment`, OPTIONS);
    expect(facade.status()).toBe(200);
    const hero = (await facade.json()).sections.find(({ anchorId }) => anchorId === banner.anchor);
    expect(hero).toMatchObject({ sectionType: 'hero', layoutVariant: 'media_left',
      image: { id: desktop, alt: banner.desktopAlt }, mobileImage: { id: mobile, alt: banner.mobileAlt } });

    const desktopPath = new URL(hero.image.url).pathname;
    const mobilePath = new URL(hero.mobileImage.url).pathname;
    for (const [id, bytes, media] of [[desktop, DESKTOP_PNG, hero.image], [mobile, MOBILE_PNG, hero.mobileImage]]) {
      expect((await request.get(`${DIRECTUS}/assets/${id}`, OPTIONS)).status(), 'anonymous synthetic asset stays private').toBe(403);
      const original = await request.get(`${DIRECTUS}/assets/${id}`, admin);
      expect(original.status(), 'authorized synthetic original').toBe(200);
      expect((await original.body()).equals(bytes)).toBe(true);

      expect(media.url).toBe(`${DIRECTUS}/storefront-ops-bridge/published-media/${id}`);
      const published = await request.get(media.url, OPTIONS);
      expect(published.status(), 'anonymous published hero media').toBe(200);
      expect((await published.body()).equals(bytes)).toBe(true);
    }

    const ssr = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
    try {
      await ssr.route('**/*', loopback);
      const output = await ssr.newPage();
      const requests = [];
      output.on('request', (req) => requests.push(new URL(req.url()).pathname));
      expect((await output.goto(storePath)).status(), 'production-mode storefront SSR').toBe(200);
      const pictureBlock = output.locator(`#${banner.anchor}`);
      const picture = pictureBlock.locator('picture');
      const image = picture.getByRole('img', { name: banner.desktopAlt, exact: true });
      await expect(image).toHaveAttribute('src', new RegExp(desktopPath));
      await expect(picture.locator('source[media]').first()).toHaveAttribute('srcset', new RegExp(mobilePath));
      await expect.poll(() => requests.includes(desktopPath), 'desktop asset requested').toBe(true);
      expect(requests.includes(mobilePath), 'desktop avoids the mobile asset').toBe(false);
      const mediaBox = await pictureBlock.locator('.cms-media-frame').boundingBox();
      const headingBox = await pictureBlock.getByRole('heading', { name: banner.title, exact: true }).boundingBox();
      expect(mediaBox?.x, 'media appears left of the heading on desktop').toBeLessThan(headingBox?.x);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((img) => img.naturalWidth), 'desktop image decodes').toBeGreaterThan(0);
      await output.setViewportSize({ width: 390, height: 844 });
      await output.reload();
      await expect.poll(() => requests.includes(mobilePath), 'mobile asset requested').toBe(true);
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((img) => img.naturalWidth), 'mobile image decodes').toBeGreaterThan(0);
    } finally {
      await ssr.close();
    }
    console.log(JSON.stringify({ marker, desktop, mobile, layout: 'media_left', distinctMedia: true, anonymousOriginalStatus: 403 }));

    const collectionId = await create('/items/storefront_collection', {
      data: { status: 'draft', key: `e2e-media-collection-${marker}`, title: `E2E media collection ${marker}`, mode: 'manual' },
    });
    await page.goto(`${DIRECTUS}/admin/content/storefront_collection/${collectionId}`);
    const collectionSeo = await selectImage('collection', 'seo_image', DESKTOP_PNG);
    expect(await saveItem('storefront_collection', collectionId)).toMatchObject({ seo_image: collectionSeo });
    const collection = await request.get(`${DIRECTUS}/items/storefront_collection/${collectionId}`, admin);
    expect(collection.status()).toBe(200);
    expect((await collection.json()).data).toMatchObject({ status: 'draft', seo_image: collectionSeo });
    console.log(JSON.stringify({ marker, collectionId, collectionSeo }));
  } finally {
    const items = cleanups.filter((path) => path.startsWith('/items/'));
    const files = cleanups.filter((path) => path.startsWith('/files/'));
    for (const path of [...items, ...files]) {
      try {
        expect.soft((await request.delete(`${DIRECTUS}${path}`, admin)).status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

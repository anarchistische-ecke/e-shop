import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STORE = 'http://localhost:13081';
const ORIGINS = [DIRECTUS, JAVA, STORE];
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 1100 },
  screenshot: 'off', trace: 'off', video: 'off', serviceWorkers: 'block' });

function loopback(route) {
  return ORIGINS.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort();
}

test('native image banner and newsletter CTA fields reach production-mode storefront sections', async ({ browser, page, request }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
  expect(login.status(), 'isolated admin login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const marker = randomUUID().slice(0, 12);
  const banner = { anchor: `e2e-image-banner-${marker}`, title: `E2E image banner ${marker}`,
    desktopAlt: `E2E landscape description ${marker}`, mobileAlt: `E2E mobile description ${marker}`, action: `E2E view catalogue ${marker}` };
  const newsletter = { anchor: `e2e-newsletter-${marker}`, title: `E2E newsletter ${marker}`, body: `E2E update copy ${marker}`,
    primary: `E2E subscribe ${marker}`, secondary: `E2E delivery details ${marker}`, chip: `E2E new chip ${marker}` };
  const sectionLink = { anchor: `e2e-link-${marker}`, label: `E2E jump to newsletter ${marker}`, href: `#${newsletter.anchor}` };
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

  async function saveSection(id) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${DIRECTUS}/items/page_sections/${id}` && response.request().method() === 'PATCH'),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon="check"]') }).click(),
    ]);
    expect(response.status(), 'native section save').toBe(200);
    return (await response.json()).data;
  }

  const text = (name, value) => field(name).locator('input').fill(value);
  const studio = (id) => page.goto(`${DIRECTUS}/admin/content/page_sections/${id}`);
  const upload = (kind) => create('/files', {
    multipart: { file: { name: `e2e-media-${kind}-${marker}.png`, mimeType: 'image/png', buffer: PNG } },
  });

  try {
    const target = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'payment' }, status: { _eq: 'published' } }) },
    });
    expect(target.status(), 'mapped payment page').toBe(200);
    const [mapped] = (await target.json()).data;
    expect(mapped?.id).toBeTruthy();
    const desktop = await upload('desktop');
    const mobile = await upload('mobile');
    expect(mobile).not.toBe(desktop);
    const section = (type, anchor, title, sort, extra = {}) => create('/items/page_sections', {
      data: { page: mapped.id, status: 'published', section_type: type, anchor_id: anchor, title, internal_name: anchor, sort, ...extra },
    });
    const bannerId = await section('image_banner', banner.anchor, banner.title, 991, {
      image: desktop, mobile_image: mobile, image_alt: 'Existing landscape alt', mobile_image_alt: 'Existing mobile alt',
      layout_variant: 'media_right',
    });
    const sectionLinkId = await section('cta', sectionLink.anchor, `E2E section link ${marker}`, 992);
    const newsletterId = await section('newsletter_cta', newsletter.anchor, `E2E initial title ${marker}`, 993);
    const oldChip = `E2E old chip ${marker}`;
    const chipId = await create('/items/page_section_items', {
      data: { page_section: newsletterId, status: 'published', title: oldChip, sort: 1 },
    });
    console.log(JSON.stringify({ marker, bannerId, newsletterId, desktop, mobile, chipId }));

    await page.context().route('**/*', loopback);
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/login'));

    await studio(bannerId);
    await field('layout_variant').locator('.v-select .v-input').click();
    await page.getByText('Медиа слева', { exact: true }).click();
    await text('image_alt', banner.desktopAlt);
    await text('mobile_image_alt', banner.mobileAlt);
    await text('primary_cta_label', banner.action);
    await text('primary_cta_url', '/catalog');
    expect(await saveSection(bannerId)).toMatchObject({
      image: desktop, mobile_image: mobile, image_alt: banner.desktopAlt, mobile_image_alt: banner.mobileAlt,
      layout_variant: 'media_left', primary_cta_url: '/catalog',
    });

    await studio(newsletterId);
    await text('title', newsletter.title);
    const body = field('body').frameLocator('iframe').locator('body[contenteditable]');
    await body.fill(newsletter.body);
    await text('primary_cta_label', newsletter.primary);
    await text('primary_cta_url', '/subscribe');
    await text('secondary_cta_label', newsletter.secondary);
    await text('secondary_cta_url', '/info/delivery');
    await field('items').getByRole('button', { name: new RegExp(oldChip) }).click();
    const drawer = page.locator('#dialog-outlet');
    await drawer.locator('.field[data-field="title"] input').fill(newsletter.chip);
    await drawer.getByRole('button', { name: 'check', exact: true }).click();
    expect(await saveSection(newsletterId)).toMatchObject({
      title: newsletter.title, primary_cta_url: '/subscribe', secondary_cta_url: '/info/delivery',
    });

    await studio(sectionLinkId);
    await text('primary_cta_label', sectionLink.label);
    await text('primary_cta_url', sectionLink.href);
    expect(await saveSection(sectionLinkId)).toMatchObject({ primary_cta_url: sectionLink.href });

    const facade = await request.get(`${JAVA}/content/pages/payment`, OPTIONS);
    expect(facade.status()).toBe(200);
    const sections = (await facade.json()).sections;
    const visual = sections.find(({ anchorId }) => anchorId === banner.anchor);
    expect(visual).toMatchObject({ sectionType: 'image_banner', layoutVariant: 'media_left',
      image: { id: desktop, alt: banner.desktopAlt }, mobileImage: { id: mobile, alt: banner.mobileAlt },
      primaryCtaLabel: banner.action, primaryCtaUrl: '/catalog' });
    expect(sections.find(({ anchorId }) => anchorId === newsletter.anchor)).toMatchObject({
      sectionType: 'newsletter_cta', title: newsletter.title, body: expect.stringContaining(newsletter.body),
      items: [{ title: newsletter.chip }], primaryCtaLabel: newsletter.primary, primaryCtaUrl: '/subscribe',
      secondaryCtaLabel: newsletter.secondary, secondaryCtaUrl: '/info/delivery',
    });
    expect(sections.find(({ anchorId }) => anchorId === sectionLink.anchor)).toMatchObject({
      primaryCtaLabel: sectionLink.label, primaryCtaUrl: sectionLink.href,
    });

    const desktopUrl = `${DIRECTUS}/storefront-ops-bridge/published-media/${desktop}`;
    const mobileUrl = `${DIRECTUS}/storefront-ops-bridge/published-media/${mobile}`;
    expect(visual.image.url).toBe(desktopUrl);
    expect(visual.mobileImage.url).toBe(mobileUrl);
    for (const [id, url] of [[desktop, desktopUrl], [mobile, mobileUrl]]) {
      expect((await request.get(`${DIRECTUS}/assets/${id}`, OPTIONS)).status(), 'anonymous synthetic asset stays private').toBe(403);
      const original = await request.get(`${DIRECTUS}/assets/${id}`, admin);
      expect(original.status(), 'authorized synthetic original').toBe(200);
      expect((await original.body()).equals(PNG)).toBe(true);
      const published = await request.get(url, OPTIONS);
      expect(published.status(), 'anonymous published visual media').toBe(200);
      expect((await published.body()).equals(PNG)).toBe(true);
    }

    const ssr = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
    try {
      await ssr.route('**/*', loopback);
      const output = await ssr.newPage();
      expect((await output.goto(storePath)).status(), 'production-mode storefront SSR').toBe(200);
      const pictureBlock = output.locator(`#${banner.anchor}`);
      const renderedAlt = pictureBlock.getByRole('img', { name: banner.desktopAlt, exact: true });
      await expect(renderedAlt).toHaveAttribute('src', desktopUrl);
      await expect(pictureBlock.locator('source[media]').first()).toHaveAttribute('srcset', mobileUrl);
      await renderedAlt.scrollIntoViewIfNeeded();
      await expect.poll(() => renderedAlt.evaluate((img) => img.naturalWidth), 'desktop image decodes').toBeGreaterThan(0);
      const mediaBox = await pictureBlock.locator('.cms-media-frame').boundingBox();
      const headingBox = await pictureBlock.getByRole('heading', { name: banner.title }).boundingBox();
      expect(mediaBox?.x, 'media appears left of the text on desktop').toBeLessThan(headingBox?.x);
      await expect(pictureBlock.getByRole('link', { name: banner.action, exact: true })).toHaveAttribute('href', '/catalog');
      const cta = output.locator(`#${newsletter.anchor}`);
      await expect(cta.getByRole('heading', { name: newsletter.title, exact: true })).toBeVisible();
      await expect(cta.getByText(newsletter.body, { exact: true })).toBeVisible();
      await expect(cta.getByText(newsletter.chip, { exact: true })).toBeVisible();
      await expect(cta.getByText(oldChip, { exact: true })).toHaveCount(0);
      await expect(cta.getByRole('link', { name: newsletter.primary, exact: true })).toHaveAttribute('href', '/subscribe');
      const delivery = cta.getByRole('link', { name: newsletter.secondary, exact: true });
      await expect(delivery).toHaveAttribute('href', '/info/delivery');
      await delivery.click();
      await expect(output).toHaveURL(`${STORE}/info/delivery`);
    } finally {
      await ssr.close();
    }
    const touchWidth = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      await touchWidth.route('**/*', loopback);
      const output = await touchWidth.newPage();
      expect((await output.goto(storePath)).status(), 'hydrated mobile-width storefront').toBe(200);
      await output.locator('button[aria-controls="mobile-nav-panel"]').click();
      const nav = output.getByRole('dialog', { name: 'Меню каталога' });
      await expect(nav).toBeVisible();
      await nav.getByRole('button', { name: 'Закрыть меню' }).click();
      await output.getByRole('link', { name: newsletter.primary, exact: true }).click();
      await expect(output).toHaveURL(`${STORE}/#newsletter`);
      const heading = output.getByRole('heading', { name: 'Новости и предложения', exact: true });
      await expect(output.getByRole('textbox', { name: 'Электронная почта для рассылки', exact: true })).toBeVisible();
      await expect(heading).toBeInViewport();
      await output.goBack();
      await expect(output).toHaveURL(storePath);
      const jump = output.getByRole('link', { name: sectionLink.label, exact: true });
      await expect(jump).toHaveAttribute('href', sectionLink.href);
      await jump.click();
      await expect(output).toHaveURL(`${storePath}${sectionLink.href}`);
      await expect(output.getByRole('heading', { name: newsletter.title, exact: true })).toBeInViewport();
      expect((await output.goto(`${STORE}/subscribe`)).status(), 'the existing subscription route loads').toBe(200);
      await expect(output).toHaveURL(`${STORE}/#newsletter`);
      await expect(heading).toBeInViewport();
    } finally {
      await touchWidth.close();
    }
    console.log(JSON.stringify({ marker, layout: 'media_left', distinctMedia: true,
      desktopAndMobileAnonymousAssetStatus: 403, newsletterAction: '/subscribe', chip: newsletter.chip }));
  } finally {
    for (const path of cleanups) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, admin);
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

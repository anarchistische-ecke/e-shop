import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const PORT = process.env.CMS_EDITORIAL_SSR_PORT || '13081';
const STORE = `http://localhost:${PORT}`;
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const SECTIONS = '/items/page_sections';
const ITEMS = '/items/page_section_items';
const LAYOUT_LABELS = {
  cards: 'Карточки',
  rail: 'Горизонтальная лента',
  shop_the_look: 'Shop the look',
};

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ actionTimeout: 10_000, viewport: { width: 1440, height: 1100 }, trace: 'off', video: 'off', screenshot: 'off', serviceWorkers: 'block' });

function guard(route) {
  return [DIRECTUS, JAVA, STORE].includes(new URL(route.request().url()).origin)
    ? route.continue()
    : route.abort();
}

test('native product reference layouts reach the server-rendered storefront', async ({ browser, page, request }) => {
  test.setTimeout(90_000);
  expect(['13081', '13084'], 'use a disposable storefront port').toContain(PORT);
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const login = await request.post(`${DIRECTUS}/auth/login`, { ...OPTIONS, data: { email, password, mode: 'json' } });
  expect(login.status(), 'isolated admin login').toBe(200);
  const token = (await login.json()).data?.access_token;
  expect(Boolean(token), 'Directus token').toBe(true);
  const admin = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const marker = randomUUID().slice(0, 12);
  const targetRoute = `${STORE}/info/payment`;
  const paths = [];
  const field = (name) => page.locator(`.field[data-field="${name}"]`);
  const open = ({ id }) => page.goto(`${DIRECTUS}/admin/content/page_sections/${id}`);

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${path}`, { ...admin, data });
    expect(response.status(), `create ${path}`).toBe(200);
    const { id } = (await response.json()).data;
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    paths.unshift(`${path}/${id}`);
    return id;
  }

  async function save({ id }) {
    const [response] = await Promise.all([
      page.waitForResponse((response) => response.url() === `${DIRECTUS}${SECTIONS}/${id}` && response.request().method() === 'PATCH'),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon="check"]') }).click(),
    ]);
    expect(response.status(), 'native section save').toBe(200);
    return (await response.json()).data;
  }

  try {
    const target = await request.get(`${DIRECTUS}/items/page`, {
      ...admin, params: { filter: JSON.stringify({ slug: { _eq: 'payment' }, status: { _eq: 'published' } }) },
    });
    expect(target.status(), 'mapped payment page lookup').toBe(200);
    const [mapped] = (await target.json()).data;
    expect(mapped?.id).toBeTruthy();

    const catalogue = await request.get(`${JAVA}/products`, { ...OPTIONS, params: { size: 12 } });
    expect(catalogue.status()).toBe(200);
    const candidates = (await catalogue.json()).filter(({ id, slug, name, variants }) => id && slug && name && variants?.length);
    const [first] = candidates;
    const replacement = candidates.find(({ slug, name }) => slug !== first?.slug && name !== first?.name);
    expect(Boolean(first && replacement), 'two existing catalogue products with distinct titles').toBe(true);
    const firstHref = `/product/${first.id}/${first.slug}`;
    const replacementHref = `/product/${replacement.id}/${replacement.slug}`;

    await page.context().route('**/*', guard);
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.includes('/login'));

    const blocks = [];
    for (const [index, [layout, label]] of Object.entries(LAYOUT_LABELS).entries()) {
      const section = { layout, anchor: `e2e-product-list-${layout}-${marker}`, title: `E2E product reference ${layout} ${marker}` };
      section.id = await create(SECTIONS, {
        page: mapped.id, status: 'published', section_type: 'product_reference_list',
        anchor_id: section.anchor, internal_name: section.anchor, title: section.title, sort: 986 + index,
      });
      for (const [index, product] of [first, replacement].entries()) {
        await create(ITEMS, { page_section: section.id, status: 'published', title: product.name,
          reference_kind: 'product_slug', product_key: product.slug, sort: index + 1 });
      }
      await open(section);
      await field('layout_variant').locator('.v-select .v-input').click();
      await page.getByText(label, { exact: true }).click();
      expect(await save(section)).toMatchObject({ layout_variant: layout });
      blocks.push(section);
    }

    console.log(JSON.stringify({ marker, sections: blocks.map(({ id }) => id), first: first.slug, second: replacement.slug }));
    const facade = await request.get(`${JAVA}/content/pages/payment`, OPTIONS);
    expect(facade.status()).toBe(200);
    const sections = (await facade.json()).sections;
    for (const { anchor, layout } of blocks) {
      expect(sections.find(({ anchorId }) => anchorId === anchor)).toMatchObject({
        layoutVariant: layout, items: [{ productKey: first.slug }, { productKey: replacement.slug }],
      });
    }

    const lookSection = (output) => output.getByRole('heading', { name: blocks[2].title, exact: true })
      .locator('xpath=ancestor::section[1]');
    const firstHotspot = `Показать товар 1: ${first.name}`;
    const secondHotspot = `Показать товар 2: ${replacement.name}`;
    const viewport = { width: 390, height: 844 };
    const ssr = await browser.newContext({ javaScriptEnabled: false, viewport, serviceWorkers: 'block' });
    try {
      await ssr.route('**/*', guard);
      const output = await ssr.newPage();
      expect((await output.goto(targetRoute)).status(), 'mapped storefront SSR').toBe(200);
      const cards = output.locator(`#${blocks[0].anchor}`);
      await expect(cards.locator(`a[href="${firstHref}"]`).first()).toBeVisible();
      await expect(cards.locator(`a[href="${replacementHref}"]`).first()).toBeVisible();
      await expect(cards.locator('.grid').first()).toHaveCSS('display', 'grid');
      const rail = output.locator(`#${blocks[1].anchor}`);
      await expect(rail.locator(`a[href="${firstHref}"]`).first()).toBeVisible();
      await expect(rail.locator(`a[href="${replacementHref}"]`).first()).toBeVisible();
      const track = rail.locator('.overflow-x-auto');
      await expect(track).toHaveCSS('display', 'flex');
      await expect(track).toHaveCSS('overflow-x', 'auto');
      expect(await track.evaluate((element) => element.scrollWidth > element.clientWidth), 'mobile rail scrolls').toBe(true);
      const look = lookSection(output);
      await expect(look.getByRole('link', { name: 'Смотреть товар' })).toHaveAttribute('href', firstHref);
      await expect(look.getByRole('button', { name: firstHotspot, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(look.getByRole('button', { name: secondHotspot, exact: true })).toHaveAttribute('aria-pressed', 'false');
    } finally {
      await ssr.close();
    }

    const mobile = await browser.newContext({ viewport, serviceWorkers: 'block' });
    try {
      await mobile.route('**/*', guard);
      const output = await mobile.newPage();
      expect((await output.goto(targetRoute)).status(), 'hydrated storefront').toBe(200);
      const look = lookSection(output);
      const productAction = look.getByRole('link', { name: 'Смотреть товар' });
      await expect(productAction).toHaveAttribute('href', firstHref);
      const hotspot = look.getByRole('button', { name: secondHotspot, exact: true });
      await hotspot.click();
      await expect(hotspot).toHaveAttribute('aria-pressed', 'true');
      await expect(look.getByRole('button', { name: firstHotspot, exact: true })).toHaveAttribute('aria-pressed', 'false');
      await expect(productAction).toHaveAttribute('href', replacementHref);
      console.log(JSON.stringify({ marker, layouts: blocks.map(({ layout }) => layout), previous: firstHref, active: replacementHref }));
    } finally {
      await mobile.close();
    }
  } finally {
    for (const path of paths) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, admin);
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

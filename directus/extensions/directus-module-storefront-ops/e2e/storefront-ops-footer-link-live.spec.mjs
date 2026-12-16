import { devices, expect, test, webkit } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const SSR_PORT = Number(process.env.CMS_NAVIGATION_AUDIT_SSR_PORT ?? '13081');
if (!Number.isInteger(SSR_PORT) || SSR_PORT < 1 || SSR_PORT > 65535) {
  throw new Error('CMS_NAVIGATION_AUDIT_SSR_PORT must be a valid TCP port');
}
const STOREFRONT = `http://localhost:${SSR_PORT}`;

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');

['footer', 'header'].forEach((placement) => test(`clearing a native ${placement} link URL falls back to its related page`, async ({ page, request }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);
  const marker = `Synthetic ${placement} link ${Date.now()}`;

  const login = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' },
    maxRedirects: 0,
  });
  expect(login.status()).toBe(200);
  const { data } = await login.json();
  const headers = { Authorization: `Bearer ${data.access_token}` };

  async function find(collection, filter) {
    const response = await request.get(`${DIRECTUS}/items/${collection}`, {
      headers,
      maxRedirects: 0,
      params: { filter: JSON.stringify(filter), fields: 'id', limit: 1 },
    });
    expect(response.status(), collection).toBe(200);
    const id = (await response.json()).data[0]?.id;
    expect(id, `seeded ${collection} id`).toBeTruthy();
    return id;
  }

  const navigation = await find('navigation', { placement: { _eq: placement }, status: { _eq: 'published' } });
  const relatedPage = await find('page', { slug: { _eq: 'about' } });
  const created = await request.post(`${DIRECTUS}/items/navigation_items`, {
    headers,
    maxRedirects: 0,
    data: { navigation, page: relatedPage, url: '/catalog', label: marker, status: 'published', sort: 9000 },
  });
  expect(created.status(), 'create synthetic link fixture').toBe(200);
  const { id } = (await created.json()).data;
  const fixture = `${DIRECTUS}/items/navigation_items/${id}`;

  async function facadeHref() {
    const response = await request.get(`${JAVA}/content/navigation?placement=${placement}`, { maxRedirects: 0 });
    expect(response.status(), `Java ${placement} navigation`).toBe(200);
    return (await response.json()).flatMap((group) => group.items).find((link) => link.label === marker)?.url;
  }

  try {
    await expect.poll(facadeHref, { timeout: 8_000 }).toBe('/catalog');
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    const passwordInput = page.locator('input[type=password]');
    await passwordInput.fill(password);
    await passwordInput.press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));

    await page.goto(`${DIRECTUS}/admin/content/navigation_items/${id}`);
    const urlField = page.locator('.field[data-field="url"] input');
    await expect(urlField).toHaveValue('/catalog');
    await urlField.clear();
    const [saved] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'PATCH' && response.url() === fixture,
        { timeout: 10_000 }
      ),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(saved.status(), 'native link save').toBe(200);
    const stored = await request.get(fixture, { headers, maxRedirects: 0 });
    expect(stored.status()).toBe(200);
    expect((await stored.json()).data).toMatchObject({ url: null, page: relatedPage });

    await expect.poll(facadeHref, { timeout: 8_000 }).toBe('/about');
    const localRoute = (route) =>
      [STOREFRONT, JAVA, DIRECTUS].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort();
    await page.context().route('**/*', localRoute);
    const isHeader = placement === 'header';
    if (isHeader) await page.setViewportSize({ width: 1440, height: 900 });
    const response = await page.goto(`${STOREFRONT}/info/delivery`);
    expect(response.status()).toBe(200);
    if (isHeader) {
      const html = await response.text();
      const headerNav = html.match(/<nav\b[^>]*aria-label="Сервис магазина"[^>]*>[\s\S]*?<\/nav>/)?.[0];
      expect(headerNav, 'SSR header renders the native link').toMatch(
        new RegExp(`<a[^>]*href="/about"[^>]*>${marker}</a>`),
      );
    }
    const navigationSection = isHeader
      ? page.getByRole('navigation', { name: 'Сервис магазина' })
      : page.getByTestId('site-footer-link-grid');
    const link = navigationSection.getByRole('link', { name: marker, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', '/about');

    if (isHeader) {
      const navigationUrl = `${JAVA}/content/navigation?placement=header`;
      const abortHeaderNavigation = (route) => route.abort();
      await page.route(navigationUrl, abortHeaderNavigation);
      try {
        await Promise.all([
          page.waitForEvent('console', (message) =>
            message.type() === 'warning' && message.text().includes('Failed to load CMS navigation for placement "header"'),
          ),
          page.reload(),
        ]);
        await page.evaluate(() => new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }));
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute('href', '/about');
      } finally {
        await page.unroute(navigationUrl, abortHeaderNavigation);
      }
    }

    if (isHeader && process.env.CMS_MOBILE_WEBKIT_AUDIT === '1') {
      const browser = await webkit.launch();
      try {
        const mobile = await browser.newContext(devices['iPhone 13']);
        await mobile.route('**/*', localRoute);
        const mobilePage = await mobile.newPage();
        await mobilePage.goto(`${STOREFRONT}/info/delivery`);
        await mobilePage.getByTestId('mobile-sticky-menu').getByRole('button', { name: 'Меню', exact: true }).tap();
        const menu = mobilePage.getByRole('dialog', { name: 'Меню каталога' });
        const mobileLink = menu.getByRole('link', { name: marker, exact: true });
        await expect(mobileLink).toHaveAttribute('href', '/about');
        await mobileLink.tap();
        await expect(mobilePage).toHaveURL(`${STOREFRONT}/about`);
      } finally {
        await browser.close();
      }
    }
  } finally {
    const removed = await request.delete(fixture, { headers, maxRedirects: 0 });
    expect(removed.status(), 'remove synthetic link fixture').toBe(204);
  }
}));

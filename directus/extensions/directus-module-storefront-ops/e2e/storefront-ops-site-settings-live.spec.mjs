import { execFileSync } from 'node:child_process';
import { devices, expect, test, webkit } from '@playwright/test';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Opt-in: set CMS_FUNCTIONAL_AUDIT=1 to run site settings live audit');
test.use({ trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' });

const DIRECTUS_BASE = 'http://127.0.0.1:18555';
const JAVA_BASE = 'http://127.0.0.1:18080';
const SSR_PORT = Number(process.env.CMS_SITE_SETTINGS_SSR_PORT ?? '13080');
if (!Number.isInteger(SSR_PORT) || SSR_PORT < 1 || SSR_PORT > 65535) {
  throw new Error('CMS_SITE_SETTINGS_SSR_PORT must be a valid TCP port');
}
const STOREFRONT_BASE = `http://localhost:${SSR_PORT}`;
const AUDIT_ORIGINS = [STOREFRONT_BASE, JAVA_BASE, DIRECTUS_BASE];

function restrictToAuditOrigins(route) {
  return AUDIT_ORIGINS.includes(new URL(route.request().url()).origin)
    ? route.continue()
    : route.abort();
}

test('native site settings update public branding, contacts, and seller metadata', async ({ page, request, browser }) => {
  test.setTimeout(150_000);
  const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
  const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
  const settingsUrl = `${DIRECTUS_BASE}/items/site_settings`;
  const javaUrl = `${JAVA_BASE}/content/site-settings`;
  const deliveryUrl = `${STOREFRONT_BASE}/info/delivery`;
  const homepageUrl = `${STOREFRONT_BASE}/`;

  const login = await request.post(`${DIRECTUS_BASE}/auth/login`, {
    data: { email: adminEmail, password: adminPassword, mode: 'json' },
    maxRedirects: 0,
  });
  expect(login.status(), 'Directus API login').toBe(200);
  const { data } = await login.json();
  const headers = { Authorization: `Bearer ${data.access_token}` };

  const settings = await request.get(settingsUrl, { headers, maxRedirects: 0 });
  expect(settings.status()).toBe(200);
  const original = (await settings.json()).data;

  const suffix = Date.now();
  const marker = `Synthetic site settings audit ${suffix}`;
  const synthetic = {
    site_name: `Synthetic Site ${suffix}`,
    brand_description: marker,
    support_phone: '+1 (202) 555-0142',
    support_email: `synthetic-support-${suffix}@example.com`,
    legal_entity_short: `Synthetic Seller Short ${suffix}`,
    legal_entity_full: `Synthetic Seller Full LLC ${suffix}`,
    legal_inn: '000000000001',
    legal_ogrnip: '000000000000002',
    legal_address: `Synthetic legal address ${suffix}`,
    copyright_start_year: 2001,
  };
  const expected = {
    siteName: synthetic.site_name,
    brandDescription: synthetic.brand_description,
    supportPhone: synthetic.support_phone,
    supportEmail: synthetic.support_email,
    legalEntityShort: synthetic.legal_entity_short,
    legalEntityFull: synthetic.legal_entity_full,
    legalInn: synthetic.legal_inn,
    legalOgrnip: synthetic.legal_ogrnip,
    legalAddress: synthetic.legal_address,
    copyrightStartYear: synthetic.copyright_start_year,
  };
  const keys = Object.keys(synthetic);
  const restore = Object.fromEntries(keys.map((key) => [key, original[key]]));

  async function facadeSettings() {
    const response = await request.get(javaUrl, { maxRedirects: 0 });
    expect(response.status(), 'Java site settings').toBe(200);
    return response.json();
  }

  async function deliveryHtml() {
    const response = await request.get(deliveryUrl, { maxRedirects: 0 });
    expect(response.status(), 'public delivery page').toBe(200);
    return response.text();
  }

  async function homepageHtml() {
    const response = await request.get(homepageUrl, { maxRedirects: 0 });
    expect(response.status(), 'public homepage').toBe(200);
    return response.text();
  }

  expect((await facadeSettings()).brandDescription).toBe(original.brand_description);
  expect(await deliveryHtml()).toContain(original.brand_description);
  expect(await homepageHtml()).not.toContain(synthetic.site_name);

  await page.context().addCookies([
    { name: 'license-banner-dismissed', value: 'true', url: DIRECTUS_BASE },
  ]);
  await page.goto(`${DIRECTUS_BASE}/admin/login`);
  await page.locator('input[type=email]').fill(adminEmail);
  const password = page.locator('input[type=password]');
  await password.fill(adminPassword);
  await password.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));

  await page.goto(`${DIRECTUS_BASE}/admin/content/site_settings`);
  for (const [key, value] of Object.entries(synthetic)) {
    await page.locator(`.field[data-field="${key}"]`).locator('input, textarea').fill(String(value));
  }

  try {
    const [saved] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'PATCH' &&
        /^\/items\/site_settings(?:\/\d+)?$/.test(new URL(response.url()).pathname),
        { timeout: 10_000 }
      ),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(saved.status(), 'native site settings save').toBe(200);

    await expect.poll(facadeSettings, { timeout: 8_000 }).toMatchObject(expected);
    await expect.poll(async () => {
      const [delivery, home] = await Promise.all([deliveryHtml(), homepageHtml()]);
      return delivery.includes(synthetic.site_name) && delivery.includes(marker) && home.includes(synthetic.site_name);
    }, {
      timeout: 67_000,
      intervals: [1_000, 3_000, 5_000],
    }).toBe(true);

    const [home, delivery] = await Promise.all([homepageHtml(), deliveryHtml()]);
    for (const [label, html] of [['homepage', home], ['delivery', delivery]]) {
      const tags = html.match(/<meta\b[^>]*\bproperty="og:site_name"[^>]*>/g);
      expect(tags, `${label} should emit one Open Graph site name`).toHaveLength(1);
      expect(tags[0]).toContain(`content="${synthetic.site_name}"`);
    }

    const storefront = await browser.newContext();
    try {
      await storefront.route('**/*', restrictToAuditOrigins);
      const publicPage = await storefront.newPage();
      await publicPage.goto(deliveryUrl);
      await expect(publicPage.locator('meta[property="og:site_name"]')).toHaveAttribute('content', synthetic.site_name);
      const footer = publicPage.getByTestId('site-footer-content');
      await expect(footer.getByRole('link', { name: synthetic.site_name })).toBeVisible();
      await expect(footer.getByText(marker, { exact: true })).toBeVisible();
      const supportLink = footer.getByRole('link', { name: synthetic.support_email, exact: true });
      await expect(supportLink).toHaveAttribute('href', `mailto:${synthetic.support_email}`);
      await expect(footer.getByRole('link', { name: synthetic.support_phone })).toHaveAttribute('href', 'tel:+12025550142');
      const publicFooter = publicPage.getByRole('contentinfo');
      await expect(publicFooter.getByText(
        `${synthetic.legal_entity_short} · ИНН ${synthetic.legal_inn} · ОГРНИП ${synthetic.legal_ogrnip}`,
        { exact: true },
      )).toBeVisible();
      const copyright = `© ${synthetic.site_name}, 2001–${new Date().getFullYear()}`;
      await expect(publicFooter.getByText(copyright, { exact: true })).toBeVisible();
      await expect(publicPage.getByRole('banner').getByRole('link', { name: synthetic.site_name, exact: true })).toBeVisible();

      const homePage = await storefront.newPage();
      await homePage.goto(homepageUrl);
      await expect(homePage.locator('meta[property="og:site_name"]')).toHaveAttribute('content', synthetic.site_name);
      const scripts = await homePage.locator('script[type="application/ld+json"]').allTextContents();
      const nodes = scripts.map((script) => JSON.parse(script)).flatMap((data) => data['@graph'] ?? data);
      const organization = nodes.find((node) => node['@type'] === 'Organization');
      expect(organization).toMatchObject({
        name: synthetic.site_name,
        legalName: synthetic.legal_entity_full,
        email: synthetic.support_email,
        telephone: synthetic.support_phone,
        address: { streetAddress: synthetic.legal_address },
        identifier: [
          { propertyID: 'INN', value: synthetic.legal_inn },
          { propertyID: 'OGRNIP', value: synthetic.legal_ogrnip },
        ],
      });
      expect(nodes.find((node) => node['@type'] === 'WebSite')).toMatchObject({ name: synthetic.site_name });
    } finally {
      await storefront.close();
    }

    if (process.env.CMS_MOBILE_WEBKIT_AUDIT === '1') {
      test.info().annotations.push({ type: 'browser', description: 'iPhone 13 WebKit' });
      const webkitBrowser = await webkit.launch({ headless: true });
      try {
        const mobileContext = await webkitBrowser.newContext(devices['iPhone 13']);
        try {
          await mobileContext.route('**/*', restrictToAuditOrigins);
          const mobilePage = await mobileContext.newPage();
          await mobilePage.goto(deliveryUrl);
          const dock = mobilePage.getByTestId('mobile-sticky-menu');
          await expect(dock.getByRole('link', { name: `${synthetic.site_name}, домой` })).toHaveAttribute('href', '/');
          const mobileFooter = mobilePage.getByTestId('site-footer-content');
          const mobileSupport = mobileFooter.getByRole('link', { name: synthetic.support_email, exact: true });
          await expect(mobileSupport).toBeVisible();
          await expect(mobileSupport).toHaveAttribute('href', `mailto:${synthetic.support_email}`);
          const mobilePhone = mobileFooter.getByRole('link', { name: synthetic.support_phone });
          await expect(mobilePhone).toBeVisible();
          await expect(mobilePhone).toHaveAttribute('href', 'tel:+12025550142');
          const menuButton = dock.getByRole('button', { name: 'Меню', exact: true });
          await menuButton.tap();
          const dialog = mobilePage.getByRole('dialog', { name: 'Меню каталога' });
          await expect(dialog).toBeVisible();
          const homeLink = dialog.getByRole('link', { name: synthetic.site_name, exact: true });
          await expect(homeLink).toBeVisible();
          await expect(homeLink).toHaveAttribute('href', '/');
          await dialog.getByRole('button', { name: 'Закрыть меню' }).tap();
          await expect(menuButton).toHaveAttribute('aria-expanded', 'false');
          await expect(dialog).toBeHidden();
        } finally {
          await mobileContext.close();
        }
      } finally {
        await webkitBrowser.close();
      }
    }
  } finally {
    const restored = await request.patch(settingsUrl, {
      headers,
      data: restore,
      maxRedirects: 0,
    });
    expect(restored.status(), 'restore original site settings').toBe(200);
  }
});

test('native site settings status withdraws and republishes storefront branding', async ({ page, request }) => {
  test.skip(process.env.CMS_SITE_SETTINGS_STATUS_AUDIT !== '1', 'Requires the isolated singleton status audit.');
  test.setTimeout(90_000);

  const bindings = execFileSync('docker', ['port', 'eshop-cms-functional-directus-1', '8055/tcp'], { encoding: 'utf8' });
  expect(bindings.trim()).toBe('127.0.0.1:18555');
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Isolated Directus admin credentials').toBe(true);
  const options = { maxRedirects: 0, timeout: 8000 };
  const settingsUrl = `${DIRECTUS_BASE}/items/site_settings`;
  const facadeUrl = `${JAVA_BASE}/content/site-settings`;
  const storefrontUrl = 'http://localhost:13081/';
  const marker = `Synthetic settings status ${Date.now()}`;

  const login = await request.post(`${DIRECTUS_BASE}/auth/login`, { ...options, data: { email, password, mode: 'json' } });
  expect(login.status()).toBe(200);
  const admin = { ...options, headers: { Authorization: `Bearer ${(await login.json()).data.access_token}` } };

  async function settings() {
    const response = await request.get(settingsUrl, admin);
    expect(response.status()).toBe(200);
    return (await response.json()).data;
  }

  async function configuredName() {
    const response = await request.get(facadeUrl, options);
    return response.ok() ? (await response.json()).siteName : response.status();
  }

  async function storefrontHtml() {
    const response = await request.get(storefrontUrl, options);
    expect(response.status()).toBe(200);
    return response.text();
  }

  async function selectStatus(label, status) {
    await page.goto(`${DIRECTUS_BASE}/admin/content/site_settings`);
    await page.locator('.field[data-field="status"] .v-select').click();
    await page.getByText(label, { exact: true }).click();
    const [response] = await Promise.all([
      page.waitForResponse((result) => result.request().method() === 'PATCH'
        && /^\/items\/site_settings(?:\/\d+)?$/.test(new URL(result.url()).pathname), { timeout: 10000 }),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON().status).toBe(status);
    expect((await settings()).status).toBe(status);
  }

  const { status, site_name, published_at } = await settings();
  expect(status).toBe('published');
  try {
    await page.context().route('**/*', (route) => new URL(route.request().url()).origin === DIRECTUS_BASE
      ? route.continue() : route.abort());
    await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS_BASE }]);
    await page.goto(`${DIRECTUS_BASE}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));

    expect((await request.patch(settingsUrl, { ...admin, data: { site_name: marker } })).status()).toBe(200);
    await expect.poll(configuredName).toBe(marker);
    await expect.poll(storefrontHtml).toContain(marker);

    await selectStatus('Черновик', 'draft');
    await expect.poll(configuredName).toBe(404);
    await expect.poll(storefrontHtml).not.toContain(marker);

    await selectStatus('Опубликовано', 'published');
    const published = await settings();
    await expect.poll(configuredName).toBe(marker);
    const facade = await request.get(facadeUrl, options);
    expect(facade.status()).toBe(200);
    const { publishedAt } = await facade.json();
    expect(publishedAt ? Date.parse(publishedAt) : null)
      .toBe(published.published_at ? Date.parse(published.published_at) : null);
    await expect.poll(storefrontHtml).toContain(marker);
  } finally {
    const restore = { status, site_name, published_at };
    expect((await request.patch(settingsUrl, { ...admin, data: restore })).status()).toBe(200);
    expect(await settings()).toMatchObject(restore);
    await expect.poll(configuredName).toBe(site_name);
    await expect.poll(storefrontHtml).not.toContain(marker);
  }
});

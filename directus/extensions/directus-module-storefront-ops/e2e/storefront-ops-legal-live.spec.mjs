import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const DOCUMENT_KEY = 'privacy-policy';
const DOCUMENT_PATH = '/konfidentsialnost-i-zashchita-informatsii';

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');

test('native legal document edits reach the public storefront', async ({ page, request }) => {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);

  const login = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' },
    maxRedirects: 0,
  });
  expect(login.status(), 'Directus API login').toBe(200);
  const headers = { Authorization: `Bearer ${(await login.json()).data.access_token}` };
  const lookup = await request.get(`${DIRECTUS}/items/legal_documents`, {
    headers,
    maxRedirects: 0,
    params: {
      fields: 'id,title',
      filter: JSON.stringify({ document_key: { _eq: DOCUMENT_KEY } }),
    },
  });
  expect(lookup.status(), 'seeded legal document lookup').toBe(200);
  const [fixture] = (await lookup.json()).data;
  expect(fixture, 'seeded privacy policy fixture').toBeTruthy();
  const itemUrl = `${DIRECTUS}/items/legal_documents/${fixture.id}`;

  async function facadeTitle() {
    const response = await request.get(`${JAVA}/content/legal-documents/${DOCUMENT_KEY}`, { maxRedirects: 0 });
    expect(response.status(), 'Java legal document facade').toBe(200);
    return (await response.json()).title;
  }

  expect(await facadeTitle()).toBe(fixture.title);
  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  const passwordInput = page.locator('input[type=password]');
  await passwordInput.fill(password);
  await passwordInput.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));

  await page.goto(`${DIRECTUS}/admin/content/legal_documents/${fixture.id}`);
  const titleField = page.locator('.field[data-field="title"] input');
  await expect(titleField).toHaveValue(fixture.title);
  const marker = `Synthetic legal title ${Date.now()}`;
  await titleField.fill(marker);

  try {
    const [saved] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'PATCH' && response.url() === itemUrl
      ),
      page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(saved.status(), 'native legal document save').toBe(200);
    await expect.poll(facadeTitle, { timeout: 8_000 }).toBe(marker);

    await page.context().route('**/*', (route) =>
      [DIRECTUS, JAVA, STOREFRONT].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort()
    );
    const document = await page.goto(`${STOREFRONT}${DOCUMENT_PATH}`);
    expect(document.status(), 'public legal page').toBe(200);
    await expect(page.getByRole('heading', { name: marker, exact: true })).toBeVisible();
  } finally {
    const restored = await request.patch(itemUrl, {
      headers,
      maxRedirects: 0,
      data: { title: fixture.title },
    });
    expect(restored.status(), 'restore legal title fixture').toBe(200);
  }
});

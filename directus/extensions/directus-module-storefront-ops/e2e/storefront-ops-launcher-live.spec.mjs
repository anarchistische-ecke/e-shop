import { devices, expect, test, webkit } from '@playwright/test';
import { randomBytes, randomUUID } from 'node:crypto';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13080';
const ROLE_PREFIX = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f1000';
const OPTIONS = { timeout: 8_000, maxRedirects: 0 };
const CASES = [
  { role: `${ROLE_PREFIX}6`, kind: 'manager', cards: ['Заказы', 'Аналитика'], defaultTab: 'orders' },
  {
    role: `${ROLE_PREFIX}8`,
    kind: 'content',
    cards: ['Товары', 'Категории', 'Бренды', 'Остатки', 'Импорт', 'Акции', 'Алерты'],
    defaultTab: 'products',
  },
  { role: `${ROLE_PREFIX}3`, kind: 'unknown', cards: [] },
];

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT not enabled');
test.use({ trace: 'off', video: 'off', screenshot: 'off' });

async function login(page, email, password) {
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.locator('input[type=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.includes('/login'));
}

async function openDashboard(page, dashboardId) {
  const profileResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/storefront-ops-bridge/access-profile' && response.request().method() === 'GET',
  );
  await page.goto(`${DIRECTUS}/admin/insights/${dashboardId}`);
  const response = await profileResponse;
  expect(response.status(), 'dashboard launcher loaded the actual bridge profile').toBe(200);
  return (await response.json()).data;
}

async function openWorkspace(button, page, tab, useTouch = false) {
  await (useTouch ? button.tap() : button.click());
  await page.waitForURL((url) =>
    url.origin === DIRECTUS && url.pathname === '/admin/storefront-ops' && url.searchParams.get('tab') === tab,
  );
}

async function closeMobileStudioDrawers(page) {
  const drawers = page.locator('#dialog-outlet .container:is(.left, .right):visible');
  for (const _ of [1, 2]) {
    const drawer = drawers.last();
    if (!(await drawer.isVisible())) break;
    const opensFromRight = await drawer.evaluate((element) => element.classList.contains('right'));
    const backdrop = drawer.locator('.overlay');
    const bounds = await backdrop.boundingBox();
    await backdrop.tap({ position: { x: opensFromRight ? 24 : bounds.width - 24, y: 120 } });
  }
  await expect(drawers).toHaveCount(0);
}

test('native dashboard launcher honors live roles and opens isolated destinations', async ({ browser, request }) => {
  test.setTimeout(90_000);
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'local Directus credentials').toBe(true);
  const authentication = await request.post(`${DIRECTUS}/auth/login`, {
    ...OPTIONS,
    data: { email, password, mode: 'json' },
  });
  expect(authentication.status(), 'Directus admin login').toBe(200);
  const token = (await authentication.json()).data?.access_token;
  expect(Boolean(token), 'Directus login supplied a token').toBe(true);
  const adminOptions = { ...OPTIONS, headers: { Authorization: `Bearer ${token}` } };
  const fixtures = [];
  const marker = randomUUID();

  async function create(path, data) {
    const response = await request.post(`${DIRECTUS}${path}`, { ...adminOptions, data });
    expect(response.status(), `create synthetic ${path}`).toBe(200);
    const id = (await response.json()).data?.id;
    expect(id, `synthetic ${path} ID`).toBeTruthy();
    fixtures.unshift(`${path}/${id}`);
    return id;
  }

  try {
    const dashboard = await create('/dashboards', { name: `E2E launcher ${marker}`, icon: 'dashboard_customize' });
    await create('/panels', {
      dashboard,
      name: `E2E launcher panel ${marker}`,
      type: 'storefront-ops-launcher',
      position_x: 1,
      position_y: 1,
      width: 12,
      height: 10,
      show_header: true,
      options: {},
    });
    console.log(JSON.stringify({ dashboard, marker }));

    for (const role of CASES) {
      const staffEmail = `e2e-launcher-${role.kind}-${marker}@example.com`;
      const staffPassword = randomBytes(24).toString('base64url');
      await create('/users', {
        email: staffEmail,
        password: staffPassword,
        role: role.role,
        status: 'active',
        provider: 'default',
      });
      const useTouch = role.kind === 'content' && process.env.CMS_MOBILE_WEBKIT_AUDIT === '1';
      const mobileBrowser = useTouch ? await webkit.launch() : null;
      let context;
      try {
        context = mobileBrowser
          ? await mobileBrowser.newContext(devices['iPhone 13'])
          : await browser.newContext();
        await context.addCookies([
          { name: 'license-banner-dismissed', value: 'true', domain: '127.0.0.1', path: '/' },
        ]);
        await context.route('**/*', (route) => {
          const { origin } = new URL(route.request().url());
          const read = ['GET', 'HEAD', 'OPTIONS'].includes(route.request().method());
          return origin === DIRECTUS || (read && [STOREFRONT, JAVA].includes(origin))
            ? route.continue()
            : route.abort();
        });
        const page = await context.newPage();
        page.setDefaultTimeout(10_000);
        await login(page, staffEmail, staffPassword);
        const profile = await openDashboard(page, dashboard);
        expect(profile.roleKind).toBe(role.kind);
        const cards = page.locator('.launcher-card strong');
        const expected = role.kind === 'content' && profile.features.legacyHomeEnabled
          ? [...role.cards, 'Главная']
          : role.cards;
        await expect(cards).toHaveText(expected);
        const workspace = page.getByRole('button', { name: 'Открыть рабочее место', exact: true });

        if (role.kind === 'manager') {
          expect(profile.preview.baseUrl, 'payment shortcut uses the disposable storefront').toBe(STOREFRONT);
          const paymentPage = context.waitForEvent('page', { timeout: 10_000 });
          const paymentResponse = context.waitForEvent('response', {
            timeout: 10_000,
            predicate: (response) =>
              response.url() === `${STOREFRONT}/manager/payment-link` && response.request().isNavigationRequest(),
          });
          await page.getByRole('button', { name: 'Создать ссылку оплаты', exact: true }).click();
          const [popup, navigation] = await Promise.all([paymentPage, paymentResponse]);
          expect(navigation.request().method()).toBe('GET');
          expect(navigation.status(), 'isolated payment-builder navigation').toBe(200);
          await popup.close();

          await openWorkspace(page.locator('.launcher-card').filter({ hasText: 'Аналитика' }), page, 'analytics');
          console.log(JSON.stringify({ role: profile.roleKind, paymentNavigation: navigation.status(), cardTab: 'analytics' }));
          await openDashboard(page, dashboard);
        }

        if (useTouch) {
          await closeMobileStudioDrawers(page);
          await expect(workspace).toBeVisible();
          await expect(workspace).toBeEnabled();
          const [products] = await Promise.all([
            page.waitForResponse((response) =>
              new URL(response.url()).pathname === '/storefront-ops-bridge/workspace/products' &&
              response.request().method() === 'GET',
            ),
            openWorkspace(workspace, page, role.defaultTab, true),
          ]);
          expect(products.status(), 'mobile product list from the bridge').toBe(200);
          await closeMobileStudioDrawers(page);
          const [detail] = await Promise.all([
            page.waitForResponse((response) =>
              /^\/storefront-ops-bridge\/workspace\/products\/[^/]+$/.test(new URL(response.url()).pathname) &&
              response.request().method() === 'GET',
            ),
            page.locator('.storefront-ops button.list-card').first().tap(),
          ]);
          expect(detail.status(), 'mobile product detail from the bridge').toBe(200);
          await page.getByRole('button', { name: 'К списку', exact: true }).tap();
          await expect(page.getByPlaceholder('Название, слаг, бренд')).toBeVisible();
          console.log(JSON.stringify({ role: profile.roleKind, device: 'iPhone 13 WebKit', products: products.status(), detail: detail.status() }));
        } else if (role.defaultTab) {
          await openWorkspace(workspace, page, role.defaultTab);
        } else {
          await expect(workspace).toBeDisabled();
          await expect(page.locator('.launcher-empty')).toBeVisible();
        }
        console.log(JSON.stringify({ role: profile.roleKind, cards: expected, defaultTab: role.defaultTab ?? null }));
      } finally {
        try {
          await context?.close();
        } finally {
          await mobileBrowser?.close();
        }
      }
    }
  } finally {
    for (const path of fixtures) {
      try {
        const response = await request.delete(`${DIRECTUS}${path}`, adminOptions);
        expect.soft(response.status(), `remove synthetic fixture ${path}`).toBe(204);
      } catch (error) {
        expect.soft(error, `remove synthetic fixture ${path}`).toBeUndefined();
      }
    }
  }
});

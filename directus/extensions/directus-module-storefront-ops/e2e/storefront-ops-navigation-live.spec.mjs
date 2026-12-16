import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const BRIDGE = '/storefront-ops-bridge';
const NAV_NAME = 'Разделы управления витриной';

const TABS = [
  { label: 'Товары', id: 'products', route: '/workspace/products' },
  { label: 'Категории', id: 'categories', route: '/workspace/categories' },
  { label: 'Бренды', id: 'brands', route: '/workspace/brands' },
  { label: 'Остатки', id: 'inventory', route: '/workspace/inventory' },
  { label: 'Заказы', id: 'orders', route: '/admin/orders' },
  { label: 'Импорт', id: 'imports', route: '/admin/imports' },
  { label: 'Акции', id: 'promotions', route: '/admin/promotions' },
  { label: 'Налоги', id: 'tax', route: '/admin/tax-settings' },
  { label: 'Аналитика', id: 'analytics', route: '/admin/analytics/orders' },
  { label: 'Алерты', id: 'alerts', route: '/admin/alerts/low-stock' },
];

test.describe('storefront ops navigation live', () => {
  test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Functional audit not enabled');

  test('navigates every tab, refreshes and copies the current link', async ({ page, context }) => {
    const email = process.env.DIRECTUS_ADMIN_EMAIL;
    const password = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);

    await context.addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.fill('input[type=email]', email);
    await page.fill('input[type=password]', password);
    await page.press('input[type=password]', 'Enter');
    await expect.poll(() => new URL(page.url()).pathname).not.toContain('/login');

    const nav = page.getByRole('navigation', { name: NAV_NAME });
    const button = (label) => nav.getByRole('button', { name: label, exact: true });

    async function expectTabLoad(tab, action) {
      const [response] = await Promise.all([
        page.waitForResponse((response) =>
          new URL(response.url()).pathname === `${BRIDGE}${tab.route}` &&
          response.request().method() === 'GET'
        ),
        action(),
      ]);
      expect(response.status(), `bridge load for ${tab.id}`).toBe(200);
      await expect(button(tab.label)).toHaveAttribute('aria-current', 'page');
      await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe(tab.id);
    }

    const [initial, ...otherTabs] = TABS;
    await expectTabLoad(initial, () => page.goto(`${DIRECTUS}/admin/storefront-ops?tab=${initial.id}`));
    for (const tab of otherTabs) {
      await expectTabLoad(tab, () => button(tab.label).click());
    }

    await expectTabLoad(TABS.at(-1), () => page.getByRole('button', { name: 'Обновить', exact: true }).click());
    const notice = page.locator('.storefront-ops.workspace').getByRole('status');
    await expect(notice).toContainText('Раздел обновлён');
    await page.getByRole('button', { name: 'Закрыть уведомление', exact: true }).click();
    await expect(notice).toHaveCount(0);

    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: DIRECTUS });
    await page.getByRole('button', { name: 'Копировать ссылку' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  });
});

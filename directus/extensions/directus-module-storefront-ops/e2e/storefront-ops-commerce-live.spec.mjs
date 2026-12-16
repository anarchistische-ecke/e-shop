import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';

test.describe('storefront ops commerce live', () => {
  test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');

  test('brand create, update, search, reset and delete persist to the Java API', async ({ page }) => {
    const email = process.env.DIRECTUS_ADMIN_EMAIL;
    const password = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);

    const mark = Date.now().toString(36);
    const slug = `audit-brand-${mark}`;
    const name = `Audit Brand ${mark}`;
    let createdId;

    async function readBrand() {
      const response = await page.request.get(`${JAVA}/brands`, { maxRedirects: 0 });
      expect(response.status()).toBe(200);
      return (await response.json()).find((brand) => brand.slug === slug);
    }

    async function bridgeWrite(method, id, action) {
      const pathname = `/storefront-ops-bridge/brands${id ? `/${id}` : ''}`;
      const [response] = await Promise.all([
        page.waitForResponse((response) =>
          response.url() === `${DIRECTUS}${pathname}` && response.request().method() === method
        ),
        action(),
      ]);
      expect(response.ok(), `${method} ${pathname} returned ${response.status()}`).toBe(true);
      return response;
    }

    expect(await readBrand()).toBeUndefined();
    await page.context().addCookies([
      { name: 'license-banner-dismissed', value: 'true', url: DIRECTUS },
    ]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    const passwordInput = page.locator('input[type=password]');
    await passwordInput.fill(password);
    await passwordInput.press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));

    try {
      await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=brands`);
      const workspace = page.locator('.storefront-ops.workspace');
      const form = workspace.locator('#storefront-ops-brand-form');
      const brandCard = workspace.locator('button.list-card').filter({ hasText: name });
      const description = form.getByLabel('Описание');

      await workspace.getByRole('button', { name: 'Новый бренд', exact: true }).click();
      await form.getByLabel('Название').fill(name);
      await form.getByLabel('Слаг').fill(slug);
      await description.fill('Initial synthetic description');

      const created = await bridgeWrite('POST', '', () =>
        workspace.getByRole('button', { name: 'Создать бренд', exact: true }).click()
      );
      createdId = (await created.json()).id;
      expect(createdId).toBeTruthy();
      expect(await readBrand()).toMatchObject({ name, description: 'Initial synthetic description' });
      await expect(brandCard).toBeVisible();

      await description.fill('Unsaved edit');
      await workspace.getByRole('button', { name: 'Сбросить', exact: true }).click();
      await expect(description).toHaveValue('');
      expect(await readBrand()).toMatchObject({ description: 'Initial synthetic description' });
      await brandCard.click();
      await expect(description).toHaveValue('Initial synthetic description');
      await description.fill('Updated synthetic description');
      await bridgeWrite('PUT', createdId, () =>
        workspace.getByRole('button', { name: 'Сохранить бренд', exact: true }).click()
      );
      expect(await readBrand()).toMatchObject({ description: 'Updated synthetic description' });

      await page.reload();
      await brandCard.click();
      await expect(description).toHaveValue('Updated synthetic description');
      const search = workspace.getByPlaceholder('Название или слаг', { exact: true });
      await search.fill(`${slug}-absent`);
      await expect(brandCard).toHaveCount(0);
      await search.fill(slug);
      await expect(brandCard).toBeVisible();

      const remove = workspace.getByRole('button', { name: 'Удалить', exact: true });
      page.once('dialog', (dialog) => dialog.dismiss());
      await remove.click();
      expect(await readBrand()).toMatchObject({ name });

      await bridgeWrite('DELETE', createdId, () => {
        page.once('dialog', (dialog) => dialog.accept());
        return remove.click();
      });
      expect(await readBrand()).toBeUndefined();
      createdId = undefined;
    } finally {
      if (createdId) {
        const login = await page.request.post(`${DIRECTUS}/auth/login`, {
          data: { email, password, mode: 'json' },
          maxRedirects: 0,
        });
        expect(login.status()).toBe(200);
        const { data } = await login.json();
        await page.request.delete(`${DIRECTUS}/storefront-ops-bridge/brands/${createdId}`, {
          headers: { Authorization: `Bearer ${data.access_token}` },
          maxRedirects: 0,
        });
      }
    }
  });
});

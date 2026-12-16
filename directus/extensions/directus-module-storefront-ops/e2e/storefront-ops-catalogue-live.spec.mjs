import { test, expect } from '@playwright/test';

const DIRECTUS_URL = 'http://127.0.0.1:18555';
const JAVA_URL = 'http://127.0.0.1:18080';

const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const categoryName = `Synthetic Category ${suffix}`;
const categorySlug = `synthetic-category-${suffix}`;
const productName = `Synthetic Product ${suffix}`;
const productSlug = `synthetic-product-${suffix}`;
const specValue = `Spec ${suffix}`;

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Requires CMS_FUNCTIONAL_AUDIT=1');

async function apiLogin(request) {
  const response = await request.post(`${DIRECTUS_URL}/auth/login`, {
    maxRedirects: 0,
    data: {
      mode: 'json',
      email: process.env.DIRECTUS_ADMIN_EMAIL,
      password: process.env.DIRECTUS_ADMIN_PASSWORD,
    },
  });
  expect(response.status()).toBe(200);
  const body = await response.json();
  return body.data.access_token;
}

async function bridgeRequest(request, token, method, path, data) {
  return request.fetch(`${DIRECTUS_URL}/storefront-ops-bridge${path}`, {
    method,
    maxRedirects: 0,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    data,
  });
}

async function uiLogin(page) {
  await page.context().addCookies([
    { name: 'license-banner-dismissed', value: 'true', url: DIRECTUS_URL },
  ]);
  await page.goto(`${DIRECTUS_URL}/admin/login`);
  await page.locator('input[type=email]').fill(process.env.DIRECTUS_ADMIN_EMAIL);
  const password = page.locator('input[type=password]');
  await password.fill(process.env.DIRECTUS_ADMIN_PASSWORD);
  await password.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
}

test('storefront ops catalogue live flow', async ({ page, request }) => {
  let token;
  let categoryId;
  let productId;

  try {
    token = await apiLogin(request);
    await uiLogin(page);

    await page.goto(`${DIRECTUS_URL}/admin/storefront-ops?tab=categories`);
    await page.getByRole('button', { name: 'Новая категория' }).click();

    const categoryForm = page.locator('#storefront-ops-category-form');
    await expect(categoryForm).toBeVisible();
    await categoryForm.getByLabel('Название').fill(categoryName);
    await categoryForm.getByLabel('Слаг').fill(categorySlug);
    const positionInput = categoryForm.locator('input[type=number]');
    await expect(positionInput).toHaveValue('0');
    await expect(categoryForm.getByRole('button', { name: 'Раньше' })).toBeDisabled();
    await categoryForm.getByRole('button', { name: 'Позже' }).click();
    await expect(positionInput).toHaveValue('1');
    await categoryForm.getByRole('button', { name: 'Раньше' }).click();
    await expect(positionInput).toHaveValue('0');
    await categoryForm.getByRole('button', { name: 'Позже' }).click();
    await expect(positionInput).toHaveValue('1');

    const createCategoryResponse = page.waitForResponse(
      (r) => r.url().includes('/storefront-ops-bridge/categories') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Создать категорию' }).click();
    const createdCategory = await createCategoryResponse;
    expect(createdCategory.status()).toBe(201);
    const createdCategoryBody = await createdCategory.json();
    categoryId = createdCategoryBody.data?.id ?? createdCategoryBody.data?.item?.id ?? createdCategoryBody.id;

    const javaCategoryResponse = await request.get(`${JAVA_URL}/categories/${categorySlug}`);
    expect(javaCategoryResponse.status()).toBe(200);
    const javaCategory = await javaCategoryResponse.json();
    expect(javaCategory.name).toBe(categoryName);

    const categoryNameInput = categoryForm.getByLabel('Название');
    await expect(page.getByRole('button', { name: 'Сохранить категорию', exact: true })).toBeEnabled();
    await expect(categoryNameInput).toHaveValue(categoryName);
    await categoryNameInput.fill(`${categoryName} Updated`);

    const updateCategoryResponse = page.waitForResponse(
      (r) => r.url().includes(`/storefront-ops-bridge/categories/${categoryId}`) && r.request().method() === 'PUT',
    );
    await page.getByRole('button', { name: 'Сохранить категорию' }).click();
    const updatedCategory = await updateCategoryResponse;
    expect([200, 204]).toContain(updatedCategory.status());

    const javaCategoryUpdated = await request.get(`${JAVA_URL}/categories/${categorySlug}`);
    expect(javaCategoryUpdated.status()).toBe(200);
    expect((await javaCategoryUpdated.json()).name).toBe(`${categoryName} Updated`);
    await expect(page.getByRole('status')).toContainText('Категория сохранена');

    await page.getByRole('navigation', { name: 'Разделы управления витриной' }).getByRole('button', { name: 'Товары', exact: true }).click();
    await page.getByRole('button', { name: 'Новый товар' }).click();

    const productForm = page.locator('#storefront-ops-product-form');
    await expect(productForm).toBeVisible();
    await productForm.getByLabel('Название').fill(productName);
    await productForm.getByLabel('Слаг').fill(productSlug);
    await productForm.getByLabel('Описание', { exact: true }).fill('Synthetic description');

    await productForm.getByPlaceholder('Поиск по дереву').fill(categoryName);
    await productForm
      .locator('.choice-item')
      .filter({ hasText: `${categoryName} Updated` })
      .locator('input[type="checkbox"]')
      .check();

    await productForm.getByRole('button', { name: 'Добавить секцию' }).click();
    await productForm.getByLabel('Заголовок секции').fill('Technical');
    await productForm.getByRole('button', { name: 'Добавить параметр' }).click();
    await productForm.getByLabel('Параметр', { exact: true }).fill('Weight');
    await productForm.getByLabel('Значение').fill(specValue);

    const createProductResponse = page.waitForResponse(
      (r) => r.url().includes('/storefront-ops-bridge/products') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Создать товар' }).click();
    const createdProduct = await createProductResponse;
    expect(createdProduct.status()).toBe(201);
    const createdProductBody = await createdProduct.json();
    productId = createdProductBody.data?.id ?? createdProductBody.data?.item?.id ?? createdProductBody.id;

    const javaProductResponse = await request.get(`${JAVA_URL}/products/${productId}`);
    expect(javaProductResponse.status()).toBe(200);
    const javaProduct = await javaProductResponse.json();
    expect(javaProduct.categories).toEqual(expect.arrayContaining([expect.objectContaining({ slug: categorySlug })]));
    expect(javaProduct.specifications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ title: 'Technical', items: expect.arrayContaining([expect.objectContaining({ value: specValue })]) }),
      ]),
    );

    await expect(page.getByRole('button', { name: 'Сохранить товар', exact: true })).toBeEnabled();
    await productForm.getByLabel('Описание', { exact: true }).fill('Updated synthetic description');
    await page.getByRole('button', { name: 'Сохранить товар' }).click();

    await expect
      .poll(async () => {
        const res = await request.get(`${JAVA_URL}/products/${productId}`);
        if (res.status() !== 200) return null;
        return (await res.json()).description;
      })
      .toBe('Updated synthetic description');

    await expect(page.getByRole('button', { name: 'Сохранить товар', exact: true })).toBeEnabled();
    await page.getByRole('navigation', { name: 'Разделы товара' }).getByRole('button', { name: 'Варианты' }).click();

    const variantsPanel = page.locator('.panel-variants');
    await expect(variantsPanel).toBeVisible();
    await variantsPanel.getByRole('button', { name: 'Новый вариант' }).click();

    const variantSku = `SYN-VAR-${suffix}`;
    const variantName = `Synthetic Variant ${suffix}`;
    const variantEditor = variantsPanel.locator('.editor-form');
    await expect(variantEditor).toBeVisible();
    await variantEditor.getByLabel('SKU').fill(variantSku);
    await variantEditor.getByLabel('Название варианта').fill(variantName);
    await variantEditor.getByLabel('Цена').fill('1500.00');
    await variantEditor.getByLabel('Остаток').fill('7');

    const createVariantResponse = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `/storefront-ops-bridge/products/${productId}/variants` &&
        r.request().method() === 'POST',
      { timeout: 15000 },
    );
    const addVariantButton = variantEditor.getByRole('button', { name: 'Добавить вариант' });
    await expect(addVariantButton).toBeEnabled({ timeout: 10000 });
    await addVariantButton.click();
    const createdVariant = await createVariantResponse;
    expect(createdVariant.status()).toBe(201);
    const createdVariantBody = await createdVariant.json();
    const variantId =
      createdVariantBody.data?.id ?? createdVariantBody.data?.item?.id ?? createdVariantBody.id;
    expect(variantId).toBeTruthy();

    async function readVariant() {
      const response = await request.get(`${JAVA_URL}/products/${productId}`, { maxRedirects: 0 });
      expect(response.status(), 'public product with variants').toBe(200);
      return (await response.json()).variants.find((variant) => variant.id === variantId);
    }
    expect(await readVariant()).toMatchObject({ sku: variantSku, stock: 7 });

    const variantCard = variantsPanel
      .locator('.variant-card')
      .filter({ hasText: variantSku });
    await expect(variantCard).toBeVisible();
    await variantCard.getByRole('button', { name: 'Изменить' }).click();
    await expect(variantEditor.getByLabel('SKU')).toHaveValue(variantSku);
    await expect(variantEditor.getByLabel('Название варианта')).toHaveValue(variantName);
    await expect(variantEditor.getByLabel('Остаток')).toHaveValue('7');

    await variantEditor.getByLabel('Цена').fill('1777.00');

    const updateVariantPath = (url) =>
      url.pathname === `/storefront-ops-bridge/products/${productId}/variants/${variantId}`;
    const isVariantUpdate = (request) =>
      request.method() === 'PUT' && updateVariantPath(new URL(request.url()));
    let finishUpdate;
    const holdUpdate = new Promise((resolve) => {
      finishUpdate = resolve;
    });
    const delayVariantUpdate = async (route) => {
      if (isVariantUpdate(route.request())) await holdUpdate;
      await route.continue();
    };
    await page.route(updateVariantPath, delayVariantUpdate);
    const saveVariantButton = variantEditor.getByRole('button', { name: 'Сохранить вариант' });
    const newVariantButton = variantsPanel.getByRole('button', { name: 'Новый вариант' });
    const editVariantButton = variantCard.getByRole('button', { name: 'Изменить' });
    try {
      await expect(saveVariantButton).toBeEnabled({ timeout: 10000 });
      await Promise.all([
        page.waitForRequest(isVariantUpdate, { timeout: 15000 }),
        saveVariantButton.click(),
      ]);
      await expect(newVariantButton).toBeDisabled({ timeout: 2000 });
      await expect(editVariantButton).toBeDisabled({ timeout: 2000 });
      const updateVariantResponse = page.waitForResponse(
        (response) => isVariantUpdate(response.request()),
        { timeout: 15000 },
      );
      finishUpdate();
      expect([200, 204]).toContain((await updateVariantResponse).status());
    } finally {
      finishUpdate();
      await page.unroute(updateVariantPath, delayVariantUpdate);
    }

    expect(await readVariant()).toMatchObject({ price: { amount: 177700, currency: 'RUB' } });
    await expect(page.getByRole('status')).toContainText('Вариант сохранён');
    await expect(editVariantButton).toBeEnabled();

    await expect(variantCard).toBeVisible({ timeout: 10000 });
    const deleteVariantResponse = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === `/storefront-ops-bridge/products/${productId}/variants/${variantId}` &&
        r.request().method() === 'DELETE',
      { timeout: 15000 },
    );
    page.once('dialog', (dialog) => dialog.accept());
    await variantCard.getByRole('button', { name: 'Удалить' }).click();
    const deletedVariant = await deleteVariantResponse;
    expect(deletedVariant.status()).toBe(204);

    expect(await readVariant()).toBeUndefined();
    await expect(variantCard).toHaveCount(0);
    await expect(page.getByRole('status')).toContainText('Вариант удалён');

    const [deleteProduct] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/storefront-ops-bridge/products/${productId}` &&
        response.request().method() === 'DELETE'
      ),
      (async () => {
        page.once('dialog', (dialog) => dialog.accept());
        await page.locator('.detail-header-actions').getByRole('button', { name: 'Удалить', exact: true }).click();
      })(),
    ]);
    expect(deleteProduct.status()).toBe(204);
    productId = undefined;
    await expect(page.locator('button.list-card').filter({ hasText: productName })).toHaveCount(0);

    await page.goto(`${DIRECTUS_URL}/admin/storefront-ops?tab=categories`);
    await page.locator('button.list-card').filter({ hasText: `${categoryName} Updated` }).click();
    const [deleteCategory] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname === `/storefront-ops-bridge/categories/${categoryId}` &&
        response.request().method() === 'DELETE'
      ),
      (async () => {
        page.once('dialog', (dialog) => dialog.accept());
        await page.locator('.detail-header-actions').getByRole('button', { name: 'Удалить', exact: true }).click();
      })(),
    ]);
    expect(deleteCategory.status()).toBe(204);
    categoryId = undefined;
    const remaining = await request.get(`${JAVA_URL}/categories`, { maxRedirects: 0 });
    expect(remaining.status()).toBe(200);
    expect((await remaining.json()).some((category) => category.slug === categorySlug)).toBe(false);
  } finally {
    if (!token) {
      try {
        token = await apiLogin(request);
      } catch {
        token = undefined;
      }
    }
    if (token && productId) {
      await bridgeRequest(request, token, 'DELETE', `/products/${productId}`).catch(() => {});
    }
    if (token && categoryId) {
      await bridgeRequest(request, token, 'DELETE', `/categories/${categoryId}`).catch(() => {});
    }
  }
});

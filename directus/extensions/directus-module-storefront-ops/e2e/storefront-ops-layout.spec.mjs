import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const localEnv = readEnvFile(path.resolve(__dirname, '../../../.env'));
const DIRECTUS_BASE_URL =
  process.env.DIRECTUS_BASE_URL ||
  localEnv.DIRECTUS_PUBLIC_URL ||
  'http://localhost:8055';
const DIRECTUS_ADMIN_EMAIL =
  process.env.DIRECTUS_ADMIN_EMAIL ||
  localEnv.DIRECTUS_ADMIN_EMAIL ||
  'directus-admin@example.com';
const DIRECTUS_ADMIN_PASSWORD =
  process.env.DIRECTUS_ADMIN_PASSWORD ||
  localEnv.DIRECTUS_ADMIN_PASSWORD ||
  'Admin123!';

const VIEWPORTS = [
  { name: 'desktop-wide', width: 1920, height: 1080 },
  { name: 'desktop-constrained', width: 1366, height: 768 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
];

const categories = [
  {
    id: 'cat-bedroom',
    name: 'Постельное белье премиум',
    slug: 'postelnoe-bele-premium',
    fullPath: 'Дом / Спальня / Постельное белье премиум',
    depth: 2,
    imageUrl: '',
    isActive: true,
  },
  {
    id: 'cat-throws',
    name: 'Пледы и покрывала',
    slug: 'pledy-i-pokryvala',
    fullPath: 'Дом / Текстиль / Пледы и покрывала',
    depth: 2,
    imageUrl: '',
    isActive: true,
  },
];

const brandOptions = [{ id: 'brand-kazanova', name: 'KAZANOV.A', slug: 'kazanova' }];

const productSummaries = [
  {
    id: 'prod-dolce',
    name: '"Dolce Fiore Cotton" Тачки графит жемчуг',
    slug: 'dolce-fiore-cotton-tachki-grafit-zhemchug',
    description: 'Комплект с длинным названием для проверки переносов в карточках и формах.',
    isActive: true,
    brand: brandOptions[0],
    categories: [categories[0]],
    variantCount: 1,
    totalStock: 0,
    primaryImageUrl: '',
    overlay: { exists: true, status: 'published' },
  },
  {
    id: 'prod-rabbit',
    name: 'Rabbit Fur Collection Бежевый платина',
    slug: 'rabbit-fur-collection-bezheviy-platina',
    description: 'Позиция для длинных списков.',
    isActive: true,
    brand: brandOptions[0],
    categories: [categories[1]],
    variantCount: 2,
    totalStock: 200,
    primaryImageUrl: '',
    overlay: { exists: false, status: 'draft' },
  },
];

const productDetail = {
  item: {
    ...productSummaries[0],
    createdAt: '2026-06-01T09:00:00.000Z',
    updatedAt: '2026-06-10T17:30:00.000Z',
    specifications: [
      {
        title: 'Материал',
        description: 'Длинная секция характеристик',
        items: [
          { label: 'Состав', value: '100% хлопок сатин высокого качества' },
          { label: 'Плотность', value: 'Премиальная плотность для круглогодичного использования' },
        ],
      },
    ],
    variants: [
      {
        id: 'variant-dolce-15',
        sku: 'DOLCE-FIORE-COTTON-TACHKI-GRAFIT-ZHEMCHUG-15',
        name: '1,5',
        price: { amount: 1_050_000, currency: 'RUB' },
        stock: 0,
        weightGrossG: 1200,
        lengthMm: 380,
        widthMm: 280,
        heightMm: 90,
      },
    ],
    images: [],
  },
  brandOptions,
  categoryOptions: categories,
  overlay: { exists: true, status: 'published', key: productSummaries[0].slug },
};

const orderSummary = {
  id: 'order-scroll-regression',
  receiptEmail: 'incmet@mail.ru',
  status: 'PENDING',
  totalAmount: { amount: 550_000, currency: 'RUB' },
  managerEmail: 'lillia.viktorovna@yandex.ru',
  orderDate: '2026-06-10T18:32:00.000Z',
  archivedAt: null,
};

const orderDetail = {
  order: {
    ...orderSummary,
    contactName: 'Инна Метелица',
    contactPhone: '+7 900 000-00-00',
    homeAddress: 'Краснодар, улица с очень длинным названием, дом 15, квартира 99',
    paymentSummary: {
      status: 'PENDING',
      providerPaymentId: '31b8bdeb-000f-5001-9000-1b6f14cfd7aa',
      amount: { amount: 550_000, currency: 'RUB' },
      refundableAmount: { amount: 550_000, currency: 'RUB' },
      receiptRegistration: 'Формируется в YooKassa',
      refunds: [
        {
          id: 'refund-1',
          refundId: 'rfnd-long-id-for-layout-check',
          status: 'PENDING',
          amount: { amount: 100_000, currency: 'RUB' },
          refundDate: '2026-06-10T19:00:00.000Z',
          items: [{ id: 'order-item-1' }],
        },
      ],
    },
    items: Array.from({ length: 8 }, (_, index) => ({
      id: `order-item-${index + 1}`,
      productName: `${productSummaries[index % productSummaries.length].name} строка ${index + 1}`,
      variantName: `Размер ${index + 1}`,
      variantId: `variant-${index + 1}`,
      sku: `SKU-LONG-${index + 1}-STORE-FRONT-OPS-SCROLL-CHECK`,
      quantity: index + 1,
      unitPrice: { amount: 105_000 + index * 10_000, currency: 'RUB' },
    })),
  },
  shipment: {
    carrier: 'CDEK',
    trackingNumber: 'TRACK-STORE-FRONT-OPS-LONG-VALUE-1234567890',
  },
  rmaRequests: [
    {
      id: 'rma-1',
      rmaNumber: 'RMA-STORE-FRONT-OPS-0001',
      status: 'REQUESTED',
      reason: 'Проверка длинного текста причины возврата для адаптивной сетки.',
      managerComment: 'Комментарий менеджера с переносами.',
    },
  ],
  history: Array.from({ length: 10 }, (_, index) => ({
    id: `history-${index + 1}`,
    previousStatus: index === 0 ? '' : 'PENDING',
    nextStatus: index % 2 ? 'PAID' : 'PENDING',
    actor: index % 2 ? 'manager@example.com' : 'system',
    note: `Событие истории заказа ${index + 1} с длинным описанием для проверки переносов.`,
    createdAt: `2026-06-10T${String(8 + index).padStart(2, '0')}:00:00.000Z`,
  })),
};

const homePage = {
  id: 'page-home',
  slug: 'home',
  status: 'published',
  title: 'Домашний текстиль для уютного дома',
  summary: 'Редакционная витрина с hero-блоком, сервисными преимуществами, популярными разделами и CMS-подборками.',
  seo_title: 'Домашний текстиль для уютного дома',
  seo_description: 'Домашний текстиль для уютного дома: доставка по России, честные условия покупки и собственное производство.',
};

const homeSections = [
  {
    id: 'section-hero',
    page: homePage.id,
    status: 'published',
    internal_name: 'Главная — hero',
    section_type: 'hero',
    sort: 1,
    title: 'Обновите спальню без лишней суеты',
    body: 'Большой редакционный блок с длинным текстом, ссылками и выбором товара.',
    primary_cta_label: 'Смотреть каталог',
    primary_cta_url: '/catalog',
    secondary_cta_label: 'Новинки',
    secondary_cta_url: '/new',
    layout_variant: 'media_right',
    style_variant: 'accent',
  },
  {
    id: 'section-products',
    page: homePage.id,
    status: 'published',
    internal_name: 'Главная — бестселлеры',
    section_type: 'product_reference_list',
    sort: 2,
    title: 'Бестселлеры недели',
    body: 'Секция с повторяемыми карточками товаров.',
    layout_variant: 'cards',
    style_variant: 'default',
  },
  {
    id: 'section-categories',
    page: homePage.id,
    status: 'published',
    internal_name: 'Главная — основные разделы',
    section_type: 'category_reference_list',
    sort: 3,
    title: 'Основные разделы',
    body: 'Быстрый вход в популярные разделы.',
    layout_variant: 'cards',
    style_variant: 'default',
  },
];

const homeItems = [
  {
    id: 'hero-featured-product',
    page_section: 'section-hero',
    migration_key: 'home:fixture:hero-featured-product',
    status: 'published',
    reference_kind: 'product_slug',
    reference_key: productSummaries[0].slug,
    title: 'Выбор недели',
    sort: 1,
  },
  ...productSummaries.map((product, index) => ({
    id: `home-product-${index + 1}`,
    page_section: 'section-products',
    status: 'published',
    reference_kind: 'product_slug',
    reference_key: product.slug,
    title: product.name,
    label: 'Товар',
    description: `Описание карточки товара ${index + 1} с длинным текстом для проверки переносов.`,
    sort: index + 1,
  })),
  ...categories.map((category, index) => ({
    id: `home-category-${index + 1}`,
    page_section: 'section-categories',
    status: 'published',
    reference_kind: 'category_slug',
    reference_key: category.slug,
    title: category.name,
    label: 'Категория',
    description: `Описание категории ${index + 1}.`,
    sort: index + 1,
  })),
];

test.use({ baseURL: DIRECTUS_BASE_URL });

for (const viewport of VIEWPORTS) {
  test.describe(`Storefront Ops layout at ${viewport.name}`, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      await installStorefrontOpsMocks(page);
      await login(page);
      await page.evaluate(() => localStorage.removeItem('storefront-ops.workspace-state')).catch(() => null);
    });

    test('navigation exposes the correct control and reaches the last section', async ({ page }) => {
      await openStorefrontOps(page, 'tab=home');

      if (viewport.width >= 1024) {
        const nav = page.getByRole('navigation', { name: 'Разделы управления витриной' });
        await expect(nav).toBeVisible();
        await expect(nav.getByRole('button', { name: 'Алерты', exact: true })).toBeInViewport();
        const homeButton = nav.getByRole('button', { name: 'Главная', exact: true });
        await expect(homeButton).toHaveAttribute('aria-current', 'page');
        await expect(page.getByRole('combobox', { name: 'Раздел управления витриной' })).toHaveCount(0);
      } else {
        const select = page.getByRole('combobox', { name: 'Раздел управления витриной' });
        await expect(select).toBeVisible();
        await expect(page.getByRole('navigation', { name: 'Разделы управления витриной' })).toHaveCount(0);
        await expect(select).toHaveValue('home');
        await expect(select.locator('option[value=alerts]')).toHaveText('Алерты');
      }

      if (viewport.width >= 1024) {
        await page
          .getByRole('navigation', { name: 'Разделы управления витриной' })
          .getByRole('button', { name: 'Заказы', exact: true })
          .click();
      } else {
        await page
          .getByRole('combobox', { name: 'Раздел управления витриной' })
          .selectOption('orders');
      }

      await expect(page.locator('.workspace-list').getByRole('heading', { name: 'Заказы', exact: true })).toBeVisible();
      await expect(page).toHaveURL(/tab=orders/);

      if (viewport.width >= 1024) {
        await expect(
          page
            .getByRole('navigation', { name: 'Разделы управления витриной' })
            .getByRole('button', { name: 'Заказы', exact: true }),
        ).toHaveAttribute('aria-current', 'page');
      } else {
        await expect(
          page.getByRole('combobox', { name: 'Раздел управления витриной' }),
        ).toHaveValue('orders');
      }

      await expectNoHorizontalOverflow(page);
    });

    test('home detail scrolls without overflow or action overlap', async ({ page }) => {
      await openStorefrontOps(page, 'tab=home');
      await expect(page.locator('.detail-header h2', { hasText: 'Контент главной страницы' })).toBeVisible();
      await expectScrollContainer(page, scrollOwnerSelector(viewport, '.detail-card > .editor-form'));
      await expect(page.getByRole('button', { name: 'Сохранить и опубликовать' }).first()).toBeDisabled();
      await expectNoHorizontalOverflow(page);
      await expectNoActionOverlap(page);
    });

    test('product variants stay contained and vertically reachable', async ({ page }) => {
      await openStorefrontOps(page, 'tab=products&product=prod-dolce&panel=variants');
      await expect(page.locator('.panel-variants')).toBeVisible();
      await expectScrollContainer(page, scrollOwnerSelector(viewport, '.panel-variants'));
      await expect(page.locator('.panel-variants .button-primary', { hasText: /Добавить вариант|Сохранить вариант/ })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectNoActionOverlap(page);
    });

    test('products search resets offset and paging', async ({ page }) => {
      await page.route(url => url.pathname === '/storefront-ops-bridge/workspace/products', route => {
        const url = new URL(route.request().url());
        const q = url.searchParams.get('q');
        const offset = Number(url.searchParams.get('offset') || 0);
        const item = { id: `prod-synthetic-${offset}`, name: q === 'needle' && offset === 0 ? 'Server match' : `Synthetic product ${offset}`, slug: `synthetic-${offset}`, isActive: true, variantCount: 0, totalStock: 0 };
        return route.fulfill({ json: { items: [item], total: q ? 1 : 121 } });
      });
      await openStorefrontOps(page, 'tab=products');
      const list = page.locator('.workspace-list');
      await expect(list.getByText('Synthetic product 0')).toBeVisible();
      await list.getByRole('button', { name: 'Следующая страница' }).click();
      await expect(list.getByText('Synthetic product 120')).toBeVisible();
      await list.locator('input[type=search]').fill('needle');
      await expect(list.getByText('Server match')).toBeVisible();
      await expect(list.getByText('Synthetic product 0')).not.toBeVisible();
      await list.getByText('Сбросить').click();
      await expect(list.getByText('Synthetic product 0')).toBeVisible();
    });

    test('orders filters apply and reset without overflow', async ({ page }) => {
      await openStorefrontOps(page, 'tab=orders');
      const list = page.locator('.workspace-list');
      await expect(list).toBeVisible();

      const filters = list.locator('summary', { hasText: 'Фильтры' });
      await filters.click();

      const filterPanel = list.locator('details[open] form');
      await expect(filterPanel).toBeVisible();

      await filterPanel.getByLabel('Ожидает оплаты').check();
      await filterPanel.getByLabel('Оплачен').check();
      await filterPanel.getByLabel('Менеджер').selectOption('__unassigned__');
      await filterPanel.getByRole('button', { name: 'Сегодня' }).click();
      expect(await filterPanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const capture = async button => {
        const [request] = await Promise.all([
          page.waitForRequest(req => new URL(req.url()).pathname === '/storefront-ops-bridge/admin/orders'),
          button.click(),
        ]);
        return new URL(request.url()).searchParams;
      };
      const applied = await capture(filterPanel.getByRole('button', { name: 'Применить фильтры' }));
      expect(applied.get('status')).toBe('PENDING,PAID');
      expect(applied.get('manager')).toBe('__unassigned__');
      expect(applied.get('from')).toBeTruthy();
      expect(applied.get('to')).toBeTruthy();

      await expect(list.getByRole('button', { name: 'Убрать фильтр Оплачен' })).toBeVisible();
      await expect(filterPanel).toBeHidden();
      const reset = await capture(list.getByRole('button', { name: 'Сбросить', exact: true }));
      for (const key of ['status', 'manager', 'from', 'to']) expect(reset.has(key)).toBe(false);
      await expect(list.getByRole('button', { name: 'Убрать фильтр Оплачен' })).toHaveCount(0);
      await filters.click();
      await expect(filterPanel.getByLabel('Оплачен')).not.toBeChecked();
    });

    test('orders archived filter shows empty state and reset restores summary', async ({ page }) => {
      await page.route(
        (url) => url.pathname === '/storefront-ops-bridge/admin/orders',
        (route) => {
          const mode = new URL(route.request().url()).searchParams.get('archived');
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              items: mode === 'archived' ? [] : [orderSummary],
            }),
          });
        },
      );
      await openStorefrontOps(page, 'tab=orders');
      const list = page.locator('.workspace-list');
      const filters = list.locator('summary', { hasText: 'Фильтры' });
      await filters.click();
      await list.getByRole('combobox', { name: 'Архив', exact: true }).selectOption('archived');
      await list.getByRole('button', { name: 'Применить фильтры' }).click();
      await expect(list.getByText('Заказы не найдены')).toBeVisible();
      await list.getByRole('button', { name: 'Убрать фильтр Архив' }).click();
      await expect(list.getByRole('button', { name: orderSummary.receiptEmail })).toBeVisible();
    });

    test('orders detail scrolls on desktop and remains contained', async ({ page }) => {
      await openStorefrontOps(page, 'tab=orders');
      await page.getByRole('button', { name: /incmet@mail\.ru/ }).click();
      await expect(page.locator('.orders-detail-content')).toBeVisible();
      await expectScrollContainer(page, scrollOwnerSelector(viewport, '.orders-detail-content'));
      await expect(page.locator('.orders-detail-content', { hasText: 'История статусов' })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      await expectNoActionOverlap(page);
    });
  });
}

test.describe('Storefront Ops layout mobile dirty state', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test.beforeEach(async ({ page }) => {
    await installStorefrontOpsMocks(page);
    await login(page);
    await page.evaluate(() => localStorage.removeItem('storefront-ops.workspace-state')).catch(() => null);
  });

  test('dismissing unsaved-changes dialog keeps current selection and edits', async ({ page }) => {
    await openStorefrontOps(page, 'tab=products&product=prod-dolce&panel=main');

    const nameInput = page.getByLabel('Название', { exact: true });
    await expect(nameInput).toBeVisible();
    const edited = `${await nameInput.inputValue()} edited`;
    await nameInput.fill(edited);

    page.once('dialog', (dialog) => dialog.dismiss());
    await page
      .getByRole('combobox', { name: 'Раздел управления витриной' })
      .selectOption('orders');

    await expect(
      page.getByRole('combobox', { name: 'Раздел управления витриной' }),
    ).toHaveValue('products');
    await expect(nameInput).toHaveValue(edited);
    await expect(page).toHaveURL(/tab=products/);
  });
});

test('order list badges use status colors while pending stays neutral', async ({ page }) => {
  await installStorefrontOpsMocks(page);
  await page.route((url) => url.pathname === '/storefront-ops-bridge/admin/orders', (route) => {
    const sampleOrders = [
      { ...orderSummary, id: 'badge-paid', receiptEmail: 'paid@example.test', status: 'PAID' },
      { ...orderSummary, id: 'badge-cancelled', receiptEmail: 'cancelled@example.test', status: 'CANCELLED' },
      { ...orderSummary, id: 'badge-archived', receiptEmail: 'archived@example.test', status: 'PAID', archivedAt: '2025-01-01T00:00:00.000Z' },
      { ...orderSummary, id: 'badge-pending', receiptEmail: 'pending@example.test', status: 'PENDING' },
    ];
    return json(route, { items: sampleOrders });
  });
  await login(page);
  await openStorefrontOps(page, 'tab=orders');

  const badges = page.locator('.order-row .pill');
  await expect(badges).toHaveText(['Оплачен', 'Отменен', 'В архиве', 'Ожидает оплаты']);
  const [paid, cancelled, archived] = await badges.evaluateAll((elements) => elements.slice(0, 3).map((pill) => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    context.fillStyle = getComputedStyle(pill).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
    return { r, g, b };
  }));

  expect(paid.g).toBeGreaterThan(paid.r);
  expect(paid.g).toBeGreaterThan(paid.b);
  expect(cancelled.r).toBeGreaterThan(cancelled.g);
  expect(cancelled.r).toBeGreaterThan(cancelled.b);
  expect(Math.max(archived.r, archived.g, archived.b) - Math.min(archived.r, archived.g, archived.b)).toBeLessThan(12);
  const neutral = await page.locator('.storefront-ops.workspace').evaluate((workspace) => {
    const pill = document.createElement('span');
    pill.className = 'pill pill-neutral';
    workspace.append(pill);
    const color = getComputedStyle(pill).backgroundColor;
    pill.remove();
    return color;
  });
  await expect(badges.last()).toHaveCSS('background-color', neutral);
});

test.describe('Storefront Ops touch order navigation', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('returns to the same order and scroll position', async ({ page }) => {
    await installStorefrontOpsMocks(page);
    await page.route((url) => url.pathname === '/storefront-ops-bridge/admin/orders', (route) => {
      const sampleOrders = Array.from({ length: 20 }, (_, index) => ({
        ...orderSummary,
        id: `test-order-${index}`,
        receiptEmail: `buyer-${index}@example.test`,
      }));
      return json(route, { items: [...sampleOrders, orderSummary] });
    });
    await login(page);
    await openStorefrontOps(page, 'tab=orders');

    const workspace = page.locator('.storefront-ops.workspace');
    const order = workspace.locator('.workspace-list').getByRole('button', { name: new RegExp(orderSummary.id) });
    await order.scrollIntoViewIfNeeded();
    const previousPosition = await workspace.evaluate((element) => element.scrollTop);
    expect(previousPosition).toBeGreaterThan(0);
    await order.press('Enter');

    const back = page.getByRole('button', { name: 'К списку', exact: true });
    await expect(back).toBeFocused();
    await expect(page.getByRole('heading', { name: orderSummary.receiptEmail })).toBeInViewport();
    await expect.poll(() => workspace.evaluate((element) => element.scrollTop)).toBe(0);

    await back.click();
    await expect(order).toBeFocused();
    await expect.poll(() => workspace.evaluate(
      (element, expected) => Math.abs(element.scrollTop - expected),
      previousPosition,
    )).toBeLessThanOrEqual(2);
  });
});

test.describe('Storefront Ops homepage publication workflow', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test.beforeEach(async ({ page }) => {
    await login(page);
    await page.evaluate(() => localStorage.removeItem('storefront-ops.workspace-state')).catch(() => null);
  });

  test('persists a published edit, reads it back, invalidates caches, and verifies publication', async ({ page }) => {
    const mock = await installStorefrontOpsMocks(page);
    await openStorefrontOps(page, 'tab=home');

    const title = page.getByLabel('Заголовок страницы');
    await expect(title).toHaveValue(homePage.title);
    await title.fill('Обновлённая главная для проверки публикации');
    await expect(page.locator('.pane-header', { hasText: 'есть несохранённые изменения' })).toBeVisible();

    const saveButton = page.locator('.detail-header-actions').getByRole('button', { name: 'Сохранить и опубликовать' });
    await expect(saveButton).toBeEnabled();
    await saveButton.click();

    await expect(page.getByText('Главная сохранена, опубликована и проверена на витрине.')).toBeVisible();
    await expect(title).toHaveValue('Обновлённая главная для проверки публикации');
    await expect(saveButton).toBeDisabled();

    expect(mock.requests.some((request) => request.method === 'PATCH' && request.path === '/items/page/page-home')).toBe(true);
    expect(mock.requests.filter((request) => request.path === '/admin/content/cache/invalidate')).toHaveLength(2);
    expect(mock.requests.some((request) => request.path === '/admin/content/publish-check')).toBe(true);
  });

  test('does not report publication success when cache invalidation fails', async ({ page }) => {
    const mock = await installStorefrontOpsMocks(page, { invalidationSuccessful: false });
    await openStorefrontOps(page, 'tab=home');

    await page.getByLabel('Заголовок страницы').fill('Изменение с ошибкой Redis');
    await page.locator('.detail-header-actions').getByRole('button', { name: 'Сохранить и опубликовать' }).click();

    await expect(page.locator('.status-banner-error')).toContainText('Redis недоступен');
    await expect(page.getByText('Главная сохранена, опубликована и проверена на витрине.')).toHaveCount(0);
    expect(mock.requests.some((request) => request.path === '/admin/content/publish-check')).toBe(false);
  });

  test('legacy Home adds, moves, copies and archives children and resets unsaved edits', async ({ page }) => {
    const mock = await installStorefrontOpsMocks(page);
    await openStorefrontOps(page, 'tab=home');
    const addSection = page.locator('.home-add-section');
    await addSection.getByLabel('Добавить секцию').selectOption('feature_list');
    await addSection.getByRole('button', { name: 'Добавить', exact: true }).click();
    const activeSection = page.locator('.section-block-active');
    const addChild = activeSection.getByRole('button', { name: 'Добавить элемент', exact: true });
    const children = activeSection.locator('.selector-card article.list-card');
    const saveButton = page.locator('.detail-header > .detail-header-actions')
      .getByRole('button', { name: 'Сохранить и опубликовать', exact: true });
    async function save() {
      await saveButton.click();
      await expect(page.getByText('Главная сохранена, опубликована и проверена на витрине.', { exact: true })).toBeVisible();
      await expect(saveButton).toBeDisabled();
    }

    await addChild.click();
    await children.nth(0).getByLabel('Заголовок', { exact: true }).fill('Первый дочерний элемент');
    await addChild.click();
    await children.nth(1).getByLabel('Заголовок', { exact: true }).fill('Второй дочерний элемент');
    await expect(children.nth(0).getByRole('button', { name: '↑', exact: true })).toBeDisabled();
    await children.nth(1).getByRole('button', { name: '↑', exact: true }).click();
    await expect(children.locator('.list-card-head strong')).toHaveText(['Второй дочерний элемент', 'Первый дочерний элемент']);
    expect(mock.requests.filter(({ method }) => method !== 'GET')).toHaveLength(0);
    await save();

    const [original] = mock.state.sections.filter((section) => section.section_type === 'feature_list');
    expect(original).toMatchObject({ page: homePage.id, sort: 4, status: 'published' });
    const originalChildren = mock.state.items.filter((item) => item.page_section === original.id);
    const expectedChildren = [
      { title: 'Второй дочерний элемент', sort: 1, status: 'published' },
      { title: 'Первый дочерний элемент', sort: 2, status: 'published' },
    ];
    expect(originalChildren).toMatchObject(expectedChildren);
    expect(mock.requests.filter(({ method, path, data }) =>
      method === 'POST' && path === '/items/page_section_items' && data.page_section === original.id,
    ).map(({ data }) => data)).toMatchObject(expectedChildren);
    const outline = page.locator('.home-outline article.list-card');
    await outline.filter({ has: page.getByText(original.internal_name, { exact: true }) }).click();
    await expect(children.locator('.list-card-head strong')).toHaveText(expectedChildren.map(({ title }) => title));
    await activeSection.getByRole('button', { name: 'Дублировать', exact: true }).click();
    await expect(children.locator('.list-card-head strong')).toHaveText(expectedChildren.map(({ title }) => title));
    const copyName = `${original.internal_name} — копия`;
    const copyOutline = outline.filter({ has: page.getByText(copyName, { exact: true }) });
    await copyOutline.getByRole('button', { name: '↑', exact: true }).click();
    await save();

    const copy = mock.state.sections.find((section) => section.internal_name === copyName);
    expect(copy).toMatchObject({ page: homePage.id, sort: 4, status: 'published' });
    expect(original.sort).toBe(5);
    const copyChildren = mock.state.items.filter((item) => item.page_section === copy.id);
    expect(copyChildren).toMatchObject(expectedChildren);
    for (const [index, child] of copyChildren.entries()) {
      expect(child.id).not.toBe(originalChildren[index].id);
      expect(child.migration_key).not.toBe(originalChildren[index].migration_key);
    }

    await outline.filter({ has: page.getByText(original.internal_name, { exact: true }) }).click();
    await children.nth(0).getByRole('button', { name: 'Убрать', exact: true }).click();
    await activeSection.getByRole('button', { name: 'Архив', exact: true }).click();
    await save();
    const [removed, remaining] = originalChildren;
    expect(mock.requests).toContainEqual({
      method: 'PATCH',
      path: `/items/page_section_items/${removed.id}`,
      data: { status: 'archived', reference_kind: 'none', reference_key: null, sort: 999 },
    });
    expect(remaining).toMatchObject({ status: 'published', sort: 1 });
    expect(original.status).toBe('archived');
    expect(copy.status).toBe('published');
    expect(copyChildren).toMatchObject(expectedChildren);

    await copyOutline.click();
    await addChild.click();
    await children.last().getByLabel('Заголовок', { exact: true }).fill('Несохранённый черновик');
    await expect(saveButton).toBeEnabled();
    const writesBeforeRefresh = mock.requests.filter(({ method }) => method !== 'GET').length;
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Обновить', exact: true }).click();
    await expect(saveButton).toBeDisabled();
    await copyOutline.click();
    await expect(children.locator('.list-card-head strong')).toHaveText(expectedChildren.map(({ title }) => title));
    expect(mock.requests.filter(({ method }) => method !== 'GET')).toHaveLength(writesBeforeRefresh);
  });

  test('legacy Home hero copy preserves the original featured product and creates a new child', async ({ page }) => {
    const mock = await installStorefrontOpsMocks(page);
    await openStorefrontOps(page, 'tab=home');
    const outline = page.locator('.home-outline article.list-card');
    await outline.filter({ has: page.getByText(homeSections[0].internal_name, { exact: true }) }).click();
    await page.locator('.section-block-active').getByRole('button', { name: 'Дублировать', exact: true }).click();
    await page.locator('.detail-header > .detail-header-actions')
      .getByRole('button', { name: 'Сохранить и опубликовать', exact: true }).click();
    await expect(page.getByText('Главная сохранена, опубликована и проверена на витрине.', { exact: true })).toBeVisible();

    const copy = mock.state.sections.find((section) => section.section_type === 'hero' && section.id !== 'section-hero');
    expect(copy).toBeTruthy();
    const original = mock.state.items.find((item) => item.id === 'hero-featured-product');
    const expectedReference = {
      reference_kind: 'product_slug',
      reference_key: productSummaries[0].slug,
      status: 'published',
      sort: 0,
    };
    expect(original).toMatchObject({
      ...expectedReference,
      page_section: 'section-hero',
      migration_key: homeItems[0].migration_key,
    });
    const copyItem = mock.state.items.find((item) => item.page_section === copy.id);
    expect(copyItem).toMatchObject(expectedReference);
    expect(copyItem.id).not.toBe(original.id);
    expect(copyItem.migration_key).not.toBe(original.migration_key);
    const childPost = mock.requests.find(({ method, path, data }) =>
      method === 'POST' && path === '/items/page_section_items' && data.page_section === copy.id,
    );
    expect(childPost?.data).toMatchObject(expectedReference);
  });
});

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  return Object.fromEntries(
    fs.readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const index = line.indexOf('=');
        const key = line.slice(0, index).trim();
        const value = line.slice(index + 1).trim().replace(/^['"]|['"]$/g, '');
        return [key, value];
      })
  );
}

async function login(page) {
  await page.goto('/admin/login');
  const emailInput = page.locator('input[type="email"], input[name="email"], input[autocomplete="username"]').first();
  try {
    await emailInput.waitFor({ state: 'visible', timeout: 10_000 });
  } catch {
    return;
  }
  await emailInput.fill(DIRECTUS_ADMIN_EMAIL);
  const passwordInput = page.locator('input[type="password"], input[name="password"], input[autocomplete="current-password"]').first();
  await passwordInput.fill(DIRECTUS_ADMIN_PASSWORD);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 30_000 }).catch(() => null),
    passwordInput.press('Enter'),
  ]);
  // The local Studio installation can show its first-run dialog on every navigation.
  await page.context().addCookies([{
    name: 'license-banner-dismissed',
    value: 'true',
    url: DIRECTUS_BASE_URL,
  }]);
}

async function openStorefrontOps(page, query) {
  await page.goto(`/admin/storefront-ops?${query}`);
  await page.waitForSelector('.storefront-ops.workspace', { timeout: 30_000 });
}

function scrollOwnerSelector(viewport, desktopSelector) {
  return viewport.width >= 720 ? desktopSelector : '.storefront-ops.workspace';
}

async function expectScrollContainer(page, selector) {
  const locator = page.locator(selector).first();
  await expect(locator).toBeVisible();
  const before = await locator.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    scrollTop: element.scrollTop,
  }));
  expect(before.scrollHeight, `${selector} should have overflow content`).toBeGreaterThan(before.clientHeight + 8);
  await locator.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  const after = await locator.evaluate((element) => element.scrollTop);
  expect(after, `${selector} should accept vertical scroll`).toBeGreaterThan(before.scrollTop);
}

async function expectNoHorizontalOverflow(page) {
  const result = await page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const root = document.querySelector('.storefront-ops.workspace');
    const docOverflow = Math.max(
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
      document.body.scrollWidth - window.innerWidth
    );
    const rootOverflow = root ? root.scrollWidth - root.clientWidth : 0;
    const detailOverflow = Array.from(document.querySelectorAll(
      '.storefront-ops .workspace-list, .storefront-ops .workspace-detail, .storefront-ops .detail-card, .storefront-ops .detail-content, .storefront-ops .editor-form'
    ))
      .filter(visible)
      .map((element) => ({
        className: element.className,
        overflow: Math.round(element.scrollWidth - element.clientWidth),
      }))
      .filter((entry) => entry.overflow > 2);
    const rootRect = root?.getBoundingClientRect();
    const spills = rootRect
      ? Array.from(document.querySelectorAll(
          '.storefront-ops .workspace-list :is(.list-card, .form-grid, .ops-field, input, select, textarea, button), .storefront-ops .workspace-detail :is(.detail-card, .detail-content, .editor-form, .section-block, .selector-card, .merch-card, .variant-card, .media-card, .metric-card, .form-grid, .ops-field, input, select, textarea, button)'
        ))
          .filter(visible)
          .map((element) => {
            const rect = element.getBoundingClientRect();
            return {
              tag: element.tagName.toLowerCase(),
              className: element.className,
              left: Math.round(rect.left - rootRect.left),
              right: Math.round(rect.right - rootRect.right),
            };
          })
          .filter((entry) => entry.left < -2 || entry.right > 2)
          .slice(0, 8)
      : [];
    return { docOverflow, rootOverflow, detailOverflow, spills };
  });

  expect(result.docOverflow, JSON.stringify(result)).toBeLessThanOrEqual(2);
  expect(result.rootOverflow, JSON.stringify(result)).toBeLessThanOrEqual(2);
  expect(result.detailOverflow, JSON.stringify(result)).toEqual([]);
  expect(result.spills, JSON.stringify(result)).toEqual([]);
}

async function expectNoActionOverlap(page) {
  const overlaps = await page.evaluate(() => {
    const visible = (element) => {
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const intersects = (a, b) => (
      a.left < b.right &&
      a.right > b.left &&
      a.top < b.bottom &&
      a.bottom > b.top
    );
    const actions = Array.from(document.querySelectorAll('.storefront-ops .sticky-actions')).filter(visible);
    const fields = Array.from(document.querySelectorAll('.storefront-ops input, .storefront-ops select, .storefront-ops textarea')).filter(visible);
    return actions.flatMap((action) => {
      const actionRect = action.getBoundingClientRect();
      return fields
        .filter((field) => !action.contains(field) && intersects(actionRect, field.getBoundingClientRect()))
        .map((field) => ({
          action: action.className,
          field: field.outerHTML.slice(0, 120),
        }));
    }).slice(0, 8);
  });

  expect(overlaps, JSON.stringify(overlaps)).toEqual([]);
}

async function installStorefrontOpsMocks(page, { invalidationSuccessful = true } = {}) {
  const state = {
    page: structuredClone(homePage),
    sections: structuredClone(homeSections),
    items: structuredClone(homeItems),
    siteSettings: {
      announcement_banner: {
        id: 'banner-main',
        status: 'published',
        internal_name: 'Баннер в шапке',
        short_text: 'Новые условия доставки опубликованы',
      },
    },
    collections: [],
    collectionItems: [],
  };
  const requests = [];

  await page.route('**/storefront-ops-bridge/**', async (route) => {
    const url = new URL(route.request().url());
    const bridgePath = url.pathname.split('/storefront-ops-bridge')[1] || '';
    requests.push({
      method: route.request().method(),
      path: bridgePath,
      data: route.request().postDataJSON?.() || null,
    });

    if (bridgePath === '/access-profile') {
      return json(route, {
        id: 'directus-admin',
        email: DIRECTUS_ADMIN_EMAIL,
        roleKind: 'admin',
        roleId: 'admin',
        roleName: 'Administrator',
        roleAdminAccess: true,
        preview: { baseUrl: 'http://localhost:3000' },
        features: { legacyHomeEnabled: true },
      });
    }
    if (bridgePath === '/workspace/summary') {
      return json(route, {
        productCount: productSummaries.length,
        categoryCount: categories.length,
        brandCount: brandOptions.length,
        inventoryCount: 185,
        orderCount: 1,
      });
    }
    if (bridgePath === '/workspace/products/prod-dolce') {
      return json(route, productDetail);
    }
    if (bridgePath === '/workspace/products') {
      return json(route, {
        items: productSummaries,
        brandOptions,
        categoryOptions: categories,
        overlayReadFailed: false,
      });
    }
    if (bridgePath === '/workspace/categories') {
      return json(route, {
        items: categories,
        parentOptions: categories,
        overlayReadFailed: false,
      });
    }
    if (bridgePath === '/workspace/brands') {
      return json(route, { items: brandOptions });
    }
    if (bridgePath === '/workspace/inventory') {
      return json(route, { items: [] });
    }
    if (bridgePath === '/admin/orders/order-scroll-regression') {
      return json(route, orderDetail);
    }
    if (bridgePath === '/admin/orders') {
      return json(route, { items: [orderSummary] });
    }
    if (bridgePath === '/media/uploads' && route.request().method() === 'GET') {
      return json(route, []);
    }
    if (bridgePath === '/admin/promotions/active') {
      return json(route, []);
    }
    if (bridgePath === '/admin/content/cache/invalidate') {
      return json(route, invalidationSuccessful
        ? { successful: true, deletedKeys: 1 }
        : { successful: false, deletedKeys: 0, error: 'Redis недоступен' });
    }
    if (bridgePath === '/admin/content/publish-check') {
      return json(route, {
        successful: true,
        published: true,
        issues: [],
        sectionCount: state.sections.length,
        referenceCount: state.items.length,
      });
    }
    if (bridgePath.startsWith('/admin/')) {
      return json(route, { items: [] });
    }
    return json(route, {});
  });

  await page.route('**/items/**', async (route) => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;
    const method = route.request().method();
    const data = route.request().postDataJSON?.() || {};
    requests.push({ method, path: pathname, data });

    if (method === 'PATCH' && pathname.endsWith(`/items/page/${state.page.id}`)) {
      Object.assign(state.page, data);
      return json(route, { data: state.page });
    }
    if (method === 'PATCH' && pathname.endsWith('/items/site_settings')) {
      Object.assign(state.siteSettings, data);
      return json(route, { data: state.siteSettings });
    }
    if (method === 'PATCH' && pathname.includes('/items/banner/')) {
      Object.assign(state.siteSettings.announcement_banner, data);
      return json(route, { data: state.siteSettings.announcement_banner });
    }
    if (method === 'POST' && pathname.endsWith('/items/banner')) {
      state.siteSettings.announcement_banner = { id: 'banner-created', ...data };
      return json(route, { data: state.siteSettings.announcement_banner });
    }
    if (method === 'PATCH' && pathname.includes('/items/page_sections/')) {
      const id = pathname.split('/').pop();
      const record = state.sections.find((section) => section.id === id);
      Object.assign(record, data);
      return json(route, { data: record });
    }
    if (method === 'POST' && pathname.endsWith('/items/page_sections')) {
      const record = { id: `section-${state.sections.length + 1}`, ...data };
      state.sections.push(record);
      return json(route, { data: record });
    }
    if (method === 'PATCH' && pathname.includes('/items/page_section_items/')) {
      const id = pathname.split('/').pop();
      const record = state.items.find((item) => item.id === id);
      Object.assign(record, data);
      return json(route, { data: record });
    }
    if (method === 'POST' && pathname.endsWith('/items/page_section_items')) {
      const record = { id: `item-${state.items.length + 1}`, ...data };
      state.items.push(record);
      return json(route, { data: record });
    }
    if (pathname.endsWith('/items/page')) {
      return json(route, { data: [state.page] });
    }
    if (pathname.endsWith('/items/page_sections')) {
      return json(route, { data: [...state.sections].sort((a, b) => a.sort - b.sort) });
    }
    if (pathname.endsWith('/items/page_section_items')) {
      return json(route, { data: [...state.items].sort((a, b) => a.sort - b.sort) });
    }
    if (pathname.endsWith('/items/site_settings')) {
      return json(route, { data: state.siteSettings });
    }
    if (pathname.endsWith('/items/storefront_collection')) {
      return json(route, { data: state.collections });
    }
    if (pathname.endsWith('/items/storefront_collection_item')) {
      return json(route, { data: state.collectionItems });
    }
    return route.fallback();
  });

  return { state, requests };
}

async function json(route, payload) {
  return route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  });
}

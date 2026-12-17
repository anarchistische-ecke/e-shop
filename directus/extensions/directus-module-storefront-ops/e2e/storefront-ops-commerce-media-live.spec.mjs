import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STORAGE = 'http://127.0.0.1:19000';
const BRIDGE = '/storefront-ops-bridge';
const STORAGE_CONTAINER = 'eshop-cms-functional-storage-1';

const firstPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');
const secondPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIUlEQVR4nGN4++QcVRDDqEFvR8Po7Wg6ejKaRZ6QX4wAAM2Y7q6KPctuAAAAAElFTkSuQmCC', 'base64');

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');
test.use({ actionTimeout: 10_000, trace: 'off', video: 'off' });
test.setTimeout(110_000);

function imageFile(name, buffer) {
  return { name, mimeType: 'image/png', buffer };
}

function fixtureStorage(resource, entityId, batchIds) {
  const project = execFileSync('docker', [
    'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', STORAGE_CONTAINER,
  ], { encoding: 'utf8' }).trim();
  expect(project, 'Use only the disposable audit MinIO').toBe('eshop-cms-functional');
  for (const id of [entityId, ...batchIds]) {
    expect(id, 'Use only fixture UUID prefixes').toMatch(/^[a-f0-9-]{36}$/);
  }

  const paths = [
    `audit/directus/${resource}/${entityId}/`,
    `audit/directus/media/${resource}/${entityId}/`,
    ...batchIds.map((id) => `audit/directus/media-upload-pending/${id}/`),
  ];
  execFileSync('docker', ['exec', STORAGE_CONTAINER, 'sh', '-ec', [
    'MC_CONFIG_DIR=$(mktemp -d)',
    'export MC_CONFIG_DIR',
    "trap 'rm -rf \"$MC_CONFIG_DIR\"' EXIT",
    'mc alias set audit http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null',
    'mc rm --quiet --recursive --force "$@" >/dev/null',
  ].join('\n'), 'audit-media-cleanup', ...paths], { stdio: 'pipe' });
}

async function setup(page, request) {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);
  const health = await request.get(`${JAVA}/health/media`, { maxRedirects: 0 });
  expect(health.status(), 'Local media processor health').toBe(200);
  expect(await health.json()).toMatchObject({ status: 'UP', uploadsEnabled: true, processorEnabled: true });
  const auth = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' }, maxRedirects: 0,
  });
  expect(auth.status(), 'Directus API login').toBe(200);
  const { data } = await auth.json();
  const headers = { Authorization: `Bearer ${data.access_token}` };

  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  const input = page.locator('input[type=password]');
  await input.fill(password);
  await input.press('Enter');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'));
  await page.route(/X-Amz-Signature=/i, (route) =>
    new URL(route.request().url()).origin === STORAGE ? route.continue() : route.abort()
  );

  const puts = [];
  page.on('response', (response) => {
    if (new URL(response.url()).origin === STORAGE && response.request().method() === 'PUT') {
      puts.push(response.status());
    }
  });

  async function bridge(method, path, status, data) {
    const response = await request.fetch(`${DIRECTUS}${BRIDGE}${path}`, { method, headers, data, maxRedirects: 0 });
    expect(response.status(), `${method} ${path}`).toBe(status);
    return status === 204 ? undefined : response.json();
  }

  return { bridge, puts };
}

async function batch(page, button, ids) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.url() === `${DIRECTUS}${BRIDGE}/media/uploads` && response.request().method() === 'POST',
      { timeout: 10_000 },
    ),
    button.click(),
  ]);
  expect(response.status(), 'Create media upload batch').toBe(201);
  const result = await response.json();
  expect(result.batchId, 'Media upload batch ID').toBeTruthy();
  ids.push(result.batchId);
  return result;
}

async function waitForMediaReady(page, successText) {
  const ready = page.getByText(successText, { exact: true });
  const error = page.locator('.status-banner-error');
  await expect(ready.or(error)).toBeVisible({ timeout: 45_000 });
  await expect(error).toHaveCount(0, { timeout: 1000 });
  await expect(ready).toBeVisible();
}

async function localAsset(request, url, status = 200) {
  expect(new URL(url).origin, 'Read assets only from local MinIO').toBe(STORAGE);
  const response = await request.get(url, { maxRedirects: 0 });
  expect(response.status(), 'MinIO asset response').toBe(status);
  return response;
}

async function verifyImage(request, original, media, expectedBytes) {
  const image = await localAsset(request, original);
  expect((await image.body()).equals(expectedBytes), 'Uploaded bytes are preserved').toBe(true);
  const derivative = media.sources.webp[0].url;
  expect((await localAsset(request, derivative)).headers()['content-type']).toContain('image/webp');
  return derivative;
}

test('product media uploads, persists variant image ordering and deletes an image', async ({ page, request }) => {
  const { bridge, puts } = await setup(page, request);
  const mark = randomUUID().slice(0, 12);
  const product = await bridge('POST', '/products', 201, {
    name: `Audit product media ${mark}`, slug: `audit-product-media-${mark}`, categories: [], isActive: true,
  });
  const batches = [];
  try {
    const variant = await bridge('POST', `/products/${product.id}/variants`, 201, {
      sku: `AUDIT-MEDIA-${mark}`, name: 'Audit variant', amount: 1000, currency: 'RUB', stock: 0,
    });
    const readImages = async () => {
      const response = await request.get(`${JAVA}/products/${product.id}/images`, { maxRedirects: 0 });
      expect(response.status(), 'Java product image list').toBe(200);
      return response.json();
    };
    await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=products&product=${product.id}&panel=media`);
    const panel = page.locator('.panel-media');
    await panel.getByLabel('Привязать к варианту').selectOption(variant.id);
    await panel.getByLabel('Файлы').setInputFiles([
      imageFile('audit-first.png', firstPng), imageFile('audit-second.png', secondPng),
    ]);
    await batch(page, panel.getByRole('button', { name: 'Загрузить изображения', exact: true }), batches);
    await waitForMediaReady(page, 'Изображения загружены и оптимизированы.');
    expect(puts).toEqual([200, 200]);

    const cards = panel.locator('.media-card');
    const images = await readImages();
    expect(images.map(({ position, variantId }) => ({ position, variantId }))).toEqual([
      { position: 0, variantId: variant.id }, { position: 1, variantId: variant.id },
    ]);
    const [first, second] = images;
    const derivative = await verifyImage(request, first.url, first.media, firstPng);
    await verifyImage(request, second.url, second.media, secondPng);

    await bridge('PUT', `/products/${product.id}/images/${first.id}`, 200, { position: 7, variantId: variant.id });
    expect((await readImages()).map((image) => image.id)).toEqual([second.id, first.id]);
    await page.reload();
    await expect(cards.first()).toContainText('Позиция 1');
    await expect(cards.last()).toContainText('Позиция 7');
    await expect.poll(() => cards.first().locator('img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

    const imagePath = `${DIRECTUS}${BRIDGE}/products/${product.id}/images/${first.id}`;
    page.once('dialog', (dialog) => dialog.accept());
    const [removed] = await Promise.all([
      page.waitForResponse((response) => response.url() === imagePath && response.request().method() === 'DELETE'),
      cards.last().getByRole('button', { name: 'Удалить', exact: true }).click(),
    ]);
    expect(removed.status()).toBe(204);
    await expect(cards).toHaveCount(1);
    expect((await readImages()).map((image) => image.id)).toEqual([second.id]);
    await localAsset(request, first.url, 404);
    await localAsset(request, derivative, 404);
  } finally {
    try {
      await bridge('DELETE', `/products/${product.id}`, 204);
    } finally {
      fixtureStorage('products', product.id, batches);
    }
  }
});

test('category media uploads and a replacement removes the old original and derivative', async ({ page, request }) => {
  const { bridge, puts } = await setup(page, request);
  const mark = randomUUID().slice(0, 12);
  const slug = `audit-category-media-${mark}`;
  const category = await bridge('POST', '/categories', 201, {
    name: `Audit category media ${mark}`, slug, isActive: true,
  });
  const batches = [];
  try {
    const readCategory = async () => {
      const response = await request.get(`${JAVA}/categories/${slug}`, { maxRedirects: 0 });
      expect(response.status(), 'Java category image data').toBe(200);
      return response.json();
    };
    await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=categories&category=${category.id}`);
    const panel = page.locator('.media-inline-panel');
    const upload = panel.getByRole('button', { name: 'Загрузить изображение', exact: true });
    const file = panel.getByLabel('Файл изображения');
    await expect(upload).toBeDisabled();
    await file.setInputFiles(imageFile('audit-first.png', firstPng));
    await batch(page, upload, batches);
    await waitForMediaReady(page, 'Изображение категории загружено и оптимизировано.');
    const first = await readCategory();
    const derivative = await verifyImage(request, first.imageUrl, first.media, firstPng);

    await file.setInputFiles(imageFile('audit-second.png', secondPng));
    await batch(page, upload, batches);
    await waitForMediaReady(page, 'Изображение категории загружено и оптимизировано.');
    const updated = await readCategory();
    expect(updated.imageUrl).not.toBe(first.imageUrl);
    await verifyImage(request, updated.imageUrl, updated.media, secondPng);
    await expect.poll(() => panel.locator('img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
    expect(puts).toEqual([200, 200]);
    await localAsset(request, first.imageUrl, 404);
    await localAsset(request, derivative, 404);
  } finally {
    try {
      await bridge('DELETE', `/categories/${category.id}`, 204);
    } finally {
      fixtureStorage('categories', category.id, batches);
    }
  }
});

test('failed media upload can be retried and aborted without persisting an image', async ({ page, request }) => {
  const { bridge, puts } = await setup(page, request);
  const mark = randomUUID();
  const product = await bridge('POST', '/products', 201, {
    name: `Audit product retry ${mark}`, slug: `audit-product-retry-${mark}`, categories: [], isActive: true,
  });
  const batches = [];
  const malformedPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from('audit-malformed-png-payload'),
  ]);
  let declinedOnce = false;
  try {
    const readImages = async () => {
      const response = await request.get(`${JAVA}/products/${product.id}/images`, { maxRedirects: 0 });
      expect(response.status(), 'Java product image list').toBe(200);
      return response.json();
    };
    await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=products&product=${product.id}&panel=media`);
    const panel = page.locator('.panel-media');
    const fileInput = panel.getByLabel('Файлы', { exact: true });

    await page.route(/X-Amz-Signature=/i, async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === STORAGE && route.request().method() === 'PUT' && !declinedOnce) {
        declinedOnce = true;
        await route.abort('failed');
        return;
      }
      await route.fallback();
    });
    const upload = panel.getByRole('button', { name: 'Загрузить изображения', exact: true });
    const mediaPath = `${DIRECTUS}${BRIDGE}/media/uploads`;
    await fileInput.setInputFiles(imageFile('audit-first-retry.png', firstPng));
    const [renewalResponse, created] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'POST'
          && response.url().startsWith(`${mediaPath}/`)
          && response.url().endsWith('/url'),
      { timeout: 10_000 }),
      batch(page, upload, batches),
    ]);
    expect(renewalResponse.status(), 'Renewal presigned URL').toBe(200);
    expect(renewalResponse.url()).toBe(`${mediaPath}/${created.items[0].id}/url`);
    await waitForMediaReady(page, 'Изображения загружены и оптимизированы.');
    expect(declinedOnce).toBe(true);
    expect(puts).toEqual([200]);

    const images = await readImages();
    expect(images).toHaveLength(1);
    const [valid] = images;
    await verifyImage(request, valid.url, valid.media, firstPng);

    await fileInput.setInputFiles(imageFile('audit-malformed.png', malformedPng));
    const malformedCreate = await batch(page, upload, batches);
    const batchPath = `/media/uploads/batches/${malformedCreate.batchId}`;
    const failedId = malformedCreate.items[0].id;
    const failedRow = panel.locator('.media-upload-row').filter({ hasText: 'audit-malformed.png' });
    const retry = failedRow.getByRole('button', { name: 'Повторить', exact: true });
    const abort = failedRow.getByRole('button', { name: 'Отменить', exact: true });
    await expect(retry).toBeVisible({ timeout: 30_000 });
    expect((await bridge('GET', batchPath, 200)).items[0]).toMatchObject({ id: failedId, status: 'FAILED' });
    expect(puts).toEqual([200, 200]);

    const [retryResponse] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'POST' && response.url() === `${mediaPath}/${failedId}/retry`,
      { timeout: 10_000 }),
      retry.click(),
    ]);
    expect(retryResponse.status(), 'Retry media upload').toBe(202);
    expect(await retryResponse.json()).toMatchObject({ id: failedId, status: 'QUEUED' });
    await expect.poll(async () => (await bridge('GET', batchPath, 200)).items[0].status,
      { timeout: 30_000 }).toBe('FAILED');
    await expect(retry).toBeVisible();

    const [abortResponse] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === 'DELETE' && response.url() === `${mediaPath}/${failedId}`,
      { timeout: 10_000 }),
      abort.click(),
    ]);
    expect(abortResponse.status(), 'Abort media upload').toBe(200);
    expect(await abortResponse.json()).toMatchObject({ id: failedId, status: 'ABORTED' });
    await expect(failedRow).toHaveCount(0);
    expect((await bridge('GET', batchPath, 200)).items[0]).toMatchObject({ id: failedId, status: 'ABORTED' });

    expect((await readImages()).map((image) => image.id)).toEqual([valid.id]);
  } finally {
    try {
      await bridge('DELETE', `/products/${product.id}`, 204);
    } finally {
      fixtureStorage('products', product.id, batches);
    }
  }
});

function largeImageBuffer() {
  const pngChunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const width = 2560;
  const height = 2560;
  const stride = 1 + width * 3;
  const pixels = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row += 1) {
    pixels.fill(row % 256, row * stride + 1, (row + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(pixels, { level: 0 })), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('multipart media retries only the interrupted part and persists the image', async ({ page, request }) => {
  const { bridge } = await setup(page, request);
  const mark = randomUUID();
  const product = await bridge('POST', '/products', 201, {
    name: `Audit multipart media ${mark}`, slug: `audit-multipart-media-${mark}`, categories: [], isActive: true,
  });
  const batches = [];
  const attempts = [];
  const signingRequests = [];
  const storageResponses = [];
  const completionResponses = [];
  const mediaPath = `${BRIDGE}/media/uploads`;
  let uploadId;
  let uploadReady = false;

  async function readImages() {
    const response = await request.get(`${JAVA}/products/${product.id}/images`, { maxRedirects: 0 });
    expect(response.status(), 'Java product image list').toBe(200);
    return response.json();
  }

  try {
    const png = largeImageBuffer();
    expect(png.length, 'PNG exceeds the isolated single PUT threshold').toBeGreaterThan(16 * 1024 * 1024);
    expect(png.length).toBeLessThan(100 * 1024 * 1024);
    await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=products&product=${product.id}&panel=media`);
    const panel = page.locator('.panel-media');

    await page.route(/X-Amz-Signature=/i, (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === STORAGE && req.method() === 'PUT') {
        const partNumber = Number(url.searchParams.get('partNumber'));
        const shouldInterrupt = partNumber === 2 && !attempts.includes(2);
        attempts.push(partNumber);
        if (shouldInterrupt) return route.abort('failed');
      }
      return route.fallback();
    });

    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.origin === DIRECTUS && req.method() === 'POST'
          && url.pathname.startsWith(`${mediaPath}/`) && url.pathname.endsWith('/parts')) {
        signingRequests.push({ path: url.pathname, partNumbers: req.postDataJSON().partNumbers });
      }
    });
    page.on('response', (response) => {
      const url = new URL(response.url());
      if (url.origin === STORAGE && response.request().method() === 'PUT') {
        storageResponses.push({ part: Number(url.searchParams.get('partNumber')), status: response.status() });
      }
      if (url.origin === DIRECTUS && response.request().method() === 'POST'
          && url.pathname.startsWith(`${mediaPath}/`) && url.pathname.endsWith('/complete')) {
        completionResponses.push({ path: url.pathname, status: response.status() });
      }
    });

    await panel.getByLabel('Файлы', { exact: true }).setInputFiles(imageFile('audit-multipart.png', png));
    const created = await batch(page, panel.getByRole('button', { name: 'Загрузить изображения', exact: true }), batches);
    const [item] = created.items;
    uploadId = item.id;
    expect(item).toMatchObject({ uploadMethod: 'MULTIPART', totalParts: 3, partSize: 8 * 1024 * 1024 });
    await waitForMediaReady(page, 'Изображения загружены и оптимизированы.');
    const ready = await bridge('GET', `/media/uploads/batches/${created.batchId}`, 200);
    expect(ready.items).toMatchObject([{ id: uploadId, status: 'READY', width: 2560, height: 2560 }]);
    uploadReady = true;

    const partOrder = (left, right) => left - right;
    expect(attempts.sort(partOrder)).toEqual([1, 2, 2, 3]);
    const signedParts = signingRequests.filter(({ path }) => path === `${mediaPath}/${uploadId}/parts`);
    expect(signedParts.flatMap(({ partNumbers }) => partNumbers).sort(partOrder)).toEqual([1, 2, 2, 3]);
    expect(storageResponses.sort((left, right) => left.part - right.part)).toEqual([
      { part: 1, status: 200 }, { part: 2, status: 200 }, { part: 3, status: 200 },
    ]);
    expect(completionResponses).toEqual([{ path: `${mediaPath}/${uploadId}/complete`, status: 202 }]);
    const images = await readImages();
    expect(images).toHaveLength(1);
    const [image] = images;
    const derivative = await verifyImage(request, image.url, image.media, png);

    await bridge('DELETE', `/products/${product.id}/images/${image.id}`, 204);
    expect(await readImages()).toEqual([]);
    await localAsset(request, image.url, 404);
    await localAsset(request, derivative, 404);
  } finally {
    try {
      if (uploadId && !uploadReady) {
        const latest = (await bridge('GET', `/media/uploads/batches/${batches[0]}`, 200)).items[0];
        if (['UPLOADING', 'QUEUED', 'FAILED'].includes(latest.status)) {
          await bridge('DELETE', `/media/uploads/${uploadId}`, 200);
        }
      }
    } finally {
      try {
        await bridge('DELETE', `/products/${product.id}`, 204);
      } finally {
        fixtureStorage('products', product.id, batches);
      }
    }
  }
});

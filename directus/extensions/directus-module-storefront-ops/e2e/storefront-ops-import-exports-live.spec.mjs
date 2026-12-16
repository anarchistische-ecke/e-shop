import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const DB = 'eshop-cms-functional-database-1';
const BRIDGE = '/storefront-ops-bridge';
const IMPORTS = `${BRIDGE}/admin/imports`;

test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'Run against the isolated local stack.');
test.use({ actionTimeout: 10_000, acceptDownloads: true, trace: 'off', video: 'off' });

function cleanupJob(id, filename) {
  execFileSync('docker', [
    'exec', '-i', DB, 'psql', '-X', '-U', 'directus', '-d', 'eshop',
    '-v', 'ON_ERROR_STOP=1', '-v', `job=${id}`, '-v', `filename=${filename}`,
  ], {
    input: "DELETE FROM catalogue_import_job WHERE id = :'job' AND file_name = :'filename';",
    encoding: 'utf8',
  });
}

test('invalid stock blocks commit and the not-updated dialog downloads both reports', async ({ page, context, request }) => {
  const project = execFileSync('docker', [
    'inspect', '--format', '{{ index .Config.Labels "com.docker.compose.project" }}', DB,
  ], { encoding: 'utf8' }).trim();
  expect(project, 'Use only the disposable audit database').toBe('eshop-cms-functional');
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);
  const auth = await request.post(`${DIRECTUS}/auth/login`, {
    data: { email, password, mode: 'json' }, maxRedirects: 0,
  });
  expect(auth.status()).toBe(200);
  const { data } = await auth.json();
  const headers = { Authorization: `Bearer ${data.access_token}` };

  async function bridge(method, path, status, data) {
    const response = await request.fetch(`${DIRECTUS}${BRIDGE}${path}`, { method, headers, data, maxRedirects: 0 });
    expect(response.status(), `${method} ${path}`).toBe(status);
    return response;
  }

  const marker = randomUUID().slice(0, 12);
  const includedSku = `AUDIT-IN-${marker.toUpperCase()}`;
  const omittedSku = `AUDIT-OUT-${marker.toUpperCase()}`;
  const product = await (await bridge('POST', '/products', 201, {
    name: `Audit import ${marker}`, slug: `audit-import-${marker}`, isActive: true,
  })).json();
  const jobs = [];

  try {
    for (const sku of [includedSku, omittedSku]) {
      await bridge('POST', `/products/${product.id}/variants`, 201, {
        sku, name: sku, stock: 0, amount: 1000, currency: 'RUB',
      });
    }
    await context.addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(email);
    const input = page.locator('input[type=password]');
    await input.fill(password);
    await input.press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'));
    await page.goto(`${DIRECTUS}/admin/storefront-ops?tab=imports`);

    const form = page.locator('.storefront-ops.workspace .editor-form');
    const check = form.getByRole('button', { name: 'Проверить файл', exact: true });
    const commit = form.getByRole('button', { name: 'Обновить остатки', exact: true });
    await expect(check).toBeDisabled();
    await expect(commit).toBeDisabled();
    await form.getByLabel('Артикул', { exact: true }).fill('Audit SKU');
    await form.getByLabel('Название', { exact: true }).fill('Audit Name');

    async function dryRun(label, stock) {
      const filename = `audit-import-${marker}-${label}.csv`;
      await form.getByLabel('Файл', { exact: true }).setInputFiles({
        name: filename, mimeType: 'text/csv',
        buffer: Buffer.from(`Audit SKU;Audit Name;stock\n${includedSku};Synthetic; ${stock}\n`),
      });
      const [response] = await Promise.all([
        page.waitForResponse(
          (response) => response.url() === `${DIRECTUS}${IMPORTS}/catalogue/dry-run` && response.request().method() === 'POST',
          { timeout: 10_000 },
        ),
        check.click(),
      ]);
      expect(response.status(), 'Import dry run').toBe(201);
      const result = await response.json();
      jobs.push({ id: result.job.id, filename });
      return result;
    }

    expect((await dryRun('invalid', -1)).job.invalidRows).toBe(1);
    await expect(page.getByText('0 валидных · 1 ошибок', { exact: true })).toBeVisible();
    await expect(commit).toBeDisabled();

    const result = await dryRun('valid', 8);
    expect(result.job).toMatchObject({ invalidRows: 0, validRows: 1 });
    expect(result.report.notUpdatedVariants.some((row) => row.sku === omittedSku)).toBe(true);
    expect(result.report.notUpdatedVariants.some((row) => row.sku === includedSku)).toBe(false);
    await expect(commit).toBeEnabled();
    await page.getByRole('button', { name: /^Не обновлены: / }).click();
    const modal = page.locator('.ops-modal');
    const listedSkus = modal.locator('.list-card-head strong');
    await expect(listedSkus.filter({ hasText: omittedSku })).toBeVisible();
    await expect(listedSkus.filter({ hasText: includedSku })).toHaveCount(0);

    const downloads = [];
    const observe = (downloadPage) => downloadPage.on('download', (download) => downloads.push(download));
    observe(page);
    context.on('page', observe);

    for (const [extension, label] of [['txt', 'Скачать TXT'], ['xlsx', 'Скачать Excel']]) {
      const count = downloads.length;
      const path = `/admin/imports/${result.job.id}/not-updated.${extension}`;
      const report = await bridge('GET', path, 200);
      const filename = `not-updated-products.${extension}`;
      await Promise.all([
        context.waitForEvent('request', {
          predicate: (resource) => resource.url() === `${DIRECTUS}${BRIDGE}${path}`,
          timeout: 10_000,
        }),
        modal.getByRole('button', { name: label, exact: true }).click(),
      ]);
      expect(report.headers()['content-disposition'], `Attachment header for ${extension}`).toBe(`attachment; filename="${filename}"`);
      await expect.poll(() => downloads.length, { timeout: 10_000 }).toBe(count + 1);
      const download = downloads[count];
      expect(download.suggestedFilename()).toBe(filename);
      const downloadedPath = await download.path();
      const contents = extension === 'txt'
        ? await readFile(downloadedPath, 'utf8')
        : execFileSync('/usr/bin/unzip', ['-p', downloadedPath, 'xl/sharedStrings.xml'], { encoding: 'utf8' });
      expect(contents.includes(omittedSku), `${extension} contains the omitted SKU`).toBe(true);
      expect(contents.includes(includedSku), `${extension} excludes the matched SKU`).toBe(false);
    }

    await modal.getByRole('button', { name: 'Закрыть', exact: true }).click();
    await expect(modal).toHaveCount(0);
    const publicProduct = await request.get(`${JAVA}/products/${product.id}`, { maxRedirects: 0 });
    expect(publicProduct.status()).toBe(200);
    expect((await publicProduct.json()).variants.map((variant) => variant.stock)).toEqual([0, 0]);
  } finally {
    try {
      for (const { id, filename } of jobs) cleanupJob(id, filename);
    } finally {
      await bridge('DELETE', `/products/${product.id}`, 204);
    }
  }
});

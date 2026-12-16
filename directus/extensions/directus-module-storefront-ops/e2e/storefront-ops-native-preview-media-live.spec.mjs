import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';

const DIRECTUS = 'http://localhost:18555';
const CONFIGURED_STOREFRONT = 'http://localhost:13080';
const STOREFRONT = process.env.CMS_PRIVATE_PREVIEW_SSR_PORT === '13089'
  ? 'http://localhost:13089'
  : CONFIGURED_STOREFRONT;
const JAVA_MEDIA = 'http://127.0.0.1:18089';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIElEQVR4nGNQdYimCmIYNUh1NIxUR9ORw2gWcSC/GAEA2gAgEMQrV1cAAAAASUVORK5CYII=', 'base64');
const AVIF = Buffer.from('AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAD6AAEAAAAAAAAAHgAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGF2MDEAAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAABgAAAAQAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAmbWRhdBIACgg4EO/sICGg0jIQGAAAAEARP5FpDu60XsU9YA==', 'base64');
const enabled = process.env.CMS_FUNCTIONAL_AUDIT === '1' && process.env.CMS_PRIVATE_PREVIEW_MEDIA_AUDIT === '1';

test.use({ trace: 'off', screenshot: 'off', video: 'off', serviceWorkers: 'block' });

test.describe('native preview media live', () => {
  test.skip(!enabled, 'set CMS_FUNCTIONAL_AUDIT=1 and CMS_PRIVATE_PREVIEW_MEDIA_AUDIT=1');
  test.beforeAll(() => {
    const port = execFileSync('docker', ['port', 'eshop-cms-functional-directus-1', '8055/tcp'], { encoding: 'utf8' }).trim();
    expect(port).toBe('127.0.0.1:18555');
  });
  test('signed preview lets an editor see only the draft image for this target', async ({ browser, request }) => {
    const email = process.env.DIRECTUS_ADMIN_EMAIL;
    const password = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(email && password), 'Isolated Directus admin credentials are required').toBe(true);
    const marker = `e2e-preview-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const created = { banner: null, files: [], versions: [] };
    const context = await browser.newContext({ serviceWorkers: 'block' });
    let auth;
    try {
      const login = await request.post(`${DIRECTUS}/auth/login`, { data: { email, password, mode: 'json' } });
      expect(login.status()).toBe(200);
      auth = { Authorization: `Bearer ${(await login.json()).data.access_token}` };
      const uploads = [];
      for (const suffix of ['a', 'b']) {
        const up = await request.post(`${DIRECTUS}/files`, {
          headers: auth,
          multipart: suffix === 'a'
            ? { file: { name: `${marker}-${suffix}.png`, mimeType: 'image/png', buffer: PNG }, title: marker }
            : { file: { name: `${marker}-${suffix}.avif`, mimeType: 'image/avif', buffer: AVIF }, title: marker },
        });
        expect(up.status()).toBe(200);
        const file = (await up.json()).data;
        created.files.push(file.id);
        uploads.push(file);
      }
      const [file, other] = uploads;
      const ban = await request.post(`${DIRECTUS}/items/banner`, {
        headers: auth,
        data: { status: 'draft', internal_name: marker, title: marker, banner_type: 'hero', placement: 'home_hero', image: file.id, image_alt: 'private preview synthetic hero' },
      });
      expect(ban.status()).toBe(200);
      created.banner = (await ban.json()).data.id;
      const versionKey = 'native-media-audit';
      const version = await request.post(`${DIRECTUS}/versions`, {
        headers: auth,
        data: { collection: 'banner', item: String(created.banner), key: versionKey, name: 'Native media audit' },
      });
      expect(version.status()).toBe(200);
      const versionId = (await version.json()).data.id;
      created.versions.push(versionId);
      const saved = await request.post(`${DIRECTUS}/versions/${versionId}/save`, {
        headers: auth,
        data: { image: other.id },
      });
      expect(saved.status()).toBe(200);
      const mainImage = await request.get(`${DIRECTUS}/items/banner/${created.banner}?fields=image`, { headers: auth });
      expect(mainImage.status()).toBe(200);
      expect((await mainImage.json()).data.image).toBe(file.id);
      const versionImage = await request.get(`${DIRECTUS}/items/banner/${created.banner}?version=${versionKey}&fields=image`, { headers: auth });
      expect(versionImage.status()).toBe(200);
      expect((await versionImage.json()).data.image).toBe(other.id);
      for (const image of [file, other]) {
        expect((await request.get(`${DIRECTUS}/assets/${image.id}`)).status()).toBe(403);
        expect((await request.get(`${DIRECTUS}/storefront-ops-bridge/published-media/${image.id}`)).status()).toBe(404);
      }
      const mint = await request.get(`${DIRECTUS}/storefront-ops-bridge/cms-preview/banner/${created.banner}?version=${versionKey}`, {
        headers: auth, maxRedirects: 0,
      });
      expect(mint.status()).toBe(307);
      const location = mint.headers().location;
      const parsed = new URL(location);
      expect(parsed.origin).toBe(CONFIGURED_STOREFRONT);
      expect(parsed.pathname).toBe('/__cms-preview/accept');
      expect(parsed.searchParams.has('token')).toBe(true);
      const localPreview = new URL(`${parsed.pathname}${parsed.search}`, STOREFRONT);
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        if (url.origin === STOREFRONT || url.origin === DIRECTUS) return route.continue();
        return route.abort();
      });
      const page = await context.newPage();
      const preview = await page.goto(localPreview.toString(), { waitUntil: 'domcontentloaded' }).catch(() => {
        throw new Error('Storefront preview handoff failed');
      });
      expect(preview.status()).toBe(200);
      expect(preview.headers()['cache-control']).toContain('no-store');
      await expect(page).toHaveURL(`${STOREFRONT}/__cms-preview/view`);
      const img = page.getByAltText('private preview synthetic hero');
      await expect(img).toBeVisible();
      await expect(img).toHaveAttribute('src', `/__cms-preview/media/${other.id}`);
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((el) => el.complete && el.naturalWidth)).toBe(24);
      const mediaPath = new URL(await img.getAttribute('src'), STOREFRONT);
      const okRes = await context.request.get(mediaPath.toString());
      expect(okRes.status()).toBe(200);
      expect(okRes.headers()['cache-control']).toContain('no-store');
      expect(okRes.headers()['content-type']).toContain('image/avif');
      expect(await okRes.body()).toEqual(AVIF);
      const head = await context.request.head(mediaPath.toString());
      expect(head.status()).toBe(200);
      expect(head.headers()['cache-control']).toContain('no-store');
      expect(await head.body()).toHaveLength(0);
      expect((await context.request.get(`${STOREFRONT}/__cms-preview/media/${file.id}`)).status()).toBe(404);
      expect((await request.get(mediaPath.toString())).status()).toBe(401);
      if (STOREFRONT !== CONFIGURED_STOREFRONT) {
        const javaHead = await request.head(`${JAVA_MEDIA}/content/preview/media/${other.id}`);
        expect(javaHead.status()).toBe(401);
        const javaForged = await request.get(`${JAVA_MEDIA}/content/preview/media/${other.id}`, {
          headers: { 'X-CMS-Preview-Token': 'invalid-signed-preview-token' },
        });
        expect(javaForged.status()).toBe(401);
      }
      await page.goto(`${STOREFRONT}/__cms-preview/exit`);
      expect((await context.request.get(mediaPath.toString())).status()).toBe(401);
    } finally {
      await context.close();
      const records = [...created.versions.map((id) => `versions/${id}`),
        ...(created.banner ? [`items/banner/${created.banner}`] : []),
        ...created.files.map((id) => `files/${id}`)];
      const statuses = [];
      for (const record of records) {
        const removed = await request.delete(`${DIRECTUS}/${record}`, { headers: auth });
        statuses.push(removed.status());
      }
      expect(statuses, 'Synthetic preview fixture cleanup').toEqual(records.map(() => 204));
    }
  });
});

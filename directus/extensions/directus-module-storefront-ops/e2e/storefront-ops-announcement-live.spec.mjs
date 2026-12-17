import { test, expect } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';
const STOREFRONT = 'http://localhost:13081';
const marker = `e2e-ann-${Date.now()}`;
const campaignMarker = `${marker}-campaign`;

async function login(request) {
  const res = await request.post(`${DIRECTUS}/auth/login`, {
    maxRedirects: 0,
    data: {
      email: process.env.DIRECTUS_ADMIN_EMAIL,
      password: process.env.DIRECTUS_ADMIN_PASSWORD,
      mode: 'json',
    },
  });
  expect(res.ok()).toBeTruthy();
  const body = await res.json();
  return body.data.access_token;
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

test('native announcement is shown and an active campaign takes precedence', async ({ page, request }) => {
  test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'CMS_FUNCTIONAL_AUDIT gate not enabled');

  const token = await login(request);
  const headers = auth(token);

  const settingsRes = await request.get(`${DIRECTUS}/items/site_settings`, { headers });
  expect(settingsRes.ok()).toBeTruthy();
  const settingsBody = await settingsRes.json();
  const original = settingsBody.data?.announcement_banner ?? null;

  let fallbackId = null;
  let campaignId = null;
  let campaignBannerId = null;

  try {
    const fallbackRes = await request.post(`${DIRECTUS}/items/banner`, {
      headers,
      maxRedirects: 0,
      data: {
        internal_name: marker,
        title: marker,
        short_text: marker,
        status: 'published',
        placement: 'page_inline',
        banner_type: 'announcement',
      },
    });
    expect(fallbackRes.ok()).toBeTruthy();
    fallbackId = (await fallbackRes.json()).data.id;

    await page.context().addCookies([
      {
        name: 'license-banner-dismissed',
        value: 'true',
        domain: '127.0.0.1',
        path: '/',
      },
    ]);

    await page.goto(`${DIRECTUS}/admin/login`);
    await page.locator('input[type=email]').fill(process.env.DIRECTUS_ADMIN_EMAIL);
    await page.locator('input[type=password]').fill(process.env.DIRECTUS_ADMIN_PASSWORD);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.startsWith('/admin/login'));

    await page.goto(`${DIRECTUS}/admin/content/site_settings`);
    const field = page.locator('.field[data-field="announcement_banner"]');
    await field.locator('.v-list-item').click();
    const picker = page.locator('#dialog-outlet');
    await picker.getByText(marker, { exact: true }).click();
    await picker.getByRole('button', { name: 'check', exact: true }).click();

    const [saved] = await Promise.all([
      page.waitForResponse((res) =>
        new URL(res.url()).pathname === '/items/site_settings' && res.request().method() === 'PATCH',
        { timeout: 10_000 }
      ),
      page.locator('#main-content header button').filter({ has: page.locator('[data-icon=check]') }).click(),
    ]);
    expect(saved.status(), 'native announcement relationship save').toBe(200);

    async function announcement() {
      const response = await request.get(`${JAVA}/content/site-settings`, { maxRedirects: 0 });
      expect(response.status(), 'Java site settings').toBe(200);
      return (await response.json()).announcementBanner?.shortText;
    }

    await page.context().route('**/*', (route) =>
      [STOREFRONT, JAVA, DIRECTUS].includes(new URL(route.request().url()).origin)
        ? route.continue()
        : route.abort()
    );
    await expect.poll(announcement, { timeout: 8_000 }).toBe(marker);
    expect((await page.goto(STOREFRONT)).status()).toBe(200);
    await expect(page.locator('header').getByText(marker, { exact: true })).toBeVisible();

    const campaignRes = await request.post(`${DIRECTUS}/items/campaign`, {
      headers,
      maxRedirects: 0,
      data: {
        internal_name: campaignMarker,
        slug: campaignMarker,
        status: 'published',
        operational_link_type: 'none',
        priority: 9000,
      },
    });
    expect(campaignRes.ok()).toBeTruthy();
    campaignId = (await campaignRes.json()).data.id;

    const campaignBannerRes = await request.post(`${DIRECTUS}/items/banner`, {
      headers,
      maxRedirects: 0,
      data: {
        internal_name: campaignMarker,
        title: campaignMarker,
        short_text: campaignMarker,
        campaign: campaignId,
        status: 'published',
        placement: 'sitewide_announcement',
        banner_type: 'announcement',
        priority: 9000,
      },
    });
    expect(campaignBannerRes.ok()).toBeTruthy();
    campaignBannerId = (await campaignBannerRes.json()).data.id;

    await expect.poll(announcement, { timeout: 8_000 }).toBe(campaignMarker);
    expect((await page.goto(STOREFRONT)).status()).toBe(200);
    await expect(page.locator('header').getByText(campaignMarker, { exact: true })).toBeVisible();
    await expect(page.locator('header').getByText(marker, { exact: true })).toHaveCount(0);

    const archiveRes = await request.patch(`${DIRECTUS}/items/campaign/${campaignId}`, {
      headers,
      maxRedirects: 0,
      data: { status: 'archived' },
    });
    expect(archiveRes.ok()).toBeTruthy();

    await expect.poll(announcement, { timeout: 8_000 }).toBe(marker);
  } finally {
    const restoreRes = await request.patch(`${DIRECTUS}/items/site_settings`, {
      headers,
      maxRedirects: 0,
      data: { announcement_banner: original },
    });
    expect(restoreRes.ok()).toBeTruthy();

    if (campaignBannerId) {
      expect((await request.delete(`${DIRECTUS}/items/banner/${campaignBannerId}`, { headers, maxRedirects: 0 })).status()).toBe(204);
    }
    if (fallbackId) {
      expect((await request.delete(`${DIRECTUS}/items/banner/${fallbackId}`, { headers, maxRedirects: 0 })).status()).toBe(204);
    }
    if (campaignId) {
      expect((await request.delete(`${DIRECTUS}/items/campaign/${campaignId}`, { headers, maxRedirects: 0 })).status()).toBe(204);
    }
  }
});
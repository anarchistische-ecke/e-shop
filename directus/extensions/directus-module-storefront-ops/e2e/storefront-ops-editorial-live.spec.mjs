import { expect, test } from '@playwright/test';

const DIRECTUS_ORIGIN = 'http://127.0.0.1:18555';
const JAVA_ORIGIN = 'http://127.0.0.1:18080';
const STOREFRONT_ORIGIN = 'http://localhost:13080';

const OPT_IN = process.env.CMS_FUNCTIONAL_AUDIT === '1';

test.describe('storefront ops editorial live', () => {
  test.skip(!OPT_IN, 'Set CMS_FUNCTIONAL_AUDIT=1 to run against the isolated local stack.');
  test.setTimeout(150_000);

  let adminEmail;
  let adminPassword;
  let accessToken;

  const createdPageIds = [];
  const titleRestores = [];

  const authHeaders = () => ({ Authorization: `Bearer ${accessToken}` });

  async function directusLogin(request) {
    const res = await request.post(`${DIRECTUS_ORIGIN}/auth/login`, {
      data: { email: adminEmail, password: adminPassword, mode: 'json' },
    });
    expect(res.status(), 'Directus login status').toBe(200);
    const body = await res.json();
    expect(body?.data?.access_token, 'Directus access token present').toBeTruthy();
    accessToken = body.data.access_token;
  }

  async function findPageBySlug(request, slug) {
    const filter = encodeURIComponent(JSON.stringify({ slug: { _eq: slug } }));
    const res = await request.get(
      `${DIRECTUS_ORIGIN}/items/page?filter=${filter}&limit=1`,
      { headers: authHeaders() },
    );
    expect(res.status(), `page filter lookup for slug ${slug}`).toBe(200);
    const body = await res.json();
    const rows = body?.data;
    expect(Array.isArray(rows), 'page filter returns array').toBe(true);
    return rows.length > 0 ? rows[0] : null;
  }

  async function createPage(request, data) {
    const res = await request.post(`${DIRECTUS_ORIGIN}/items/page`, {
      headers: authHeaders(),
      data,
    });
    expect(res.status(), 'create page status').toBe(200);
    const body = await res.json();
    const id = body?.data?.id;
    expect(id, 'created page id').toBeTruthy();
    createdPageIds.push(id);
    return body.data;
  }

  async function getPage(request, id) {
    const res = await request.get(`${DIRECTUS_ORIGIN}/items/page/${id}`, {
      headers: authHeaders(),
    });
    expect(res.status(), `get page ${id} status`).toBe(200);
    const body = await res.json();
    return body.data;
  }

  async function deletePage(request, id) {
    const res = await request.delete(`${DIRECTUS_ORIGIN}/items/page/${id}`, {
      headers: authHeaders(),
    });
    expect([200, 204], `delete page ${id} status`).toContain(res.status());
  }

  async function uiLogin(page) {
    await page.goto(`${DIRECTUS_ORIGIN}/admin/login`);
    await page.locator('input[type=email]').fill(adminEmail);
    await page.locator('input[type=password]').fill(adminPassword);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30_000 });
    await page.context().addCookies([
      {
        name: 'license-banner-dismissed',
        value: 'true',
        domain: '127.0.0.1',
        path: '/',
      },
    ]);
  }

  test.beforeAll(async ({ request }) => {
    adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
    adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);
    await directusLogin(request);
  });

  test.afterEach(async ({ request }) => {
    // Restore only titles this test edited.
    for (const restore of titleRestores.splice(0)) {
      const res = await request.patch(`${DIRECTUS_ORIGIN}/items/page/${restore.id}`, {
        headers: authHeaders(),
        data: { title: restore.title },
      });
      expect(res.status(), `restore title for page ${restore.id}`).toBe(200);
    }
    // Delete only pages this test created.
    for (const id of createdPageIds.splice(0)) {
      await deletePage(request, id);
    }
  });

  test('native editor save propagates to Java facade and SSR', async ({ page, request }) => {
    const slug = 'delivery';

    // Precondition fixture: create local published page only if absent.
    let fixture = await findPageBySlug(request, slug);
    if (!fixture) {
      fixture = await createPage(request, {
        template: 'info',
        title: 'Delivery',
        seo_title: 'Delivery',
        path: '/info/delivery',
        slug,
        status: 'published',
      });
    }

    const pageId = fixture.id;
    expect(pageId, 'fixture page id').toBeTruthy();

    // Warm Java facade and SSR.
    const facadeWarm = await request.get(`${JAVA_ORIGIN}/content/pages/delivery`);
    expect(facadeWarm.status(), 'Java facade warm status').toBe(200);
    expect((await facadeWarm.json()).title).toBe(fixture.title);
    const ssrWarm = await request.get(`${STOREFRONT_ORIGIN}/info/delivery`, { maxRedirects: 0 });
    expect(ssrWarm.status(), 'SSR warm status').toBe(200);
    expect(await ssrWarm.text()).toContain(fixture.title);

    // Record original title for cleanup only if the page predated the test.
    const predatesTest = !createdPageIds.includes(pageId);
    const originalTitle = fixture.title;

    // Edit via native item URL.
    await uiLogin(page);
    await page.goto(`${DIRECTUS_ORIGIN}/admin/content/page/${pageId}`);

    const uniqueMarker = `Delivery ${Date.now()} ${Math.random().toString(36).slice(2, 10)}`;

    const titleField = page.locator('.field[data-field="title"] input');
    await expect(titleField).toHaveValue(originalTitle);
    await titleField.fill(uniqueMarker);

    if (predatesTest) {
      titleRestores.push({ id: pageId, title: originalTitle });
    }

    const patchResponsePromise = page.waitForResponse(
      (res) =>
        res.request().method() === 'PATCH' &&
        new URL(res.url()).pathname === `/items/page/${pageId}`,
      { timeout: 30_000 },
    );

    await page.locator('header button').filter({ has: page.locator('[data-icon=check]') }).click();

    const patchResponse = await patchResponsePromise;
    expect(patchResponse.status(), 'native save PATCH status').toBe(200);

    // Verify API stored the exact title (no retries masking a bad status).
    const stored = await getPage(request, pageId);
    expect(stored.title, 'API stored title').toBe(uniqueMarker);

    // Java facade must observe the change quickly (cache TTL or invalidation).
    await expect
      .poll(
        async () => {
          const res = await request.get(`${JAVA_ORIGIN}/content/pages/delivery`);
          expect(res.status(), 'facade poll status').toBe(200);
          const body = await res.json();
          return body?.title ?? body?.data?.title ?? null;
        },
        { timeout: 8_000, intervals: [250, 500, 1000] },
      )
      .toBe(uniqueMarker);

    // SSR is process-local cached for 60s; allow 65s for the fresh text.
    await expect
      .poll(
        async () => {
          const res = await request.get(`${STOREFRONT_ORIGIN}/info/delivery`, { maxRedirects: 0 });
          expect(res.status(), 'SSR poll status').toBe(200);
          const html = await res.text();
          return html.includes(uniqueMarker);
        },
        { timeout: 65_000, intervals: [2000, 5000, 10000] },
      )
      .toBe(true);
  });

  test('cms-preview mints scoped storefront cookie for draft page', async ({ browser, request }) => {
    const marker = `preview-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const slug = `preview-draft-${marker}`;
    const draft = await createPage(request, {
      title: marker,
      slug,
      path: `/info/${slug}`,
      status: 'draft',
    });
    const pageId = draft.id;

    // Public endpoint must not expose a draft.
    const publicRes = await request.get(`${JAVA_ORIGIN}/content/pages/${slug}`);
    expect(publicRes.status(), 'public draft lookup returns 404').toBe(404);

    // Unauthenticated mint must be rejected.
    const unauthenticatedMint = await request.get(
      `${DIRECTUS_ORIGIN}/storefront-ops-bridge/cms-preview/page/${pageId}`,
      { maxRedirects: 0 },
    );
    expect(unauthenticatedMint.status(), 'unauthenticated mint status').toBe(401);

    // Use a browser context so cookies are shared across manual redirect follows.
    const context = await browser.newContext();
    try {
      // Authenticated mint carries bearer; manual redirects so only mint sees it.
      const mintRes = await context.request.get(
        `${DIRECTUS_ORIGIN}/storefront-ops-bridge/cms-preview/page/${pageId}`,
        {
          headers: authHeaders(),
          maxRedirects: 0,
        },
      );
      expect(mintRes.status(), 'authenticated mint status').toBe(307);

      const location = mintRes.headers()['location'];
      expect(location, 'mint location header present').toBeTruthy();
      const acceptUrl = new URL(location);
      expect(acceptUrl.origin, 'mint redirects to storefront origin').toBe(STOREFRONT_ORIGIN);
      expect(acceptUrl.pathname, 'mint redirects to accept route').toBe('/__cms-preview/accept');
      expect(acceptUrl.searchParams.get('token'), 'accept token present').toBeTruthy();

      const acceptRes = await context.request.get(acceptUrl.toString(), { maxRedirects: 0 });
      expect(acceptRes.status(), 'storefront accept status').toBe(303);

      const setCookie = acceptRes.headers()['set-cookie'];
      expect(setCookie, 'accept sets cookie').toBeTruthy();
      expect(/HttpOnly/i.test(setCookie), 'preview cookie HttpOnly').toBe(true);
      expect(/Secure/i.test(setCookie), 'preview cookie Secure').toBe(true);

      // Follow to the view route using the shared cookie jar.
      const viewRes = await context.request.get(`${STOREFRONT_ORIGIN}/__cms-preview/view`, {
        maxRedirects: 0,
      });
      expect(viewRes.status(), 'preview view status').toBe(200);
      const cacheControl = viewRes.headers()['cache-control'] ?? '';
      expect(cacheControl, 'preview view Cache-Control no-store').toContain('no-store');
      const viewHtml = await viewRes.text();
      expect(viewHtml.includes(marker), 'preview SSR includes draft marker').toBe(true);
    } finally {
      await context.close();
    }
  });
});

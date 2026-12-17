import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const DIRECTUS = 'http://127.0.0.1:18555';
const JAVA = 'http://127.0.0.1:18080';

const ROLES = {
  editor: '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10002',
  publisher: '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10003',
  contentManager: '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10008',
};

test.use({ trace: 'off' });

test.describe('storefront ops editorial roles live', () => {
  test('editorial role governance flow', async ({ request }) => {
    test.skip(process.env.CMS_FUNCTIONAL_AUDIT !== '1', 'explicit CMS_FUNCTIONAL_AUDIT=1 required');
    const adminEmail = process.env.DIRECTUS_ADMIN_EMAIL;
    const adminPassword = process.env.DIRECTUS_ADMIN_PASSWORD;
    expect(Boolean(adminEmail && adminPassword), 'Local audit credentials are required').toBe(true);

    const opts = { maxRedirects: 0 };
    const adminLogin = await request.post(`${DIRECTUS}/auth/login`, {
      ...opts,
      data: { email: adminEmail, password: adminPassword, mode: 'json' },
    });
    expect(adminLogin.status()).toBe(200);
    const adminToken = (await adminLogin.json()).data.access_token;
    const adminHeaders = { Authorization: `Bearer ${adminToken}` };

    const createdUserIds = [];
    let pageId;

    async function makeUser(role) {
      const email = `sfx-${randomUUID()}@example.com`;
      const password = randomUUID();
      const res = await request.post(`${DIRECTUS}/users`, {
        ...opts,
        headers: adminHeaders,
        data: { email, password, status: 'active', provider: 'default', role },
      });
      expect(res.status()).toBe(200);
      const id = (await res.json()).data.id;
      createdUserIds.push(id);
      const login = await request.post(`${DIRECTUS}/auth/login`, {
        ...opts,
        data: { email, password, mode: 'json' },
      });
      expect(login.status()).toBe(200);
      return { Authorization: `Bearer ${(await login.json()).data.access_token}` };
    }

    try {
      const editorHeaders = await makeUser(ROLES.editor);
      const publisherHeaders = await makeUser(ROLES.publisher);
      const cmHeaders = await makeUser(ROLES.contentManager);

      const slug = `sfx-${randomUUID()}`;
      const title = `Synthetic Editorial ${slug}`;
      const createRes = await request.post(`${DIRECTUS}/items/page`, {
        ...opts,
        headers: editorHeaders,
        data: { title, slug, path: `/info/${slug}`, status: 'draft' },
      });
      expect(createRes.status()).toBe(200);
      pageId = (await createRes.json()).data.id;
      expect(pageId).toBeTruthy();

      const reviewRes = await request.patch(`${DIRECTUS}/items/page/${pageId}`, {
        ...opts,
        headers: editorHeaders,
        data: { status: 'in_review' },
      });
      expect(reviewRes.status()).toBe(200);

      const editorPublish = await request.patch(`${DIRECTUS}/items/page/${pageId}`, {
        ...opts,
        headers: editorHeaders,
        data: { status: 'published' },
      });
      expect([400, 403]).toContain(editorPublish.status());
      const editorPublic = await request.get(`${JAVA}/content/pages/${slug}`, opts);
      expect(editorPublic.status()).toBe(404);

      const publisherPublish = await request.patch(`${DIRECTUS}/items/page/${pageId}`, {
        ...opts,
        headers: publisherHeaders,
        data: { status: 'published' },
      });
      expect(publisherPublish.status()).toBe(200);
      await expect.poll(async () => (await request.get(`${JAVA}/content/pages/${slug}`, opts)).status(), { timeout: 15000 }).toBe(200);
      const publishedBody = await (await request.get(`${JAVA}/content/pages/${slug}`, opts)).json();
      expect(publishedBody.title).toBe(title);

      const archiveRes = await request.patch(`${DIRECTUS}/items/page/${pageId}`, {
        ...opts,
        headers: cmHeaders,
        data: { status: 'archived' },
      });
      expect(archiveRes.status()).toBe(200);
      await expect.poll(async () => (await request.get(`${JAVA}/content/pages/${slug}`, opts)).status(), { timeout: 15000 }).toBe(404);
    } finally {
      const fixturePaths = createdUserIds.map((id) => `/users/${id}`);
      if (pageId) fixturePaths.unshift(`/items/page/${pageId}`);
      for (const path of fixturePaths) {
        const response = await request.delete(`${DIRECTUS}${path}`, { ...opts, headers: adminHeaders });
        expect.soft(response.status(), 'remove synthetic fixture').toBe(204);
      }
    }
  });
});

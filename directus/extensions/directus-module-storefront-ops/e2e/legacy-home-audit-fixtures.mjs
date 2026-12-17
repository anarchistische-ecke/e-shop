import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect } from '@playwright/test';

const DIRECTUS = 'http://127.0.0.1:18555';
const DB = 'eshop-cms-functional-database-1';
const SNAPSHOT = `
  SELECT jsonb_build_object(
    'page', (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM page p WHERE slug = 'home'),
    'page_sections', (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM page_sections s
      WHERE page = (SELECT id FROM page WHERE slug = 'home')),
    'page_section_items', (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM page_section_items i
      WHERE page_section IN (SELECT id FROM page_sections WHERE page = (SELECT id FROM page WHERE slug = 'home'))),
    'site_settings', (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM site_settings s)
  );
`;

function psql(db, sql, vars = {}) {
  const args = ['exec', '-i', DB, 'psql', '-X', '-U', 'directus', '-d', db, '-Atq', '-v', 'ON_ERROR_STOP=1'];
  for (const [name, value] of Object.entries(vars)) args.push('-v', `${name}=${value}`);
  return execFileSync('docker', args, { encoding: 'utf8', input: sql }).trim();
}

function guardAudit() {
  expect(process.env.CMS_FUNCTIONAL_AUDIT).toBe('1');
  const label = execFileSync('docker', [
    'inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', DB,
  ], { encoding: 'utf8' }).trim();
  expect(label, 'Use only the disposable CMS database').toBe('eshop-cms-functional');
}

function credentials() {
  const email = process.env.DIRECTUS_ADMIN_EMAIL;
  const password = process.env.DIRECTUS_ADMIN_PASSWORD;
  expect(Boolean(email && password), 'Local audit credentials are required').toBe(true);
  return { email, password };
}

export async function adminLogin(page) {
  const { email, password } = credentials();
  await page.context().addCookies([{ name: 'license-banner-dismissed', value: 'true', url: DIRECTUS }]);
  await page.goto(`${DIRECTUS}/admin/login`);
  await page.locator('input[type=email]').fill(email);
  await page.locator('input[type=password]').fill(password);
  await page.locator('input[type=password]').press('Enter');
  await page.waitForURL((url) => !url.pathname.includes('/admin/login'));
}

export async function guardAndSnapshot(request) {
  guardAudit();
  const login = await request.post(`${DIRECTUS}/auth/login`, {
    data: { ...credentials(), mode: 'json' },
    maxRedirects: 0,
  });
  expect(login.status(), 'Sign in local audit admin').toBe(200);
  const { data } = await login.json();
  expect(Boolean(data?.access_token)).toBe(true);
  const snapshot = JSON.parse(psql('directus', SNAPSHOT));
  expect(snapshot.page).toHaveLength(1);
  expect(snapshot.page[0].status).toBe('published');
  expect(snapshot.site_settings).toHaveLength(1);
  expect(snapshot.site_settings[0].announcement_banner, 'Use the unlinked audit fixture').toBeNull();

  const suffix = randomUUID();
  const fixture = {
    snapshot,
    key: `legacy-home-audit-${suffix}`,
    bannerName: `legacy-home-banner-${suffix}`,
    bannerText: `Legacy home announcement ${suffix}`,
    sectionName: `Legacy Home rail ${suffix}`,
    collectionTitle: `Legacy Home collection ${suffix}`,
  };
  if (process.env.LEGACY_HOME_AUDIT_SNAPSHOT) {
    writeFileSync(join(homedir(), 'Library/Caches/eshop-cms-functional-audit', 'legacy-home-live-row-snapshot.json'),
      JSON.stringify(fixture), { mode: 0o600 });
  }
  return { ...fixture, headers: { Authorization: `Bearer ${data.access_token}` } };
}

export function selectProductFixture() {
  guardAudit();
  const products = JSON.parse(psql('eshop', `
    SELECT jsonb_agg(jsonb_build_object('slug', p.slug, 'name', p.name) ORDER BY p.slug)
    FROM (SELECT p.name, p.slug FROM product p
      WHERE p.is_active AND EXISTS (
        SELECT 1 FROM product_variant v WHERE v.product_id = p.id AND v.stock_quantity > 0
      )
      ORDER BY p.slug LIMIT 4) p;
  `));
  expect(products).toHaveLength(4);
  return products;
}

export async function restore(request, fixture) {
  guardAudit();
  const vars = {
    snapshot: JSON.stringify(fixture.snapshot),
    sectionName: fixture.sectionName,
    bannerName: fixture.bannerName,
    key: fixture.key,
  };
  psql('directus', `
    BEGIN;
    CREATE TEMP TABLE legacy_home_snapshot (payload jsonb) ON COMMIT DROP;
    INSERT INTO legacy_home_snapshot (payload) VALUES (:'snapshot'::jsonb);
    DO $restore$
    DECLARE
      backup jsonb;
      table_name text;
      assignments text;
    BEGIN
      SELECT payload INTO backup FROM legacy_home_snapshot;
      FOREACH table_name IN ARRAY ARRAY['page', 'page_sections', 'page_section_items', 'site_settings']
      LOOP
        SELECT string_agg(format('%1$I = prior.%1$I', a.attname), ', ' ORDER BY a.attnum)
          INTO assignments FROM pg_attribute a
          WHERE a.attrelid = format('public.%I', table_name)::regclass
            AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> 'id';
        EXECUTE format('UPDATE %1$I AS target SET %2$s
          FROM jsonb_populate_recordset(NULL::%1$I, $1->%3$L) AS prior
          WHERE target.id = prior.id AND to_jsonb(target) IS DISTINCT FROM to_jsonb(prior)',
          table_name, assignments, table_name) USING backup;
      END LOOP;
    END $restore$;
    DELETE FROM page_section_items WHERE page_section IN (
      SELECT id FROM page_sections WHERE internal_name = :'sectionName'
    );
    DELETE FROM page_sections WHERE internal_name = :'sectionName';
    DELETE FROM storefront_collection_item WHERE storefront_collection IN (
      SELECT id FROM storefront_collection WHERE key = :'key'
    );
    DELETE FROM storefront_collection WHERE key = :'key';
    DELETE FROM banner WHERE internal_name = :'bannerName';
    COMMIT;
  `, vars);
  expect(JSON.parse(psql('directus', SNAPSHOT)), 'Home and settings rows restored exactly').toEqual(fixture.snapshot);
  expect(psql('directus', `
    SELECT
      (SELECT count(*) FROM page_sections WHERE internal_name = :'sectionName') +
      (SELECT count(*) FROM storefront_collection WHERE key = :'key') +
      (SELECT count(*) FROM banner WHERE internal_name = :'bannerName');
  `, vars), 'No synthetic section, collection or banner remains').toBe('0');

  const directusCache = await request.post(`${DIRECTUS}/utils/cache/clear`, {
    headers: fixture.headers,
    maxRedirects: 0,
  });
  expect(directusCache.ok(), 'Clear Directus cache after SQL restore').toBe(true);
  for (const scope of [{ scope: 'page', slug: 'home' }, { scope: 'site_settings' }, { scope: 'collection', key: fixture.key }]) {
    const response = await request.post(`${DIRECTUS}/storefront-ops-bridge/admin/content/cache/invalidate`, {
      headers: fixture.headers,
      maxRedirects: 0,
      data: scope,
    });
    expect(response.status(), `Invalidate restored ${scope.scope} cache`).toBe(200);
    expect((await response.json()).successful).toBe(true);
  }
}

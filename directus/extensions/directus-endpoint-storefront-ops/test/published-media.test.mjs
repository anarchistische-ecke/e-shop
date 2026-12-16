import test from 'node:test';
import assert from 'node:assert/strict';
import { Writable, Readable } from 'node:stream';
import { handlePublishedMedia } from '../src/published-media.js';

const UUID = '123e4567-e89b-12d3-a456-426614174000';
const PROMO_UUID = '227e4567-e89b-42d3-a456-426614174000';
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_BYTES = Buffer.concat([PNG_SIG, Buffer.from([0, 0, 0, 13, 1, 2, 3, 4])]);

const AVIF_BYTES = Buffer.from(
  'AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAD6AAEAAAAAAAAAHgAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGF2MDEAAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAABgAAAAQAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAmbWRhdBIACgg4EO/sICGg0jIQGAAAAEARP5FpDu60XsU9YA==',
  'base64',
);

function fakeResponse() {
  const captured = { headers: {}, status: 200 };
  const chunks = [];
  const res = new Writable({
    write(chunk, _enc, cb) { chunks.push(Buffer.from(chunk)); cb(); },
  });
  res.set = (o) => { Object.assign(captured.headers, o); return res; };
  res.status = (c) => { captured.status = c; return res; };
  res.removeHeader = (name) => { delete captured.headers[name]; };
  res.captured = captured;
  res.bytes = () => Buffer.concat(chunks);
  return res;
}

function setup({ method = 'GET', query = {}, asset = {}, marketingEnabled, eligibleMarketingJoin, operational = false } = {}) {
  const state = { referenced: true, assetReads: 0, streamReads: 0, databaseReads: 0, marketingJoins: [] };
  const chain = (table) => {
    state.databaseReads += 1;
    const joins = [];
    const c = {
      clone() { return c; },
      select() { return c; },
      orderBy() { return c; },
      async limit() { return [{ creativeId: 7, campaignId: 12, kind: 'promo_code', promoCodeId: PROMO_UUID }]; },
      where() { return c; },
      whereIn() { return c; },
      whereRaw() { return c; },
      join(name) { joins.push(name); return c; },
      async first() {
        if (table === 'site_settings' && state.referenced) return { id: 1 };
        if (table !== 'banner') return undefined;
        state.marketingJoins.push(joins[0]);
        if (!joins.includes(eligibleMarketingJoin)) return undefined;
        return eligibleMarketingJoin === 'campaign'
          ? { content_only: !operational, operational }
          : { id: 1 };
      },
    };
    return c;
  };
  chain.fn = { now: () => 'now' };
  chain.raw = async () => ({ rows: [] });
  const context = {
    database: chain,
    env: { CMS_MARKETING_V2_ENABLED: marketingEnabled },
    services: {
      AssetsService: class {
        async getAsset() {
          state.assetReads += 1;
          const bytes = asset.bytes ?? PNG_BYTES;
          const file = { type: asset.type ?? 'image/png' };
          const stat = { size: asset.size ?? bytes.length };
          const stream = async () => {
            state.streamReads += 1;
            return Readable.from([bytes.subarray(0, 5), bytes.subarray(5)]);
          };
          return { file, stat, stream };
        }
      },
    },
  };
  const req = { method, params: { id: UUID }, query, schema: {} };
  return { req, context, state };
}

test('PNG GET streams bytes with no-store', async () => {
  const { req, context } = setup();
  const res = fakeResponse();
  await handlePublishedMedia(req, res, context);
  assert.equal(res.captured.status, 200);
  assert.equal(res.captured.headers['Cache-Control'], 'no-store');
  assert.equal(res.captured.headers['Content-Type'], 'image/png');
  assert.equal(res.captured.headers['Content-Length'], String(PNG_BYTES.length));
  assert.deepEqual(res.bytes(), PNG_BYTES);
});

test('PNG HEAD sends no body with no-store', async () => {
  const { req, context } = setup({ method: 'HEAD' });
  const res = fakeResponse();
  await handlePublishedMedia(req, res, context);
  assert.equal(res.captured.status, 200);
  assert.equal(res.captured.headers['Cache-Control'], 'no-store');
  assert.equal(res.captured.headers['Content-Type'], 'image/png');
  assert.equal(res.captured.headers['Content-Length'], String(PNG_BYTES.length));
  assert.equal(res.bytes().length, 0);
});

test('denies spoofed signature on GET and HEAD', async () => {
  for (const method of ['GET', 'HEAD']) {
    const { req, context } = setup({ method, asset: { bytes: Buffer.from('fake image content') } });
    const res = fakeResponse();
    await handlePublishedMedia(req, res, context);
    assert.equal(res.captured.status, 404);
    assert.equal(res.captured.headers['Cache-Control'], 'no-store');
  }
});

test('denies GIF and WebP signatures with an unexpected high bit', async () => {
  const gif = Buffer.from('GIF89a');
  const webp = Buffer.from('RIFF0000WEBP');
  gif[0] |= 0x80;
  webp[8] |= 0x80;
  for (const method of ['GET', 'HEAD']) {
    for (const [type, bytes] of [['image/gif', gif], ['image/webp', webp]]) {
      const { req, context } = setup({ method, asset: { type, bytes } });
      const res = fakeResponse();
      await handlePublishedMedia(req, res, context);
      assert.equal(res.captured.status, 404, `${method} ${type}`);
      assert.equal(res.captured.headers['Cache-Control'], 'no-store');
    }
  }
});

test('AVIF compatible-brand GET/HEAD and avis tag', async () => {
  const compatible = Buffer.from(AVIF_BYTES);
  compatible.write('mif1', 8, 'ascii');
  const avis = Buffer.from(AVIF_BYTES);
  avis.write('avis', 8, 'ascii');
  for (const method of ['GET', 'HEAD']) {
    for (const bytes of [AVIF_BYTES, compatible, avis]) {
      const { req, context } = setup({ method, asset: { type: 'image/avif', bytes } });
      const res = fakeResponse();
      await handlePublishedMedia(req, res, context);
      assert.equal(res.captured.status, 200);
      assert.equal(res.captured.headers['Content-Type'], 'image/avif');
      assert.equal(res.captured.headers['Cache-Control'], 'no-store');
      if (method === 'GET') assert.deepEqual(res.bytes(), bytes);
      else assert.equal(res.bytes().length, 0);
    }
  }
});

test('denies invalid AVIF containers', async () => {
  const misaligned = Buffer.from(AVIF_BYTES);
  misaligned.writeUInt32BE(27, 0);
  const truncated = AVIF_BYTES.subarray(0, 20);
  const oversized = Buffer.alloc(4100);
  AVIF_BYTES.copy(oversized);
  oversized.writeUInt32BE(4100, 0);
  const genericHeif = Buffer.from(AVIF_BYTES);
  genericHeif.write('mif1', 8, 'latin1');
  genericHeif.write('heic', 20, 'latin1');
  const minorOnly = Buffer.from(genericHeif);
  minorOnly.write('avif', 12, 'latin1');
  const highBitBrand = Buffer.from(genericHeif);
  highBitBrand.write('avif', 20, 'latin1');
  highBitBrand[20] |= 0x80;

  for (const method of ['GET', 'HEAD']) {
    for (const bytes of [PNG_BYTES, genericHeif, misaligned, truncated, oversized, minorOnly, highBitBrand]) {
      const { req, context } = setup({ method, asset: { type: 'image/avif', bytes } });
      const res = fakeResponse();
      await handlePublishedMedia(req, res, context);
      assert.equal(res.captured.status, 404);
      assert.equal(res.captured.headers['Cache-Control'], 'no-store');
    }
  }
});

test('denies query parameters', async () => {
  const { req, context, state } = setup({ query: { download: '1' } });
  const res = fakeResponse();
  await handlePublishedMedia(req, res, context);
  assert.equal(res.captured.status, 404);
  assert.equal(state.databaseReads, 0);
});

test('denies SVG and oversized metadata without stream', async () => {
  for (const asset of [{ type: 'image/svg+xml' }, { size: 50 * 1024 * 1024 }]) {
    const { req, context, state } = setup({ asset });
    const res = fakeResponse();
    await handlePublishedMedia(req, res, context);
    assert.equal(res.captured.status, 404);
    assert.equal(state.assetReads, 1);
    assert.equal(state.streamReads, 0);
  }
});

test('revoked reference checks current state before storage', async () => {
  const { req, context, state } = setup();
  const published = fakeResponse();
  await handlePublishedMedia(req, published, context);
  assert.equal(published.captured.status, 200);

  state.referenced = false;
  const res = fakeResponse();
  await handlePublishedMedia(req, res, context);
  assert.equal(res.captured.status, 404);
  assert.equal(res.captured.headers['Cache-Control'], 'no-store');
  assert.equal(state.assetReads, 1);
  assert.equal(state.streamReads, 1);
});

test('marketing reads are skipped unless the marketing feature is enabled', async () => {
  const { req, context, state } = setup({ marketingEnabled: 'false', eligibleMarketingJoin: 'campaign' });
  state.referenced = false;
  const res = fakeResponse();
  await handlePublishedMedia(req, res, context);
  assert.equal(res.captured.status, 404);
  assert.deepEqual(state.marketingJoins, []);
  assert.equal(state.assetReads, 0);
});

test('eligible published section or campaign can supply media', async () => {
  for (const [join, expected] of [
    ['page_section_banners as link', ['page_section_banners as link']],
    ['campaign', ['page_section_banners as link', 'campaign']],
  ]) {
    const { req, context, state } = setup({ marketingEnabled: true, eligibleMarketingJoin: join });
    state.referenced = false;
    const res = fakeResponse();
    await handlePublishedMedia(req, res, context);
    assert.equal(res.captured.status, 200);
    assert.deepEqual(state.marketingJoins, expected);
    assert.deepEqual(res.bytes(), PNG_BYTES);
  }
});

test('operational campaign requests exact private eligibility before streaming', async (t) => {
  const { req, context, state } = setup({
    marketingEnabled: true, eligibleMarketingJoin: 'campaign', operational: true,
  });
  state.referenced = false;
  Object.assign(context.env, {
    STOREFRONT_OPS_BACKEND_URL: 'http://127.0.0.1:18080',
    STOREFRONT_OPS_BACKEND_TOKEN: 'synthetic-bridge',
  });
  for (const [status, payload, expected] of [
    [200, { active: true }, 200],
    [200, { active: false }, 404],
    [200, { active: 'true' }, 503],
    [500, {}, 503],
  ]) {
    const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(url.href, 'http://127.0.0.1:18080/internal/directus/content/campaign-media/eligible');
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.headers['X-Directus-Bridge-Token'], 'synthetic-bridge');
      assert.deepEqual(JSON.parse(init.body), {
        mediaId: UUID,
        references: [{ creativeId: 7, campaignId: 12, kind: 'promo_code', definitionId: PROMO_UUID }],
      });
      return Response.json(payload, { status });
    });
    const res = fakeResponse();
    await handlePublishedMedia(req, res, context);
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
    assert.equal(res.captured.status, expected);
    assert.equal(res.captured.headers['Cache-Control'], 'no-store');
    assert.deepEqual(res.bytes(), expected === 200 ? PNG_BYTES : Buffer.alloc(0));
  }
  assert.equal(state.assetReads, 1);
});

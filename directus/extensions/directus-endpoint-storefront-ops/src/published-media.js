import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isPublishedCatalogueOverlayMedia } from './catalogue-overlay-media.js';
import { requestActiveMediaReference } from './media-eligibility-client.js';

const MAX_BYTES = 20 * 1024 * 1024;
const SIGNATURE_BYTES = 12;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AVIF_SIGNATURE_BYTES = 4096;
const AVIF_BRANDS = new Set(['avif', 'avis']);

function isAvif(bytes) {
  if (bytes.length < 16) return false;
  if (bytes.subarray(4, 8).toString('latin1') !== 'ftyp') return false;
  const size = bytes.readUInt32BE(0);
  if (size < 16 || size > bytes.length || size % 4 !== 0) return false;
  if (AVIF_BRANDS.has(bytes.subarray(8, 12).toString('latin1'))) return true;
  for (let offset = 16; offset < size; offset += 4) {
    if (AVIF_BRANDS.has(bytes.subarray(offset, offset + 4).toString('latin1'))) return true;
  }
  return false;
}

const signatures = {
  'image/png': (bytes) => bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  'image/jpeg': (bytes) => bytes.subarray(0, 3).toString('hex') === 'ffd8ff',
  'image/gif': (bytes) => ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('latin1')),
  'image/webp': (bytes) => bytes.subarray(0, 4).toString('latin1') === 'RIFF'
    && bytes.subarray(8, 12).toString('latin1') === 'WEBP',
  'image/avif': isAvif,
};

function activeWindow(query, table, now) {
  return query
    .where((from) => from.whereNull(`${table}.active_from`).orWhere(`${table}.active_from`, '<=', now))
    .where((to) => to.whereNull(`${table}.active_to`).orWhere(`${table}.active_to`, '>', now));
}

async function isPublishedMarketingMedia({ database, env }, id) {
  const now = database.fn.now();
  const banner = () => activeWindow(database('banner')
    .where('banner.status', 'published')
    .where((media) => media.where('banner.image', id).orWhere('banner.mobile_image', id)), 'banner', now);
  const inPage = await banner()
    .join('page_section_banners as link', 'link.banner', 'banner.id')
    .join('page_sections as section', 'link.page_section', 'section.id')
    .join('page', 'section.page', 'page.id')
    .where({ 'link.status': 'published', 'section.status': 'published', 'page.status': 'published' })
    .whereIn('section.section_type', ['banner_group', 'image_banner'])
    .first('banner.id');
  if (inPage) return true;

  const campaignBanners = banner()
    .join('campaign', 'banner.campaign', 'campaign.id')
    .where('campaign.status', 'published');
  const operationalKind = "coalesce(nullif(replace(replace(lower(btrim(??)), '-', '_'), ' ', '_'), ''), 'none')";
  const activeCampaignBanners = activeWindow(campaignBanners, 'campaign', now);
  const campaign = await activeCampaignBanners.clone().first(
    database.raw(`bool_or(${operationalKind} = 'none') AS content_only`, ['campaign.operational_link_type']),
    database.raw(`bool_or(${operationalKind} IN ('promotion', 'promo_code')) AS operational`, ['campaign.operational_link_type']),
  );
  if (campaign?.content_only) return true;
  if (!campaign?.operational) return false;

  const rows = await activeCampaignBanners
    .whereIn(database.raw(operationalKind, ['campaign.operational_link_type']), ['promotion', 'promo_code'])
    .select(
      'banner.id as creativeId',
      'campaign.id as campaignId',
      'campaign.promotion_id as promotionId',
      'campaign.promo_code_id as promoCodeId',
      database.raw(`${operationalKind} AS kind`, ['campaign.operational_link_type']),
    )
    .orderBy('banner.id')
    .limit(33);
  if (rows.length > 32) return false;
  const references = rows.map(({ creativeId, campaignId, kind, promotionId, promoCodeId }) => ({
    creativeId,
    campaignId,
    kind,
    definitionId: kind === 'promotion' ? promotionId : promoCodeId,
  })).filter((reference) => UUID.test(reference.definitionId ?? ''));
  return references.length > 0 && await requestActiveMediaReference(
    env, '/internal/directus/content/campaign-media/eligible', { mediaId: id, references },
  );
}

async function isPublishedMedia(context, id) {
  const { database, env } = context;
  const checks = [
    () => database('site_settings').where({ status: 'published', default_og_image: id }).first('id'),
    () => database('page').where({ status: 'published', seo_image: id }).first('id'),
    () => database('page_sections as section')
      .join('page', 'section.page', 'page.id')
      .where({ 'section.status': 'published', 'page.status': 'published' })
      .where((images) => images.where('section.image', id).orWhere('section.mobile_image', id))
      .first('section.id'),
    () => database('page_section_items as item')
      .join('page_sections as section', 'item.page_section', 'section.id')
      .join('page', 'section.page', 'page.id')
      .where({ 'item.status': 'published', 'section.status': 'published', 'page.status': 'published', 'item.image': id })
      .first('item.id'),
    () => database('storefront_collection')
      .where({ status: 'published' })
      .where((images) => images.where('seo_image', id).orWhere('hero_image', id).orWhere('hero_mobile_image', id))
      .first('id'),
  ];

  for (const check of checks) {
    if (await check()) return true;
  }
  const marketingEnabled = ['1', 'true', 'yes', 'on']
    .includes(String(env?.CMS_MARKETING_V2_ENABLED ?? '').trim().toLowerCase());
  if (marketingEnabled && await isPublishedMarketingMedia(context, id)) return true;
  return isPublishedCatalogueOverlayMedia(context, id);
}

async function* assetBytes(chunks, iterator, size) {
  let remaining = size;
  for (const chunk of chunks) {
    remaining -= chunk.length;
    yield chunk;
  }
  while (true) {
    const { done, value } = await iterator.next();
    if (done) break;
    remaining -= value.length;
    if (remaining < 0) throw new Error('Storage returned more bytes than declared');
    yield value;
  }
  if (remaining !== 0) throw new Error('Storage returned fewer bytes than declared');
}

export async function handlePublishedMedia(req, res, context) {
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'cross-origin',
  });

  const id = req.params.id;
  if (!UUID.test(id) || Object.keys(req.query).length) return res.status(404).end();

  let source;
  try {
    if (!await isPublishedMedia(context, id)) return res.status(404).end();

    const assets = new context.services.AssetsService({
      knex: context.database,
      schema: req.schema ?? await context.getSchema(),
      accountability: null,
    });
    const asset = await assets.getAsset(id, undefined, undefined, true);
    const mime = asset.file.type;
    const size = asset.stat.size;
    if (!Object.hasOwn(signatures, mime) || !Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) {
      return res.status(404).end();
    }

    source = await asset.stream();
    const iterator = source[Symbol.asyncIterator]();
    const signatureBytes = Math.min(size, mime === 'image/avif' ? AVIF_SIGNATURE_BYTES : SIGNATURE_BYTES);
    const chunks = [];
    let length = 0;
    while (length < signatureBytes) {
      const { done, value } = await iterator.next();
      if (done) break;
      length += value.length;
      if (length > size) return res.status(404).end();
      chunks.push(value);
    }
    const prefix = Buffer.concat(chunks, Math.min(length, signatureBytes));
    if (!signatures[mime](prefix)) return res.status(404).end();

    res.set({ 'Content-Type': mime, 'Content-Length': String(size) });
    if (req.method === 'HEAD') return res.status(200).end();
    await pipeline(Readable.from(assetBytes(chunks, iterator, size)), res);
  } catch (error) {
    if (res.destroyed || res.headersSent) return res.destroy();
    res.removeHeader('Content-Length');
    res.removeHeader('Content-Type');
    const code = error?.code ?? error?.extensions?.code;
    const missing = ['NOT_FOUND', 'RECORD_NOT_FOUND', 'FORBIDDEN'].includes(code);
    return res.status(missing ? 404 : 503).end();
  } finally {
    source?.destroy();
  }
}

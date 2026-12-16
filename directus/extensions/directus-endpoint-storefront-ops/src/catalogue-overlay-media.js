import { requestActiveMediaReference } from './media-eligibility-client.js';

const MAX_OWNERS = 32;

export async function isPublishedCatalogueOverlayMedia(context, id) {
  const result = await context.database.raw(
    `
    WITH matched_blocks AS (
      SELECT ob.owner_kind, ob.owner_key
      FROM catalogue_overlay_block AS ob
      WHERE ob.status = 'published'
        AND (ob.image = ? OR ob.mobile_image = ?)
      UNION
      SELECT ob.owner_kind, ob.owner_key
      FROM catalogue_overlay_block_item AS obi
      JOIN catalogue_overlay_block AS ob ON ob.id = obi.overlay_block
      WHERE obi.status = 'published'
        AND ob.status = 'published'
        AND obi.image = ?
    ),
    owners AS (
      SELECT 'product'::text AS kind, po.product_key AS key
      FROM product_overlay AS po
      WHERE po.status = 'published'
        AND (
          po.seo_image = ? OR po.hero_image = ? OR po.hero_mobile_image = ?
          OR EXISTS (
            SELECT 1 FROM matched_blocks AS mb
            WHERE mb.owner_kind = 'product' AND mb.owner_key = po.product_key
          )
        )
      UNION
      SELECT 'category'::text AS kind, co.category_key AS key
      FROM category_overlay AS co
      WHERE co.status = 'published'
        AND (
          co.seo_image = ? OR co.hero_image = ? OR co.hero_mobile_image = ?
          OR EXISTS (
            SELECT 1 FROM matched_blocks AS mb
            WHERE mb.owner_kind = 'category' AND mb.owner_key = co.category_key
          )
        )
    )
    SELECT kind, key FROM owners LIMIT ?
    `,
    [...Array(9).fill(id), MAX_OWNERS + 1],
  );

  if (result.rows.length > MAX_OWNERS) throw new Error('Catalogue media owner limit exceeded');
  const owners = result.rows.filter(({ key }) =>
    typeof key === 'string' && key.length > 0 && key.length <= 255 && key === key.trim().toLowerCase()
  );
  if (owners.length === 0) return false;

  return requestActiveMediaReference(context.env, '/internal/directus/content/catalogue-media/owners/active', { owners });
}

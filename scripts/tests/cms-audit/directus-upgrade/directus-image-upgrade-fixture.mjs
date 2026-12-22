import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const [, , mode, directory, database] = process.argv;
assert.match(database ?? '', /^directus-upgrade-[a-z0-9-]+-pg$/);
const label = execFileSync('docker', ['inspect', '-f', '{{index .Config.Labels "purpose"}}', database],
  { encoding: 'utf8', timeout: 5000 }).trim();
assert.equal(label, 'directus-runtime-upgrade-audit');

function query(sql) {
  return execFileSync('docker', ['exec', '-i', database, 'psql', '-X', '-Atq', '-F', '|', '-v', 'ON_ERROR_STOP=1',
    '-U', 'schema_audit', '-d', 'schema_audit'],
  { input: sql, encoding: 'utf8', timeout: 10000 }).trim();
}

const imageA = '11111111-1111-4111-8111-111111111111';
const imageB = '22222222-2222-4222-8222-222222222222';
const orphan = '33333333-3333-4333-8333-333333333333';
const marker = 'directus-upgrade-proof';
const snapshot = JSON.parse(readFileSync(join(directory, 'candidate-snapshot.json'), 'utf8'));
const relations = snapshot.relations.filter(relation => relation.related_collection === 'directus_files');
assert.equal(relations.length, 19);
for (const relation of relations) {
  assert.match(relation.collection, /^[a-z][a-z0-9_]*$/);
  assert.match(relation.field, /^[a-z][a-z0-9_]*$/);
  assert.equal(relation.schema?.on_delete, 'SET NULL');
  assert.equal(relation.meta?.one_deselect_action, 'nullify');
}
const pairs = relations.map(({collection, field}) => `('${collection}', '${field}')`).join(', ');
const expectedFields = relations.map(({collection, field}) => collection + '|' + field).sort();
assert.equal(new Set(expectedFields).size, 19);

if (mode === 'seed') {
  query(`
    BEGIN;
    INSERT INTO directus_files (id, storage, filename_disk, filename_download, title, type, uploaded_on)
    VALUES ('${imageA}', 'local', '${imageA}.png', 'image-a.png', 'Upgrade image A', 'image/png', now()),
           ('${imageB}', 'local', '${imageB}.png', 'image-b.png', 'Upgrade image B', 'image/png', now());
    INSERT INTO page (title, slug, path, status, seo_image)
    VALUES ('Upgrade page', '${marker}', '/${marker}', 'published', '${imageA}');
    INSERT INTO banner (internal_name, status, placement, image, mobile_image)
    VALUES ('${marker}', 'published', 'page_inline', '${imageB}', '${imageA}');
    INSERT INTO page_sections (page, internal_name, section_type, title, status, image, mobile_image)
    SELECT id, '${marker}', 'hero', 'Upgrade hero', 'published', '${imageA}', '${imageB}'
    FROM page WHERE slug = '${marker}';
    COMMIT;
  `);
  console.log('Seeded two real file rows and five image references in a page, banner and hero section.');
} else if (mode === 'orphan') {
  query(`INSERT INTO banner (internal_name, status, placement, image)
         VALUES ('${marker}-orphan', 'draft', 'page_inline', '${orphan}')`);
  console.log('Seeded one temporary orphan image reference under the baseline schema.');
} else if (mode === 'remove-orphan') {
  const removed = query(`DELETE FROM banner WHERE internal_name = '${marker}-orphan'
                         AND image = '${orphan}' RETURNING id`);
  assert.match(removed, /^[0-9]+$/);
  console.log('Removed exactly the temporary orphan banner.');
} else if (mode === 'preflight') {
  const scans = relations.map(({collection, field}) => `
    SELECT '${collection}.${field}' AS field, count(*) AS orphan_count
    FROM public."${collection}" src
    LEFT JOIN public.directus_files file ON file.id = src."${field}"
    WHERE src."${field}" IS NOT NULL AND file.id IS NULL
    HAVING count(*) > 0
  `).join(' UNION ALL ');
  const invalid = query(scans);
  if (invalid) {
    console.log('Orphan preflight blocked upgrade (field | count): ' + invalid);
    process.exitCode = 3;
  } else {
    console.log('Orphan preflight cleared all 19 file-image columns.');
  }
} else if (mode === 'verify-baseline' || mode === 'verify-candidate') {
  const stored = query(`
    SELECT row_source, id, refs FROM (
      SELECT 'page' AS row_source, id, seo_image::text AS refs FROM page WHERE slug = '${marker}'
      UNION ALL
      SELECT 'banner', id, image::text || '|' || mobile_image::text FROM banner WHERE internal_name = '${marker}'
      UNION ALL
      SELECT 'section', id, image::text || '|' || mobile_image::text
      FROM page_sections WHERE internal_name = '${marker}'
    ) existing ORDER BY row_source;
  `).split('\n').map(line => line.split('|'));
  assert.deepEqual(stored.map(([row, id, ...ids]) => {
    assert.match(id, /^[0-9]+$/);
    return [row, ...ids];
  }), [['banner', imageB, imageA], ['page', imageA], ['section', imageA, imageB]]);
  assert.equal(query(`SELECT count(*) FROM directus_files WHERE id IN ('${imageA}', '${imageB}')`), '2');

  const physical = query(`
    SELECT relation.relname, source.attname, constraint_row.confdeltype, constraint_row.convalidated
    FROM pg_constraint constraint_row
    JOIN pg_class relation ON relation.oid = constraint_row.conrelid
    JOIN pg_namespace schema_row ON schema_row.oid = relation.relnamespace
    JOIN pg_attribute source ON source.attrelid = relation.oid AND source.attnum = constraint_row.conkey[1]
    JOIN pg_attribute target ON target.attrelid = constraint_row.confrelid AND target.attnum = constraint_row.confkey[1]
    WHERE schema_row.nspname = 'public' AND constraint_row.contype = 'f'
      AND constraint_row.confrelid = 'public.directus_files'::regclass AND target.attname = 'id'
      AND cardinality(constraint_row.conkey) = 1
      AND (relation.relname, source.attname) IN (${pairs});
  `).split('\n').filter(Boolean).sort();
  const metadata = query(`
    SELECT many_collection, many_field, one_deselect_action FROM directus_relations
    WHERE one_collection = 'directus_files' AND (many_collection, many_field) IN (${pairs});
  `).split('\n').filter(Boolean).sort();

  const upgraded = mode === 'verify-candidate';
  assert.deepEqual(physical, upgraded ? expectedFields.map(field => field + '|n|t') : []);
  assert.deepEqual(metadata, upgraded ? expectedFields.map(field => field + '|nullify') : []);
  console.log(JSON.stringify({
    stage: mode, existingReferences: stored, physicalImageForeignKeys: physical.length, directusImageRelations: metadata.length,
  }));
} else {
  throw new Error('Unknown fixture mode');
}

const assert = require('node:assert/strict');
const test = require('node:test');

const snapshot = require('../directus/schema/schema.snapshot.json');

test('section editors use reciprocal junctions with ordered page-section aliases', () => {
  for (const [collection, counterpart, alias] of [
    ['page_section_banners', 'banner', 'banners'],
    ['page_section_faqs', 'faq', 'faqs'],
    ['page_section_legal_documents', 'legal_document', 'legal_documents'],
  ]) {
    const field = snapshot.fields.find((item) => item.collection === 'page_sections' && item.field === alias);
    assert.equal(field?.meta.interface, 'list-m2m');

    const parent = snapshot.relations.find((item) => item.collection === collection && item.field === 'page_section');
    const child = snapshot.relations.find((item) => item.collection === collection && item.field === counterpart);
    assert.equal(parent?.meta.one_field, alias);
    assert.equal(parent.meta.junction_field, counterpart);
    assert.equal(parent.meta.sort_field, 'sort');
    assert.equal(parent.meta.one_deselect_action, 'delete');
    assert.equal(child?.meta.junction_field, 'page_section');
    assert.equal(child.meta.sort_field, null);
    assert.equal(child.meta.one_deselect_action, 'nullify');
    assert.equal(parent.schema.on_delete, 'CASCADE');
    assert.equal(child.schema.on_delete, 'CASCADE');
  }
});

test('curated collections let editors add members with typed picker fields', () => {
  const field = (collection, name) => snapshot.fields.find(
    (item) => item.collection === collection && item.field === name
  );
  const items = field('storefront_collection', 'items');
  assert.equal(items.meta.interface, 'list-o2m');
  assert.equal(items.meta.options.enableCreate, true);

  const relation = snapshot.relations.find(
    (item) => item.collection === 'storefront_collection_item' && item.field === 'storefront_collection'
  );
  assert.equal(relation.meta.one_field, 'items');

  const legacy = field('storefront_collection_item', 'entity_key');
  assert.equal(legacy.meta.hidden, true);
  assert.equal(legacy.meta.required, false);
  assert.equal(legacy.schema.is_nullable, true);

  for (const kind of ['product', 'category']) {
    const picker = field('storefront_collection_item', `${kind}_key`);
    assert.equal(picker.meta.interface, 'storefront-entity-picker');
    assert.ok(picker.meta.conditions.some(
      (condition) => condition.rule.entity_kind?._eq === kind && condition.required
    ));
  }
});

test('native preview passes the selected Directus content version', () => {
  for (const name of ['page', 'campaign', 'banner']) {
    const collection = snapshot.collections.find((item) => item.collection === name);
    assert.equal(
      collection?.meta?.preview_url,
      `/storefront-ops-bridge/cms-preview/${name}/{{id}}?version={{$version}}`
    );
  }
});

test('field validation metadata uses complete Directus filter objects', () => {
  const invalid = snapshot.fields
    .filter((field) => field.meta?.validation)
    .filter((field) => {
      const validation = field.meta.validation;
      return !Array.isArray(validation?._and) && !Array.isArray(validation?._or);
    })
    .map((field) => `${field.collection}.${field.field}`);

  assert.deepEqual(
    invalid,
    [],
    'bare operator filters cause Directus item writes to recurse in generateJoi'
  );
});

test('cross-field date windows are delegated to the marketing validation hook', () => {
  const invalid = snapshot.fields
    .filter((field) => ['campaign', 'banner'].includes(field.collection))
    .filter((field) => field.field === 'active_to')
    .filter((field) => JSON.stringify(field.meta?.validation || {}).includes('$CURRENT'))
    .map((field) => `${field.collection}.${field.field}`);

  assert.deepEqual(
    invalid,
    [],
    'Directus 11.17 passes cross-field $CURRENT values to Joi as invalid date literals'
  );
});

test('optional action links accept null while retaining safe URL validation', () => {
  const validation = (collection, name) => snapshot.fields.find(
    (field) => field.collection === collection && field.field === name
  )?.meta?.validation;
  const navigationRegex = validation('navigation_items', 'url')?._or?.[1]?.url?._regex;
  assert.ok(navigationRegex);
  const safeUrl = new RegExp(navigationRegex.replaceAll('\\\\', '\\'));
  for (const url of ['/internal/path', '#anchor', 'https://example.com', 'tel:+1 (555) 123-4567']) {
    assert.ok(safeUrl.test(url), url);
  }
  for (const url of ['//example.com', 'javascript:alert(1)', '/has space']) {
    assert.ok(!safeUrl.test(url), url);
  }

  const optionalLinks = [
    ['navigation_items', 'url'],
    ['banner', 'primary_cta_url'],
    ['banner', 'secondary_cta_url'],
    ['page_sections', 'primary_cta_url'],
    ['page_sections', 'secondary_cta_url'],
    ['page_section_items', 'url'],
    ['storefront_collection', 'hero_primary_cta_url'],
    ['storefront_collection', 'hero_secondary_cta_url'],
    ['storefront_collection', 'primary_cta_url'],
  ];

  for (const [collection, name] of optionalLinks) {
    assert.deepEqual(validation(collection, name), {
      _or: [
        { [name]: { _null: true } },
        { [name]: { _regex: navigationRegex } },
      ],
    }, `${collection}.${name}`);
  }
});

test('rich-text interfaces expose only the constrained editorial toolbar', () => {
  const richTextFields = snapshot.fields
    .filter((field) => field.meta?.interface === 'input-rich-text-html');
  const forbiddenTools = new Set([
    'code',
    'customImage',
    'customMedia',
    'fontfamily',
    'fontsize',
    'forecolor',
    'backcolor',
    'table',
  ]);

  assert.ok(richTextFields.length >= 4);
  richTextFields.forEach((field) => {
    assert.ok(Array.isArray(field.meta.options?.toolbar));
    assert.equal(
      field.meta.options.toolbar.some((tool) => forbiddenTools.has(tool)),
      false,
      `${field.collection}.${field.field} exposes a forbidden rich-text tool`
    );
  });
});

test('all CMS image fields use native file-image relations to Directus files', () => {
  const fields = snapshot.fields.filter((item) => item.meta?.interface === 'file-image');
  assert.equal(fields.length, 19);

  for (const field of fields) {
    const name = `${field.collection}.${field.field}`;
    assert.equal(field.type, 'uuid', name);
    assert.equal(field.schema?.is_nullable, true, name);
    assert.deepEqual(field.meta.special, ['file'], name);
    assert.equal(field.schema?.foreign_key_table, 'directus_files', name);
    assert.equal(field.schema?.foreign_key_column, 'id', name);
    const relation = snapshot.relations.find(
      (item) => item.collection === field.collection && item.field === field.field
    );
    assert.equal(relation?.related_collection, 'directus_files', name);
    assert.equal(relation.meta?.one_collection, 'directus_files', name);
    assert.equal(relation.meta?.one_deselect_action, 'nullify', name);
    assert.equal(relation.meta?.one_field, null, name);
    assert.equal(relation.schema?.on_delete, 'SET NULL', name);
    assert.equal(relation.schema?.foreign_key_table, 'directus_files', name);
    assert.equal(relation.schema?.foreign_key_column, 'id', name);
  }
});

test('content folders remain metadata-only and outside the schema snapshot', () => {
  const collectionNames = new Set(
    snapshot.collections.map((collection) => collection.collection)
  );

  assert.equal(collectionNames.has('cms_marketing'), false);
  assert.equal(collectionNames.has('cms_site_content'), false);
  assert.equal(
    snapshot.collections.find((collection) => collection.collection === 'campaign')?.meta?.group,
    'cms_marketing'
  );
  assert.equal(
    snapshot.collections.find((collection) => collection.collection === 'page')?.meta?.group,
    'cms_site_content'
  );
});

test('nested page-section editor fields remain visible in Directus 11.17.2 drawers', () => {
  const pageSectionFields = new Map(
    snapshot.fields
      .filter((field) => field.collection === 'page_sections')
      .map((field) => [field.field, field])
  );
  const groupAliases = [
    'content_group',
    'media_group',
    'actions_group',
    'references_group',
  ];
  const flattenedFields = [
    'eyebrow',
    'title',
    'accent',
    'body',
    'image',
    'image_alt',
    'mobile_image',
    'mobile_image_alt',
    'primary_cta_label',
    'primary_cta_url',
    'secondary_cta_label',
    'secondary_cta_url',
    'campaign_placement',
    'item_limit',
    'storefront_collection',
    'banners',
    'faqs',
    'legal_documents',
    'items',
  ];

  groupAliases.forEach((fieldName) => {
    assert.equal(pageSectionFields.get(fieldName)?.meta?.hidden, true);
  });
  flattenedFields.forEach((fieldName) => {
    assert.equal(
      pageSectionFields.get(fieldName)?.meta?.group,
      null,
      `${fieldName} must not be hidden inside an alias group in a nested drawer`
    );
  });

  for (const fieldName of ['campaign_placement', 'item_limit']) {
    const field = pageSectionFields.get(fieldName);
    assert.equal(field?.meta?.hidden, true);
    assert.equal(field?.meta?.conditions?.[0]?.hidden, false);
    assert.equal(field?.meta?.conditions?.[0]?.required, true);
    assert.deepEqual(
      field?.meta?.conditions?.[0]?.rule?.section_type?._in,
      ['campaign_slot']
    );
  }
});

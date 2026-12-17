import { computed, reactive, ref } from 'vue';
import { normalizeNullableText, overlayStatusLabel } from '../storefront-ops-formatters.js';

export function useHomeEditor({
    bridgeRequest, directusRequest, HOME_PAGE_SLUG, pageError, isSubmitting, loading, clearMessages,
    setSuccess, setInfo, setLocalChange, setError,
}) {
  const HOME_STATUS_OPTIONS = [
    { value: 'draft', label: 'Черновик' },
    { value: 'in_review', label: 'На проверке' },
    { value: 'published', label: 'Опубликовано' },
    { value: 'archived', label: 'В архиве' },
  ];
  const HOME_STYLE_OPTIONS = [
    { value: 'default', label: 'Обычный' },
    { value: 'warm', label: 'Тёплый' },
    { value: 'sage', label: 'Шалфейный' },
    { value: 'quiet', label: 'Спокойный' },
    { value: 'legal', label: 'Юридический' },
    { value: 'accent', label: 'Акцентный' },
  ];
  const HOME_LAYOUT_OPTIONS = [
    { value: 'contained', label: 'Обычный блок' },
    { value: 'full', label: 'На всю ширину' },
    { value: 'media_right', label: 'Медиа справа' },
    { value: 'media_left', label: 'Медиа слева' },
    { value: 'cards', label: 'Карточки' },
    { value: 'rail', label: 'Горизонтальная лента' },
    { value: 'shop_the_look', label: 'Shop the look' },
  ];
  const HOME_SECTION_PRESETS = [
    { value: 'hero', label: 'Первый экран' },
    { value: 'category_reference_list', label: 'Категории' },
    { value: 'product_reference_list', label: 'Товары' },
    { value: 'collection_teaser', label: 'Подборка' },
    { value: 'feature_list', label: 'Преимущества' },
    { value: 'banner_group', label: 'Баннер' },
    { value: 'newsletter_cta', label: 'Подписка' },
    { value: 'rich_text', label: 'Текст' },
  ];
  const STOREFRONT_COLLECTION_MODES = [
    { value: 'manual', label: 'Ручная' },
    { value: 'backend_rule', label: 'Правило backend' },
    { value: 'hybrid', label: 'Гибрид' },
  ];
  const STOREFRONT_COLLECTION_RULE_TYPES = [
    { value: '', label: 'Без правила' },
    { value: 'new', label: 'Новинки' },
    { value: 'bestsellers', label: 'Бестселлеры' },
    { value: 'category', label: 'Категория' },
    { value: 'brand', label: 'Бренд' },
    { value: 'sale', label: 'Распродажа' },
  ];
  const STOREFRONT_COLLECTION_SORT_MODES = [
    { value: 'default', label: 'По умолчанию' },
    { value: 'newest', label: 'Сначала новые' },
    { value: 'oldest', label: 'Сначала старые' },
    { value: 'alphabetical', label: 'По алфавиту' },
    { value: 'price_asc', label: 'Цена ↑' },
    { value: 'price_desc', label: 'Цена ↓' },
  ];
  const HOME_SECTION_TYPE_LABELS = {
    hero: 'Первый экран',
    category_reference_list: 'Категории',
    collection_teaser: 'Подборка',
    product_reference_list: 'Товары',
    feature_list: 'Список преимуществ',
    banner_group: 'Баннеры',
    newsletter_cta: 'Подписка',
    rich_text: 'Текст',
  };

  const homeState = reactive({
    loaded: false,
    page: null,
    sections: [],
    selectedSectionIndex: 0,
    presetToAdd: 'product_reference_list',
    categoryOptions: [],
    productOptions: [],
    collectionOptions: [],
    collectionItemsById: {},
    categoryQuery: '',
    categoryToAdd: '',
    collectionToAdd: '',
    collectionDraft: null,
    collectionProductQuery: '',
    collectionProductToAdd: '',
    collectionCategoryQuery: '',
    collectionCategoryToAdd: '',
    originalItemIds: [],
    originalCollectionRuleIds: [],
  });

  const homeForm = reactive({
    page: {
      id: '',
      status: 'draft',
      title: '',
      summary: '',
      seoTitle: '',
      seoDescription: '',
    },
    announcementBanner: {
      id: '',
      status: 'draft',
      internalName: 'Баннер в шапке',
      shortText: '',
    },
    sections: [],
  });
  const homeSnapshot = ref('');
  const homeCollectionSnapshot = ref('');

  const selectedHomeSection = computed(() => {
    if (!homeForm.sections.length) {
      return null;
    }
    const safeIndex = Math.max(0, Math.min(homeState.selectedSectionIndex, homeForm.sections.length - 1));
    return homeForm.sections[safeIndex] || null;
  });
  const selectedHomeSectionList = computed(() => homeForm.sections);
  const selectedHomeSectionPosition = computed(() => {
    if (!selectedHomeSection.value) {
      return '';
    }
    return `${homeState.selectedSectionIndex + 1} из ${homeForm.sections.length}`;
  });
  const homeCategorySection = computed(() => (
    homeForm.sections.find((section) => section.sectionType === 'category_reference_list') || null
  ));
  const homeSelectedCategoryKeys = computed(() => new Set(
    homeForm.sections
      .filter((section) => section.sectionType === 'category_reference_list')
      .flatMap((section) => section.items || [])
      .filter((item) => normalizeHomeReferenceKind(item.referenceKind) === 'category_slug' && item.referenceKey)
      .map((item) => normalizeHomeKey(item.referenceKey))
  ));
  const filteredHomeCategoryOptions = computed(() => {
    const query = homeState.categoryQuery.trim().toLowerCase();
    return (homeState.categoryOptions || [])
      .filter((category) => category.isActive !== false)
      .filter((category) => !homeSelectedCategoryKeys.value.has(normalizeHomeKey(category.slug)))
      .filter((category) => {
        if (!query) {
          return true;
        }
        return [category.name, category.slug, category.fullPath]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(query));
      });
  });
  const filteredHomeCollectionOptions = computed(() => {
    const selectedKeys = new Set(
      (selectedHomeSection.value?.items || [])
        .filter((item) => normalizeHomeReferenceKind(item.referenceKind) === 'storefront_collection' && item.referenceKey)
        .map((item) => normalizeHomeKey(item.referenceKey))
    );
    return (homeState.collectionOptions || [])
      .filter((collection) => homeForm.page.status !== 'published' || collection.status === 'published')
      .filter((collection) => !selectedKeys.has(normalizeHomeKey(collection.key)));
  });
  const filteredCollectionProductOptions = computed(() => {
    const selectedKeys = new Set(
      (homeState.collectionDraft?.rules || [])
        .filter((item) => item.entityKind === 'product')
        .map((item) => normalizeHomeKey(item.entityKey))
    );
    const query = homeState.collectionProductQuery.trim().toLowerCase();
    return (homeState.productOptions || [])
      .filter((product) => product.isActive !== false)
      .filter((product) => !selectedKeys.has(normalizeHomeKey(product.slug)))
      .filter((product) => {
        if (!query) return true;
        return [product.name, product.slug, product.brand?.name, product.brand?.slug]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(query));
      });
  });
  const filteredCollectionCategoryOptions = computed(() => {
    const selectedKeys = new Set(
      (homeState.collectionDraft?.rules || [])
        .filter((item) => item.entityKind === 'category')
        .map((item) => normalizeHomeKey(item.entityKey))
    );
    const query = homeState.collectionCategoryQuery.trim().toLowerCase();
    return (homeState.categoryOptions || [])
      .filter((category) => category.isActive !== false)
      .filter((category) => !selectedKeys.has(normalizeHomeKey(category.slug)))
      .filter((category) => {
        if (!query) return true;
        return [category.name, category.slug, category.fullPath]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(query));
      });
  });

  const homeDirty = computed(() => (
    homeSnapshot.value !== serializeHomeForm() ||
    homeCollectionSnapshot.value !== serializeHomeCollectionDraft()
  ));
  const homeSaveLabel = computed(() => (
    homeForm.page.status === 'published' ? 'Сохранить и опубликовать' : 'Сохранить черновик'
  ));
  function normalizeHomeReferenceKind(value) {
    return String(value || '').trim().toLowerCase().replace(/[-\s]+/g, '_');
  }

  function normalizeHomeKey(value) {
    return String(value || '').trim().toLowerCase();
  }

  function normalizeHomeLayoutVariant(value) {
    const normalized = normalizeHomeReferenceKind(value);
    if (normalized === 'split_media' || normalized === 'two_column') {
      return 'media_right';
    }
    if (normalized === 'grid') {
      return 'cards';
    }
    return HOME_LAYOUT_OPTIONS.some((option) => option.value === normalized) ? normalized : 'contained';
  }

  function normalizeHomeStyleVariant(value) {
    const normalized = normalizeHomeReferenceKind(value);
    if (normalized === 'highlight') {
      return 'accent';
    }
    return HOME_STYLE_OPTIONS.some((option) => option.value === normalized) ? normalized : 'default';
  }

  function nextHomeClientId(prefix = 'home') {
    return `${prefix}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  }

  function extractHomeSectionType(section) {
    return section?.section_type || section?.sectionType || '';
  }

  function homeSectionTypeLabel(sectionType) {
    return HOME_SECTION_TYPE_LABELS[sectionType] || sectionType || 'Секция';
  }

  function directusItemArray(payload) {
    return Array.isArray(payload) ? payload : [];
  }

  function directusItemId(item) {
    return item?.id || '';
  }

  function homeStatusLabel(status) {
    return HOME_STATUS_OPTIONS.find((option) => option.value === status)?.label || overlayStatusLabel(status);
  }

  function createHomeFormItem(item = {}, index = 0) {
    return {
      clientId: nextHomeClientId('item'),
      id: directusItemId(item),
      migrationKey: item.migration_key || '',
      status: item.status || 'draft',
      title: item.title || '',
      description: item.description || '',
      label: item.label || '',
      url: item.url || '',
      referenceKind: item.reference_kind || item.referenceKind || 'none',
      referenceKey: item.reference_key || item.referenceKey || '',
      sort: Number(item.sort ?? index + 1),
    };
  }

  function isHomeHeroFeaturedItem(item = {}) {
    return Boolean(
      normalizeHomeReferenceKind(item.reference_kind || item.referenceKind) === 'product_slug' &&
        (item.reference_key || item.referenceKey)
    );
  }

  function createHomeAnnouncementBannerForm(siteSettings = {}) {
    const banner = siteSettings?.announcement_banner || siteSettings?.announcementBanner || null;
    const bannerObject = banner && typeof banner === 'object' ? banner : null;
    return {
      id: bannerObject?.id || (typeof banner === 'string' ? banner : ''),
      status: bannerObject?.status || 'draft',
      internalName: bannerObject?.internal_name || bannerObject?.internalName || 'Баннер в шапке',
      shortText: bannerObject?.short_text || bannerObject?.shortText || '',
    };
  }

  function createHomeFormSection(section = {}, items = [], index = 0) {
    const sectionType = extractHomeSectionType(section);
    const heroFeaturedItem = sectionType === 'hero'
      ? directusItemArray(items).find(isHomeHeroFeaturedItem)
      : null;
    const normalizedItems = sectionType === 'category_reference_list'
      ? directusItemArray(items).filter((item) => (
          normalizeHomeReferenceKind(item.reference_kind || item.referenceKind) === 'category_slug' &&
          (item.reference_key || item.referenceKey)
        ))
      : sectionType === 'hero'
      ? directusItemArray(items).filter((item) => !isHomeHeroFeaturedItem(item))
      : directusItemArray(items);
    return {
      clientId: nextHomeClientId('section'),
      id: directusItemId(section),
      migrationKey: section.migration_key || '',
      status: section.status || 'draft',
      internalName: section.internal_name || section.internalName || section.title || homeSectionTypeLabel(sectionType),
      sectionType,
      sort: Number(section.sort ?? index + 1),
      anchorId: section.anchor_id || section.anchorId || '',
      eyebrow: section.eyebrow || '',
      title: section.title || '',
      accent: section.accent || '',
      body: section.body || '',
      primaryCtaLabel: section.primary_cta_label || section.primaryCtaLabel || '',
      primaryCtaUrl: section.primary_cta_url || section.primaryCtaUrl || '',
      secondaryCtaLabel: section.secondary_cta_label || section.secondaryCtaLabel || '',
      secondaryCtaUrl: section.secondary_cta_url || section.secondaryCtaUrl || '',
      styleVariant: normalizeHomeStyleVariant(section.style_variant || section.styleVariant || 'default'),
      layoutVariant: normalizeHomeLayoutVariant(section.layout_variant || section.layoutVariant || 'contained'),
      productQuery: '',
      productToAdd: '',
      featuredProductKey: heroFeaturedItem?.reference_key || heroFeaturedItem?.referenceKey || '',
      featuredProductToAdd: '',
      featuredProductQuery: '',
      featuredProductItemId: directusItemId(heroFeaturedItem),
      featuredProductMigrationKey: heroFeaturedItem?.migration_key || '',
      featuredProductStatus: heroFeaturedItem?.status || section.status || 'draft',
      items: normalizedItems.map(createHomeFormItem),
    };
  }

  function resetHomeForm(page, sections, itemsBySection, siteSettings = null) {
    Object.assign(homeForm.page, {
      id: directusItemId(page),
      status: page?.status || 'draft',
      title: page?.title || '',
      summary: page?.summary || '',
      seoTitle: page?.seo_title || page?.seoTitle || '',
      seoDescription: page?.seo_description || page?.seoDescription || '',
    });
    Object.assign(homeForm.announcementBanner, createHomeAnnouncementBannerForm(siteSettings));
    homeForm.sections.splice(
      0,
      homeForm.sections.length,
      ...directusItemArray(sections).map((section, index) =>
        createHomeFormSection(section, itemsBySection.get(section.id) || [], index)
      )
    );
    homeState.originalItemIds = homeForm.sections.flatMap((section) =>
      [
        section.featuredProductItemId,
        ...section.items.map((item) => item.id),
      ].filter(Boolean)
    );
    homeState.selectedSectionIndex = Math.max(0, Math.min(homeState.selectedSectionIndex, homeForm.sections.length - 1));
  }

  function encodeDirectusQuery(value) {
    return encodeURIComponent(String(value));
  }

  function collectHomeReferenceKeys(items, kind) {
    return Array.from(new Set(
      directusItemArray(items)
        .filter((item) => normalizeHomeReferenceKind(item.reference_kind || item.referenceKind) === kind)
        .map((item) => item.reference_key || item.referenceKey)
        .filter(Boolean)
        .map((item) => String(item).trim())
    ));
  }

  function createHomeCollectionForm(collection = {}) {
    return {
      id: directusItemId(collection),
      key: collection.key || '',
      status: collection.status || 'draft',
      title: collection.title || '',
      description: collection.description || '',
      mode: collection.mode || 'hybrid',
      ruleType: collection.rule_type || collection.ruleType || '',
      categoryKey: collection.category_key || collection.categoryKey || '',
      brandKey: collection.brand_key || collection.brandKey || '',
      limit: Number(collection.limit ?? 12),
      sortMode: collection.sort_mode || collection.sortMode || 'default',
      primaryCtaLabel: collection.primary_cta_label || collection.primaryCtaLabel || '',
      primaryCtaUrl: collection.primary_cta_url || collection.primaryCtaUrl || '',
    };
  }

  function createHomeCollectionRuleForm(item = {}, index = 0) {
    return {
      clientId: nextHomeClientId('collection-rule'),
      id: directusItemId(item),
      status: item.status || 'draft',
      storefrontCollection: item.storefront_collection || item.storefrontCollection || '',
      entityKind: item.entity_kind || item.entityKind || 'product',
      entityKey: item.entity_key || item.entityKey || '',
      behavior: item.behavior || 'pin',
      sort: Number(item.sort ?? index + 1),
    };
  }

  let latestOptions;
  async function loadHomeCommerceOptions({ categoryKeys = [], productKeys = [], categoryQuery = '', productQuery = '' } = {}) {
    const request = Symbol();
    latestOptions = request;
    const [categoriesResponse, productsResponse] = await Promise.all([
      bridgeRequest('/workspace/categories', {
        params: {
          q: categoryQuery || undefined,
          keys: categoryKeys.join(',') || undefined,
          limit: 120,
        },
      }),
      bridgeRequest('/workspace/products', {
        params: {
          q: productQuery || undefined,
          keys: productKeys.join(',') || undefined,
          limit: 120,
        },
      }),
    ]);
    if (request !== latestOptions) return;
    homeState.categoryOptions = categoriesResponse.items || [];
    homeState.productOptions = productsResponse.items || [];
  }

  async function loadHomeCollections() {
    const collections = directusItemArray(await directusRequest(
      '/items/storefront_collection?sort=title,key&limit=-1&fields=*'
    ));
    const collectionIds = collections.map((collection) => collection.id).filter(Boolean);
    const rules = collectionIds.length
      ? directusItemArray(await directusRequest(
          `/items/storefront_collection_item?filter[storefront_collection][_in]=${encodeDirectusQuery(collectionIds.join(','))}&sort=sort,id&limit=-1&fields=*`
        ))
      : [];
    const itemsById = rules.reduce((acc, item) => {
      const key = item.storefront_collection;
      if (!acc[key]) {
        acc[key] = [];
      }
      acc[key].push(createHomeCollectionRuleForm(item));
      return acc;
    }, {});
    homeState.collectionOptions = collections.map(createHomeCollectionForm);
    homeState.collectionItemsById = itemsById;
    homeState.originalCollectionRuleIds = rules.map((rule) => rule.id).filter(Boolean);
  }

  async function loadHomeContent() {
    loading.home = true;
    try {
      const pageRows = directusItemArray(await directusRequest(
        `/items/page?filter[slug][_eq]=${encodeDirectusQuery(HOME_PAGE_SLUG)}&limit=1&fields=*`
      ));
      const page = pageRows[0] || null;
      if (!page?.id) {
        homeState.loaded = true;
        homeState.page = null;
        homeState.sections = [];
        homeForm.sections.splice(0, homeForm.sections.length);
        pageError.value = 'Страница home не найдена в Directus. Запустите импорт начального контента.';
        return;
      }

      const sections = directusItemArray(await directusRequest(
        `/items/page_sections?filter[page][_eq]=${encodeDirectusQuery(page.id)}&sort=sort,id&limit=-1&fields=*`
      ));
      const sectionIds = sections.map((section) => section.id).filter(Boolean);
      const items = sectionIds.length
        ? directusItemArray(await directusRequest(
            `/items/page_section_items?filter[page_section][_in]=${encodeDirectusQuery(sectionIds.join(','))}&sort=sort,id&limit=-1&fields=*`
          ))
        : [];
      const itemsBySection = items.reduce((acc, item) => {
        const key = item.page_section;
        if (!acc.has(key)) {
          acc.set(key, []);
        }
        acc.get(key).push(item);
        return acc;
      }, new Map());

      const categoryKeys = collectHomeReferenceKeys(items, 'category_slug');
      const productKeys = collectHomeReferenceKeys(items, 'product_slug');
      await Promise.all([
        loadHomeCommerceOptions({ categoryKeys, productKeys }),
        loadHomeCollections(),
      ]);
      const siteSettings = await directusRequest(
        '/items/site_settings?fields=*,announcement_banner.*'
      );
      homeState.page = page;
      homeState.sections = sections;
      homeState.loaded = true;
      resetHomeForm(page, sections, itemsBySection, siteSettings);
      syncHomeSnapshots();

    } catch (error) {
      setError(error);
    } finally {
      loading.home = false;
    }
  }

  function homeSectionLabel(section) {
    return section.internalName || section.title || homeSectionTypeLabel(section.sectionType);
  }

  function homeCategoryLabel(slug) {
    const normalizedSlug = normalizeHomeKey(slug);
    const category = (homeState.categoryOptions || []).find((candidate) => normalizeHomeKey(candidate.slug) === normalizedSlug);
    return category?.name || slug || 'Категория';
  }

  function homeCategoryMeta(slug) {
    const normalizedSlug = normalizeHomeKey(slug);
    const category = (homeState.categoryOptions || []).find((candidate) => normalizeHomeKey(candidate.slug) === normalizedSlug);
    if (!category) {
      return 'Категория не найдена в backend-каталоге';
    }
    return category.fullPath || category.slug;
  }

  function homeCategoryImage(slug) {
    const normalizedSlug = normalizeHomeKey(slug);
    const category = (homeState.categoryOptions || []).find((candidate) => normalizeHomeKey(candidate.slug) === normalizedSlug);
    return category?.imageUrl || '';
  }

  function homeProductBySlug(slug) {
    const normalizedSlug = normalizeHomeKey(slug);
    return (homeState.productOptions || []).find((candidate) => normalizeHomeKey(candidate.slug) === normalizedSlug) || null;
  }

  function homeProductLabel(slug) {
    const product = homeProductBySlug(slug);
    return product?.name || slug || 'Товар';
  }

  function homeProductMeta(slug) {
    const product = homeProductBySlug(slug);
    if (!product) {
      return 'Товар не найден в backend-каталоге';
    }
    const categoryPath = product.categories?.[0]?.fullPath || product.categories?.[0]?.slug || '';
    return [product.slug, categoryPath, product.isActive ? 'активен' : 'скрыт'].filter(Boolean).join(' · ');
  }

  function homeProductImage(slug) {
    return homeProductBySlug(slug)?.primaryImageUrl || '';
  }

  function homeCollectionByKey(key) {
    const normalizedKey = normalizeHomeKey(key);
    return (homeState.collectionOptions || []).find((candidate) => normalizeHomeKey(candidate.key) === normalizedKey) || null;
  }

  function homeCollectionLabel(key) {
    const collection = homeCollectionByKey(key);
    return collection?.title || key || 'Подборка';
  }

  function homeCollectionMeta(key) {
    const collection = homeCollectionByKey(key);
    if (!collection) {
      return 'Подборка не найдена в Directus';
    }
    return [collection.key, collection.mode, collection.status].filter(Boolean).join(' · ');
  }

  function homeSelectedProductKeys(section) {
    return new Set(
      (section?.items || [])
        .filter((item) => normalizeHomeReferenceKind(item.referenceKind) === 'product_slug' && item.referenceKey)
        .map((item) => normalizeHomeKey(item.referenceKey))
    );
  }

  function filteredHomeProductOptions(section) {
    const selectedKeys = homeSelectedProductKeys(section);
    const query = String(section?.productQuery || '').trim().toLowerCase();
    return (homeState.productOptions || [])
      .filter((product) => product.isActive !== false)
      .filter((product) => !selectedKeys.has(normalizeHomeKey(product.slug)))
      .filter((product) => {
        if (!query) {
          return true;
        }
        const categoryText = (product.categories || [])
          .map((category) => category.fullPath || category.slug || category.name)
          .filter(Boolean)
          .join(' ');
        return [product.name, product.slug, product.brand?.name, product.brand?.slug, categoryText]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(query));
      });
  }

  async function ensureHomeProductOptions(section) {
    if (!section || filteredHomeProductOptions(section).length) {
      return;
    }
    await searchHomeProducts(section);
  }

  function filteredHomeFeaturedProductOptions(section) {
    const currentKey = normalizeHomeKey(section?.featuredProductKey);
    const query = String(section?.featuredProductQuery || '').trim().toLowerCase();
    return (homeState.productOptions || [])
      .filter((product) => product.isActive !== false)
      .filter((product) => normalizeHomeKey(product.slug) !== currentKey)
      .filter((product) => {
        if (!query) {
          return true;
        }
        const categoryText = (product.categories || [])
          .map((category) => category.fullPath || category.slug || category.name)
          .filter(Boolean)
          .join(' ');
        return [product.name, product.slug, product.brand?.name, product.brand?.slug, categoryText]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(query));
      });
  }

  async function searchHomeCategories() {
    setInfo('Обновляю список категорий.');
    try {
      const categoryKeys = Array.from(homeSelectedCategoryKeys.value);
      await loadHomeCommerceOptions({
        categoryKeys,
        productKeys: Array.from(collectCurrentHomeProductKeys()),
        categoryQuery: homeState.categoryQuery,
      });
      setInfo('Список категорий обновлён.');
    } catch (error) {
      setError(error);
    }
  }

  async function searchHomeProducts(section) {
    setInfo('Обновляю список товаров.');
    try {
      const productKeys = Array.from(collectCurrentHomeProductKeys(section));
      await loadHomeCommerceOptions({
        categoryKeys: Array.from(homeSelectedCategoryKeys.value),
        productKeys,
        productQuery: section?.productQuery || '',
      });
      setInfo(
        filteredHomeProductOptions(section).length
          ? 'Список товаров обновлён.'
          : 'Товары для добавления не найдены. Измените поиск или проверьте каталог.'
      );
    } catch (error) {
      setError(error);
    }
  }

  async function searchHomeHeroProducts(section) {
    setInfo('Обновляю список товаров для hero.');
    try {
      const productKeys = Array.from(collectCurrentHomeProductKeys(section));
      await loadHomeCommerceOptions({
        categoryKeys: Array.from(homeSelectedCategoryKeys.value),
        productKeys,
        productQuery: section?.featuredProductQuery || '',
      });
      setInfo('Список товаров для hero обновлён.');
    } catch (error) {
      setError(error);
    }
  }

  function collectCurrentHomeProductKeys(extraSection = null) {
    const sections = extraSection ? [...homeForm.sections, extraSection] : homeForm.sections;
    const keys = new Set(
      sections
        .flatMap((section) => section?.items || [])
        .filter((item) => normalizeHomeReferenceKind(item.referenceKind) === 'product_slug' && item.referenceKey)
        .map((item) => normalizeHomeKey(item.referenceKey))
    );
    sections
      .map((section) => normalizeHomeKey(section?.featuredProductKey))
      .filter(Boolean)
      .forEach((key) => keys.add(key));
    return keys;
  }

  function setHomeHeroFeaturedProduct(section) {
    if (!section || !section.featuredProductToAdd) {
      setInfo('Выберите товар для hero.');
      return;
    }
    section.featuredProductKey = section.featuredProductToAdd;
    section.featuredProductStatus = section.status || homeForm.page.status || 'draft';
    section.featuredProductToAdd = '';
    section.featuredProductQuery = '';
    setLocalChange();
  }

  function clearHomeHeroFeaturedProduct(section) {
    if (!section) {
      setInfo('Секция не выбрана.');
      return;
    }
    if (!section.featuredProductKey) {
      setInfo('Товар для hero уже не выбран.');
      return;
    }
    section.featuredProductKey = '';
    section.featuredProductToAdd = '';
    section.featuredProductQuery = '';
    setLocalChange();
  }

  function selectHomeSection(index) {
    if (!homeForm.sections.length) {
      setInfo('Секции главной пока не загружены.');
      return;
    }
    const nextIndex = Math.max(0, Math.min(index, homeForm.sections.length - 1));
    if (nextIndex === homeState.selectedSectionIndex) {
      return;
    }
    homeState.selectedSectionIndex = nextIndex;
  }

  function resequenceHomeSections() {
    homeForm.sections.forEach((section, index) => {
      section.sort = index + 1;
    });
  }

  function moveHomeSection(index, direction) {
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= homeForm.sections.length) {
      setInfo('Секция уже находится на границе списка.');
      return;
    }
    const [section] = homeForm.sections.splice(index, 1);
    homeForm.sections.splice(nextIndex, 0, section);
    homeState.selectedSectionIndex = nextIndex;
    resequenceHomeSections();
    setLocalChange();
  }

  function removeHomeSection(index) {
    const section = homeForm.sections[index];
    if (!section || section.id) {
      setInfo(section?.id ? 'Сохранённую секцию можно архивировать, но нельзя удалить из формы.' : 'Секция не выбрана.');
      return;
    }
    homeForm.sections.splice(index, 1);
    homeState.selectedSectionIndex = Math.max(0, Math.min(index, homeForm.sections.length - 1));
    resequenceHomeSections();
    setLocalChange();
  }

  function archiveHomeSection(section) {
    if (!section) {
      setInfo('Секция не выбрана.');
      return;
    }
    section.status = section.status === 'archived' ? 'draft' : 'archived';
    setLocalChange(section.status === 'archived' ? 'Секция будет архивирована после сохранения.' : 'Секция будет возвращена после сохранения.');
  }

  function duplicateHomeSection(section) {
    if (!section) {
      setInfo('Секция не выбрана.');
      return;
    }
    const duplicate = JSON.parse(JSON.stringify(section));
    duplicate.clientId = nextHomeClientId('section');
    duplicate.id = '';
    duplicate.migrationKey = `home:${section.sectionType || 'section'}:${Date.now()}`;
    duplicate.featuredProductItemId = '';
    duplicate.featuredProductMigrationKey = '';
    duplicate.internalName = `${homeSectionLabel(section)} — копия`;
    duplicate.status = section.status || homeForm.page.status || 'draft';
    duplicate.items = (duplicate.items || []).map((item, index) => ({
      ...item,
      clientId: nextHomeClientId('item'),
      id: '',
      migrationKey: `${duplicate.migrationKey}:item:${index + 1}`,
      status: item.status || duplicate.status,
    }));
    homeForm.sections.splice(homeState.selectedSectionIndex + 1, 0, duplicate);
    homeState.selectedSectionIndex += 1;
    resequenceHomeSections();
    setLocalChange('Секция продублирована. Нажмите «Сохранить», чтобы применить.');
  }

  function createHomeSectionPreset(sectionType) {
    const label = homeSectionTypeLabel(sectionType);
    const base = {
      clientId: nextHomeClientId('section'),
      id: '',
      migrationKey: `home:${sectionType}:${Date.now()}`,
      status: homeForm.page.status || 'draft',
      internalName: `Главная — ${label.toLowerCase()}`,
      sectionType,
      sort: homeForm.sections.length + 1,
      anchorId: '',
      eyebrow: '',
      title: '',
      accent: '',
      body: '',
      primaryCtaLabel: '',
      primaryCtaUrl: '',
      secondaryCtaLabel: '',
      secondaryCtaUrl: '',
      styleVariant: 'default',
      layoutVariant: 'contained',
      productQuery: '',
      productToAdd: '',
      featuredProductKey: '',
      featuredProductToAdd: '',
      featuredProductQuery: '',
      featuredProductItemId: '',
      featuredProductMigrationKey: '',
      featuredProductStatus: homeForm.page.status || 'draft',
      items: [],
    };
    if (sectionType === 'hero') {
      return { ...base, styleVariant: 'warm', layoutVariant: 'media_right', title: 'Новый первый экран' };
    }
    if (sectionType === 'product_reference_list') {
      return { ...base, layoutVariant: 'cards', title: 'Товарная секция' };
    }
    if (sectionType === 'collection_teaser') {
      return { ...base, layoutVariant: 'rail', title: 'Витринная подборка' };
    }
    if (sectionType === 'category_reference_list' || sectionType === 'feature_list' || sectionType === 'banner_group') {
      return { ...base, layoutVariant: 'cards' };
    }
    return base;
  }

  function addHomeSectionPreset() {
    const section = createHomeSectionPreset(homeState.presetToAdd || 'product_reference_list');
    homeForm.sections.push(section);
    homeState.selectedSectionIndex = homeForm.sections.length - 1;
    resequenceHomeSections();
    setLocalChange('Секция добавлена. Нажмите «Сохранить», чтобы применить.');
  }

  function addHomeCategory(section) {
    if (!section || !homeState.categoryToAdd) {
      setInfo('Выберите категорию для добавления.');
      return;
    }
    const category = (homeState.categoryOptions || []).find((candidate) => candidate.slug === homeState.categoryToAdd);
    if (!category) {
      setInfo('Выбранная категория недоступна. Обновите список категорий.');
      return;
    }
    section.items.push({
      clientId: nextHomeClientId('item'),
      id: '',
      migrationKey: `home:category:${category.slug}`,
      status: section.status || homeForm.page.status || 'draft',
      title: '',
      description: category.description || '',
      label: '',
      url: '',
      referenceKind: 'category_slug',
      referenceKey: category.slug,
      sort: section.items.length + 1,
    });
    homeState.categoryToAdd = '';
    homeState.categoryQuery = '';
    resequenceHomeItems(section);
    setLocalChange();
  }

  function addHomeProduct(section) {
    if (!section || !section.productToAdd) {
      setInfo('Выберите товар для добавления.');
      return;
    }
    const product = homeProductBySlug(section.productToAdd);
    if (!product) {
      setInfo('Выбранный товар недоступен. Обновите список товаров.');
      return;
    }
    section.items.push({
      clientId: nextHomeClientId('item'),
      id: '',
      migrationKey: `home:product:${product.slug}:${Date.now()}`,
      status: section.status || homeForm.page.status || 'draft',
      title: '',
      description: '',
      label: '',
      url: '',
      referenceKind: 'product_slug',
      referenceKey: product.slug,
      sort: section.items.length + 1,
    });
    section.productToAdd = '';
    section.productQuery = '';
    resequenceHomeItems(section);
    setLocalChange();
  }

  function addHomeItem(section) {
    if (!section) {
      setInfo('Секция не выбрана.');
      return;
    }
    section.items.push({
      clientId: nextHomeClientId('item'),
      id: '',
      migrationKey: `home:${section.sectionType || 'section'}:${Date.now()}`,
      status: section.status || homeForm.page.status || 'draft',
      title: '',
      description: '',
      label: '',
      url: '',
      referenceKind: section.sectionType === 'product_reference_list' ? 'product_slug' : 'none',
      referenceKey: '',
      sort: section.items.length + 1,
    });
    setLocalChange();
  }

  function addHomeCollection(section) {
    if (!section || !homeState.collectionToAdd) {
      setInfo('Выберите подборку для добавления.');
      return;
    }
    const collection = homeCollectionByKey(homeState.collectionToAdd);
    if (!collection) {
      setInfo('Выбранная подборка недоступна. Обновите список подборок.');
      return;
    }
    section.items.push({
      clientId: nextHomeClientId('item'),
      id: '',
      migrationKey: `home:collection:${collection.key}:${Date.now()}`,
      status: section.status || homeForm.page.status || 'draft',
      title: '',
      description: '',
      label: '',
      url: '',
      referenceKind: 'storefront_collection',
      referenceKey: collection.key,
      sort: section.items.length + 1,
    });
    homeState.collectionToAdd = '';
    resequenceHomeItems(section);
    setLocalChange();
  }

  function startCreateHomeCollection() {
    homeState.collectionDraft = {
      ...createHomeCollectionForm({
        key: `home-${Date.now()}`,
        title: 'Новая подборка',
        status: homeForm.page.status || 'draft',
        mode: 'hybrid',
        limit: 12,
        sort_mode: 'default',
      }),
      rules: [],
      originalRuleIds: [],
    };
    homeCollectionSnapshot.value = '';
    setInfo('Создан черновик подборки. Заполните поля и сохраните подборку.');
  }

  function editHomeCollection(key) {
    const collection = homeCollectionByKey(key);
    if (!collection) {
      setInfo('Подборка не найдена. Обновите список подборок.');
      return;
    }
    const rules = (homeState.collectionItemsById[collection.id] || []).map((rule) => ({ ...rule }));
    homeState.collectionDraft = {
      ...collection,
      rules,
      originalRuleIds: rules.map((rule) => rule.id).filter(Boolean),
    };
    homeCollectionSnapshot.value = serializeHomeCollectionDraft();
    setInfo(`Открыта подборка «${collection.title || collection.key}».`);
  }

  function cancelHomeCollectionDraft() {
    if (!homeState.collectionDraft) {
      setInfo('Черновик подборки уже закрыт.');
      return;
    }
    if (homeCollectionSnapshot.value !== serializeHomeCollectionDraft() && !window.confirm('Есть несохранённые изменения подборки. Закрыть без сохранения?')) {
      setInfo('Редактирование подборки продолжается.');
      return;
    }
    homeState.collectionDraft = null;
    homeCollectionSnapshot.value = '';
    homeState.collectionProductToAdd = '';
    homeState.collectionCategoryToAdd = '';
    setInfo('Редактирование подборки закрыто.');
  }

  async function searchHomeCollectionProducts() {
    setInfo('Обновляю список товаров для подборки.');
    try {
      await loadHomeCommerceOptions({
        categoryKeys: Array.from(homeSelectedCategoryKeys.value),
        productKeys: Array.from(collectCurrentHomeProductKeys()),
        productQuery: homeState.collectionProductQuery,
      });
      setInfo('Список товаров для подборки обновлён.');
    } catch (error) {
      setError(error);
    }
  }

  async function searchHomeCollectionCategories() {
    setInfo('Обновляю список категорий для подборки.');
    try {
      await loadHomeCommerceOptions({
        categoryKeys: Array.from(homeSelectedCategoryKeys.value),
        productKeys: Array.from(collectCurrentHomeProductKeys()),
        categoryQuery: homeState.collectionCategoryQuery,
      });
      setInfo('Список категорий для подборки обновлён.');
    } catch (error) {
      setError(error);
    }
  }

  function addHomeCollectionProductRule() {
    if (!homeState.collectionDraft || !homeState.collectionProductToAdd) {
      setInfo(homeState.collectionDraft ? 'Выберите товар для правила подборки.' : 'Откройте или создайте подборку.');
      return;
    }
    homeState.collectionDraft.rules.push(createHomeCollectionRuleForm({
      entity_kind: 'product',
      entity_key: homeState.collectionProductToAdd,
      behavior: 'pin',
      sort: homeState.collectionDraft.rules.length + 1,
      status: homeState.collectionDraft.status || 'draft',
    }));
    homeState.collectionProductToAdd = '';
    resequenceHomeCollectionRules();
    setLocalChange('Правило подборки добавлено. Сохраните подборку, чтобы применить.');
  }

  function addHomeCollectionCategoryRule() {
    if (!homeState.collectionDraft || !homeState.collectionCategoryToAdd) {
      setInfo(homeState.collectionDraft ? 'Выберите категорию для правила подборки.' : 'Откройте или создайте подборку.');
      return;
    }
    homeState.collectionDraft.rules.push(createHomeCollectionRuleForm({
      entity_kind: 'category',
      entity_key: homeState.collectionCategoryToAdd,
      behavior: 'pin',
      sort: homeState.collectionDraft.rules.length + 1,
      status: homeState.collectionDraft.status || 'draft',
    }));
    homeState.collectionCategoryToAdd = '';
    resequenceHomeCollectionRules();
    setLocalChange('Правило подборки добавлено. Сохраните подборку, чтобы применить.');
  }

  function removeHomeCollectionRule(index) {
    if (!homeState.collectionDraft || index < 0) {
      setInfo(homeState.collectionDraft ? 'Правило подборки не выбрано.' : 'Откройте или создайте подборку.');
      return;
    }
    homeState.collectionDraft.rules.splice(index, 1);
    resequenceHomeCollectionRules();
    setLocalChange('Правило подборки убрано. Сохраните подборку, чтобы применить.');
  }

  function moveHomeCollectionRule(index, direction) {
    const rules = homeState.collectionDraft?.rules || [];
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= rules.length) {
      setInfo('Правило уже находится на границе списка.');
      return;
    }
    const [rule] = rules.splice(index, 1);
    rules.splice(nextIndex, 0, rule);
    resequenceHomeCollectionRules();
    setLocalChange('Порядок правил изменён. Сохраните подборку, чтобы применить.');
  }

  function resequenceHomeCollectionRules() {
    (homeState.collectionDraft?.rules || []).forEach((rule, index) => {
      rule.sort = index + 1;
    });
  }

  function buildHomeCollectionPayload(collection) {
    return {
      status: collection.status || 'draft',
      key: normalizeNullableText(collection.key),
      title: normalizeNullableText(collection.title) || collection.key,
      description: normalizeNullableText(collection.description),
      mode: collection.mode || 'hybrid',
      rule_type: normalizeNullableText(collection.ruleType),
      category_key: normalizeNullableText(collection.categoryKey),
      brand_key: normalizeNullableText(collection.brandKey),
      limit: Number(collection.limit || 12),
      sort_mode: collection.sortMode || 'default',
      primary_cta_label: normalizeNullableText(collection.primaryCtaLabel),
      primary_cta_url: normalizeNullableText(collection.primaryCtaUrl),
    };
  }

  function buildHomeCollectionRulePayload(rule, collectionId) {
    return {
      status: rule.status || homeState.collectionDraft?.status || 'draft',
      storefront_collection: collectionId,
      entity_kind: rule.entityKind || 'product',
      entity_key: normalizeNullableText(rule.entityKey),
      behavior: rule.behavior || 'pin',
      sort: Number(rule.sort || 0),
    };
  }

  async function saveHomeCollectionDraft() {
    const collection = homeState.collectionDraft;
    if (!collection?.key) {
      pageError.value = 'Укажите ключ подборки.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      resequenceHomeCollectionRules();
      const payload = buildHomeCollectionPayload(collection);
      const collectionRecord = collection.id
        ? await directusRequest(`/items/storefront_collection/${collection.id}`, { method: 'PATCH', data: payload })
        : await directusRequest('/items/storefront_collection', {
            method: 'POST',
            data: { ...payload, migration_key: `home:collection:${collection.key}` },
          });
      collection.id = collectionRecord?.id || collection.id;

      const activeRuleIds = new Set();
      for (const rule of collection.rules || []) {
        if (!rule.entityKey) {
          continue;
        }
        const rulePayload = buildHomeCollectionRulePayload(rule, collection.id);
        const ruleRecord = rule.id
          ? await directusRequest(`/items/storefront_collection_item/${rule.id}`, { method: 'PATCH', data: rulePayload })
          : await directusRequest('/items/storefront_collection_item', { method: 'POST', data: rulePayload });
        rule.id = ruleRecord?.id || rule.id;
        if (rule.id) {
          activeRuleIds.add(String(rule.id));
        }
      }

      const removedRuleIds = (collection.originalRuleIds || []).filter((id) => id && !activeRuleIds.has(String(id)));
      for (const removedId of removedRuleIds) {
        await directusRequest(`/items/storefront_collection_item/${removedId}`, {
          method: 'PATCH',
          data: { status: 'archived', sort: 999 },
        });
      }

      const collectionInvalidation = await bridgeRequest('/admin/content/cache/invalidate', {
        method: 'POST',
        data: { scope: 'collection', key: collection.key },
      });
      requireSuccessfulInvalidation(collectionInvalidation, `подборка ${collection.key}`);
      await loadHomeCollections();
      editHomeCollection(collection.key);
      setSuccess('Подборка сохранена.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function removeHomeItem(section, index) {
    if (!section || index < 0) {
      setInfo('Элемент секции не выбран.');
      return;
    }
    section.items.splice(index, 1);
    resequenceHomeItems(section);
    setLocalChange();
  }

  function moveHomeItem(section, index, direction) {
    if (!section) {
      setInfo('Секция не выбрана.');
      return;
    }
    const nextIndex = index + direction;
    if (nextIndex < 0 || nextIndex >= section.items.length) {
      setInfo('Элемент уже находится на границе списка.');
      return;
    }
    const [item] = section.items.splice(index, 1);
    section.items.splice(nextIndex, 0, item);
    resequenceHomeItems(section);
    setLocalChange();
  }

  function resequenceHomeItems(section) {
    (section?.items || []).forEach((item, index) => {
      item.sort = index + 1;
    });
  }

  function buildHomeSectionPayload(section) {
    return {
      status: section.status || homeForm.page.status || 'draft',
      internal_name: section.internalName || homeSectionTypeLabel(section.sectionType),
      section_type: section.sectionType,
      sort: Number(section.sort || 0),
      anchor_id: normalizeNullableText(section.anchorId),
      eyebrow: normalizeNullableText(section.eyebrow),
      title: normalizeNullableText(section.title),
      accent: normalizeNullableText(section.accent),
      body: normalizeNullableText(section.body),
      primary_cta_label: normalizeNullableText(section.primaryCtaLabel),
      primary_cta_url: normalizeNullableText(section.primaryCtaUrl),
      secondary_cta_label: normalizeNullableText(section.secondaryCtaLabel),
      secondary_cta_url: normalizeNullableText(section.secondaryCtaUrl),
      style_variant: normalizeHomeStyleVariant(section.styleVariant),
      layout_variant: normalizeHomeLayoutVariant(section.layoutVariant),
    };
  }

  function buildHomeItemPayload(section, item, pageSectionId) {
    return {
      status: item.status || section.status || homeForm.page.status || 'draft',
      page_section: pageSectionId,
      migration_key: normalizeNullableText(item.migrationKey),
      title: normalizeNullableText(item.title),
      description: normalizeNullableText(item.description),
      label: normalizeNullableText(item.label),
      url: normalizeNullableText(item.url),
      reference_kind: item.referenceKind || 'none',
      reference_key: normalizeNullableText(item.referenceKey),
      sort: Number(item.sort || 0),
    };
  }

  function buildHomeHeroFeaturedItem(section) {
    if (section.sectionType !== 'hero' || !section.featuredProductKey) {
      return null;
    }

    return {
      id: section.featuredProductItemId || '',
      migrationKey: section.featuredProductMigrationKey || `home:hero:featured-product:${section.id || section.clientId}`,
      status: section.featuredProductStatus || section.status || homeForm.page.status || 'draft',
      title: '',
      description: '',
      label: 'Выбор недели',
      url: '',
      referenceKind: 'product_slug',
      referenceKey: section.featuredProductKey,
      sort: 0,
    };
  }

  function homeItemsForSave(section) {
    const featuredItem = buildHomeHeroFeaturedItem(section);
    return featuredItem ? [featuredItem, ...(section.items || [])] : (section.items || []);
  }

  function buildHomeAnnouncementBannerPayload() {
    return {
      status: homeForm.announcementBanner.status || 'draft',
      banner_type: 'announcement',
      internal_name: normalizeNullableText(homeForm.announcementBanner.internalName) || 'Баннер в шапке',
      short_text: normalizeNullableText(homeForm.announcementBanner.shortText),
    };
  }

  function collectPublishedHomeReferences() {
    if (homeForm.page.status !== 'published') return [];
    const references = new Map();
    for (const section of homeForm.sections || []) {
      if (section.status !== 'published') continue;
      for (const item of homeItemsForSave(section)) {
        if ((item.status || section.status) !== 'published') continue;
        const kind = normalizeHomeReferenceKind(item.referenceKind);
        const normalizedKind = kind === 'product'
          ? 'product_slug'
          : kind === 'category'
          ? 'category_slug'
          : ['collection', 'cms_collection', 'collection_key'].includes(kind)
          ? 'storefront_collection'
          : kind;
        if (!['product_slug', 'product_id', 'category_slug', 'category_id', 'storefront_collection'].includes(normalizedKind)) {
          continue;
        }
        const key = String(item.referenceKey || '').trim();
        references.set(`${normalizedKind}:${normalizeHomeKey(key)}`, { kind: normalizedKind, key });
      }
    }
    return Array.from(references.values());
  }

  function validatePublishedHomeReferences() {
    if (homeCollectionSnapshot.value !== serializeHomeCollectionDraft()) {
      return 'Сначала сохраните или закройте изменения подборки.';
    }
    if (homeForm.page.status !== 'published') return null;

    for (const reference of collectPublishedHomeReferences()) {
      if (!reference.key) {
        return 'В опубликованной секции есть карточка без выбранной ссылки.';
      }
      if (reference.kind === 'product_slug') {
        const product = homeProductBySlug(reference.key);
        if (!product) return `Товар «${reference.key}» не найден в backend-каталоге.`;
        if (product.isActive === false) return `Товар «${product.name || reference.key}» скрыт с витрины.`;
      }
      if (reference.kind === 'category_slug') {
        const category = (homeState.categoryOptions || []).find(
          (candidate) => normalizeHomeKey(candidate.slug) === normalizeHomeKey(reference.key)
        );
        if (!category) return `Категория «${reference.key}» не найдена в backend-каталоге.`;
        if (category.isActive === false) return `Категория «${category.name || reference.key}» скрыта с витрины.`;
      }
      if (reference.kind === 'storefront_collection') {
        const collection = homeCollectionByKey(reference.key);
        if (!collection) return `Подборка «${reference.key}» не найдена в Directus.`;
        if (collection.status !== 'published') return `Подборка «${collection.title || reference.key}» не опубликована.`;
      }
    }
    return null;
  }

  function requireSuccessfulInvalidation(result, label) {
    if (result?.successful === true) return;
    throw new Error(result?.error || `Не удалось очистить кеш: ${label}.`);
  }

  function publicationIssueMessage(result) {
    const issue = Array.isArray(result?.issues) ? result.issues[0] : null;
    if (!issue) return 'Опубликованная версия главной не совпала с сохранённой.';
    return `Проверка публикации не пройдена: ${issue.kind} «${issue.key}» (${issue.reason}).`;
  }

  async function saveHomeAnnouncementBanner() {
    const bannerPayload = buildHomeAnnouncementBannerPayload();
    const shouldPersistBanner = Boolean(
      homeForm.announcementBanner.id ||
        bannerPayload.short_text
    );

    if (!shouldPersistBanner) {
      return;
    }

    const bannerRecord = homeForm.announcementBanner.id
      ? await directusRequest(`/items/banner/${homeForm.announcementBanner.id}`, {
          method: 'PATCH',
          data: bannerPayload,
        })
      : await directusRequest('/items/banner', {
          method: 'POST',
          data: {
            ...bannerPayload,
            migration_key: `site:announcement:${Date.now()}`,
            sort: 1,
          },
        });

    homeForm.announcementBanner.id = bannerRecord?.id || homeForm.announcementBanner.id;
    if (homeForm.announcementBanner.id) {
      await directusRequest('/items/site_settings', {
        method: 'PATCH',
        data: { announcement_banner: homeForm.announcementBanner.id },
      });
    }
  }

  async function saveHomeContent() {
    if (!homeForm.page.id) {
      pageError.value = 'Страница home не загружена.';
      return;
    }
    const validationError = validatePublishedHomeReferences();
    if (validationError) {
      pageError.value = validationError;
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      resequenceHomeSections();
      await directusRequest(`/items/page/${homeForm.page.id}`, {
        method: 'PATCH',
        data: {
          status: homeForm.page.status || 'draft',
          title: normalizeNullableText(homeForm.page.title),
          summary: normalizeNullableText(homeForm.page.summary),
          seo_title: normalizeNullableText(homeForm.page.seoTitle),
          seo_description: normalizeNullableText(homeForm.page.seoDescription),
        },
      });
      await saveHomeAnnouncementBanner();

      const activeItemIds = new Set();
      for (const section of homeForm.sections) {
        const sectionPayload = buildHomeSectionPayload(section);
        const sectionRecord = section.id
          ? await directusRequest(`/items/page_sections/${section.id}`, { method: 'PATCH', data: sectionPayload })
          : await directusRequest('/items/page_sections', {
              method: 'POST',
              data: { ...sectionPayload, page: homeForm.page.id, migration_key: normalizeNullableText(section.migrationKey) },
            });
        section.id = sectionRecord?.id || section.id;

        for (const item of homeItemsForSave(section)) {
          const itemPayload = buildHomeItemPayload(section, item, section.id);
          const itemRecord = item.id
            ? await directusRequest(`/items/page_section_items/${item.id}`, { method: 'PATCH', data: itemPayload })
            : await directusRequest('/items/page_section_items', { method: 'POST', data: itemPayload });
          item.id = itemRecord?.id || item.id;
          if (section.sectionType === 'hero' && item.referenceKind === 'product_slug' && item.referenceKey === section.featuredProductKey) {
            section.featuredProductItemId = item.id;
            section.featuredProductMigrationKey = item.migrationKey;
          }
          if (item.id) {
            activeItemIds.add(String(item.id));
          }
        }
      }

      const removedIds = homeState.originalItemIds.filter((id) => id && !activeItemIds.has(String(id)));
      for (const removedId of removedIds) {
        await directusRequest(`/items/page_section_items/${removedId}`, {
          method: 'PATCH',
          data: {
            status: 'archived',
            reference_kind: 'none',
            reference_key: null,
            sort: 999,
          },
        });
      }

      const pageInvalidation = await bridgeRequest('/admin/content/cache/invalidate', {
        method: 'POST',
        data: { scope: 'page', slug: HOME_PAGE_SLUG },
      });
      requireSuccessfulInvalidation(pageInvalidation, 'главная');
      const siteSettingsInvalidation = await bridgeRequest('/admin/content/cache/invalidate', {
        method: 'POST',
        data: { scope: 'site_settings' },
      });
      requireSuccessfulInvalidation(siteSettingsInvalidation, 'настройки сайта');

      if (homeForm.page.status === 'published') {
        const publicationCheck = await bridgeRequest('/admin/content/publish-check', {
          method: 'POST',
          data: {
            slug: HOME_PAGE_SLUG,
            expectedReferences: collectPublishedHomeReferences(),
          },
        });
        if (publicationCheck?.successful !== true) {
          throw new Error(publicationIssueMessage(publicationCheck));
        }
      }
      await loadHomeContent();
      setSuccess(
        homeForm.page.status === 'published'
          ? 'Главная сохранена, опубликована и проверена на витрине.'
          : 'Черновик главной сохранён. На витрине он появится после публикации.'
      );
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function serializeHomeForm() {
    return JSON.stringify({
      page: {
        id: homeForm.page.id || '',
        status: homeForm.page.status || 'draft',
        title: (homeForm.page.title || '').trim(),
        summary: (homeForm.page.summary || '').trim(),
        seoTitle: (homeForm.page.seoTitle || '').trim(),
        seoDescription: (homeForm.page.seoDescription || '').trim(),
      },
      announcementBanner: {
        id: homeForm.announcementBanner.id || '',
        status: homeForm.announcementBanner.status || 'draft',
        internalName: (homeForm.announcementBanner.internalName || '').trim(),
        shortText: (homeForm.announcementBanner.shortText || '').trim(),
      },
      sections: (homeForm.sections || []).map((section) => ({
        id: section.id || '',
        migrationKey: section.migrationKey || '',
        status: section.status || 'draft',
        internalName: (section.internalName || '').trim(),
        sectionType: section.sectionType || '',
        sort: Number(section.sort || 0),
        anchorId: (section.anchorId || '').trim(),
        eyebrow: (section.eyebrow || '').trim(),
        title: (section.title || '').trim(),
        accent: (section.accent || '').trim(),
        body: (section.body || '').trim(),
        primaryCtaLabel: (section.primaryCtaLabel || '').trim(),
        primaryCtaUrl: (section.primaryCtaUrl || '').trim(),
        secondaryCtaLabel: (section.secondaryCtaLabel || '').trim(),
        secondaryCtaUrl: (section.secondaryCtaUrl || '').trim(),
        styleVariant: section.styleVariant || 'default',
        layoutVariant: section.layoutVariant || 'contained',
        featuredProductKey: (section.featuredProductKey || '').trim(),
        featuredProductStatus: section.featuredProductStatus || section.status || 'draft',
        items: (section.items || []).map((item) => ({
          id: item.id || '',
          migrationKey: item.migrationKey || '',
          status: item.status || section.status || 'draft',
          title: (item.title || '').trim(),
          description: (item.description || '').trim(),
          label: (item.label || '').trim(),
          url: (item.url || '').trim(),
          referenceKind: normalizeHomeReferenceKind(item.referenceKind || 'none'),
          referenceKey: (item.referenceKey || '').trim(),
          sort: Number(item.sort || 0),
        })),
      })),
    });
  }

  function serializeHomeCollectionDraft() {
    const collection = homeState.collectionDraft;
    if (!collection) return '';
    return JSON.stringify({
      id: collection.id || '',
      key: (collection.key || '').trim(),
      status: collection.status || 'draft',
      title: (collection.title || '').trim(),
      description: (collection.description || '').trim(),
      mode: collection.mode || 'hybrid',
      ruleType: collection.ruleType || '',
      categoryKey: collection.categoryKey || '',
      brandKey: collection.brandKey || '',
      limit: Number(collection.limit || 12),
      sortMode: collection.sortMode || 'default',
      primaryCtaLabel: (collection.primaryCtaLabel || '').trim(),
      primaryCtaUrl: (collection.primaryCtaUrl || '').trim(),
      rules: (collection.rules || []).map((rule) => ({
        id: rule.id || '',
        status: rule.status || collection.status || 'draft',
        entityKind: rule.entityKind || 'product',
        entityKey: (rule.entityKey || '').trim(),
        behavior: rule.behavior || 'pin',
        sort: Number(rule.sort || 0),
      })),
    });
  }

  function syncHomeSnapshots() {
    homeSnapshot.value = serializeHomeForm();
    homeCollectionSnapshot.value = serializeHomeCollectionDraft();
  }

  return {
    HOME_STATUS_OPTIONS, HOME_STYLE_OPTIONS, HOME_LAYOUT_OPTIONS, HOME_SECTION_PRESETS,
    STOREFRONT_COLLECTION_MODES, STOREFRONT_COLLECTION_RULE_TYPES, STOREFRONT_COLLECTION_SORT_MODES,
    homeState, homeForm, selectedHomeSection, selectedHomeSectionList, selectedHomeSectionPosition,
    homeCategorySection, filteredHomeCategoryOptions, filteredHomeCollectionOptions,
    filteredCollectionProductOptions, filteredCollectionCategoryOptions, homeDirty, homeSaveLabel,
    homeSectionTypeLabel, homeStatusLabel, loadHomeContent, homeSectionLabel, homeCategoryLabel,
    homeCategoryMeta, homeCategoryImage, homeProductLabel, homeProductMeta, homeProductImage,
    homeCollectionLabel, homeCollectionMeta, filteredHomeProductOptions, ensureHomeProductOptions,
    filteredHomeFeaturedProductOptions, searchHomeCategories, searchHomeProducts,
    searchHomeHeroProducts, setHomeHeroFeaturedProduct, clearHomeHeroFeaturedProduct,
    selectHomeSection, moveHomeSection, removeHomeSection, archiveHomeSection, duplicateHomeSection,
    addHomeSectionPreset, addHomeCategory, addHomeProduct, addHomeItem, addHomeCollection,
    startCreateHomeCollection, editHomeCollection, cancelHomeCollectionDraft,
    searchHomeCollectionProducts, searchHomeCollectionCategories, addHomeCollectionProductRule,
    addHomeCollectionCategoryRule, removeHomeCollectionRule, moveHomeCollectionRule,
    saveHomeCollectionDraft, removeHomeItem, moveHomeItem, saveHomeContent, syncHomeSnapshots,
  };
}

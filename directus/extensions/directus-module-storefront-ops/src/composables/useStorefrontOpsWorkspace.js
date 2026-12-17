import { usePromotionsAndTax } from './usePromotionsAndTax.js';
import { useHomeEditor } from './useHomeEditor.js';
import { useCatalogue } from './useCatalogue.js';
import { useOrders } from './useOrders.js';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useApi } from '@directus/extensions-sdk';
import { createStorefrontOpsApi } from './storefrontOpsApi.js';
import { createMediaUploadClient, validateMediaFiles } from './mediaUploadClient.js';
import {
  PRODUCT_DETAIL_TABS,
  STOREFRONT_OPS_TABS,
  createStorefrontOpsLoadingState,
  isStorefrontOpsMasterDetailTab,
} from '../storefront-ops-tabs.js';
import {
  cloneSpecifications,
  compactParams,
  filterCollection,
  formatCategoryLabel,
  formatDateTime,
  formatMinorMoney,
  formatMoney,
  formatPercent,
  majorToMinor,
  minorToMajor,
  nextIdempotencyKey,
  normalizeNullableNumber,
  normalizeNullableText,
  normalizeSpecificationsForPayload,
  overlayStatusLabel,
  toIsoDateTime,
} from '../storefront-ops-formatters.js';
import {
  canAccessStorefrontOpsTab,
  resolveStorefrontOpsRoleKind,
} from '../../../storefront-ops-access-policy.js';
import { buildStorefrontPreviewUrl } from '../../../storefront-ops-preview.js';

const STOREFRONT_OPS_BODY_CLASS = 'storefront-ops-view';
const STOREFRONT_OPS_ROOT_CLASS = 'storefront-ops-view-root';

export function useStorefrontOpsWorkspace(tabComponents) {
  const api = useApi();
  const { bridgeRequest, directusRequest } = createStorefrontOpsApi(api);
  const mediaUploadClient = createMediaUploadClient({ bridgeRequest });

  const tabs = STOREFRONT_OPS_TABS;
  const productDetailTabs = PRODUCT_DETAIL_TABS;


  const STORAGE_KEY = 'storefront-ops.workspace-state';
  const HOME_PAGE_SLUG = 'home';
  const LOCAL_CHANGE_NOTICE = 'Изменено. Нажмите «Сохранить», чтобы применить.';
  const REDUNDANT_NAVIGATION_NOTICES = new Set([
    'этот раздел уже открыт.',
    'этот товар уже открыт.',
    'эта категория уже открыта.',
    'этот бренд уже открыт.',
    'этот раздел товара уже открыт.',
    'этот вариант уже выбран для корректировки.',
    'этот заказ уже открыт.',
    'этот импорт уже выбран.',
    'эта акция уже открыта.',
    'этот промокод уже открыт.',
    'этот налоговый режим уже открыт.',
    'карточка товара закрыта.',
    'карточка категории закрыта.',
    'карточка бренда закрыта.',
    'карточка заказа закрыта.',
    'карточка акции закрыта.',
    'карточка налогового режима закрыта.',
    'детальная панель закрыта.',
    'раздел товара открыт.',
    'вариант открыт для редактирования.',
    'акция открыта для редактирования.',
    'промокод открыт для редактирования.',
    'налоговый режим открыт для редактирования.',
    'открыта форма нового товара.',
    'открыта форма новой категории.',
    'открыта форма нового бренда.',
    'открыта форма новой акции.',
    'открыта форма нового промокода.',
    'открыта форма нового налогового режима.',
    'вариант выбран для корректировки остатков.',
    'оверлей открыт в новой вкладке.',
    'предпросмотр открыт в новой вкладке.',
  ]);
  const activeTab = ref('home');
  const pageError = ref('');
  const pageNotice = reactive({ type: '', text: '' });
  const isSubmitting = ref(false);
  const isRefreshing = ref(false);
  const bootstrapped = ref(false);
  const accessState = reactive({
    loaded: false,
    userId: '',
    email: '',
    externalId: '',
    roleKind: '',
    roleId: '',
    roleName: '',
    roleAdminAccess: false,
    previewBaseUrl: '',
    marketingV2Enabled: false,
    legacyHomeEnabled: false,
  });

  const loading = reactive(createStorefrontOpsLoadingState());

  const {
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
  } = useHomeEditor({
    bridgeRequest, directusRequest, HOME_PAGE_SLUG, pageError, isSubmitting, loading, clearMessages,
    setSuccess, setInfo, setLocalChange, setError,
  });

  const productState = reactive({
    loaded: false,
    query: '',
    appliedQuery: '',
    page: 0,
    total: 0,
    items: [],
    brandOptions: [],
    categoryOptions: [],
    overlayReadFailed: false,
    selectedId: '',
    detail: null,
    isCreating: false,
    panel: 'main',
  });

  const categoryState = reactive({
    loaded: false,
    query: '',
    appliedQuery: '',
    page: 0,
    total: 0,
    items: [],
    parentOptions: [],
    overlayReadFailed: false,
    selectedId: '',
    detail: null,
    isCreating: false,
  });

  const brandState = reactive({
    loaded: false,
    query: '',
    items: [],
    selectedId: '',
    detail: null,
    isCreating: false,
  });

  const inventoryState = reactive({
    loaded: false,
    query: '',
    items: [],
    selectedVariantId: '',
  });

  const productForm = reactive({
    id: '',
    name: '',
    slug: '',
    description: '',
    brandId: '',
    categoryIds: [],
    isActive: true,
    specifications: [],
  });

  const productSnapshot = ref('');
  const productCategoryFilter = ref('');

  const variantForm = reactive({
    id: '',
    sku: '',
    name: '',
    amount: 0,
    currency: 'RUB',
    stock: 0,
    weightGrossG: null,
    lengthMm: null,
    widthMm: null,
    heightMm: null,
  });

  const variantSnapshot = ref('');
  const productMediaForm = reactive({ variantId: '' });
  const productMediaFiles = ref([]);
  const mediaUploadState = reactive({
    items: [],
    activeBatchId: '',
    targetType: '',
    entityId: '',
    busy: false,
  });
  let mediaPollTimer = null;

  const categoryForm = reactive({
    id: '',
    name: '',
    slug: '',
    description: '',
    parentId: '',
    position: 0,
    isActive: true,
  });

  const categorySnapshot = ref('');
  const categoryImageFile = ref(null);

  const brandForm = reactive({
    id: '',
    name: '',
    slug: '',
    description: '',
  });

  const brandSnapshot = ref('');

  const inventoryForm = reactive({
    variantId: '',
    delta: 0,
    reason: '',
    idempotencyKey: nextIdempotencyKey(),
  });

  const importState = reactive({
    loaded: false,
    jobs: [],
    selectedJobId: '',
    file: null,
    dryRun: null,
    notUpdatedModalOpen: false,
    mapping: {
      sku: 'Номенклатура.Артикул',
      productName: 'Номенклатура',
      productSlug: 'product_slug',
      variantName: 'variant_name',
      brandSlug: 'brand_slug',
      categorySlug: 'category_slug',
      priceAmount: 'price',
      stockQuantity: 'stock',
      currency: 'currency',
    },
  });

  const importMappingFields = [
    { key: 'sku', label: 'Артикул' },
    { key: 'productName', label: 'Название' },
  ];

  const analyticsState = reactive({
    loaded: false,
    from: '',
    to: '',
    manager: '',
    managers: [],
    appliedLabel: '',
    managerRows: [],
    orderConversion: {
      created: 0,
      paid: 0,
      pending: 0,
      cancelled: 0,
      refunded: 0,
      checkoutToPaidRate: 0,
    },
    paymentLinks: { sent: 0, paid: 0, conversionRate: 0, rows: [] },
    metrika: {
      enabled: false,
      offlineImportEnabled: false,
      counterConfigured: false,
      oauthConfigured: false,
      ready: false,
      pending: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
    },
  });

  const alertState = reactive({
    loaded: false,
    threshold: 5,
    rows: [],
  });

  const roleKind = computed(() => resolveRoleKind(accessState));
  const isManagerRole = computed(() => roleKind.value === 'manager');
  const canViewActivePromotions = computed(() => ['admin', 'manager', 'picker', 'content'].includes(roleKind.value));
  const visibleTabs = computed(() => tabs.filter((tab) => canAccessTab(tab.id)));
  const defaultTab = computed(() => visibleTabs.value[0]?.id || 'products');
  const activeTabLabel = computed(() => visibleTabs.value.find((tab) => tab.id === activeTab.value)?.label || 'Раздел');
  const activeTabHasMasterDetail = computed(() => isStorefrontOpsMasterDetailTab(activeTab.value));
  const activeTabComponent = computed(() => tabComponents[activeTab.value] || tabComponents.home);
  const {
    orderState, orderDirty, orderStatusOptions, selectedOrder, selectedOrderRmaRequests,
    canClaimSelectedOrder, canClearSelectedOrder, canArchiveSelectedOrder,
    canRestoreSelectedOrder, canSubmitSelectedOrderStatus, canManageSelectedOrderRma,
    canDecideSelectedOrderRma, canRefundSelectedOrder, orderManagerLabel,
    isOrderArchived, orderStatusLabel, rmaStatusLabel, loadOrders, selectOrder,
    refundSelectedOrder, selectedRefundLines, createRmaRequest, decideRmaRequest,
    submitOrderStatus, claimOrder, clearOrderClaim, archiveOrder, restoreOrder,
    resetOrderFiltersForSelected, closeOrder,
  } = useOrders({
    accessState, roleKind, bridgeRequest, loading, isSubmitting,
    pageError, clearMessages, setInfo, setError, setSuccess,
  });

  const managerAnalyticsNotice = computed(() => (
    isManagerRole.value
      ? 'Доступны заказы, активные акции и только собственная аналитика.'
      : ''
  ));

  const filteredBrands = computed(() => filterCollection(brandState.items, brandState.query, [
    (item) => item.name,
    (item) => item.slug,
  ]));

  const filteredInventory = computed(() => filterCollection(inventoryState.items, inventoryState.query, [
    (item) => item.productName,
    (item) => item.productSlug,
    (item) => item.variantName,
    (item) => item.sku,
    (item) => item.brand?.name,
    (item) => item.brand?.slug,
  ]));

  const filteredProductCategoryOptions = computed(() => {
    if (!productCategoryFilter.value) {
      return productCategoryOptions.value;
    }
    const query = productCategoryFilter.value.toLowerCase();
    return productCategoryOptions.value.filter((option) => {
      return [option.name, option.slug, option.fullPath]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(query));
    });
  });

  const productBrandOptions = computed(() => productState.brandOptions || []);
  const productCategoryOptions = computed(() => productState.categoryOptions || []);
  const availableParentOptions = computed(() => {
    const currentId = categoryForm.id;
    return (categoryState.parentOptions || []).filter((option) => option.id !== currentId);
  });

  function setProductCategoryFilter(value) {
    productCategoryFilter.value = String(value || '');
  }

  const selectedInventoryRow = computed(() => {
    return inventoryState.items.find((item) => item.variantId === inventoryState.selectedVariantId) || null;
  });

  const productOverlayInfo = computed(() => productState.detail?.item?.overlay || null);
  const categoryOverlayInfo = computed(() => categoryState.detail?.item?.overlay || null);

  const productDirty = computed(() => productSnapshot.value !== serializeProductForm());
  const variantDirty = computed(() => variantSnapshot.value !== serializeVariantForm());
  const categoryDirty = computed(() => categorySnapshot.value !== serializeCategoryForm());
  const brandDirty = computed(() => brandSnapshot.value !== serializeBrandForm());
  const {
    promotionState, activePromotionState, promotionForm, promoCodeForm, taxState, taxForm,
    loadPromotions, loadActivePromotions, loadTaxSettings, startCreatePromotion, selectPromotion,
    startCreatePromoCode, selectPromoCode, addPromotionTarget, removePromotionTarget,
    submitPromotion, deletePromotion, submitPromoCode, deletePromoCode, startCreateTax, selectTax,
    submitTax, deleteTax, promotionDirty, closePromotion, taxDirty, closeTax,
  } = usePromotionsAndTax({
    bridgeRequest, pageError, isSubmitting, loading, canViewActivePromotions, clearMessages,
    setSuccess, setInfo, setLocalChange, setError, confirmDiscardChanges,
  });

  const hasUnsavedChanges = computed(() => {
    if (activeTab.value === 'home') {
      return homeDirty.value;
    }
    if (activeTab.value === 'products') {
      return productDirty.value || variantDirty.value || productMediaFiles.value.length > 0;
    }
    if (activeTab.value === 'categories') {
      return categoryDirty.value || Boolean(categoryImageFile.value);
    }
    if (activeTab.value === 'brands') {
      return brandDirty.value;
    }
    if (activeTab.value === 'orders') return orderDirty.value;
    if (activeTab.value === 'promotions') return promotionDirty.value;
    if (activeTab.value === 'tax') return taxDirty.value;
    if (activeTab.value === 'inventory') return Boolean(inventoryForm.delta || inventoryForm.reason);
    return false;
  });

  const activeDetailOpen = computed(() => {
    if (activeTab.value === 'products') {
      return productState.isCreating || Boolean(productState.detail);
    }
    if (activeTab.value === 'categories') {
      return categoryState.isCreating || Boolean(categoryState.detail);
    }
    if (activeTab.value === 'brands') {
      return brandState.isCreating || Boolean(brandState.detail);
    }
    if (activeTab.value === 'inventory') {
      return Boolean(selectedInventoryRow.value);
    }
    if (activeTab.value === 'orders') {
      return Boolean(orderState.detail);
    }
    if (activeTab.value === 'promotions') {
      return Boolean(
        promotionState.selectedId ||
          promotionState.selectedPromoCodeId ||
          promotionState.isCreating ||
          promotionState.promoCodeCreating
      );
    }
    if (activeTab.value === 'tax') {
      return taxState.isCreating || Boolean(taxState.selectedId);
    }
    return true;
  });


  const storefrontOpsViewProps = computed(() => ({
    HOME_SECTION_PRESETS,
    HOME_STATUS_OPTIONS,
    HOME_STYLE_OPTIONS,
    HOME_LAYOUT_OPTIONS,
    STOREFRONT_COLLECTION_MODES,
    STOREFRONT_COLLECTION_RULE_TYPES,
    STOREFRONT_COLLECTION_SORT_MODES,
    productDetailTabs,
    importMappingFields,
    orderStatusOptions: orderStatusOptions.value,
    accessState,
    loading,
    homeState,
    homeForm,
    productState,
    categoryState,
    brandState,
    inventoryState,
    productForm,
    variantForm,
    productMediaForm,
    mediaUploadState,
    categoryForm,
    brandForm,
    inventoryForm,
    orderState,
    importState,
    promotionState,
    activePromotionState,
    promotionForm,
    promoCodeForm,
    taxState,
    taxForm,
    analyticsState,
    alertState,
    roleKind: roleKind.value,
    isManagerRole: isManagerRole.value,
    canViewActivePromotions: canViewActivePromotions.value,
    activeDetailOpen: activeDetailOpen.value,
    activeTabHasMasterDetail: activeTabHasMasterDetail.value,
    activeTabLabel: activeTabLabel.value,
    filteredProducts: productState.items,
    searchCatalogue,
    changeCataloguePage,
    filteredCategories: categoryState.items,
    filteredBrands: filteredBrands.value,
    filteredInventory: filteredInventory.value,
    filteredProductCategoryOptions: filteredProductCategoryOptions.value,
    productBrandOptions: productBrandOptions.value,
    productCategoryOptions: productCategoryOptions.value,
    availableParentOptions: availableParentOptions.value,
    selectedInventoryRow: selectedInventoryRow.value,
    productOverlayInfo: productOverlayInfo.value,
    categoryOverlayInfo: categoryOverlayInfo.value,
    productDirty: productDirty.value,
    variantDirty: variantDirty.value,
    categoryDirty: categoryDirty.value,
    brandDirty: brandDirty.value,
    homeDirty: homeDirty.value,
    homeSaveLabel: homeSaveLabel.value,
    selectedOrder: selectedOrder.value,
    selectedOrderRmaRequests: selectedOrderRmaRequests.value,
    canClaimSelectedOrder: canClaimSelectedOrder.value,
    canClearSelectedOrder: canClearSelectedOrder.value,
    canArchiveSelectedOrder: canArchiveSelectedOrder.value,
    canRestoreSelectedOrder: canRestoreSelectedOrder.value,
    canSubmitSelectedOrderStatus: canSubmitSelectedOrderStatus.value,
    canManageSelectedOrderRma: canManageSelectedOrderRma.value,
    canDecideSelectedOrderRma: canDecideSelectedOrderRma.value,
    canRefundSelectedOrder: canRefundSelectedOrder.value,
    selectedHomeSection: selectedHomeSection.value,
    selectedHomeSectionList: selectedHomeSectionList.value,
    selectedHomeSectionPosition: selectedHomeSectionPosition.value,
    homeCategorySection: homeCategorySection.value,
    filteredHomeCategoryOptions: filteredHomeCategoryOptions.value,
    filteredHomeCollectionOptions: filteredHomeCollectionOptions.value,
    filteredCollectionProductOptions: filteredCollectionProductOptions.value,
    filteredCollectionCategoryOptions: filteredCollectionCategoryOptions.value,
    productCategoryFilter: productCategoryFilter.value,
    productMediaFiles: productMediaFiles.value,
    categoryImageFile: categoryImageFile.value,
    isSubmitting: isSubmitting.value,
    isTabLoading,
    homeStatusLabel,
    homeSectionLabel,
    homeSectionTypeLabel,
    saveHomeContent,
    openStorefrontPreview,
    addHomeSectionPreset,
    selectHomeSection,
    moveHomeSection,
    startCreateProduct,
    overlayStatusLabel,
    selectProduct,
    startCreateCategory,
    selectCategory,
    startCreateBrand,
    selectBrand,
    formatMoney,
    selectInventoryRow,
    loadOrders,
    loadActivePromotions,
    formatMinorMoney,
    orderManagerLabel,
    isOrderArchived,
    orderStatusLabel,
    formatDateTime,
    selectOrder,
    selectImportJob,
    startCreatePromotion,
    selectPromotion,
    startCreatePromoCode,
    selectPromoCode,
    formatPercent,
    loadAnalytics,
    saveLowStockThreshold,
    closeActiveDetail,
    saveHomeCollectionDraft,
    moveHomeItem,
    removeHomeItem,
    homeProductLabel,
    homeProductMeta,
    homeProductImage,
    searchHomeHeroProducts,
    filteredHomeFeaturedProductOptions,
    setHomeHeroFeaturedProduct,
    clearHomeHeroFeaturedProduct,
    homeCategoryLabel,
    homeCategoryMeta,
    homeCategoryImage,
    searchHomeCategories,
    addHomeCategory,
    filteredHomeProductOptions,
    ensureHomeProductOptions,
    searchHomeProducts,
    addHomeProduct,
    homeCollectionLabel,
    homeCollectionMeta,
    addHomeCollection,
    startCreateHomeCollection,
    editHomeCollection,
    cancelHomeCollectionDraft,
    searchHomeCollectionProducts,
    searchHomeCollectionCategories,
    addHomeCollectionProductRule,
    addHomeCollectionCategoryRule,
    removeHomeCollectionRule,
    moveHomeCollectionRule,
    removeHomeSection,
    archiveHomeSection,
    duplicateHomeSection,
    addHomeItem,
    resetProductEditor,
    submitProduct,
    deleteProduct,
    setProductPanel,
    addSpecificationSection,
    removeSpecificationSection,
    addSpecificationItem,
    removeSpecificationItem,
    loadVariantEditor,
    submitVariant,
    resetVariantEditor,
    deleteVariant,
    onProductFilesSelected,
    uploadProductImages,
    retryMediaUpload,
    abortMediaUpload,
    mediaUploadStatusLabel,
    mediaUploadProgressLabel,
    deleteProductImage,
    openOrCreateOverlay,
    formatCategoryLabel,
    adjustCategoryPosition,
    onCategoryFileSelected,
    uploadCategoryImage,
    submitCategory,
    resetCategoryEditor,
    deleteCategory,
    submitBrand,
    resetBrandEditor,
    deleteBrand,
    submitInventoryAdjustment,
    resetInventoryEditor,
    refundSelectedOrder,
    selectedRefundLines,
    createRmaRequest,
    rmaStatusLabel,
    decideRmaRequest,
    submitOrderStatus,
    claimOrder,
    clearOrderClaim,
    archiveOrder,
    restoreOrder,
    resetOrderFiltersForSelected,
    onImportFileSelected,
    dryRunImport,
    commitImport,
    openImportNotUpdatedModal,
    closeImportNotUpdatedModal,
    downloadImportNotUpdated,
    addPromotionTarget,
    removePromotionTarget,
    submitPromotion,
    deletePromotion,
    submitPromoCode,
    deletePromoCode,
    startCreateTax,
    selectTax,
    submitTax,
    deleteTax,
    setProductCategoryFilter,
  }));

  function isTabLoading(tabId) {
    return loading[tabId];
  }

  function resolveRoleKind(state) {
    return resolveStorefrontOpsRoleKind(state);
  }

  function canAccessTab(tabId) {
    if (tabId === 'home' && !accessState.legacyHomeEnabled) {
      return false;
    }
    return canAccessStorefrontOpsTab(tabId, roleKind.value, tabs);
  }

  function normalizeActiveTab({ notify = false } = {}) {
    if (canAccessTab(activeTab.value)) {
      return;
    }
    const requestedTab = activeTab.value;
    activeTab.value = defaultTab.value;
    if (notify && requestedTab) {
      setInfo('Раздел скрыт для вашей роли Directus. Открыт доступный раздел.');
    }
  }

  function clearMessages() {
    pageError.value = '';
    pageNotice.type = '';
    pageNotice.text = '';
  }

  function setSuccess(message) {
    if (pageError.value) return;
    pageNotice.type = 'success';
    pageNotice.text = message;
  }

  function setInfo(message) {
    if (isRedundantNavigationNotice(message)) {
      pageError.value = '';
      pageNotice.type = '';
      pageNotice.text = '';
      return;
    }
    pageError.value = '';
    pageNotice.type = 'info';
    pageNotice.text = message;
  }

  function isRedundantNavigationNotice(message) {
    return REDUNDANT_NAVIGATION_NOTICES.has(String(message || '').trim().toLowerCase());
  }

  function setLocalChange(message = LOCAL_CHANGE_NOTICE) {
    setInfo(message);
  }

  function setError(error) {
    pageNotice.type = '';
    pageNotice.text = '';
    pageError.value =
      error?.response?.data?.errors?.[0]?.message ||
      error?.response?.data?.error ||
      error?.response?.data?.message ||
      error?.message ||
      'Произошла непредвиденная ошибка.';
  }

  async function loadAccessProfile() {
    try {
      const profile = await bridgeRequest('/access-profile');
      applyAccessProfile(profile?.data || profile || {});
      return;
    } catch {
      // Older deployed endpoints do not expose the bridge profile yet.
    }

    try {
      const response = await requestAccessProfile([
        'id',
        'email',
        'external_identifier',
        'role.id',
        'role.name',
      ]);
      const user = response?.data?.data || response?.data || {};
      applyAccessProfile(user);
    } catch {
      try {
        const response = await requestAccessProfile([
          'id',
          'email',
          'external_identifier',
          'role',
        ]);
        const user = response?.data?.data || response?.data || {};
        applyAccessProfile(user);
      } catch {
        applyAccessProfile({});
      }
    } finally {
      accessState.loaded = true;
    }
  }

  function requestAccessProfile(fields) {
    return api.request({
      url: '/users/me',
      method: 'GET',
      params: {
        fields: fields.join(','),
      },
    });
  }

  function applyAccessProfile(user) {
    const role = user?.role || '';
    const roleIsObject = role && typeof role === 'object';
    accessState.userId = user?.id || '';
    accessState.email = user?.email || '';
    accessState.externalId = user?.external_identifier || user?.externalIdentifier || '';
    accessState.roleId = roleIsObject ? role.id || '' : role || '';
    accessState.roleName = roleIsObject ? role.name || '' : '';
    accessState.roleKind = user?.roleKind || user?.role_kind || (roleIsObject ? role.kind || '' : '');
    accessState.roleAdminAccess = Boolean(roleIsObject && (role.admin_access || role.adminAccess));
    accessState.previewBaseUrl = user?.preview?.baseUrl || user?.preview?.base_url || user?.storefrontPreviewBaseUrl || '';
    accessState.marketingV2Enabled = Boolean(
      user?.features?.marketingV2Enabled ?? user?.features?.marketing_v2_enabled
    );
    accessState.legacyHomeEnabled = Boolean(
      user?.features?.legacyHomeEnabled ?? user?.features?.legacy_home_enabled
    );
  }

  const {
    loadProducts, loadCategories, loadBrands, loadProductDetail, loadCategoryDetail, loadBrandDetail,
    cancelDetail, searchCatalogue, changeCataloguePage,
  } = useCatalogue({
    bridgeRequest, loading, clearMessages, setError, loadPendingMediaUploads,
    editors: {
      products: {
        state: productState, hydrate: hydrateProductEditor, media: 'PRODUCT',
        snapshot: () => serializeProductForm() + serializeVariantForm(),
      },
      categories: {
        state: categoryState, hydrate: hydrateCategoryEditor, media: 'CATEGORY', snapshot: serializeCategoryForm,
      },
      brands: { state: brandState, hydrate: hydrateBrandEditor, snapshot: serializeBrandForm },
    },
  });

  async function loadInventory() {
    loading.inventory = true;
    try {
      const response = await bridgeRequest('/workspace/inventory');
      inventoryState.items = response.items || [];
      inventoryState.loaded = true;
      if (inventoryState.selectedVariantId) {
        const exists = inventoryState.items.some((item) => item.variantId === inventoryState.selectedVariantId);
        if (!exists) {
          inventoryState.selectedVariantId = '';
          resetInventoryEditor({ silent: true });
        }
      }
    } catch (error) {
      setError(error);
    } finally {
      loading.inventory = false;
    }
  }

  async function loadImports() {
    loading.imports = true;
    try {
      importState.jobs = await bridgeRequest('/admin/imports') || [];
      importState.loaded = true;

    } catch (error) {
      setError(error);
    } finally {
      loading.imports = false;
    }
  }

  let latestAnalytics;
  async function loadAnalytics({ notify = false } = {}) {
    const request = Symbol();
    latestAnalytics = request;
    clearMessages();
    loading.analytics = true;
    try {
      const params = compactParams({
        from: toIsoDateTime(analyticsState.from),
        to: toIsoDateTime(analyticsState.to),
        manager: isManagerRole.value ? '' : analyticsState.manager,
      });
      if (params.from && params.to && params.from > params.to) {
        throw new RangeError('Начало периода позже его окончания.');
      }
      const [managerResponse, orderConversionResponse, paymentLinkResponse, metrikaResponse] = await Promise.all([
        bridgeRequest('/admin/analytics/managers', { params }),
        bridgeRequest('/admin/analytics/orders', { params }),
        bridgeRequest('/admin/analytics/payment-links', { params }),
        bridgeRequest('/admin/analytics/metrika', { params }),
      ]);
      if (latestAnalytics !== request) return;
      analyticsState.managerRows = managerResponse.rows || [];
      if (!params.manager && !params.from && !params.to) {
        analyticsState.managers = analyticsState.managerRows.map(row => row.managerSubject).filter(Boolean);
      }
      analyticsState.appliedLabel = [
        params.manager,
        params.from && 'С ' + formatDateTime(params.from),
        params.to && 'По ' + formatDateTime(params.to),
        !params.from && !params.to && 'За всё время',
      ].filter(Boolean).join(' · ');
      analyticsState.orderConversion = orderConversionResponse || analyticsState.orderConversion;
      analyticsState.paymentLinks = paymentLinkResponse || { sent: 0, paid: 0, conversionRate: 0, rows: [] };
      analyticsState.metrika = metrikaResponse || analyticsState.metrika;
      analyticsState.loaded = true;

      if (notify) {
        setInfo('Аналитика обновлена.');
      }
    } catch (error) {
      if (latestAnalytics === request) setError(error);
    } finally {
      if (latestAnalytics === request) loading.analytics = false;
    }
  }

  async function loadAlerts() {
    loading.alerts = true;
    try {
      const response = await bridgeRequest('/admin/alerts/low-stock');
      alertState.threshold = Number(response.threshold || 0);
      alertState.rows = response.rows || [];
      alertState.loaded = true;

    } catch (error) {
      setError(error);
    } finally {
      loading.alerts = false;
    }
  }

  async function ensureActiveTabLoaded() {
    if (!visibleTabs.value.length) {
      return;
    }
    normalizeActiveTab();
    if (activeTab.value === 'home' && !homeState.loaded) {
      await loadHomeContent();
      return;
    }
    if (activeTab.value === 'products' && !productState.loaded) {
      await loadProducts();
      return;
    }
    if (activeTab.value === 'categories' && !categoryState.loaded) {
      await loadCategories();
      return;
    }
    if (activeTab.value === 'brands' && !brandState.loaded) {
      await loadBrands();
      return;
    }
    if (activeTab.value === 'inventory' && !inventoryState.loaded) {
      await loadInventory();
      return;
    }
    if (activeTab.value === 'orders' && !orderState.loaded) {
      await Promise.all([loadOrders(), activePromotionState.loaded ? Promise.resolve() : loadActivePromotions()]);
      return;
    }
    if (activeTab.value === 'imports' && !importState.loaded) {
      await loadImports();
      return;
    }
    if (activeTab.value === 'promotions' && !promotionState.loaded) {
      await loadPromotions();
      return;
    }
    if (activeTab.value === 'tax' && !taxState.loaded) {
      await loadTaxSettings();
      return;
    }
    if (activeTab.value === 'analytics' && !analyticsState.loaded) {
      await loadAnalytics();
      return;
    }
    if (activeTab.value === 'alerts' && !alertState.loaded) {
      await loadAlerts();
    }
  }

  async function setActiveTab(nextTab) {
    if (nextTab === activeTab.value) {
      setInfo('Этот раздел уже открыт.');
      return;
    }
    if (!canAccessTab(nextTab)) {
      setInfo('Раздел скрыт для вашей роли Directus.');
      return;
    }
    if (!confirmDiscardChanges()) {
      setInfo('Переход в другой раздел отменён.');
      return;
    }
    clearMessages();
    cancelDetail(activeTab.value);
    activeTab.value = nextTab;
    await ensureActiveTabLoaded();
  }

  function hydrateProductEditor(item) {
    Object.assign(productForm, {
      id: item.id || '',
      name: item.name || '',
      slug: item.slug || '',
      description: item.description || '',
      brandId: item.brand?.id || '',
      categoryIds: Array.isArray(item.categories) ? item.categories.map((entry) => entry.id) : [],
      isActive: item.isActive !== false,
      specifications: cloneSpecifications(item.specifications),
    });
    productSnapshot.value = serializeProductForm();
    resetVariantEditor({ silent: true });
    resetProductMediaEditor();
  }

  function hydrateCategoryEditor(item) {
    Object.assign(categoryForm, {
      id: item.id || '',
      name: item.name || '',
      slug: item.slug || '',
      description: item.description || '',
      parentId: item.parentId || '',
      position: Number(item.position || 0),
      isActive: item.isActive !== false,
    });
    categorySnapshot.value = serializeCategoryForm();
    categoryImageFile.value = null;
    clearMediaUploadState();
  }

  function hydrateBrandEditor(item) {
    Object.assign(brandForm, {
      id: item.id || '',
      name: item.name || '',
      slug: item.slug || '',
      description: item.description || '',
    });
    brandSnapshot.value = serializeBrandForm();
  }

  function resetProductEditor({ silent = false } = {}) {
    cancelDetail('products');
    productState.detail = null;
    productState.selectedId = '';
    productState.isCreating = true;
    productState.panel = 'main';
    Object.assign(productForm, {
      id: '',
      name: '',
      slug: '',
      description: '',
      brandId: '',
      categoryIds: [],
      isActive: true,
      specifications: [],
    });
    productSnapshot.value = serializeProductForm();
    resetVariantEditor({ silent: true });
    resetProductMediaEditor();
    if (!silent) {
      setInfo('Форма товара сброшена.');
    }
  }

  function resetVariantEditor({ silent = false } = {}) {
    Object.assign(variantForm, {
      id: '',
      sku: '',
      name: '',
      amount: 0,
      currency: 'RUB',
      stock: 0,
      weightGrossG: null,
      lengthMm: null,
      widthMm: null,
      heightMm: null,
    });
    variantSnapshot.value = serializeVariantForm();
    if (!silent) {
      setInfo('Форма варианта сброшена.');
    }
  }

  function resetProductMediaEditor() {
    productMediaForm.variantId = '';
    productMediaFiles.value = [];
    clearMediaUploadState();
  }

  function resetCategoryEditor({ silent = false } = {}) {
    cancelDetail('categories');
    categoryState.detail = null;
    categoryState.selectedId = '';
    categoryState.isCreating = true;
    Object.assign(categoryForm, {
      id: '',
      name: '',
      slug: '',
      description: '',
      parentId: '',
      position: 0,
      isActive: true,
    });
    categorySnapshot.value = serializeCategoryForm();
    categoryImageFile.value = null;
    clearMediaUploadState();
    if (!silent) {
      setInfo('Форма категории сброшена.');
    }
  }

  function adjustCategoryPosition(delta) {
    const current = Number(categoryForm.position || 0);
    const next = current + Number(delta || 0);
    categoryForm.position = Math.max(0, Number.isFinite(next) ? next : 0);
    setLocalChange();
  }

  function resetBrandEditor({ silent = false } = {}) {
    cancelDetail('brands');
    brandState.detail = null;
    brandState.selectedId = '';
    brandState.isCreating = true;
    Object.assign(brandForm, {
      id: '',
      name: '',
      slug: '',
      description: '',
    });
    brandSnapshot.value = serializeBrandForm();
    if (!silent) {
      setInfo('Форма бренда сброшена.');
    }
  }

  function resetInventoryEditor({ silent = false } = {}) {
    inventoryForm.variantId = inventoryState.selectedVariantId || '';
    inventoryForm.delta = 0;
    inventoryForm.reason = '';
    inventoryForm.idempotencyKey = nextIdempotencyKey();
    if (!silent) {
      setInfo('Форма корректировки остатков сброшена.');
    }
  }

  function startCreateProduct() {
    if (!confirmDiscardChanges()) {
      setInfo('Создание товара отменено: есть несохранённые изменения.');
      return;
    }
    clearMessages();
    resetProductEditor({ silent: true });
    setInfo('Открыта форма нового товара.');
  }

  function startCreateCategory() {
    if (!confirmDiscardChanges()) {
      setInfo('Создание категории отменено: есть несохранённые изменения.');
      return;
    }
    clearMessages();
    resetCategoryEditor({ silent: true });
    setInfo('Открыта форма новой категории.');
  }

  function startCreateBrand() {
    if (!confirmDiscardChanges()) {
      setInfo('Создание бренда отменено: есть несохранённые изменения.');
      return;
    }
    clearMessages();
    resetBrandEditor({ silent: true });
    setInfo('Открыта форма нового бренда.');
  }

  async function selectProduct(id) {
    if (isSubmitting.value) return;
    cancelDetail('products');
    if (id === productState.selectedId && !productState.isCreating) {
      setInfo('Этот товар уже открыт.');
      return;
    }
    if (!confirmDiscardChanges()) {
      setInfo('Переход к товару отменён: есть несохранённые изменения.');
      return;
    }
    clearMessages();
    productState.panel = 'main';
    await loadProductDetail(id);
  }

  async function selectCategory(id) {
    if (isSubmitting.value) return;
    cancelDetail('categories');
    if (id === categoryState.selectedId && !categoryState.isCreating) {
      setInfo('Эта категория уже открыта.');
      return;
    }
    if (!confirmDiscardChanges()) {
      setInfo('Переход к категории отменён: есть несохранённые изменения.');
      return;
    }
    clearMessages();
    await loadCategoryDetail(id);
  }

  async function selectBrand(id) {
    if (isSubmitting.value) return;
    cancelDetail('brands');
    if (id === brandState.selectedId && !brandState.isCreating) {
      setInfo('Этот бренд уже открыт.');
      return;
    }
    if (!confirmDiscardChanges()) {
      setInfo('Переход к бренду отменён: есть несохранённые изменения.');
      return;
    }
    clearMessages();
    await loadBrandDetail(id);
  }

  function selectInventoryRow(variantId) {
    if (variantId === inventoryState.selectedVariantId) {
      setInfo('Этот вариант уже выбран для корректировки.');
      return;
    }
    if (!confirmDiscardChanges()) return;
    inventoryState.selectedVariantId = variantId;
    inventoryForm.variantId = variantId;
    inventoryForm.delta = 0;
    inventoryForm.reason = '';
    inventoryForm.idempotencyKey = nextIdempotencyKey();
    setInfo('Вариант выбран для корректировки остатков.');
  }

  function closeActiveDetail() {
    if (!confirmDiscardChanges()) {
      setInfo('Закрытие карточки отменено.');
      return;
    }
    clearMessages();
    cancelDetail(activeTab.value);
    if (activeTab.value === 'products') {
      productState.selectedId = '';
      productState.detail = null;
      productState.isCreating = false;
      productState.panel = 'main';
      Object.assign(productForm, {
        id: '',
        name: '',
        slug: '',
        description: '',
        brandId: '',
        categoryIds: [],
        isActive: true,
        specifications: [],
      });
      productSnapshot.value = serializeProductForm();
      resetVariantEditor({ silent: true });
      resetProductMediaEditor();
      setInfo('Карточка товара закрыта.');
      return;
    }
    if (activeTab.value === 'categories') {
      categoryState.selectedId = '';
      categoryState.detail = null;
      categoryState.isCreating = false;
      Object.assign(categoryForm, {
        id: '',
        name: '',
        slug: '',
        description: '',
        parentId: '',
        position: 0,
        isActive: true,
      });
      categorySnapshot.value = serializeCategoryForm();
      categoryImageFile.value = null;
      clearMediaUploadState();
      setInfo('Карточка категории закрыта.');
      return;
    }
    if (activeTab.value === 'brands') {
      brandState.selectedId = '';
      brandState.detail = null;
      brandState.isCreating = false;
      Object.assign(brandForm, {
        id: '',
        name: '',
        slug: '',
        description: '',
      });
      brandSnapshot.value = serializeBrandForm();
      setInfo('Карточка бренда закрыта.');
      return;
    }
    if (activeTab.value === 'orders') {
      closeOrder();
      setInfo('Карточка заказа закрыта.');
      return;
    }
    if (activeTab.value === 'promotions') {
      closePromotion();
      setInfo('Карточка акции закрыта.');
      return;
    }
    if (activeTab.value === 'tax') {
      closeTax();
      setInfo('Карточка налогового режима закрыта.');
      return;
    }
    inventoryState.selectedVariantId = '';
    resetInventoryEditor({ silent: true });
    setInfo('Детальная панель закрыта.');
  }

  function setProductPanel(panel) {
    if (productState.panel === panel) {
      setInfo('Этот раздел товара уже открыт.');
      return;
    }
    if ((panel !== 'variants' && variantDirty.value) && !window.confirm('Есть несохранённые изменения варианта. Отбросить их?')) {
      setInfo('Переход между разделами товара отменён.');
      return;
    }
    if (variantDirty.value && panel !== 'variants') resetVariantEditor({ silent: true });
    productState.panel = panel;
    setInfo('Раздел товара открыт.');
  }

  function loadVariantEditor(variant) {
    if (!variant?.id) {
      setInfo('Вариант не выбран.');
      return;
    }
    if (variantDirty.value && !window.confirm('Изменения варианта не сохранены. Открыть другой вариант?')) return;
    Object.assign(variantForm, {
      id: variant.id || '',
      sku: variant.sku || '',
      name: variant.name || '',
      amount: minorToMajor(variant.price?.amount) ?? 0,
      currency: variant.price?.currency || 'RUB',
      stock: Number(variant.stock || 0),
      weightGrossG: variant.weightGrossG ?? null,
      lengthMm: variant.lengthMm ?? null,
      widthMm: variant.widthMm ?? null,
      heightMm: variant.heightMm ?? null,
    });
    variantSnapshot.value = serializeVariantForm();
    setInfo('Вариант открыт для редактирования.');
  }

  function serializeProductForm() {
    return JSON.stringify({
      id: productForm.id || '',
      name: (productForm.name || '').trim(),
      slug: (productForm.slug || '').trim(),
      description: (productForm.description || '').trim(),
      brandId: productForm.brandId || '',
      categoryIds: [...(productForm.categoryIds || [])].sort(),
      isActive: Boolean(productForm.isActive),
      specifications: normalizeSpecificationsForPayload(productForm.specifications),
    });
  }

  function serializeVariantForm() {
    return JSON.stringify({
      id: variantForm.id || '',
      sku: (variantForm.sku || '').trim(),
      name: (variantForm.name || '').trim(),
      amount: Number(variantForm.amount || 0),
      currency: (variantForm.currency || '').trim().toUpperCase(),
      stock: Number(variantForm.stock || 0),
      weightGrossG: normalizeNullableNumber(variantForm.weightGrossG),
      lengthMm: normalizeNullableNumber(variantForm.lengthMm),
      widthMm: normalizeNullableNumber(variantForm.widthMm),
      heightMm: normalizeNullableNumber(variantForm.heightMm),
    });
  }

  function serializeCategoryForm() {
    return JSON.stringify({
      id: categoryForm.id || '',
      name: (categoryForm.name || '').trim(),
      slug: (categoryForm.slug || '').trim(),
      description: (categoryForm.description || '').trim(),
      parentId: categoryForm.parentId || '',
      position: Number(categoryForm.position || 0),
      isActive: Boolean(categoryForm.isActive),
    });
  }

  function serializeBrandForm() {
    return JSON.stringify({
      id: brandForm.id || '',
      name: (brandForm.name || '').trim(),
      slug: (brandForm.slug || '').trim(),
      description: (brandForm.description || '').trim(),
    });
  }

  function syncEditorSnapshots() {
    syncHomeSnapshots();
    productSnapshot.value = serializeProductForm();
    variantSnapshot.value = serializeVariantForm();
    categorySnapshot.value = serializeCategoryForm();
    brandSnapshot.value = serializeBrandForm();
  }

  function confirmDiscardChanges() {
    if (!hasUnsavedChanges.value) {
      return true;
    }
    return window.confirm('Есть несохранённые изменения. Отбросить их и продолжить?');
  }

  function validateProductForm() {
    if (!productForm.name.trim()) return 'Укажите название товара.';
    if (!productForm.slug.trim()) return 'Укажите слаг товара.';
    const incompleteSection = (productForm.specifications || []).find((section) =>
      (section.items || []).some((item) => Boolean(String(item?.label || '').trim()) !== Boolean(String(item?.value || '').trim()))
    );
    if (incompleteSection) {
      return 'У каждого параметра характеристики должны быть заполнены и название, и значение.';
    }
    return null;
  }

  function validateVariantForm() {
    if (!variantForm.sku.trim()) return 'Укажите SKU варианта.';
    if (!variantForm.name.trim()) return 'Укажите название варианта.';
    if (!String(variantForm.currency || '').trim()) return 'Укажите валюту варианта.';
    return null;
  }

  function validateCategoryForm() {
    if (!categoryForm.name.trim()) return 'Укажите название категории.';
    if (!categoryForm.slug.trim()) return 'Укажите слаг категории.';
    if (categoryForm.parentId && categoryForm.parentId === categoryForm.id) {
      return 'Категория не может быть родителем самой себе.';
    }
    return null;
  }

  function validateBrandForm() {
    if (!brandForm.name.trim()) return 'Укажите название бренда.';
    if (!brandForm.slug.trim()) return 'Укажите слаг бренда.';
    return null;
  }

  function validateInventoryForm() {
    if (!inventoryForm.variantId) return 'Сначала выберите вариант.';
    if (!inventoryForm.idempotencyKey.trim()) return 'Укажите ключ идемпотентности.';
    return null;
  }

  async function submitProduct() {
    const validationError = validateProductForm();
    if (validationError) {
      pageError.value = validationError;
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      const payload = {
        name: productForm.name.trim(),
        slug: productForm.slug.trim(),
        description: normalizeNullableText(productForm.description),
        brand: productBrandOptions.value.find((option) => option.id === productForm.brandId)?.slug || null,
        categories: productCategoryOptions.value
          .filter((option) => (productForm.categoryIds || []).includes(option.id))
          .map((option) => option.slug),
        isActive: Boolean(productForm.isActive),
        specifications: normalizeSpecificationsForPayload(productForm.specifications),
      };
      const path = productForm.id ? `/products/${productForm.id}` : '/products';
      const method = productForm.id ? 'PUT' : 'POST';
      const saved = await bridgeRequest(path, { method, data: payload });
      await loadProducts({ reloadSelected: false });
      await loadProductDetail(saved.id, { silent: true });
      setSuccess(method === 'PUT' ? 'Товар сохранён.' : 'Товар создан.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function deleteProduct() {
    if (!productForm.id) {
      setInfo('Товар не выбран.');
      return;
    }
    if (!window.confirm(`Удалить товар «${productForm.name || productForm.slug}»?`)) {
      setInfo('Удаление товара отменено.');
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/products/${productForm.id}`, { method: 'DELETE' });
      await loadProducts({ reloadSelected: false });
      productState.selectedId = '';
      productState.detail = null;
      productState.isCreating = false;
      resetVariantEditor({ silent: true });
      resetProductMediaEditor();
      setSuccess('Товар удалён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function submitVariant() {
    const validationError = validateVariantForm();
    if (validationError) {
      pageError.value = validationError;
      return;
    }
    if (!productForm.id) {
      pageError.value = 'Сначала сохраните товар.';
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      const payload = {
        name: variantForm.name.trim(),
        amount: majorToMinor(variantForm.amount) ?? 0,
        currency: String(variantForm.currency || 'RUB').trim().toUpperCase(),
        stock: Number(variantForm.stock || 0),
        weightGrossG: normalizeNullableNumber(variantForm.weightGrossG),
        lengthMm: normalizeNullableNumber(variantForm.lengthMm),
        widthMm: normalizeNullableNumber(variantForm.widthMm),
        heightMm: normalizeNullableNumber(variantForm.heightMm),
      };
      if (!variantForm.id || roleKind.value === 'admin') {
        payload.sku = variantForm.sku.trim();
      }
      const path = variantForm.id
        ? `/products/${productForm.id}/variants/${variantForm.id}`
        : `/products/${productForm.id}/variants`;
      const method = variantForm.id ? 'PUT' : 'POST';
      await bridgeRequest(path, { method, data: payload });
      await loadProducts({ reloadSelected: false });
      await loadProductDetail(productForm.id, { silent: true, keepForm: true });
      resetVariantEditor({ silent: true });
      setSuccess(method === 'PUT' ? 'Вариант сохранён.' : 'Вариант добавлен.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function deleteVariant(variant) {
    if (!productForm.id || !variant?.id) {
      setInfo(productForm.id ? 'Вариант не выбран.' : 'Сначала сохраните товар.');
      return;
    }
    if (!window.confirm(`Удалить вариант «${variant.name || variant.sku}»?`)) {
      setInfo('Удаление варианта отменено.');
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/products/${productForm.id}/variants/${variant.id}`, { method: 'DELETE' });
      await loadProducts({ reloadSelected: false });
      await loadProductDetail(productForm.id, { silent: true, keepForm: true });
      resetVariantEditor({ silent: true });
      setSuccess('Вариант удалён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function submitCategory() {
    const validationError = validateCategoryForm();
    if (validationError) {
      pageError.value = validationError;
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      const payload = {
        name: categoryForm.name.trim(),
        slug: categoryForm.slug.trim(),
        description: normalizeNullableText(categoryForm.description),
        parentId: categoryForm.parentId || null,
        position: Number(categoryForm.position || 0),
        isActive: Boolean(categoryForm.isActive),
      };
      const path = categoryForm.id ? `/categories/${categoryForm.id}` : '/categories';
      const method = categoryForm.id ? 'PUT' : 'POST';
      const saved = await bridgeRequest(path, { method, data: payload });
      await loadCategories({ reloadSelected: false });
      await loadCategoryDetail(saved.id, { silent: true });
      setSuccess(method === 'PUT' ? 'Категория сохранена.' : 'Категория создана.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function deleteCategory() {
    if (!categoryForm.id) {
      setInfo('Категория не выбрана.');
      return;
    }
    if (!window.confirm(`Удалить категорию «${categoryForm.name || categoryForm.slug}»?`)) {
      setInfo('Удаление категории отменено.');
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/categories/${categoryForm.id}`, { method: 'DELETE' });
      await loadCategories({ reloadSelected: false });
      categoryState.selectedId = '';
      categoryState.detail = null;
      categoryState.isCreating = false;
      categoryImageFile.value = null;
      setSuccess('Категория удалена.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function submitBrand() {
    const validationError = validateBrandForm();
    if (validationError) {
      pageError.value = validationError;
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      const payload = {
        name: brandForm.name.trim(),
        slug: brandForm.slug.trim(),
        description: normalizeNullableText(brandForm.description),
      };
      const path = brandForm.id ? `/brands/${brandForm.id}` : '/brands';
      const method = brandForm.id ? 'PUT' : 'POST';
      const saved = await bridgeRequest(path, { method, data: payload });
      await loadBrands({ reloadSelected: false });
      await loadBrandDetail(saved.id, { silent: true });
      setSuccess(method === 'PUT' ? 'Бренд сохранён.' : 'Бренд создан.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function deleteBrand() {
    if (!brandForm.id) {
      setInfo('Бренд не выбран.');
      return;
    }
    if (!window.confirm(`Удалить бренд «${brandForm.name || brandForm.slug}»?`)) {
      setInfo('Удаление бренда отменено.');
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/brands/${brandForm.id}`, { method: 'DELETE' });
      await loadBrands({ reloadSelected: false });
      brandState.selectedId = '';
      brandState.detail = null;
      brandState.isCreating = false;
      setSuccess('Бренд удалён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function submitInventoryAdjustment() {
    const validationError = validateInventoryForm();
    if (validationError) {
      pageError.value = validationError;
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest('/inventory/adjust', {
        method: 'POST',
        params: { idempotencyKey: inventoryForm.idempotencyKey.trim() },
        data: {
          variantId: inventoryForm.variantId,
          delta: Number(inventoryForm.delta || 0),
          reason: normalizeNullableText(inventoryForm.reason),
        },
      });
      await loadInventory();
      if (productState.selectedId) {
        await loadProductDetail(productState.selectedId, { silent: true, keepForm: true });
      }
      inventoryForm.delta = 0;
      inventoryForm.reason = '';
      inventoryForm.idempotencyKey = nextIdempotencyKey();
      setSuccess(response?.applied === false ? 'Повторный запрос распознан, остаток не изменён повторно.' : 'Корректировка применена.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function selectImportJob(jobId) {
    if (importState.selectedJobId === jobId) {
      setInfo('Этот импорт уже выбран.');
      return;
    }
    importState.selectedJobId = jobId;
    const job = importState.jobs.find((entry) => entry.id === jobId);
    if (job && importState.dryRun?.job?.id !== jobId) {
      setInfo(`Выбран импорт ${job.fileName || job.id}. Повторное применение доступно из последнего dry-run.`);
    } else if (job) {
      setInfo(`Выбран импорт ${job.fileName || job.id}.`);
    } else {
      setInfo('Импорт не найден в текущем списке.');
    }
  }

  function onImportFileSelected(event) {
    importState.file = event?.target?.files?.[0] || null;
    importState.dryRun = null;
    importState.notUpdatedModalOpen = false;
  }

  async function dryRunImport() {
    if (!importState.file) {
      pageError.value = 'Выберите файл для импорта.';
      return;
    }
    const formData = new FormData();
    formData.append('file', importState.file);
    formData.append('mapping', JSON.stringify(importState.mapping));

    isSubmitting.value = true;
    clearMessages();
    try {
      importState.dryRun = await bridgeRequest('/admin/imports/catalogue/dry-run', {
        method: 'POST',
        data: formData,
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      importState.selectedJobId = importState.dryRun?.job?.id || '';
      await loadImports();
      setSuccess('Dry-run импорта завершён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function commitImport() {
    const jobId = importState.dryRun?.job?.id || importState.selectedJobId;
    if (!jobId) {
      pageError.value = 'Сначала выполните dry-run.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest('/admin/imports/catalogue/commit', {
        method: 'POST',
        data: { jobId },
      });
      await Promise.allSettled([loadImports(), loadProducts({ reloadSelected: false }), loadInventory()]);
      setSuccess('Остатки обновлены.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function openImportNotUpdatedModal() {
    if (!importState.dryRun?.report?.notUpdatedRows) {
      setInfo('Все варианты каталога найдены в последнем dry-run.');
      return;
    }
    importState.notUpdatedModalOpen = true;
  }

  function closeImportNotUpdatedModal() {
    importState.notUpdatedModalOpen = false;
  }

  function downloadImportNotUpdated(format) {
    const jobId = importState.dryRun?.job?.id || importState.selectedJobId;
    if (!jobId) {
      pageError.value = 'Сначала выполните dry-run.';
      return;
    }
    const extension = format === 'xlsx' ? 'xlsx' : 'txt';
    window.open(`/storefront-ops-bridge/admin/imports/${jobId}/not-updated.${extension}`, '_blank', 'noopener,noreferrer');
  }

  async function saveLowStockThreshold() {
    const threshold = alertState.threshold;
    if (!Number.isInteger(threshold) || threshold < 0 || threshold > 2147483647) {
      setError(new Error('Укажите целый порог от 0 до 2147483647.'));
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest('/admin/alerts/low-stock/settings', {
        method: 'PUT',
        data: { threshold },
      });
      alertState.threshold = Number(response.threshold || 0);
      alertState.rows = response.rows || [];
      alertState.loaded = true;

      setSuccess('Порог низких остатков сохранён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function onProductFilesSelected(event) {
    const files = Array.from(event?.target?.files || []);
    try {
      validateMediaFiles(files);
      productMediaFiles.value = files;
      pageError.value = '';
    } catch (error) {
      productMediaFiles.value = [];
      setError(error);
      if (event?.target) event.target.value = '';
    }
  }

  function onCategoryFileSelected(event) {
    const file = event?.target?.files?.[0] || null;
    try {
      if (file) validateMediaFiles([file]);
      categoryImageFile.value = file;
      pageError.value = '';
    } catch (error) {
      categoryImageFile.value = null;
      setError(error);
      if (event?.target) event.target.value = '';
    }
  }

  async function uploadProductImages() {
    if (!productForm.id) {
      pageError.value = 'Сначала сохраните товар.';
      return;
    }
    if (!productMediaFiles.value.length) {
      pageError.value = 'Выберите хотя бы один файл.';
      return;
    }

    isSubmitting.value = true;
    mediaUploadState.busy = true;
    clearMessages();
    try {
      const status = await mediaUploadClient.uploadBatch({
        targetType: 'PRODUCT',
        entityId: productForm.id,
        files: productMediaFiles.value.map((file) => ({
          file,
          variantId: productMediaForm.variantId || null,
        })),
        onState: (items) => updateMediaUploadState('PRODUCT', productForm.id, items),
      });
      await loadProductDetail(productForm.id, { silent: true, keepForm: true });
      const failed = status.items.filter((item) => item.status !== 'READY');
      productMediaFiles.value = [];
      if (failed.length) {
        pageError.value = `Готово ${status.items.length - failed.length} из ${status.items.length}. Не удалось обработать: ${failed.map((item) => item.filename).join(', ')}.`;
      } else {
        productMediaForm.variantId = '';
        setSuccess('Изображения загружены и оптимизированы.');
      }
    } catch (error) {
      setError(error);
    } finally {
      mediaUploadState.busy = false;
      isSubmitting.value = false;
    }
  }

  async function deleteProductImage(imageId) {
    if (!productForm.id) {
      pageError.value = 'Сначала сохраните товар.';
      return;
    }
    if (!window.confirm('Удалить это изображение?')) {
      setInfo('Удаление изображения отменено.');
      return;
    }

    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/products/${productForm.id}/images/${imageId}`, { method: 'DELETE' });
      await loadProductDetail(productForm.id, { silent: true, keepForm: true });
      setSuccess('Изображение удалено.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function uploadCategoryImage() {
    if (!categoryForm.id) {
      pageError.value = 'Сначала сохраните категорию.';
      return;
    }
    if (!categoryImageFile.value) {
      pageError.value = 'Выберите файл изображения.';
      return;
    }

    isSubmitting.value = true;
    mediaUploadState.busy = true;
    clearMessages();
    try {
      const status = await mediaUploadClient.uploadBatch({
        targetType: 'CATEGORY',
        entityId: categoryForm.id,
        files: [{ file: categoryImageFile.value }],
        onState: (items) => updateMediaUploadState('CATEGORY', categoryForm.id, items),
      });
      await loadCategories({ reloadSelected: false });
      await loadCategoryDetail(categoryForm.id, { silent: true, keepForm: true });
      categoryImageFile.value = null;
      if (status.items[0]?.status === 'READY') {
        setSuccess('Изображение категории загружено и оптимизировано.');
      } else {
        pageError.value = status.items[0]?.error || 'Изображение загружено, но оптимизация завершилась ошибкой.';
      }
    } catch (error) {
      setError(error);
    } finally {
      mediaUploadState.busy = false;
      isSubmitting.value = false;
    }
  }

  let mediaRequest;
  async function loadPendingMediaUploads(targetType, entityId) {
    const request = Symbol();
    mediaRequest = request;
    if (!entityId) {
      clearMediaUploadState();
      return;
    }
    try {
      const items = await bridgeRequest('/media/uploads', {
        params: { targetType, entityId },
      });
      if (mediaRequest !== request) return;
      updateMediaUploadState(targetType, entityId, items || []);
      scheduleMediaPolling();
    } catch (error) {
      if (mediaRequest !== request) return;
      clearMediaUploadState();
      setError(error);
    }
  }

  function updateMediaUploadState(targetType, entityId, items) {
    mediaUploadState.targetType = targetType;
    mediaUploadState.entityId = entityId;
    mediaUploadState.items = (items || []).map((item) => ({
      ...item,
      progress: Number(item.progress || (item.status === 'READY' ? 1 : 0)),
    }));
    mediaUploadState.activeBatchId = mediaUploadState.items[0]?.batchId || '';
  }

  function clearMediaUploadState() {
    mediaRequest = null;
    if (mediaPollTimer) {
      window.clearTimeout(mediaPollTimer);
      mediaPollTimer = null;
    }
    mediaUploadState.items = [];
    mediaUploadState.activeBatchId = '';
    mediaUploadState.targetType = '';
    mediaUploadState.entityId = '';
    mediaUploadState.busy = false;
  }

  function scheduleMediaPolling() {
    if (mediaPollTimer) {
      window.clearTimeout(mediaPollTimer);
      mediaPollTimer = null;
    }
    if (!mediaUploadState.items.some((item) => ['QUEUED', 'PROCESSING'].includes(item.status))) {
      return;
    }
    mediaPollTimer = window.setTimeout(async () => {
      const { targetType, entityId } = mediaUploadState;
      if (!targetType || !entityId) return;
      await loadPendingMediaUploads(targetType, entityId);
      if (mediaUploadState.entityId === entityId && !mediaUploadState.items.length) {
        if (targetType === 'PRODUCT' && productForm.id === entityId) {
          await loadProductDetail(entityId, { silent: true, keepForm: true });
        } else if (targetType === 'CATEGORY' && categoryForm.id === entityId) {
          await loadCategoryDetail(entityId, { silent: true, keepForm: true });
        }
      }
    }, 2000);
  }

  async function retryMediaUpload(uploadId) {
    clearMessages();
    try {
      await bridgeRequest(`/media/uploads/${uploadId}/retry`, { method: 'POST' });
      await loadPendingMediaUploads(mediaUploadState.targetType, mediaUploadState.entityId);
      setInfo('Повторная оптимизация поставлена в очередь.');
    } catch (error) {
      setError(error);
    }
  }

  async function abortMediaUpload(uploadId) {
    clearMessages();
    try {
      await bridgeRequest(`/media/uploads/${uploadId}`, { method: 'DELETE' });
      await loadPendingMediaUploads(mediaUploadState.targetType, mediaUploadState.entityId);
      setInfo('Загрузка отменена.');
    } catch (error) {
      setError(error);
    }
  }

  function mediaUploadStatusLabel(status) {
    return {
      UPLOADING: 'Загружается',
      QUEUED: 'Ожидает оптимизации',
      PROCESSING: 'Оптимизируется',
      READY: 'Готово',
      FAILED: 'Ошибка',
      ABORTED: 'Отменено',
      EXPIRED: 'Истекло',
    }[status] || status;
  }

  function mediaUploadProgressLabel(item) {
    if (item.status === 'UPLOADING') {
      return `${Math.round(Number(item.progress || 0) * 100)}%`;
    }
    if (item.status === 'PROCESSING') {
      return 'Создаём 27 оптимизированных копий';
    }
    return mediaUploadStatusLabel(item.status);
  }

  async function openOrCreateOverlay(kind) {
    const overlay = kind === 'product' ? productOverlayInfo.value : categoryOverlayInfo.value;
    const key = kind === 'product' ? productForm.slug.trim() : categoryForm.slug.trim();
    if (!key) {
      pageError.value = 'Сначала сохраните сущность со слагом, затем можно открыть или создать оверлей.';
      return;
    }

    const collection = overlay?.collection || (kind === 'product' ? 'product_overlay' : 'category_overlay');
    const keyField = overlay?.keyField || (kind === 'product' ? 'product_key' : 'category_key');

    isSubmitting.value = true;
    clearMessages();
    try {
      let itemId = overlay?.itemId || null;
      if (!itemId) {
        const response = await api.post(`/items/${collection}`, {
          [keyField]: key,
          status: 'draft',
        });
        itemId = response?.data?.data?.id;
        if (kind === 'product' && productForm.id) {
          await loadProductDetail(productForm.id, { silent: true, keepForm: true });
        }
        if (kind === 'category' && categoryForm.id) {
          await loadCategoryDetail(categoryForm.id, { silent: true, keepForm: true });
        }
      }
      if (itemId) {
        window.open(`/admin/content/${collection}/${itemId}`, '_blank', 'noopener');
        setInfo('Оверлей открыт в новой вкладке.');
      } else {
        pageError.value = 'Оверлей не удалось открыть: Directus не вернул идентификатор записи.';
      }
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function openStorefrontPreview(kind) {
    const previewContext = {
      page: { key: HOME_PAGE_SLUG },
      product: { key: productForm.slug, id: productForm.id },
      category: { key: categoryForm.slug, id: categoryForm.id },
    }[kind] || {};
    const url = buildStorefrontPreviewUrl({
      baseUrl: accessState.previewBaseUrl,
      kind,
      key: previewContext.key,
      id: previewContext.id,
    });

    if (!url) {
      pageError.value = 'Предпросмотр витрины не настроен для этой записи.';
      return;
    }

    window.open(url, '_blank', 'noopener');
    setInfo(kind === 'page'
      ? 'Предпросмотр открыт в новой вкладке.'
      : 'Страница витрины открыта в новой вкладке.');
  }

  async function refreshCurrentTab() {
    if (isRefreshing.value || isSubmitting.value) return;
    if (['home', 'products', 'categories', 'brands'].includes(activeTab.value) && !confirmDiscardChanges()) return;
    const tab = activeTab.value;
    isRefreshing.value = true;
    clearMessages();
    try {
      if (activeTab.value === 'home') {
        await loadHomeContent();
      } else if (activeTab.value === 'products') {
        await loadProducts({ reloadSelected: true });
      } else if (activeTab.value === 'categories') {
        await loadCategories({ reloadSelected: true });
      } else if (activeTab.value === 'brands') {
        await loadBrands({ reloadSelected: true });
      } else if (activeTab.value === 'inventory') {
        await loadInventory();
      } else if (activeTab.value === 'orders') {
        await Promise.all([loadOrders({ reapply: true }), loadActivePromotions()]);
      } else if (activeTab.value === 'imports') {
        await loadImports();
      } else if (activeTab.value === 'promotions') {
        await loadPromotions();
      } else if (activeTab.value === 'tax') {
        await loadTaxSettings();
      } else if (activeTab.value === 'analytics') {
        await loadAnalytics();
      } else if (activeTab.value === 'alerts') {
        await loadAlerts();
      }
      if (tab === activeTab.value && !pageError.value && !loading[tab]) setInfo('Раздел обновлён.');
    } finally {
      isRefreshing.value = false;
    }
  }

  async function copyCurrentLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setInfo('Ссылка на текущее рабочее состояние скопирована.');
    } catch (error) {
      setError(error);
    }
  }

  function addSpecificationSection() {
    productForm.specifications.push({
      title: '',
      description: '',
      items: [],
    });
    setLocalChange();
  }

  function removeSpecificationSection(index) {
    if (index < 0 || index >= productForm.specifications.length) {
      setInfo('Секция характеристик не выбрана.');
      return;
    }
    productForm.specifications.splice(index, 1);
    setLocalChange();
  }

  function addSpecificationItem(sectionIndex) {
    const section = productForm.specifications[sectionIndex];
    if (!section) {
      setInfo('Секция характеристик не выбрана.');
      return;
    }
    section.items.push({
      label: '',
      value: '',
    });
    setLocalChange();
  }

  function removeSpecificationItem(sectionIndex, itemIndex) {
    const section = productForm.specifications[sectionIndex];
    if (!section) {
      setInfo('Секция характеристик не выбрана.');
      return;
    }
    if (itemIndex < 0 || itemIndex >= section.items.length) {
      setInfo('Параметр характеристики не выбран.');
      return;
    }
    section.items.splice(itemIndex, 1);
    setLocalChange();
  }

  function persistState() {
    if (!bootstrapped.value) {
      return;
    }
    const payload = {
      activeTab: activeTab.value,
      productId: productState.selectedId || '',
      categoryId: categoryState.selectedId || '',
      brandId: brandState.selectedId || '',
      inventoryVariantId: inventoryState.selectedVariantId || '',
      productPanel: productState.panel,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));

    const params = new URLSearchParams(window.location.search);
    params.set('tab', activeTab.value);
    ['product', 'category', 'brand', 'variant', 'panel'].forEach((key) => params.delete(key));
    if (activeTab.value === 'products') {
      setOrDeleteParam(params, 'product', productState.selectedId);
      setOrDeleteParam(params, 'panel', productState.panel !== 'main' ? productState.panel : '');
    } else if (activeTab.value === 'categories') {
      setOrDeleteParam(params, 'category', categoryState.selectedId);
    } else if (activeTab.value === 'brands') {
      setOrDeleteParam(params, 'brand', brandState.selectedId);
    } else if (activeTab.value === 'inventory') {
      setOrDeleteParam(params, 'variant', inventoryState.selectedVariantId);
    }
    const nextQuery = params.toString();
    const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}`;
    window.history.replaceState({}, '', nextUrl);
  }

  function setOrDeleteParam(params, key, value) {
    if (value) {
      params.set(key, value);
    } else {
      params.delete(key);
    }
  }

  function restoreInitialState() {
    let stored = {};
    try {
      stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch {
      stored = {};
    }

    const params = new URLSearchParams(window.location.search);
    activeTab.value = params.get('tab') || stored.activeTab || 'home';
    productState.selectedId = params.get('product') || stored.productId || '';
    categoryState.selectedId = params.get('category') || stored.categoryId || '';
    brandState.selectedId = params.get('brand') || stored.brandId || '';
    inventoryState.selectedVariantId = params.get('variant') || stored.inventoryVariantId || '';
    productState.panel = params.get('panel') || stored.productPanel || 'main';
    normalizeActiveTab({ notify: Boolean(params.get('tab')) });
  }

  function handleBeforeUnload(event) {
    if (!hasUnsavedChanges.value) {
      return;
    }
    event.preventDefault();
    event.returnValue = '';
  }

  watch(
    () => [activeTab.value, productState.selectedId, categoryState.selectedId, brandState.selectedId, inventoryState.selectedVariantId, productState.panel],
    () => {
      persistState();
    }
  );

  onMounted(async () => {
    document.documentElement.classList.add(STOREFRONT_OPS_ROOT_CLASS);
    document.body.classList.add(STOREFRONT_OPS_BODY_CLASS);
    window.addEventListener('beforeunload', handleBeforeUnload);
    syncEditorSnapshots();
    await loadAccessProfile();
    restoreInitialState();
    bootstrapped.value = true;
    await ensureActiveTabLoaded();
    resetInventoryEditor({ silent: true });
  });

  onBeforeUnmount(() => {
    clearMediaUploadState();
    document.documentElement.classList.remove(STOREFRONT_OPS_ROOT_CLASS);
    document.body.classList.remove(STOREFRONT_OPS_BODY_CLASS);
    window.removeEventListener('beforeunload', handleBeforeUnload);
  });

  return {
    copyCurrentLink,
    refreshCurrentTab,
    isRefreshing,
    visibleTabs,
    activeTab,
    setActiveTab,
    accessState,
    managerAnalyticsNotice,
    pageError,
    pageNotice,
    clearMessages,
    activeTabComponent,
    storefrontOpsViewProps,
  };
}

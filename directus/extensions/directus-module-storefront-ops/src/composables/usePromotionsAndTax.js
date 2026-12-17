import { computed, reactive, ref } from 'vue';
import {
    majorToMinor, minorToMajor, normalizeNullableNumber, normalizeNullableText, toDatetimeLocal,
    toIsoDateTime,
} from '../storefront-ops-formatters.js';

export function usePromotionsAndTax({
    bridgeRequest, pageError, isSubmitting, loading, canViewActivePromotions, clearMessages,
    setSuccess, setInfo, setLocalChange, setError, confirmDiscardChanges,
}) {
  const promotionState = reactive({
    loaded: false,
    items: [],
    promoCodes: [],
    selectedId: '',
    selectedPromoCodeId: '',
    mode: 'promotion',
    isCreating: false,
    promoCodeCreating: false,
  });

  const activePromotionState = reactive({
    loaded: false,
    items: [],
  });

  const promotionForm = reactive({
    id: '',
    name: '',
    type: 'PRODUCT_SALE',
    status: 'ACTIVE',
    startsAt: '',
    endsAt: '',
    discountPercent: null,
    discountAmount: null,
    salePriceAmount: null,
    currency: 'RUB',
    thresholdAmount: null,
    description: '',
    targets: [],
  });

  const promoCodeForm = reactive({
    id: '',
    code: '',
    status: 'ACTIVE',
    discountPercent: null,
    discountAmount: null,
    thresholdAmount: null,
    startsAt: '',
    endsAt: '',
    maxRedemptions: null,
    description: '',
  });

  const taxState = reactive({
    loaded: false,
    items: [],
    selectedId: '',
    isCreating: false,
  });

  const taxForm = reactive({
    id: '',
    name: '',
    status: 'ACTIVE',
    taxSystemCode: 1,
    vatCode: 1,
    vatRatePercent: 0,
    active: false,
  });

  const promotionSnapshot = ref('');
  const taxSnapshot = ref('');
  function promotionDraft() {
    return JSON.stringify(promotionState.mode === 'promoCode' ? promoCodeForm : promotionForm);
  }
  async function loadPromotions() {
    loading.promotions = true;
    try {
      const [promotions, promoCodes] = await Promise.all([
        bridgeRequest('/admin/promotions'),
        bridgeRequest('/admin/promo-codes'),
      ]);
      promotionState.items = promotions || [];
      promotionState.promoCodes = promoCodes || [];
      if (!promotionState.loaded && !promotionForm.id && !promoCodeForm.id) {
        startCreatePromotion({ silent: true });
      }
      promotionState.loaded = true;
    } catch (error) {
      setError(error);
    } finally {
      loading.promotions = false;
    }
  }

  async function loadActivePromotions({ notify = false } = {}) {
    if (!canViewActivePromotions.value) {
      activePromotionState.items = [];
      activePromotionState.loaded = true;
      if (notify) {
        setInfo('Активные акции скрыты для вашей роли Directus.');
      }
      return;
    }
    loading.activePromotions = true;
    try {
      activePromotionState.items = await bridgeRequest('/admin/promotions/active') || [];
      activePromotionState.loaded = true;
      if (notify) {
        setInfo('Активные акции обновлены.');
      }
    } catch (error) {
      setError(error);
    } finally {
      loading.activePromotions = false;
    }
  }

  async function loadTaxSettings() {
    loading.tax = true;
    try {
      taxState.items = await bridgeRequest('/admin/tax-settings') || [];
      taxState.loaded = true;

      if (!taxSnapshot.value) taxSnapshot.value = JSON.stringify(taxForm);
      if (!taxForm.id && !taxState.isCreating && taxState.items.length) {
        selectTax(taxState.items.find((item) => item.active) || taxState.items[0], { silent: true });
      }
    } catch (error) {
      setError(error);
    } finally {
      loading.tax = false;
    }
  }

  function startCreatePromotion({ silent = false } = {}) {
    if (!silent && !confirmDiscardChanges()) return;
    promotionState.mode = 'promotion';
    promotionState.selectedId = '';
    promotionState.selectedPromoCodeId = '';
    promotionState.isCreating = true;
    promotionState.promoCodeCreating = false;
    Object.assign(promotionForm, {
      id: '',
      name: '',
      type: 'PRODUCT_SALE',
      status: 'ACTIVE',
      startsAt: '',
      endsAt: '',
      discountPercent: null,
      discountAmount: null,
      salePriceAmount: null,
      currency: 'RUB',
      thresholdAmount: null,
      description: '',
      targets: [],
    });
    promotionSnapshot.value = promotionDraft();
    if (!silent) {
      setInfo('Открыта форма новой акции.');
    }
  }

  function selectPromotion(promotion, { silent = false } = {}) {
    if (!silent && promotionState.mode === 'promotion' && promotionState.selectedId === promotion?.id && !promotionState.isCreating) {
      setInfo('Эта акция уже открыта.');
      return;
    }
    if (!silent && !confirmDiscardChanges()) return;
    promotionState.mode = 'promotion';
    promotionState.selectedId = promotion.id;
    promotionState.selectedPromoCodeId = '';
    promotionState.isCreating = false;
    promotionState.promoCodeCreating = false;
    Object.assign(promotionForm, {
      id: promotion.id || '',
      name: promotion.name || '',
      type: promotion.type || 'PRODUCT_SALE',
      status: promotion.status || 'ACTIVE',
      startsAt: toDatetimeLocal(promotion.startsAt),
      endsAt: toDatetimeLocal(promotion.endsAt),
      discountPercent: promotion.discountPercent ?? null,
      discountAmount: minorToMajor(promotion.discountAmount),
      salePriceAmount: minorToMajor(promotion.salePriceAmount),
      currency: promotion.currency || 'RUB',
      thresholdAmount: null,
      description: promotion.description || '',
      targets: normalizePromotionTargets(promotion.targets),
    });
    promotionSnapshot.value = promotionDraft();
    if (!silent) setInfo('Акция открыта для редактирования.');
  }

  function startCreatePromoCode({ silent = false } = {}) {
    if (!silent && !confirmDiscardChanges()) return;
    promotionState.mode = 'promoCode';
    promotionState.selectedPromoCodeId = '';
    promotionState.selectedId = '';
    promotionState.isCreating = false;
    promotionState.promoCodeCreating = true;
    Object.assign(promoCodeForm, {
      id: '',
      code: '',
      status: 'ACTIVE',
      discountPercent: null,
      discountAmount: null,
      thresholdAmount: null,
      startsAt: '',
      endsAt: '',
      maxRedemptions: null,
      description: '',
    });
    promotionSnapshot.value = promotionDraft();
    if (!silent) {
      setInfo('Открыта форма нового промокода.');
    }
  }

  function selectPromoCode(promoCode, { silent = false } = {}) {
    if (!silent && promotionState.mode === 'promoCode' && promotionState.selectedPromoCodeId === promoCode?.id && !promotionState.promoCodeCreating) {
      setInfo('Этот промокод уже открыт.');
      return;
    }
    if (!silent && !confirmDiscardChanges()) return;
    promotionState.mode = 'promoCode';
    promotionState.selectedPromoCodeId = promoCode.id;
    promotionState.selectedId = '';
    promotionState.isCreating = false;
    promotionState.promoCodeCreating = false;
    Object.assign(promoCodeForm, {
      id: promoCode.id || '',
      code: promoCode.code || '',
      status: promoCode.status || 'ACTIVE',
      discountPercent: promoCode.discountPercent ?? null,
      discountAmount: minorToMajor(promoCode.discountAmount),
      thresholdAmount: minorToMajor(promoCode.thresholdAmount),
      startsAt: toDatetimeLocal(promoCode.startsAt),
      endsAt: toDatetimeLocal(promoCode.endsAt),
      maxRedemptions: promoCode.maxRedemptions ?? null,
      description: promoCode.description || '',
    });
    promotionSnapshot.value = promotionDraft();
    if (!silent) setInfo('Промокод открыт для редактирования.');
  }

  function normalizePromotionTargets(targets = []) {
    return (Array.isArray(targets) ? targets : [])
      .map((target) => ({
        targetKind: target?.targetKind || 'VARIANT',
        targetKey: target?.targetKey || '',
      }))
      .filter((target) => target.targetKind && target.targetKey);
  }

  function addPromotionTarget() {
    promotionForm.targets.push({ targetKind: 'VARIANT', targetKey: '' });
    setLocalChange();
  }

  function removePromotionTarget(index) {
    if (index < 0 || index >= promotionForm.targets.length) {
      setInfo('Цель акции не выбрана.');
      return;
    }
    promotionForm.targets.splice(index, 1);
    setLocalChange();
  }

  async function submitPromotion() {
    if (!promotionForm.name.trim()) {
      pageError.value = 'Укажите название акции.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const targets = normalizePromotionTargets(promotionForm.targets);
      const payload = {
        name: promotionForm.name.trim(),
        type: 'PRODUCT_SALE',
        status: promotionForm.status,
        startsAt: toIsoDateTime(promotionForm.startsAt),
        endsAt: toIsoDateTime(promotionForm.endsAt),
        discountPercent: normalizeNullableNumber(promotionForm.discountPercent),
        discountAmount: majorToMinor(promotionForm.discountAmount),
        salePriceAmount: majorToMinor(promotionForm.salePriceAmount),
        currency: promotionForm.currency || 'RUB',
        thresholdAmount: null,
        description: normalizeNullableText(promotionForm.description),
        targets,
      };
      const path = promotionForm.id ? `/admin/promotions/${promotionForm.id}` : '/admin/promotions';
      const method = promotionForm.id ? 'PUT' : 'POST';
      const saved = await bridgeRequest(path, { method, data: payload });
      await loadPromotions();
      selectPromotion(saved, { silent: true });
      setSuccess(method === 'PUT' ? 'Акция сохранена.' : 'Акция создана.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function deletePromotion() {
    if (!promotionForm.id || !window.confirm(`Удалить акцию «${promotionForm.name}»?`)) {
      setInfo(promotionForm.id ? 'Удаление акции отменено.' : 'Акция не выбрана.');
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/admin/promotions/${promotionForm.id}`, { method: 'DELETE' });
      await loadPromotions();
      startCreatePromotion({ silent: true });
      setSuccess('Акция удалена.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function submitPromoCode() {
    if (!promoCodeForm.code.trim()) {
      pageError.value = 'Укажите промокод.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const payload = {
        code: promoCodeForm.code.trim(),
        status: promoCodeForm.status,
        discountPercent: normalizeNullableNumber(promoCodeForm.discountPercent),
        discountAmount: majorToMinor(promoCodeForm.discountAmount),
        thresholdAmount: majorToMinor(promoCodeForm.thresholdAmount),
        startsAt: toIsoDateTime(promoCodeForm.startsAt),
        endsAt: toIsoDateTime(promoCodeForm.endsAt),
        maxRedemptions: normalizeNullableNumber(promoCodeForm.maxRedemptions),
        description: normalizeNullableText(promoCodeForm.description),
      };
      const path = promoCodeForm.id ? `/admin/promo-codes/${promoCodeForm.id}` : '/admin/promo-codes';
      const method = promoCodeForm.id ? 'PUT' : 'POST';
      const saved = await bridgeRequest(path, { method, data: payload });
      await loadPromotions();
      selectPromoCode(saved, { silent: true });
      setSuccess(method === 'PUT' ? 'Промокод сохранён.' : 'Промокод создан.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function deletePromoCode() {
    if (!promoCodeForm.id || !window.confirm(`Удалить промокод «${promoCodeForm.code}»?`)) {
      setInfo(promoCodeForm.id ? 'Удаление промокода отменено.' : 'Промокод не выбран.');
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/admin/promo-codes/${promoCodeForm.id}`, { method: 'DELETE' });
      await loadPromotions();
      startCreatePromoCode({ silent: true });
      setSuccess('Промокод удалён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function startCreateTax({ silent = false } = {}) {
    if (!silent && !confirmDiscardChanges()) return;
    taxState.selectedId = '';
    taxState.isCreating = true;
    Object.assign(taxForm, {
      id: '',
      name: '',
      status: 'ACTIVE',
      taxSystemCode: 1,
      vatCode: 1,
      vatRatePercent: 0,
      active: false,
    });
    taxSnapshot.value = JSON.stringify(taxForm);
    if (!silent) {
      setInfo('Открыта форма нового налогового режима.');
    }
  }

  function selectTax(tax, { silent = false } = {}) {
    if (!silent && taxState.selectedId === tax?.id && !taxState.isCreating) {
      setInfo('Этот налоговый режим уже открыт.');
      return;
    }
    if (!silent && !confirmDiscardChanges()) return;
    taxState.selectedId = tax.id;
    taxState.isCreating = false;
    Object.assign(taxForm, {
      id: tax.id || '',
      name: tax.name || '',
      status: tax.status || 'ACTIVE',
      taxSystemCode: Number(tax.taxSystemCode || 1),
      vatCode: Number(tax.vatCode || 1),
      vatRatePercent: Number(tax.vatRatePercent || 0),
      active: Boolean(tax.active),
    });
    taxSnapshot.value = JSON.stringify(taxForm);
    if (!silent) {
      setInfo('Налоговый режим открыт для редактирования.');
    }
  }

  async function submitTax() {
    if (!taxForm.name.trim()) {
      pageError.value = 'Укажите название налогового режима.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const payload = {
        name: taxForm.name.trim(),
        status: taxForm.status,
        taxSystemCode: Number(taxForm.taxSystemCode || 1),
        vatCode: Number(taxForm.vatCode || 1),
        vatRatePercent: Number(taxForm.vatRatePercent || 0),
        active: Boolean(taxForm.active),
      };
      const path = taxForm.id ? `/admin/tax-settings/${taxForm.id}` : '/admin/tax-settings';
      const method = taxForm.id ? 'PUT' : 'POST';
      const saved = await bridgeRequest(path, { method, data: payload });
      await loadTaxSettings();
      selectTax(saved, { silent: true });
      setSuccess(method === 'PUT' ? 'Налоговый режим сохранён.' : 'Налоговый режим создан.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function deleteTax() {
    if (!taxForm.id || !window.confirm(`Удалить налоговый режим «${taxForm.name}»?`)) {
      setInfo(taxForm.id ? 'Удаление налогового режима отменено.' : 'Налоговый режим не выбран.');
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/admin/tax-settings/${taxForm.id}`, { method: 'DELETE' });
      await loadTaxSettings();
      startCreateTax({ silent: true });
      setSuccess('Налоговый режим удалён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  const promotionDirty = computed(() => Boolean(promotionSnapshot.value && promotionSnapshot.value !== promotionDraft()));

  function closePromotion() {
    promotionSnapshot.value = '';
    promotionState.selectedId = '';
    promotionState.selectedPromoCodeId = '';
    promotionState.isCreating = false;
    promotionState.promoCodeCreating = false;
  }
  const taxDirty = computed(() => Boolean(taxSnapshot.value && taxSnapshot.value !== JSON.stringify(taxForm)));

  function closeTax() {
    taxSnapshot.value = '';
    taxState.selectedId = '';
    taxState.isCreating = false;
  }

  return {
    promotionState, activePromotionState, promotionForm, promoCodeForm, taxState, taxForm,
    loadPromotions, loadActivePromotions, loadTaxSettings, startCreatePromotion, selectPromotion,
    startCreatePromoCode, selectPromoCode, addPromotionTarget, removePromotionTarget,
    submitPromotion, deletePromotion, submitPromoCode, deletePromoCode, startCreateTax, selectTax,
    submitTax, deleteTax, promotionDirty, closePromotion, taxDirty, closeTax,
  };
}

import { computed, reactive } from 'vue';
import { normalizeRoleToken } from '../../../storefront-ops-access-policy.js';
import { compactParams, majorToMinor, moneyMinorAmount, normalizeNullableNumber, normalizeNullableText } from '../storefront-ops-formatters.js';
import { dateBounds, emptyFilters, managerOptions, ORDER_LABELS, readFilters } from '../order-filters.js';

const ORDER_STATUS_OPTIONS = Object.keys(ORDER_LABELS);
const PICKER_TARGET_STATUS_OPTIONS = ['PROCESSING', 'READY_FOR_PICKUP', 'SHIPPED'];

export function useOrders({
  accessState, roleKind, bridgeRequest, loading, isSubmitting,
  pageError, clearMessages, setInfo, setError, setSuccess,
}) {
  let latestList;
  let orderSelection = null;

  const orderState = reactive({
    loaded: false,
    ...emptyFilters(),
    applied: emptyFilters(),
    managers: [],
    items: [],
    selectedId: '',
    selectedFilteredOut: false,
    detail: null,
    nextStatus: '',
    note: '',
    rmaReason: '',
    rmaDesiredResolution: '',
    rmaDecisionForms: {},
    refundForms: {},
  });

  const selectedOrder = computed(() => orderState.detail?.order || null);
  const orderDirty = computed(() => {
    if (!selectedOrder.value || isSubmitting.value) return false;
    return Boolean(
      orderState.note || orderState.rmaReason || orderState.rmaDesiredResolution ||
      orderState.nextStatus !== nextAllowedOrderStatus(selectedOrder.value.status) ||
      Object.values(orderState.refundForms).some(form => form.quantity || form.amount) ||
      selectedOrderRmaRequests.value.some(rma => {
        const form = orderState.rmaDecisionForms[rma.id];
        return form && (form.comment !== (rma.managerComment ?? '') ||
          form.status !== (rma.status === 'REJECTED' ? 'REJECTED' : 'APPROVED'));
      })
    );
  });
  const selectedOrderRmaRequests = computed(() => orderState.detail?.rmaRequests || []);
  const orderStatusOptions = computed(() => (
    roleKind.value === 'picker'
      ? PICKER_TARGET_STATUS_OPTIONS
      : ORDER_STATUS_OPTIONS
  ));
  const canClaimSelectedOrder = computed(() => {
    const order = selectedOrder.value;
    return Boolean(order && !isOrderArchived(order) && ['admin', 'manager'].includes(roleKind.value) && !isOrderAssigned(order));
  });
  const canClearSelectedOrder = computed(() => Boolean(
    selectedOrder.value && !isOrderArchived(selectedOrder.value) && roleKind.value === 'admin' && isOrderAssigned(selectedOrder.value)
  ));
  const canArchiveSelectedOrder = computed(() => Boolean(
    selectedOrder.value && !isOrderArchived(selectedOrder.value) && roleKind.value === 'admin'
  ));
  const canRestoreSelectedOrder = computed(() => Boolean(
    selectedOrder.value && isOrderArchived(selectedOrder.value) && roleKind.value === 'admin'
  ));
  const canSubmitSelectedOrderStatus = computed(() => {
    const order = selectedOrder.value;
    if (!order || isOrderArchived(order) || !orderState.nextStatus) {
      return false;
    }
    if (roleKind.value === 'admin') {
      return true;
    }
    if (roleKind.value === 'manager') {
      return isOrderAssignedToCurrentUser(order);
    }
    if (roleKind.value === 'picker') {
      return PICKER_TARGET_STATUS_OPTIONS.includes(orderState.nextStatus);
    }
    return false;
  });
  const canManageSelectedOrderRma = computed(() => {
    const order = selectedOrder.value;
    if (!order || isOrderArchived(order)) {
      return false;
    }
    if (roleKind.value === 'admin') {
      return true;
    }
    return roleKind.value === 'manager' && (!isOrderAssigned(order) || isOrderAssignedToCurrentUser(order));
  });
  const canDecideSelectedOrderRma = computed(() => {
    const order = selectedOrder.value;
    if (!order || isOrderArchived(order)) {
      return false;
    }
    return roleKind.value === 'admin' || (roleKind.value === 'manager' && isOrderAssignedToCurrentUser(order));
  });
  const canRefundSelectedOrder = computed(() => {
    const summary = selectedOrder.value?.paymentSummary;
    const hasPendingRefund = Array.isArray(summary?.refunds)
      ? summary.refunds.some((refund) => refund?.status === 'PENDING')
      : false;
    return Boolean(
      roleKind.value === 'admin' &&
      !isOrderArchived(selectedOrder.value) &&
      summary &&
      summary.status === 'COMPLETED' &&
      !hasPendingRefund &&
      moneyMinorAmount(summary.refundableAmount) > 0
    );
  });
  function orderManagerLabel(order) {
    return order?.managerEmail || order?.managerSubject || (order?.managerDirectusUserId ? 'Менеджер №' + order.managerDirectusUserId.slice(-8) : 'Не назначен');
  }

  function isOrderArchived(order) {
    return Boolean(order?.archivedAt);
  }

  function orderStatusLabel(status) {
    const value = String(status || '').trim().toUpperCase();
    if (!value) return '';
    return ORDER_LABELS[value === 'COMPLETED' ? 'RECEIVED' : value] || value;
  }

  function rmaStatusLabel(status) {
    const value = String(status || '').trim().toUpperCase();
    if (value === 'REQUESTED') return 'Запрошен';
    if (value === 'APPROVED') return 'Одобрен';
    if (value === 'REJECTED') return 'Отклонен';
    return value || 'Не указан';
  }

  function isOrderAssigned(order) {
    return Boolean(order?.managerEmail || order?.managerSubject || order?.managerDirectusUserId);
  }

  function isOrderAssignedToCurrentUser(order) {
    if (!order) {
      return false;
    }
    const currentUserId = normalizeRoleToken(accessState.userId);
    const currentEmail = normalizeRoleToken(accessState.email);
    const assignedUserId = normalizeRoleToken(order.managerDirectusUserId);
    const assignedEmail = normalizeRoleToken(order.managerEmail);
    const assignedSubject = normalizeRoleToken(order.managerSubject);
    if (currentUserId && assignedUserId && currentUserId === assignedUserId) {
      return true;
    }
    return Boolean(currentEmail && (currentEmail === assignedEmail || currentEmail === assignedSubject));
  }

  function nextAllowedOrderStatus(currentStatus) {
    if (roleKind.value === 'picker') {
      return PICKER_TARGET_STATUS_OPTIONS.includes(currentStatus)
        ? currentStatus
        : PICKER_TARGET_STATUS_OPTIONS[0];
    }
    return currentStatus || ORDER_STATUS_OPTIONS[0];
  }

  async function loadOrders({ notify = false, mutationSelection = null, reapply = false, filters: requested } = {}) {
    const selection = selectedOrderSelection();
    const request = Symbol();
    latestList = request;
    const filters = mutationSelection || reapply ? { ...orderState.applied } : requested ?? readFilters(orderState);
    loading.orders = true;
    clearMessages();
    try {
      const params = compactParams({
        status: filters.status,
        manager: filters.manager,
        archived: roleKind.value === 'admin' ? filters.archived : '',
        ...dateBounds(filters.from, filters.to),
        q: filters.query,
      });
      const response = await bridgeRequest('/admin/orders', { params });
      if (latestList !== request) return;
      orderState.items = response.items || [];
      orderState.applied = filters;
      orderState.loaded = true;
      if (!filters.status && !filters.manager && !filters.from && !filters.to && !filters.query && filters.archived === 'all') {
        orderState.managers = managerOptions(orderState.items);
      }
      if (isCurrentOrderSelection(selection) && (!mutationSelection || mutationSelection.id === selection.id)) {
        const exists = orderState.items.some(order => order.id === selection.id);
        orderState.selectedFilteredOut = !exists && Boolean(orderState.detail);
        if (exists && (!mutationSelection || mutationSelection === selection)) {
          await loadOrderDetail(selection.id, { silent: true, preserveDraft: true, listRequest: request });
        }
      }
      if (latestList !== request || pageError.value) return false;
      if (notify) setInfo('Найдено заказов: ' + orderState.items.length);
      return true;
    } catch (error) {
      if (latestList === request) setError(error);
    } finally {
      if (latestList === request) loading.orders = false;
    }
  }

  function selectedOrderSelection() {
    return orderSelection?.id === orderState.selectedId ? orderSelection : null;
  }

  function isCurrentOrderSelection(selection) {
    return selection !== null && selection === orderSelection;
  }

  async function loadOrderDetail(id, { silent = false, preserveDraft = false, listRequest = null } = {}) {
    const selection = orderSelection;
    if (!selection || selection.id !== id) {
      return;
    }
    const detailRead = Symbol();
    selection.latestDetailRead = detailRead;
    if (!silent) {
      clearMessages();
    }
    try {
      const response = await bridgeRequest(`/admin/orders/${id}`);
      if ((listRequest && latestList !== listRequest) || !isCurrentOrderSelection(selection) || selection.latestDetailRead !== detailRead) {
        return;
      }
      applyOrderDetail(id, response, { preserveDraft });
      orderState.selectedFilteredOut = false;
    } catch (error) {
      if ((!listRequest || latestList === listRequest) && isCurrentOrderSelection(selection) && selection.latestDetailRead === detailRead) {
        if (!silent) {
          orderSelection = orderState.selectedId ? { id: orderState.selectedId } : null;
        }
        setError(error);
      }
    }
  }

  function applyOrderDetail(id, response, { preserveDraft = false } = {}) {
    const hasDraft = preserveDraft && orderState.selectedId === id && Boolean(orderState.detail);
    const keepChosenStatus = hasDraft
      && orderState.nextStatus !== nextAllowedOrderStatus(orderState.detail.order?.status || '');
    if (orderState.selectedId !== id) {
      orderState.rmaReason = '';
      orderState.rmaDesiredResolution = '';
      orderState.refundForms = {};
      orderState.rmaDecisionForms = {};
    }
    orderState.detail = response;
    orderState.selectedId = id;
    if (!keepChosenStatus) {
      orderState.nextStatus = nextAllowedOrderStatus(response?.order?.status || '');
    }
    if (!hasDraft) {
      orderState.note = '';
    }
    hydrateOrderRmaForms(response);
    hydrateOrderRefundForms(response);
  }

  function hydrateOrderRmaForms(detail) {
    const nextForms = {};
    for (const rma of detail?.rmaRequests || []) {
      const existing = orderState.rmaDecisionForms[rma.id] || {};
      nextForms[rma.id] = {
        status: existing.status || (rma.status === 'REJECTED' ? 'REJECTED' : 'APPROVED'),
        comment: existing.comment ?? rma.managerComment ?? '',
      };
    }
    orderState.rmaDecisionForms = nextForms;
  }

  function hydrateOrderRefundForms(detail) {
    const nextForms = {};
    for (const item of detail?.order?.items || []) {
      const existing = orderState.refundForms[item.id] || {};
      nextForms[item.id] = {
        quantity: existing.quantity ?? 0,
        amount: existing.amount ?? null,
      };
    }
    orderState.refundForms = nextForms;
  }

  async function selectOrder(id) {
    if (!id) {
      return;
    }
    if (id === orderState.selectedId && orderState.detail) {
      if (orderSelection?.id !== id) {
        orderSelection = { id };
      }
      setInfo('Этот заказ уже открыт.');
      return;
    }
    if (orderDirty.value && !window.confirm('В заказе есть несохранённые изменения. Открыть другой заказ?')) return;
    orderSelection = { id };
    await loadOrderDetail(id);
  }

  function applyOrderMutation(selection, response) {
    if (orderSelection?.id !== selection.id) {
      return;
    }
    // A confirmed write supersedes any detail read started before it finished.
    orderSelection.latestDetailRead = null;
    applyOrderDetail(selection.id, response, { preserveDraft: true });
  }

  async function refundSelectedOrder({ full = false } = {}) {
    const selection = selectedOrderSelection();
    if (!selection || !canRefundSelectedOrder.value) {
      pageError.value = 'Возврат оплаты недоступен для этого заказа.';
      return;
    }
    const items = full ? [] : selectedRefundLines();
    if (!full && !items.length) {
      pageError.value = 'Укажите хотя бы одну строку и количество для частичного возврата.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest(`/admin/orders/${selection.id}/refunds`, {
        method: 'POST',
        data: { items },
      });
      applyOrderMutation(selection, response);
      await loadOrders({ mutationSelection: selection });
      if (!pageError.value) setSuccess(full ? 'Создан возврат оставшейся суммы.' : 'Создан частичный возврат.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  function selectedRefundLines() {
    return Object.entries(orderState.refundForms || {})
      .map(([orderItemId, form]) => {
        const quantity = normalizeNullableNumber(form?.quantity);
        const amount = majorToMinor(form?.amount);
        if (!quantity || quantity <= 0) {
          return null;
        }
        return {
          orderItemId,
          quantity,
          amount,
        };
      })
      .filter(Boolean);
  }

  async function createRmaRequest() {
    const selection = selectedOrderSelection();
    if (!selection || !canManageSelectedOrderRma.value) {
      pageError.value = 'RMA для этого заказа недоступен.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest('/admin/rma-requests', {
        method: 'POST',
        data: {
          orderId: selection.id,
          reason: normalizeNullableText(orderState.rmaReason),
          desiredResolution: normalizeNullableText(orderState.rmaDesiredResolution),
        },
      });
      const stillCurrent = isCurrentOrderSelection(selection);
      if (stillCurrent) {
        orderState.rmaReason = '';
        orderState.rmaDesiredResolution = '';
      }
      await loadOrderDetail(selection.id, { silent: true, preserveDraft: !stillCurrent });
      setSuccess('RMA запрос создан.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function decideRmaRequest(rma) {
    const selection = selectedOrderSelection();
    const form = orderState.rmaDecisionForms[rma?.id];
    if (!rma?.id || !form?.status) {
      pageError.value = 'Выберите решение по RMA.';
      return;
    }
    if (!selection || !canDecideSelectedOrderRma.value) {
      pageError.value = 'Решение по RMA недоступно для текущей роли.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      await bridgeRequest(`/admin/rma-requests/${rma.id}/decision`, {
        method: 'POST',
        data: {
          status: form.status,
          comment: normalizeNullableText(form.comment),
        },
      });
      await loadOrderDetail(selection.id, { silent: true, preserveDraft: !isCurrentOrderSelection(selection) });
      setSuccess('Решение по RMA сохранено.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function submitOrderStatus() {
    const selection = selectedOrderSelection();
    if (!selection || !orderState.nextStatus) {
      pageError.value = 'Выберите заказ и статус.';
      return;
    }
    if (!canSubmitSelectedOrderStatus.value) {
      pageError.value = 'Для текущей роли изменение статуса этого заказа недоступно.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest(`/admin/orders/${selection.id}/status`, {
        method: 'POST',
        data: {
          status: orderState.nextStatus,
          note: normalizeNullableText(orderState.note),
        },
      });
      applyOrderMutation(selection, response);
      if (isCurrentOrderSelection(selection)) {
        orderState.note = '';
      }
      await loadOrders({ mutationSelection: selection });
      if (!pageError.value) setSuccess('Статус заказа обновлён.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function claimOrder() {
    const selection = selectedOrderSelection();
    if (!selection) {
      pageError.value = 'Выберите заказ.';
      return;
    }
    if (!canClaimSelectedOrder.value) {
      pageError.value = 'Этот заказ уже взят в работу или недоступен для вашей роли.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest(`/admin/orders/${selection.id}/claim`, { method: 'POST' });
      applyOrderMutation(selection, response);
      await loadOrders({ mutationSelection: selection });
      if (!pageError.value) setSuccess('Заказ отмечен как взятый в работу.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function clearOrderClaim() {
    const selection = selectedOrderSelection();
    if (!selection || !canClearSelectedOrder.value) {
      pageError.value = orderState.selectedId ? 'Снять менеджера с этого заказа недоступно.' : 'Выберите заказ.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest(`/admin/orders/${selection.id}/unclaim`, { method: 'POST' });
      applyOrderMutation(selection, response);
      await loadOrders({ mutationSelection: selection });
      if (!pageError.value) setSuccess('Менеджер снят с заказа.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function archiveOrder() {
    const order = selectedOrder.value;
    const selection = selectedOrderSelection();
    if (!selection || !canArchiveSelectedOrder.value || !order) {
      pageError.value = orderState.selectedId ? 'Удаление этого заказа недоступно.' : 'Выберите заказ.';
      return;
    }
    if (!window.confirm(`Удалить заказ «${order.receiptEmail || order.id}»? Заказ будет сохранён в архиве.`)) {
      setInfo('Удаление заказа отменено.');
      return;
    }
    const reason = window.prompt('Причина удаления', 'Удалён администратором в Directus') || 'Удалён администратором в Directus';
    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest(`/admin/orders/${selection.id}`, {
        method: 'DELETE',
        data: { reason: normalizeNullableText(reason) },
      });
      applyOrderMutation(selection, response);
      await loadOrders({ mutationSelection: selection });
      if (!pageError.value) setSuccess('Заказ перемещён в архив.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function restoreOrder() {
    const selection = selectedOrderSelection();
    if (!selection || !canRestoreSelectedOrder.value) {
      pageError.value = orderState.selectedId ? 'Восстановление этого заказа недоступно.' : 'Выберите заказ.';
      return;
    }
    isSubmitting.value = true;
    clearMessages();
    try {
      const response = await bridgeRequest(`/admin/orders/${selection.id}/restore`, { method: 'POST' });
      applyOrderMutation(selection, response);
      await loadOrders({ mutationSelection: selection });
      if (!pageError.value) setSuccess('Заказ восстановлен из архива.');
    } catch (error) {
      setError(error);
    } finally {
      isSubmitting.value = false;
    }
  }

  async function resetOrderFiltersForSelected() {
    Object.assign(orderState, emptyFilters());
    return loadOrders();
  }

  function closeOrder() {
    orderSelection = null;
    orderState.selectedId = '';
    orderState.selectedFilteredOut = false;
    orderState.detail = null;
    orderState.nextStatus = '';
    orderState.note = '';
    orderState.rmaReason = '';
    orderState.rmaDesiredResolution = '';
    orderState.rmaDecisionForms = {};
    orderState.refundForms = {};
  }

  return {
    orderState, orderDirty, orderStatusOptions, selectedOrder, selectedOrderRmaRequests,
    canClaimSelectedOrder, canClearSelectedOrder, canArchiveSelectedOrder,
    canRestoreSelectedOrder, canSubmitSelectedOrderStatus, canManageSelectedOrderRma,
    canDecideSelectedOrderRma, canRefundSelectedOrder, orderManagerLabel,
    isOrderArchived, orderStatusLabel, rmaStatusLabel, loadOrders, selectOrder,
    refundSelectedOrder, selectedRefundLines, createRmaRequest, decideRmaRequest,
    submitOrderStatus, claimOrder, clearOrderClaim, archiveOrder, restoreOrder,
    resetOrderFiltersForSelected, closeOrder,
  };
}

<template>
  <div class="entity-picker" @keydown.esc="handleEscape">
    <div class="entity-picker-search">
      <v-icon name="search" aria-hidden="true" />
      <input
        ref="searchInput"
        v-model="query"
        type="search"
        :disabled="disabled"
        :placeholder="placeholder"
        :aria-label="placeholder"
        @focus="openOnFocus"
        @click="open = true"
        @input="open = true"
      />
      <button
        v-if="value"
        class="entity-picker-clear"
        type="button"
        aria-label="Очистить выбранную запись"
        :disabled="disabled"
        @click="clear"
      >
        <v-icon name="close" aria-hidden="true" />
      </button>
    </div>

    <div
      v-if="selectedLabel"
      class="entity-picker-selected"
      :class="{ invalid: selectedItem?.disabled }"
    >
      <v-icon :name="selectedItem?.disabled ? 'error' : 'check_circle'" />
      <span>{{ selectedLabel }}</span>
    </div>
    <p
      v-if="!selectedLabel && value && !loading"
      class="entity-picker-selected entity-picker-unresolved"
    >
      <v-icon name="info" />
      <span>Сохранённая запись: {{ value }}</span>
    </p>
    <p v-if="selectedItem?.disabled" class="entity-picker-validation">
      {{ selectedItem.disabledReason }} Выберите другую запись перед публикацией.
    </p>

    <div v-if="open && !disabled" class="entity-picker-results">
      <div class="entity-picker-toolbar">
        <button type="button" class="entity-picker-close" @click="closeList">
          <v-icon name="close" aria-hidden="true" />
          <span>Закрыть список</span>
        </button>
      </div>
      <p v-if="loading" class="entity-picker-state" aria-live="polite">Загружаю варианты…</p>
      <div
        v-else-if="error"
        class="entity-picker-state entity-picker-error"
        role="alert"
      >
        <span>{{ error }}</span>
        <button type="button" class="entity-picker-retry" @click="load">Повторить</button>
      </div>
      <button
        v-for="item in filteredItems"
        v-show="!loading && !error"
        :key="item.value"
        class="entity-picker-option"
        :class="{ selected: item.value === value, disabled: item.disabled }"
        :disabled="item.disabled"
        type="button"
        @click="select(item)"
      >
        <span class="entity-picker-option-body">
          <strong>{{ item.label }}</strong>
          <small v-if="item.meta">{{ item.meta }}</small>
        </span>
        <code class="entity-picker-raw">{{ item.value }}</code>
      </button>
      <p
        v-if="!loading && !error && filteredItems.length === 0"
        class="entity-picker-state"
        aria-live="polite"
      >
        Ничего не найдено.
      </p>
    </div>
  </div>
</template>

<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useApi } from '@directus/extensions-sdk';

const props = defineProps({
  value: { type: [String, Number], default: null },
  disabled: { type: Boolean, default: false },
  entity: { type: String, default: '' },
  endpoint: { type: String, required: true },
  valueField: { type: String, default: 'id' },
  fallbackValueField: { type: String, default: 'id' },
  labelField: { type: String, default: 'name' },
});
const emit = defineEmits(['input']);
const api = useApi();
const items = ref([]);
const query = ref('');
const loading = ref(false);
const error = ref('');
const open = ref(false);
const searchInput = ref(null);
const suppressFocusOpen = ref(false);

const entityLabels = {
  product: 'товар',
  category: 'категорию',
  brand: 'бренд',
  promotion: 'акцию',
  promo_code: 'промокод',
};
const commerceStatusLabels = {
  ACTIVE: 'Активна',
  ARCHIVED: 'В архиве',
  DISABLED: 'Отключена',
  DRAFT: 'Черновик',
  EXPIRED: 'Срок действия завершён',
  INACTIVE: 'Не активна',
};
const placeholder = computed(() => `Найти ${entityLabels[props.entity] || 'объект'}…`);
const selectedItem = computed(
  () => items.value.find((item) => item.value === String(props.value || '')) || null
);
const selectedLabel = computed(() => selectedItem.value?.label || '');
const filteredItems = computed(() => {
  const normalized = query.value.trim().toLocaleLowerCase('ru');
  if (!normalized) return items.value.slice(0, 80);
  return items.value
    .filter((item) => `${item.label} ${item.value} ${item.meta}`.toLocaleLowerCase('ru').includes(normalized))
    .slice(0, 80);
});

function unpack(payload) {
  const candidate = payload?.data?.data ?? payload?.data ?? payload;
  if (Array.isArray(candidate)) return candidate;
  if (Array.isArray(candidate?.items)) return candidate.items;
  if (Array.isArray(candidate?.content)) return candidate.content;
  if (Array.isArray(candidate?.promotions)) return candidate.promotions;
  if (Array.isArray(candidate?.promoCodes)) return candidate.promoCodes;
  return [];
}

function normalize(item) {
  const rawValue = item?.[props.valueField] ?? item?.[props.fallbackValueField] ?? item?.id;
  const rawLabel = item?.[props.labelField] ?? item?.name ?? item?.title ?? item?.code ?? rawValue;
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  const disabledReason = commerceDisabledReason(item);
  const status = disabledReason || commerceStatusLabels[item?.status] || item?.status || '';
  return {
    value: String(rawValue),
    label: String(rawLabel || rawValue),
    meta: [item?.sku, item?.slug, status].filter(Boolean).join(' · '),
    disabled: Boolean(disabledReason),
    disabledReason,
  };
}

function commerceDisabledReason(item) {
  if (!['promotion', 'promo_code'].includes(props.entity)) return '';
  const status = String(item?.status || '').trim().toUpperCase();
  if (status && status !== 'ACTIVE') return `${commerceStatusLabels[status] || 'Запись недоступна'}.`;

  const endsAt = Date.parse(item?.endsAt || item?.ends_at || '');
  if (Number.isFinite(endsAt) && endsAt <= Date.now()) return 'Срок действия завершён.';
  if (props.entity !== 'promo_code') return '';

  const maxRedemptions = Number(item?.maxRedemptions ?? item?.max_redemptions);
  const redemptionCount = Number(item?.redemptionCount ?? item?.redemption_count);
  if (!Number.isFinite(maxRedemptions) || maxRedemptions <= 0 || !Number.isFinite(redemptionCount)) return '';
  if (redemptionCount >= maxRedemptions) return 'Лимит использований исчерпан.';

  const activeHoldCount = Number(item?.activeHoldCount ?? item?.active_hold_count ?? 0);
  if (Number.isFinite(activeHoldCount) && redemptionCount + activeHoldCount >= maxRedemptions) {
    return 'Оставшиеся применения зарезервированы.';
  }
  return '';
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const response = await api.request({ url: props.endpoint, method: 'GET' });
    items.value = unpack(response).map(normalize).filter(Boolean);
  } catch (requestError) {
    error.value = requestError?.response?.data?.errors?.[0]?.message
      || 'Не удалось загрузить варианты. Проверьте доступ к Storefront Ops.';
  } finally {
    loading.value = false;
  }
}

function select(item) {
  if (item.disabled) return;
  emit('input', item.value);
  query.value = '';
  closeList();
}

async function clear() {
  emit('input', null);
  query.value = '';
  open.value = true;
  await nextTick();
  searchInput.value?.focus({ preventScroll: true });
}

function openOnFocus() {
  if (!suppressFocusOpen.value) open.value = true;
}

async function closeList() {
  open.value = false;
  await nextTick();
  suppressFocusOpen.value = true;
  searchInput.value?.focus({ preventScroll: true });
  suppressFocusOpen.value = false;
}

function handleEscape(event) {
  if (!open.value) return;
  event.preventDefault();
  event.stopPropagation();
  closeList();
}

watch(() => props.endpoint, load);
onMounted(load);
</script>

<style scoped>
.entity-picker {
  display: grid;
  gap: 8px;
  position: relative;
  min-width: 0;
}

.entity-picker-search {
  align-items: center;
  background: var(--theme--form--field--input--background);
  border: var(--theme--border-width) solid var(--theme--border-color);
  border-radius: var(--theme--border-radius);
  display: flex;
  gap: 8px;
  min-height: 48px;
  padding-inline: 12px 4px;
}

.entity-picker-search input {
  background: transparent;
  border: 0;
  color: var(--theme--foreground);
  flex: 1;
  font: inherit;
  min-height: 44px;
  min-width: 0;
}

.entity-picker-search:focus-within,
.entity-picker button:focus-visible {
  outline: 2px solid var(--theme--primary);
  outline-offset: -2px;
}

.entity-picker-search input:focus-visible {
  outline: none;
}

.entity-picker-clear {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: var(--theme--border-radius);
  cursor: pointer;
  display: inline-flex;
  height: 44px;
  justify-content: center;
  min-width: 44px;
  padding: 0;
  width: 44px;
}

.entity-picker-clear:disabled {
  cursor: not-allowed;
}

.entity-picker-selected {
  align-items: center;
  background: var(--theme--primary-background);
  border-radius: var(--theme--border-radius);
  color: var(--theme--foreground);
  display: flex;
  gap: 8px;
  min-height: 44px;
  padding: 8px 12px;
}

.entity-picker-selected .v-icon {
  color: var(--theme--primary);
}

.entity-picker-selected.invalid {
  background: var(--theme--danger-background);
}

.entity-picker-selected.invalid .v-icon,
.entity-picker-validation {
  color: var(--theme--foreground-normal);
}

.entity-picker-validation {
  font-size: 12px;
  margin: 0;
}

.entity-picker-selected span {
  flex: 1;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.entity-picker-raw {
  color: var(--theme--foreground-normal);
  font-size: 12px;
  flex: 0 0 auto;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.entity-picker-unresolved {
  background: var(--theme--background-subdued);
  color: var(--theme--foreground);
}

.entity-picker-results {
  background: var(--theme--background);
  border: var(--theme--border-width) solid var(--theme--border-color);
  border-radius: var(--theme--border-radius);
  box-shadow: 0 8px 24px rgb(0 0 0 / 12%);
  display: grid;
  max-height: 320px;
  overflow: auto;
  padding: 6px;
  z-index: 4;
}

.entity-picker-toolbar {
  display: flex;
  justify-content: flex-end;
  padding: 2px 4px 6px;
}

.entity-picker-close {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: var(--theme--border-radius);
  color: var(--theme--foreground-normal);
  cursor: pointer;
  display: inline-flex;
  gap: 6px;
  min-height: 44px;
  padding: 0 8px;
}

.entity-picker-close:hover {
  color: var(--theme--foreground);
}

.entity-picker-retry {
  background: transparent;
  border: var(--theme--border-width) solid var(--theme--border-color);
  border-radius: var(--theme--border-radius);
  color: var(--theme--foreground-normal);
  cursor: pointer;
  margin-inline-start: 8px;
  min-height: 44px;
  padding: 0 12px;
}

.entity-picker-option {
  align-items: center;
  background: transparent;
  border: 0;
  border-radius: var(--theme--border-radius);
  color: var(--theme--foreground);
  cursor: pointer;
  display: flex;
  gap: 12px;
  justify-content: space-between;
  min-height: 48px;
  padding: 8px 10px;
  text-align: left;
}

.entity-picker-option:focus-visible {
  outline: 2px solid var(--theme--primary);
  outline-offset: -2px;
}

.entity-picker-option:hover,
.entity-picker-option.selected {
  background: var(--theme--background-accent);
}

.entity-picker-option.disabled {
  cursor: not-allowed;
}

.entity-picker-option-body {
  display: grid;
  gap: 3px;
  min-width: 0;
}

.entity-picker-option-body strong {
  color: var(--theme--foreground);
}

.entity-picker-option.disabled .entity-picker-option-body strong {
  color: var(--theme--foreground-normal);
}

.entity-picker-option small,
.entity-picker-state {
  color: var(--theme--foreground-normal);
}

.entity-picker-state {
  margin: 0;
  padding: 12px;
}

.entity-picker-error {
  align-items: center;
  color: var(--theme--foreground-normal);
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 719px), (pointer: coarse) {
  .entity-picker-search input {
    font-size: 16px;
  }

  .entity-picker-option {
    display: grid;
    gap: 4px;
    overflow-wrap: anywhere;
  }

  .entity-picker-raw {
    max-width: 100%;
    white-space: normal;
  }
}
</style>

<template>
  <section class="order-tools" aria-label="Поиск и фильтры заказов">
    <div class="order-heading">
      <div class="order-count"><h2>Заказы</h2><span aria-live="polite">{{ state.items.length }}</span></div>
      <button type="button" class="text-action" :disabled="!changed && !tags.length" @click="clear">Сбросить</button>
    </div>
    <form class="order-search" @submit.prevent="submit">
      <label class="search-field">
        <input v-model.trim="state.query" aria-label="Поиск заказов" type="search" placeholder="ID, email или токен" />
      </label>
      <button class="button button-secondary" type="submit">Найти</button>
    </form>
    <details ref="panel" class="filters">
      <summary ref="toggle">Фильтры <span v-if="changed">Есть изменения</span></summary>
      <form @submit.prevent="submit">
        <fieldset>
          <legend>Статус заказа</legend>
          <div class="choices">
            <label v-for="(label, code) in ORDER_LABELS" :key="code">
              <input v-model="statuses" type="checkbox" :value="code" />
              {{ label }}
            </label>
          </div>
        </fieldset>
        <div class="selectors">
          <label class="ops-field">
            <span>Менеджер</span>
            <select v-model="state.manager" :title="managers.find(item => item.value === state.manager)?.label">
              <option value="">Все менеджеры</option>
              <option v-for="option in managers" :key="option.value" :value="option.value">{{ option.label }}</option>
            </select>
          </label>
          <label v-if="admin" class="ops-field">
            <span>Архив</span>
            <select v-model="state.archived">
              <option value="all">Все заказы</option>
              <option value="active">Только активные</option>
              <option value="archived">Только архив</option>
            </select>
          </label>
        </div>
        <fieldset>
          <legend>Дата заказа</legend>
          <div class="presets">
            <button v-for="(name, key) in presets" :key="key" type="button"
              :aria-pressed="matches(key)" @click="choose(key)">{{ name }}</button>
          </div>
          <div class="dates">
            <label class="ops-field"><span>С</span><input v-model="state.from" type="date" aria-label="Дата заказа с" /></label>
            <label class="ops-field"><span>По</span><input v-model="state.to" type="date" aria-label="Дата заказа по" /></label>
          </div>
        </fieldset>
        <p v-if="invalid" role="alert">Начало периода позже его окончания.</p>
        <button class="button button-primary apply" type="submit" :disabled="invalid">Применить фильтры</button>
      </form>
    </details>
    <div v-if="tags.length" class="tags" aria-label="Применённые фильтры">
      <button v-for="tag in tags" :key="tag.key" type="button"
        :aria-label="'Убрать фильтр ' + tag.label" @click="remove(tag)">{{ tag.label }} ×</button>
    </div>
    <p v-if="changed && !loading" class="pending">Нажмите «Найти» или «Применить фильтры», чтобы обновить список.</p>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue';
import { datePreset, emptyFilters, ORDER_LABELS, readFilters } from '../order-filters.js';

const props = defineProps({
  state: { type: Object, required: true },
  admin: Boolean,
  loading: Boolean,
  apply: { type: Function, required: true },
  reset: { type: Function, required: true },
});

const panel = ref(null);
const toggle = ref(null);
const presets = { today: 'Сегодня', yesterday: 'Вчера', week: '7 дней', month: 'Этот месяц' };
const managers = computed(() => [
  { value: '__mine__', label: 'Мои заказы' },
  { value: '__unassigned__', label: 'Не назначен' },
  ...props.state.managers,
]);
const statuses = computed({
  get: () => props.state.status.split(',').filter(Boolean),
  set: values => { props.state.status = Object.keys(ORDER_LABELS).filter(code => values.includes(code)).join(','); },
});
const changed = computed(() => Object.entries(readFilters(props.state)).some(([k, v]) => props.state.applied[k] !== v));
const invalid = computed(() => Boolean(props.state.to && props.state.from > props.state.to));
const tags = computed(() => {
  const { query, status, manager, archived, from, to } = props.state.applied;
  const result = [];
  if (query) result.push({ key: 'query', label: '«' + query + '»' });
  for (const code of status.split(',').filter(Boolean)) {
    result.push({ key: 'status-' + code, code, label: ORDER_LABELS[code] || code });
  }
  if (manager) result.push({ key: 'manager', label: managers.value.find(item => item.value === manager)?.label || manager });
  if (archived !== 'all') result.push({ key: 'archived', label: archived === 'active' ? 'Активные' : 'Архив' });
  if (from || to) result.push({ key: 'period', label: [from && 'с ' + display(from), to && 'по ' + display(to)].filter(Boolean).join(' ') });
  return result;
});

function display(date) {
  return date.split('-').reverse().join('.');
}
function matches(key) {
  const { from, to } = datePreset(key);
  return props.state.from === from && props.state.to === to;
}
function choose(key) {
  Object.assign(props.state, datePreset(matches(key) ? '' : key));
}
async function submit() {
  const focusToggle = panel.value?.contains(document.activeElement);
  if (await props.apply() && !changed.value && panel.value?.open) {
    panel.value.open = false;
    if (focusToggle) toggle.value?.focus();
  }
}
async function clear() {
  if (await props.reset() && panel.value && !changed.value) panel.value.open = false;
}
function remove({ key, code }) {
  const next = { ...props.state.applied };
  if (code) next.status = next.status.split(',').filter(value => value !== code).join(',');
  else if (key === 'period') Object.assign(next, { from: '', to: '' });
  else next[key] = emptyFilters()[key];
  // Removing an applied filter must not submit unrelated draft fields.
  for (const field of Object.keys(next)) {
    if (props.state[field] === props.state.applied[field]) props.state[field] = next[field];
  }
  props.apply({ filters: next });
}
</script>

<style scoped>
.order-tools, .filters form, .filters fieldset {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
}
.order-heading, .order-count, .tags, .presets { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.order-heading { justify-content: space-between; }
.order-count span { border-radius: 8px; padding: 2px 7px; background: var(--theme--background-normal); font-variant-numeric: tabular-nums; }
.order-heading h2 { font-size: 20px; font-weight: 700; }
.order-heading span, summary span, .pending { font-size: 13px; color: var(--theme--foreground-normal); }
.text-action { color: var(--theme--primary); min-height: 40px; font-weight: 600; }
.text-action:disabled { color: var(--theme--foreground-normal); opacity: .6; }
.order-search { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
.filters { border-block: 1px solid var(--theme--border-color); }
.filters summary { padding-block: 11px; font-weight: 600; cursor: pointer; }
.filters summary span { float: right; }
.filters form { padding-bottom: 8px; gap: 10px; }
.filters .apply {
  position: sticky;
  bottom: 0;
  z-index: 1;
  box-shadow: 0 6px 0 6px var(--theme--background-subdued);
}
.filters fieldset { padding: 0; border: 0; margin: 0; }
.filters legend { font-size: 13px; font-weight: 700; padding-bottom: 6px; }
.choices, .dates { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 134px), 1fr)); gap: 2px 6px; }
.selectors { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 8px; }
.choices label { display: flex; gap: 6px; align-items: center; min-height: 30px; font-size: 13px; cursor: pointer; }
.choices input { appearance: auto; width: 16px; height: 16px; accent-color: var(--theme--primary); }
.filters .ops-field select { appearance: auto; padding-inline: 5px; font-size: 13px; }
.filters .dates input { font-size: 13px; padding-inline: 5px; }
.filters .selectors label:only-child { grid-column: 1 / -1; }
.filters [role="alert"] { color: var(--theme--danger); }
.presets button, .tags button {
  min-height: 32px;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-size: 13px;
  padding: 4px 6px;
  border: 1px solid var(--theme--border-color);
  border-radius: 6px;
}
.presets button[aria-pressed="true"], .tags button {
  border-color: var(--theme--primary);
  background: color-mix(in srgb, var(--theme--primary) 10%, transparent);
}
.order-tools :is(button, summary, input, select):focus-visible { outline: 2px solid var(--theme--primary); outline-offset: 1px; }
@media (pointer: coarse) {
  .choices label, .presets button, .tags button, .text-action { min-height: 44px; }
}
</style>

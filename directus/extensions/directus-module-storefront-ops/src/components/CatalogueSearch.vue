<template>
  <form class="catalogue-search" @submit.prevent="search(tab)">
    <label class="search-field">
      <span>Поиск по всему каталогу</span>
      <input v-model="state.query" type="search" :placeholder="placeholder" @input="search(tab, true)" />
    </label>
    <div class="search-actions">
      <button type="submit" class="button button-secondary">Найти</button>
      <button v-if="state.query || state.appliedQuery" type="button" class="button button-secondary" @click="reset">
        Сбросить
      </button>
    </div>
    <p v-if="!busy && state.query.trim() !== state.appliedQuery" role="status">
      Показан предыдущий результат. Повторите поиск.
    </p>
    <nav v-if="state.total > PAGE_SIZE" aria-label="Страницы каталога">
      <button type="button" class="button button-secondary" aria-label="Предыдущая страница"
        :disabled="busy || !state.page" @click="changePage(tab, state.page - 1)">←</button>
      <span aria-live="polite">{{ state.page * PAGE_SIZE + 1 }}–{{ state.page * PAGE_SIZE + state.items.length }} из {{ state.total }}</span>
      <button type="button" class="button button-secondary" aria-label="Следующая страница"
        :disabled="busy || (state.page + 1) * PAGE_SIZE >= state.total" @click="changePage(tab, state.page + 1)">→</button>
    </nav>
  </form>
</template>

<script setup>
import { PAGE_SIZE } from '../composables/useCatalogue.js';

const props = defineProps({
  state: { type: Object, required: true },
  tab: { type: String, required: true },
  placeholder: String,
  busy: Boolean,
  search: { type: Function, required: true },
  changePage: { type: Function, required: true },
});

function reset() {
  props.state.query = '';
  props.search(props.tab);
}
</script>

<style scoped>
.catalogue-search { display: grid; gap: 8px; }
.search-actions, nav { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.search-actions button { flex: 1; }
.catalogue-search nav button { width: 44px; padding: 0; font-size: 20px; }
nav span { font-variant-numeric: tabular-nums; font-size: 13px; }
</style>

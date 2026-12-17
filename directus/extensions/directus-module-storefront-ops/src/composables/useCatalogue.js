import { onBeforeUnmount } from 'vue';
import { compactParams } from '../storefront-ops-formatters.js';

export const PAGE_SIZE = 120;

export function useCatalogue({ bridgeRequest, loading, clearMessages, setError, loadPendingMediaUploads, editors }) {
  const lists = new Map();
  const details = new Map();
  const timers = new Map();

  function cancelDetail(tab) {
    details.delete(tab);
  }

  function updateOptions(state, response) {
    for (const key of ['brandOptions', 'categoryOptions', 'parentOptions']) {
      if (response[key]) state[key] = response[key];
    }
    state.overlayReadFailed = Boolean(response.overlayReadFailed);
  }

  async function detail(tab, id, { silent = false, keepForm = false } = {}) {
    if (!id) return;
    const { state, hydrate, media, snapshot } = editors[tab];
    const request = Symbol();
    details.set(tab, request);
    const before = snapshot();
    if (!silent) clearMessages();
    try {
      const response = await bridgeRequest('/workspace/' + tab + '/' + id);
      if (details.get(tab) !== request) return;
      if (snapshot() !== before && !keepForm) {
        setError(new Error('Во время загрузки форма изменилась. Ваши правки сохранены в редакторе.'));
        return;
      }
      if (keepForm && state.selectedId !== id) return;
      state.detail = response;
      state.selectedId = response.item.id;
      state.isCreating = false;
      updateOptions(state, response);
      if (!keepForm) hydrate(response.item);
      if (media) await loadPendingMediaUploads(media, id);
    } catch (error) {
      if (details.get(tab) === request) setError(error);
    }
  }

  async function list(tab, { reloadSelected = true, page, query } = {}) {
    const { state, snapshot } = editors[tab];
    const request = Symbol();
    lists.set(tab, request);
    const selected = state.selectedId;
    const previous = details.get(tab);
    const before = snapshot();
    const paged = tab !== 'brands';
    const q = query ?? state.appliedQuery ?? '';
    const offset = (page ?? state.page ?? 0) * PAGE_SIZE;
    const params = paged ? compactParams({ q, offset, limit: PAGE_SIZE }) : undefined;
    loading[tab] = true;
    try {
      const response = await bridgeRequest('/workspace/' + tab, { params });
      if (lists.get(tab) !== request) return;
      const items = response.items || [];
      const total = response.total ?? items.length;
      if (paged && offset && !items.length && offset >= total && response.total != null) {
        return await list(tab, { reloadSelected, query: q, page: Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) });
      }
      state.items = items;
      state.total = total;
      state.appliedQuery = q;
      state.page = offset / PAGE_SIZE;
      state.loaded = true;
      updateOptions(state, response);
      if (reloadSelected && selected && state.selectedId === selected && previous === details.get(tab) && snapshot() === before) {
        await detail(tab, selected, { silent: true });
      }
    } catch (error) {
      if (lists.get(tab) === request) setError(error);
    } finally {
      if (lists.get(tab) === request) loading[tab] = false;
    }
  }

  function searchCatalogue(tab, debounce = false) {
    clearTimeout(timers.get(tab));
    const run = () => {
      clearMessages();
      return list(tab, { query: editors[tab].state.query.trim(), page: 0, reloadSelected: false });
    };
    if (!debounce) return run();
    lists.delete(tab);
    loading[tab] = true;
    timers.set(tab, setTimeout(run, 250));
  }

  function changeCataloguePage(tab, page) {
    clearMessages();
    return list(tab, { page, reloadSelected: false });
  }

  onBeforeUnmount(() => {
    for (const timer of timers.values()) clearTimeout(timer);
    lists.clear();
    details.clear();
  });

  return {
    cancelDetail, searchCatalogue, changeCataloguePage,
    loadProducts: options => list('products', options),
    loadCategories: options => list('categories', options),
    loadBrands: options => list('brands', options),
    loadProductDetail: (id, options) => detail('products', id, options),
    loadCategoryDetail: (id, options) => detail('categories', id, options),
    loadBrandDetail: (id, options) => detail('brands', id, options),
  };
}

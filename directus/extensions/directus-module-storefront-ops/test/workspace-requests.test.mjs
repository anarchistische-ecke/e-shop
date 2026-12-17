import test from 'node:test';
import assert from 'node:assert/strict';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { useStorefrontOpsWorkspace } from '../src/composables/useStorefrontOpsWorkspace.js';

const ordersPath = '/storefront-ops-bridge/admin/orders';
const orderPath = (id) => `${ordersPath}/${id}`;
const productsPath = '/storefront-ops-bridge/workspace/products';
const productPath = (id) => `${productsPath}/${id}`;
const mediaPath = '/storefront-ops-bridge/media/uploads';
const caseOptions = { timeout: 2_000 };

function detailResponse(id, status = 'PENDING') {
  return {
    order: { id, status, items: [] },
    rmaRequests: [],
  };
}

async function createWorkspace(requestHandler) {
  let workspace;
  const app = createSSRApp({
    setup() {
      workspace = useStorefrontOpsWorkspace({});
      return () => null;
    },
  });
  app.provide('api', {
    request(config) {
      return requestHandler(config);
    },
  });
  await renderToString(app);
  workspace.activeTab.value = 'orders';
  workspace.accessState.roleKind = 'admin';
  globalThis.window = { confirm: () => true };
  return workspace;
}

for (const fail of [true, false]) {
  test('stale order list cannot override current filters, failure=' + fail, caseOptions, async () => {
    const first = Promise.withResolvers();
    const workspace = await createWorkspace(({ params }) => params.archived === 'active'
      ? first.promise : { data: { items: [{ id: 'newer' }] } });
    const { loadOrders, orderState } = workspace.storefrontOpsViewProps.value;
    orderState.archived = 'active';
    const stale = loadOrders();
    orderState.archived = 'archived';
    await loadOrders();
    if (fail) first.reject(new Error('stale failure'));
    else first.resolve({ data: { items: [{ id: 'older' }] } });
    await stale;
    assert.deepEqual(orderState.items, [{ id: 'newer' }]);
    assert.equal(orderState.applied.archived, 'archived');
    assert.equal(workspace.pageError.value, '');
  });
}

test('filtering keeps order drafts and reports only applied filters', async () => {
  const workspace = await createWorkspace(({ url, params }) => {
    if (url === orderPath('o1')) return { data: detailResponse('o1') };
    if (params.status === 'PROCESSING') throw new Error('list failed');
    return { data: { items: [{ id: 'o1', status: 'PENDING' }] } };
  });
  const { loadOrders, orderState, selectOrder } = workspace.storefrontOpsViewProps.value;
  await selectOrder('o1');
  orderState.note = 'operator draft';
  orderState.nextStatus = 'PAID';
  orderState.status = 'PENDING';
  await loadOrders();
  assert.equal(orderState.note, 'operator draft');
  assert.equal(orderState.nextStatus, 'PAID');
  orderState.status = 'PROCESSING';
  await loadOrders();
  assert.equal(orderState.applied.status, 'PENDING');
  assert.equal(workspace.pageError.value, 'list failed');
});

test('selectProduct stale response does not overwrite current product form', caseOptions, async () => {
  const firstStarted = Promise.withResolvers();
  const firstResult = Promise.withResolvers();
  const itemA = { id: 'a', name: 'Alpha', slug: 'alpha' };
  const itemB = { id: 'b', name: 'Beta', slug: 'beta' };
  const workspace = await createWorkspace(({ url, method }) => {
    assert.equal(method, 'GET');
    if (url === mediaPath) {
      return { data: [] };
    }
    if (url === productPath('a')) {
      firstStarted.resolve();
      return firstResult.promise;
    }
    if (url === productPath('b')) {
      return { data: { item: itemB } };
    }
    throw new Error(`unexpected request ${url}`);
  });
  workspace.activeTab.value = 'products';
  const { selectProduct, productForm } = workspace.storefrontOpsViewProps.value;

  const firstSelect = selectProduct('a');
  await firstStarted.promise;
  await selectProduct('b');
  assert.equal(productForm.name, 'Beta');

  firstResult.resolve({ data: { item: itemA } });
  await firstSelect;
  assert.equal(productForm.name, 'Beta');
});

test('refresh respects declined discard and does not mask errors', async () => {
  let reads = 0;
  const workspace = await createWorkspace(({ url }) => {
    if (url === productPath('a')) return { data: { item: { id: 'a', name: 'Alpha', slug: 'alpha' } } };
    if (url === mediaPath) return { data: [] };
    reads++;
    throw new Error('products failed');
  });
  workspace.activeTab.value = 'products';
  const { selectProduct, productForm } = workspace.storefrontOpsViewProps.value;
  await selectProduct('a');
  productForm.name = 'Edited';
  window.confirm = () => false;
  await workspace.refreshCurrentTab();
  assert.equal(productForm.name, 'Edited');
  assert.equal(reads, 0);
  window.confirm = () => true;
  await workspace.refreshCurrentTab();
  assert.equal(workspace.pageError.value, 'products failed');
  assert.equal(workspace.pageNotice.text, '');
});

for (const [tab, state] of [['products', 'productState'], ['categories', 'categoryState']]) {
  test(tab + ' search is server-side and paged', async () => {
    const requests = [];
    const workspace = await createWorkspace(({ url, params }) => {
      requests.push({ url, ...params });
      return { data: { items: [{ id: 'a', name: 'Alpha', slug: 'alpha' }], total: 121 } };
    });
    workspace.activeTab.value = tab;
    const props = workspace.storefrontOpsViewProps.value;
    props[state].query = 'needle';
    await props.searchCatalogue(tab);
    await props.changeCataloguePage(tab, 1);
    assert.deepEqual(requests, [0, 120].map(offset => ({
      url: '/storefront-ops-bridge/workspace/' + tab, q: 'needle', offset, limit: 120,
    })));
  });
}

test('analytics validates the time range before requesting any panel', async () => {
  let calls = 0;
  const workspace = await createWorkspace(() => {
    calls++;
    return { data: {} };
  });
  workspace.activeTab.value = 'analytics';
  const { analyticsState, loadAnalytics } = workspace.storefrontOpsViewProps.value;
  Object.assign(analyticsState, { from: '2026-01-02T00:00', to: '2026-01-01T00:00' });
  await loadAnalytics();
  assert.equal(calls, 0);
  assert.match(workspace.pageError.value, /периода/);
});

test('older category search cannot replace the latest page', async () => {
  const older = Promise.withResolvers();
  const workspace = await createWorkspace(({ params }) => params.q === 'older'
    ? older.promise : { data: { items: [{ id: 'newer' }], total: 1 } });
  workspace.activeTab.value = 'categories';
  const { categoryState, searchCatalogue } = workspace.storefrontOpsViewProps.value;
  categoryState.query = 'older';
  const pending = searchCatalogue('categories');
  categoryState.query = 'newer';
  await searchCatalogue('categories');
  older.resolve({ data: { items: [{ id: 'older' }], total: 2 } });
  await pending;
  assert.equal(categoryState.appliedQuery, 'newer');
  assert.equal(categoryState.total, 1);
  assert.equal(categoryState.items[0].id, 'newer');
});

test('declining discard preserves a promotion draft when selecting another record', async () => {
  const workspace = await createWorkspace(() => ({ data: {} }));
  workspace.activeTab.value = 'promotions';
  const { promotionForm, startCreatePromotion, selectPromotion } = workspace.storefrontOpsViewProps.value;
  startCreatePromotion({ silent: true });
  promotionForm.name = 'draft';
  window.confirm = () => false;
  selectPromotion({ id: 'p', name: 'other' });
  assert.equal(promotionForm.name, 'draft');
});

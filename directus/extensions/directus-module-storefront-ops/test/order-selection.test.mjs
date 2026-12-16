import test from 'node:test';
import assert from 'node:assert/strict';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { useStorefrontOpsWorkspace } from '../src/composables/useStorefrontOpsWorkspace.js';

const ordersPath = '/storefront-ops-bridge/admin/orders';
const orderPath = (id) => `${ordersPath}/${id}`;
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
  workspace.storefrontOpsViewProps.value.orderState.loaded = true;
  return workspace;
}

test('Back remains on the list after a pending detail refresh', caseOptions, async () => {
  const detailStarted = Promise.withResolvers();
  const delayedDetail = Promise.withResolvers();
  const refreshedOrder = detailResponse('o1', 'PROCESSING');
  let detailReads = 0;
  const workspace = await createWorkspace(({ url, method }) => {
    assert.equal(method, 'GET');
    if (url === ordersPath) {
      return { data: { items: [refreshedOrder.order] } };
    }
    assert.equal(url, orderPath('o1'));
    detailReads += 1;
    if (detailReads === 2) {
      detailStarted.resolve();
      return delayedDetail.promise;
    }
    return { data: detailReads === 1 ? detailResponse('o1') : refreshedOrder };
  });
  const { closeActiveDetail, loadOrders, orderState, selectOrder } = workspace.storefrontOpsViewProps.value;
  await selectOrder('o1');
  assert.equal(orderState.detail.order.id, 'o1');

  const refresh = loadOrders();
  await detailStarted.promise;
  closeActiveDetail();
  delayedDetail.resolve({ data: refreshedOrder });
  await refresh;

  assert.equal(orderState.selectedId, '');
  assert.equal(orderState.detail, null);
  assert.equal(orderState.items[0].status, 'PROCESSING');
  await selectOrder('o1');
  assert.equal(orderState.selectedId, 'o1');
  assert.equal(orderState.detail.order.status, 'PROCESSING');
});

test('Status saves and refreshes the list if Back is pressed before the response', caseOptions, async () => {
  const statusStarted = Promise.withResolvers();
  const delayedStatus = Promise.withResolvers();
  const updated = detailResponse('o1', 'PROCESSING');
  const calls = [];
  const workspace = await createWorkspace(({ url, method, data }) => {
    calls.push({ url, method });
    if (url === `${orderPath('o1')}/status`) {
      statusStarted.resolve(data);
      return delayedStatus.promise;
    }
    if (url === ordersPath) {
      return { data: { items: [updated.order] } };
    }
    assert.equal(url, orderPath('o1'));
    return { data: detailResponse('o1') };
  });
  const { closeActiveDetail, orderState, selectOrder, submitOrderStatus } = workspace.storefrontOpsViewProps.value;
  await selectOrder('o1');
  orderState.nextStatus = 'PROCESSING';
  orderState.note = 'customer notified';

  const submit = submitOrderStatus();
  assert.deepEqual(await statusStarted.promise, { status: 'PROCESSING', note: 'customer notified' });
  closeActiveDetail();
  delayedStatus.resolve({ data: updated });
  await submit;

  assert.deepEqual(calls, [
    { url: orderPath('o1'), method: 'GET' },
    { url: `${orderPath('o1')}/status`, method: 'POST' },
    { url: ordersPath, method: 'GET' },
  ]);
  assert.equal(orderState.items[0].status, 'PROCESSING');
  assert.equal(orderState.selectedId, '');
  assert.equal(orderState.detail, null);
  assert.equal(orderState.nextStatus, '');
  assert.equal(orderState.note, '');
  assert.equal(workspace.pageNotice.type, 'success');
  assert.equal(workspace.pageNotice.text, 'Статус заказа обновлён.');
});

for (const { next, close } of [{ next: 'b', close: false }, { next: 'a', close: true }]) {
  const scenario = close ? 'close and reopen the same order' : 'select a different order';
  test(`An earlier detail response cannot overwrite state after operators ${scenario}`, caseOptions, async () => {
    const firstStarted = Promise.withResolvers();
    const delayedDetail = Promise.withResolvers();
    const calls = [];
    const workspace = await createWorkspace(({ url, method }) => {
      calls.push(url);
      assert.equal(method, 'GET');
      if (calls.length === 1) {
        assert.equal(url, orderPath('a'));
        firstStarted.resolve();
        return delayedDetail.promise;
      }
      assert.equal(url, orderPath(next));
      return { data: detailResponse(next, 'PROCESSING') };
    });
    const { closeActiveDetail, orderState, selectOrder } = workspace.storefrontOpsViewProps.value;
    const first = selectOrder('a');
    await firstStarted.promise;
    if (close) closeActiveDetail();
    await selectOrder(next);
    assert.equal(orderState.detail.order.status, 'PROCESSING');

    delayedDetail.resolve({ data: detailResponse('a') });
    await first;

    assert.deepEqual(calls, [orderPath('a'), orderPath(next)]);
    assert.equal(orderState.selectedId, next);
    assert.equal(orderState.detail.order.id, next);
    assert.equal(orderState.detail.order.status, 'PROCESSING');
  });
}

for (const reopenReadIsPending of [false, true]) {
  const readState = reopenReadIsPending ? 'pre-save detail is still loading' : 'pre-save detail is visible';
  test(`Reopened order shows the saved status when ${readState}`, caseOptions, async () => {
    const detailStarted = Promise.withResolvers();
    const detailGate = Promise.withResolvers();
    const statusStarted = Promise.withResolvers();
    const statusGate = Promise.withResolvers();
    const committed = detailResponse('a', 'PROCESSING');
    let detailReads = 0;
    let statusCommitted = false;
    const workspace = await createWorkspace(({ url, method, data }) => {
      if (url === ordersPath) {
        assert.equal(method, 'GET');
        return { data: { items: [committed.order] } };
      }
      if (url === `${orderPath('a')}/status`) {
        assert.equal(method, 'POST');
        statusStarted.resolve(data);
        return statusGate.promise.then(() => {
          statusCommitted = true;
          return { data: committed };
        });
      }
      assert.equal(url, orderPath('a'));
      assert.equal(method, 'GET');
      detailReads += 1;
      if (detailReads === 2) {
        detailStarted.resolve();
        if (reopenReadIsPending) return detailGate.promise;
      }
      return { data: statusCommitted ? committed : detailResponse('a') };
    });
    const { closeActiveDetail, orderState, selectOrder, submitOrderStatus } = workspace.storefrontOpsViewProps.value;
    await selectOrder('a');
    orderState.nextStatus = 'PROCESSING';
    orderState.note = 'customer notified';

    const submit = submitOrderStatus();
    assert.deepEqual(await statusStarted.promise, { status: 'PROCESSING', note: 'customer notified' });
    closeActiveDetail();
    const reopen = selectOrder('a');
    await detailStarted.promise;
    if (!reopenReadIsPending) {
      await reopen;
      assert.equal(orderState.detail.order.status, 'PENDING');
      orderState.nextStatus = 'SHIPPED';
      orderState.note = 'second note';
    }

    statusGate.resolve();
    await submit;
    assert.equal(orderState.items[0].status, 'PROCESSING');
    assert.equal(orderState.detail?.order?.status, 'PROCESSING');

    if (reopenReadIsPending) {
      detailGate.resolve({ data: detailResponse('a') });
      await reopen;
      assert.equal(orderState.nextStatus, 'PROCESSING');
    } else {
      assert.equal(orderState.nextStatus, 'SHIPPED');
      assert.equal(orderState.note, 'second note');
    }
    assert.equal(orderState.selectedId, 'a');
    assert.equal(orderState.detail.order.status, 'PROCESSING');
  });
}

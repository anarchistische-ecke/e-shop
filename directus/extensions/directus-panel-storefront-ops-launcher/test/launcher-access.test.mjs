import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAccessProfile, getVisibleTabs } from '../src/launcher-access.js';

const MANAGER_DEFAULT_ID = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10006';
const FALLBACK_ID = '4c4cc8d0-9b7f-4d56-84d2-1d64f5f10007';

function visibleFor(user) {
  return getVisibleTabs({ loaded: true, ...normalizeAccessProfile(user) });
}

function ids(tabs) {
  return tabs.map((tab) => (tab.id));
}

test('manager custom role sees orders and analytics only', () => {
  const user = {
    roleKind: 'manager',
    role: { id: 'custom-role', name: 'Custom Studio Role' },
    features: { legacyHomeEnabled: true },
  };

  assert.deepEqual(ids(visibleFor(user)), ['orders', 'analytics']);
});

test('default fallback role sees only orders', () => {
  const user = { role: FALLBACK_ID };

  assert.deepEqual(ids(visibleFor(user)), ['orders']);
});

test('content via top-level roleKind with enabled flag puts Products first and Home last', () => {
  const user = {
    roleKind: 'content',
    features: { legacyHomeEnabled: true },
  };

  const result = ids(visibleFor(user));
  assert.equal(result[0], 'products');
  assert.equal(result[result.length - 1], 'home');
  assert.ok(!result.slice(1, -1).includes('home'));
});

test('content via nested role.kind with enabled flag puts Products first and Home last', () => {
  const user = {
    role: { kind: 'content' },
    features: { legacyHomeEnabled: true },
  };

  const result = ids(visibleFor(user));
  assert.equal(result[0], 'products');
  assert.equal(result[result.length - 1], 'home');
});

test('content with disabled flag has no Home', () => {
  const user = {
    roleKind: 'content',
    features: { legacyHomeEnabled: false },
  };

  const result = ids(visibleFor(user));
  assert.equal(result[0], 'products');
  assert.ok(!result.includes('home'));
});

test('content with absent flag has no Home', () => {
  const user = {
    role: { kind: 'content' },
  };

  const result = ids(visibleFor(user));
  assert.equal(result[0], 'products');
  assert.ok(!result.includes('home'));
});

test('explicit unknown with recognized default manager id hides all tabs', () => {
  const user = {
    roleKind: 'unknown',
    role: { id: MANAGER_DEFAULT_ID },
  };

  assert.deepEqual(ids(visibleFor(user)), []);
});

test('not loaded hides tabs', () => {
  const user = {
    roleKind: 'manager',
    role: { id: 'custom-role', name: 'Custom Studio Role' },
  };

  assert.deepEqual(ids(getVisibleTabs({ loaded: false, ...normalizeAccessProfile(user) })), []);
});

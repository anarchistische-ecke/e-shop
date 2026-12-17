import { test } from 'node:test';
import assert from 'node:assert/strict';
import { datePreset, dateBounds } from '../src/order-filters.js';

const now = new Date(2024, 0, 2, 15, 30);

test('datePreset returns local ranges and clears on unknown', () => {
  assert.deepEqual(datePreset('today', now), { from: '2024-01-02', to: '2024-01-02' });
  assert.deepEqual(datePreset('yesterday', now), { from: '2024-01-01', to: '2024-01-01' });
  assert.deepEqual(datePreset('week', now), { from: '2023-12-27', to: '2024-01-02' });
  assert.deepEqual(datePreset('month', now), { from: '2024-01-01', to: '2024-01-02' });
  assert.deepEqual(datePreset('bogus', now), { from: '', to: '' });
  assert.deepEqual(datePreset(undefined, now), { from: '', to: '' });
});

test('datePreset handles month start and leap day', () => {
  const first = new Date(2024, 0, 1, 0, 0);
  assert.deepEqual(datePreset('yesterday', first), { from: '2023-12-31', to: '2023-12-31' });
  assert.deepEqual(datePreset('week', first), { from: '2023-12-26', to: '2024-01-01' });
  assert.deepEqual(datePreset('month', first), { from: '2024-01-01', to: '2024-01-01' });
  const leap = new Date(2024, 1, 29, 9, 0);
  assert.deepEqual(datePreset('today', leap), { from: '2024-02-29', to: '2024-02-29' });
  assert.deepEqual(datePreset('month', leap), { from: '2024-02-01', to: '2024-02-29' });
});

test('dateBounds returns local start/end as UTC ISO', () => {
  const from = new Date(2024, 1, 29, 0, 0, 0, 0);
  const to = new Date(2024, 1, 29, 23, 59, 59, 999);
  assert.deepEqual(dateBounds('2024-02-29', '2024-02-29'), { from: from.toISOString(), to: to.toISOString() });
  assert.deepEqual(dateBounds('2024-02-29'), { from: from.toISOString(), to: null });
  assert.deepEqual(dateBounds(undefined, '2024-03-01'), { from: null, to: new Date(2024, 2, 1, 23, 59, 59, 999).toISOString() });
  assert.deepEqual(dateBounds(), { from: null, to: null });
  assert.throws(() => dateBounds('2024-02-30'), RangeError);
  assert.throws(() => dateBounds('2023-02-29'), RangeError);
  assert.throws(() => dateBounds('not-a-date'), RangeError);
  assert.throws(() => dateBounds('2024-03-01', '2024-02-29'), RangeError);
});

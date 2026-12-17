export const ORDER_LABELS = {
  PENDING: 'Ожидает оплаты',
  PAID: 'Оплачен',
  PROCESSING: 'В обработке',
  READY_FOR_PICKUP: 'Готов к выдаче',
  SHIPPED: 'Отгружен',
  DELIVERED: 'Доставлен',
  RECEIVED: 'Получен',
  CANCELLED: 'Отменен',
  REFUNDED: 'Возвращен',
};

export const emptyFilters = () => ({ query: '', status: '', manager: '', archived: 'all', from: '', to: '' });

export function readFilters(state) {
  return Object.fromEntries(Object.keys(emptyFilters()).map(key => [key, state[key]]));
}

export function managerOptions(items) {
  const options = new Map();
  for (const item of items) {
    const { managerDirectusUserId: id, managerEmail: email, managerSubject: subject } = item;
    if (!id && !email && !subject) continue;
    const value = id ? 'id:' + id : email ? 'email:' + email : 'subject:' + subject;
    options.set(value, email || subject || 'Менеджер №' + id.slice(-8));
  }
  return Array.from(options, ([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ru'));
}

function localDate(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0')).join('-');
}

export function datePreset(key, now = new Date()) {
  const start = new Date(now);
  const end = new Date(now);
  switch (key) {
    case 'today': break;
    case 'yesterday':
      start.setDate(start.getDate() - 1);
      end.setDate(end.getDate() - 1);
      break;
    case 'week': start.setDate(start.getDate() - 6); break;
    case 'month': start.setDate(1); break;
    default: return { from: '', to: '' };
  }
  return { from: localDate(start), to: localDate(end) };
}

function boundary(value, end) {
  if (!value) return null;
  const date = new Date(value + 'T00:00:00');
  if (localDate(date) !== value) throw new RangeError('Проверьте дату заказа.');
  if (end) date.setHours(23, 59, 59, 999);
  return date.toISOString();
}

export function dateBounds(from, to) {
  const range = { from: boundary(from, false), to: boundary(to, true) };
  if (range.from && range.to && range.from > range.to) {
    throw new RangeError('Начало периода позже его окончания.');
  }
  return range;
}

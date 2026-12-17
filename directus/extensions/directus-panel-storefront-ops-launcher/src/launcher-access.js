import {
  canAccessStorefrontOpsTab,
  resolveStorefrontOpsRoleKind,
} from '../../storefront-ops-access-policy.js';

const tabs = [
  { id: 'products', label: 'Товары', description: 'Карточки товаров, варианты, медиа, оверлеи' },
  { id: 'categories', label: 'Категории', description: 'Дерево категорий, изображение и оверлей' },
  { id: 'brands', label: 'Бренды', description: 'Справочник брендов и связанный ассортимент' },
  { id: 'inventory', label: 'Остатки', description: 'SKU, корректировки остатков и идемпотентность' },
  { id: 'orders', label: 'Заказы', description: 'Фильтры, статус, история и очередь оплаты' },
  { id: 'imports', label: 'Импорт', description: 'Dry-run, проверка строк и история загрузок' },
  { id: 'promotions', label: 'Акции', description: 'Скидки, sale price и промокоды' },
  { id: 'tax', label: 'Налоги', description: 'СНО, НДС и активный налоговый режим' },
  { id: 'analytics', label: 'Аналитика', description: 'Менеджеры, ссылки оплаты и комиссия' },
  { id: 'alerts', label: 'Алерты', description: 'Низкие остатки и глобальный порог' },
  { id: 'home', label: 'Главная', description: 'Резервный редактор главной страницы' },
];

export function normalizeAccessProfile(user) {
  const role = user?.role || '';
  const roleIsObject = role && typeof role === 'object';
  return {
    roleId: roleIsObject ? role.id || '' : role,
    roleName: roleIsObject ? role.name || '' : '',
    roleAdminAccess: Boolean(roleIsObject && (role.admin_access || role.adminAccess)),
    roleKind: user?.roleKind || user?.role_kind || (roleIsObject ? role.kind || '' : ''),
    previewBaseUrl: user?.preview?.baseUrl || user?.preview?.base_url || user?.storefrontPreviewBaseUrl || '',
    legacyHomeEnabled: Boolean(user?.features?.legacyHomeEnabled ?? user?.features?.legacy_home_enabled),
  };
}

export function getVisibleTabs(state) {
  if (!state.loaded) return [];

  const roleKind = resolveStorefrontOpsRoleKind(state);
  return tabs.filter((tab) =>
    (tab.id !== 'home' || state.legacyHomeEnabled) && canAccessStorefrontOpsTab(tab.id, roleKind, tabs)
  );
}

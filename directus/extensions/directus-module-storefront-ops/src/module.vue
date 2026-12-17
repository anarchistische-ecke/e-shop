<template>
  <private-view class="workspace-view" title="Управление витриной">
    <template #actions>
      <v-button
        class="workspace-header-action"
        secondary
        icon
        title="Копировать ссылку"
        @click="copyCurrentLink"
        :disabled="isRefreshing"
      >
        <v-icon name="link" aria-hidden="true" />
        <span class="workspace-header-action-label">Копировать ссылку</span>
      </v-button>
      <v-button
        class="workspace-header-action"
        secondary
        icon
        title="Обновить"
        @click="refreshCurrentTab"
        :loading="isRefreshing"
      >
        <v-icon name="refresh" aria-hidden="true" />
        <span class="workspace-header-action-label">Обновить</span>
      </v-button>
    </template>

    <div class="workspace storefront-ops">
      <div v-if="visibleTabs.length" class="storefront-nav">
        <nav class="storefront-nav-desktop" aria-label="Разделы управления витриной">
          <button
            v-for="tab in visibleTabs"
            :key="tab.id"
            type="button"
            class="storefront-nav-button"
            :class="{ active: activeTab === tab.id }"
            :aria-current="activeTab === tab.id ? 'page' : undefined"
            @click="handleDesktopTabClick(tab.id)"
          >
            {{ tab.label }}
          </button>
        </nav>
        <label class="storefront-nav-mobile">
          <span class="storefront-nav-mobile-label">Раздел</span>
          <select
            class="storefront-nav-select"
            aria-label="Раздел управления витриной"
            :value="activeTab"
            @change="handleMobileTabChange"
          >
            <option
              v-for="tab in visibleTabs"
              :key="tab.id"
              :value="tab.id"
            >
              {{ tab.label }}
            </option>
          </select>
        </label>
      </div>

      <p
        v-if="accessState.loaded && managerAnalyticsNotice"
        class="manager-helper-text"
      >
        {{ managerAnalyticsNotice }}
      </p>

      <div v-if="pageError" class="status-banner status-banner-error">
        <div class="status-banner-copy" role="alert">
          <strong>Ошибка</strong>
          <span>{{ pageError }}</span>
        </div>
        <button class="status-banner-close" type="button" aria-label="Закрыть уведомление" @click="clearMessages">
          <v-icon name="close" />
        </button>
      </div>
      <div
        v-else-if="pageNotice.text"
        class="status-banner"
        :class="pageNotice.type === 'success' ? 'status-banner-success' : 'status-banner-info'"
      >
        <div class="status-banner-copy" role="status">
          <strong>{{ pageNotice.type === 'success' ? 'Готово' : 'Информация' }}</strong>
          <span>{{ pageNotice.text }}</span>
        </div>
        <button class="status-banner-close" type="button" aria-label="Закрыть уведомление" @click="clearMessages">
          <v-icon name="close" />
        </button>
      </div>

      <div v-if="accessState.loaded && !visibleTabs.length" class="empty-state">
        <strong>Нет доступных разделов</strong>
        <span>Проверьте роль пользователя в Directus и Keycloak.</span>
      </div>

      <StorefrontOpsActiveTab
        v-else
        :component="activeTabComponent"
        :view-props="storefrontOpsViewProps"
      />
    </div>
  </private-view>
</template>

<script setup>
import './storefront-ops.css';
import StorefrontOpsActiveTab from './components/StorefrontOpsActiveTab.js';
import AlertsTab from './components/tabs/AlertsTab.vue';
import AnalyticsTab from './components/tabs/AnalyticsTab.vue';
import BrandsTab from './components/tabs/BrandsTab.vue';
import CategoriesTab from './components/tabs/CategoriesTab.vue';
import HomeTab from './components/tabs/HomeTab.vue';
import ImportsTab from './components/tabs/ImportsTab.vue';
import InventoryTab from './components/tabs/InventoryTab.vue';
import OrdersTab from './components/tabs/OrdersTab.vue';
import ProductsTab from './components/tabs/ProductsTab.vue';
import PromotionsTab from './components/tabs/PromotionsTab.vue';
import TaxTab from './components/tabs/TaxTab.vue';
import { useStorefrontOpsWorkspace } from './composables/useStorefrontOpsWorkspace.js';

const tabComponents = {
  home: HomeTab,
  products: ProductsTab,
  categories: CategoriesTab,
  brands: BrandsTab,
  inventory: InventoryTab,
  orders: OrdersTab,
  imports: ImportsTab,
  promotions: PromotionsTab,
  tax: TaxTab,
  analytics: AnalyticsTab,
  alerts: AlertsTab,
};

const {
  copyCurrentLink,
  refreshCurrentTab,
  isRefreshing,
  visibleTabs,
  activeTab,
  setActiveTab,
  accessState,
  managerAnalyticsNotice,
  pageError,
  pageNotice,
  clearMessages,
  activeTabComponent,
  storefrontOpsViewProps,
} = useStorefrontOpsWorkspace(tabComponents);

function handleDesktopTabClick(tabId) {
  if (activeTab.value === tabId) {
    return;
  }
  setActiveTab(tabId);
}

function handleMobileTabChange(event) {
  setActiveTab(event.currentTarget.value);
  event.currentTarget.value = activeTab.value;
}
</script>

<style scoped>
.workspace-header-action {
  --v-button-height: 44px;
  --v-button-width: 44px;
}

.workspace-header-action-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.storefront-nav {
  flex-shrink: 0;
}

.storefront-nav-desktop {
  display: flex;
  flex-wrap: wrap;
  gap: var(--theme--spacing--2, 8px);
}

.storefront-nav-button {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--theme--border-color);
  border-radius: var(--theme--border-radius, 6px);
  background: var(--theme--background-subdued);
  color: var(--theme--foreground-normal);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}

.storefront-nav-button.active {
  background: var(--theme--primary);
  color: #fff;
  font-weight: 700;
  border-color: var(--theme--primary);
}

.storefront-nav-button:focus-visible,
.storefront-nav-select:focus-visible {
  outline: 2px solid var(--theme--primary);
  outline-offset: 2px;
}

.storefront-nav-mobile {
  display: none;
  flex-direction: column;
  gap: var(--theme--spacing--1, 4px);
}

.storefront-nav-mobile-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--theme--foreground-normal);
}

.storefront-nav-select {
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--theme--border-color);
  border-radius: var(--theme--border-radius, 6px);
  background: var(--theme--background-subdued);
  color: var(--theme--foreground-normal);
  font: inherit;
}

@media (max-width: 1023px) {
  .storefront-nav-desktop {
    display: none;
  }

  .storefront-nav-mobile {
    display: flex;
  }

  .storefront-nav-select {
    font-size: 16px;
  }
}

.manager-helper-text {
  margin: 0;
  color: var(--theme--foreground-normal);
}

</style>

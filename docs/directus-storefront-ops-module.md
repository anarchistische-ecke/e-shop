# Directus Storefront Ops Module

Storefront Ops is a production back-office application embedded in Directus Studio. Treat it as an operational admin surface, not as lightweight CMS configuration.

## Ownership

- Directus owns editorial content: pages, sections, navigation, banners, overlays, curated collections, FAQ, posts, legal documents, and site settings.
- The backend owns commerce records: products, categories, brands, variants, inventory, orders, payments, promotions, tax, and analytics.
- Storefront Ops may edit backend-owned records only through the `/storefront-ops-bridge` endpoint and the backend `/internal/directus/*` bridge controllers.

## Access Policy

The shared JavaScript access policy lives in `directus/extensions/storefront-ops-access-policy.js` and is consumed by:

- `directus-endpoint-storefront-ops`
- `directus-module-storefront-ops`
- `directus-panel-storefront-ops-launcher`

The backend enforces the same role boundary with `DirectusStorefrontOpsRolePolicy`. Directus-side checks are for user experience and early rejection; backend checks are the authority for bridge writes.

The backend reads the same `DIRECTUS_STOREFRONT_OPS_*_ROLE_IDS` environment variables as the Directus endpoint unless an `app.directus.roles.*` Spring property explicitly overrides them.

## Module Structure

The module remains the embedded Directus back-office shell, but shared concerns should live outside `module.vue`:

- `src/storefront-ops-tabs.js` owns tab/domain metadata, master-detail classification, and navigation/loading state shapes.
- `src/composables/storefrontOpsApi.js` owns Directus and bridge request shaping.
- `src/composables/useOrders.js` owns list and detail reads, order drafts and order actions.
- `src/order-filters.js` and `src/components/OrderFilters.vue` handle the calendar, manager options and filter controls.
- `src/composables/useCatalogue.js` handles product, category and brand reads and ignores superseded responses.
- `src/composables/useHomeEditor.js` owns the optional legacy homepage and collection editor.
- `src/composables/usePromotionsAndTax.js` handles offers, promo codes and tax settings.
- `src/storefront-ops-formatters.js` owns shared formatting, filtering, parameter, money/date, and payload-normalization helpers.
- `directus/extensions/storefront-ops-preview.js` owns storefront preview URL construction.

Domain shell components live under `src/components/tabs/`. Keep API calls, cache invalidation, dirty-state decisions, and route persistence in the parent module or composables; tab components should receive existing state/forms and callbacks as props.

## Finding orders and catalogue records

In **Заказы**, enter an order ID, email or order token. Open **Фильтры** to select one or more statuses, a manager, an archive mode (administrators only), or a date range. Either **Найти** or **Применить фильтры** submits the whole form. An order can match any of the selected statuses and must match every other active condition. The list shows applied filters as removable buttons. **Сбросить** clears search and filters even when the list is empty. If a request fails, the last successful results and applied filters stay together.

The manager choices come from the orders visible to the current role. **Мои заказы** matches the signed-in operator. **Не назначен** matches orders without any manager identity. Dates use the browser’s local calendar through the end of the selected day. **7 дней** includes today. **Этот месяц** runs from the first of the month through today.

In **Товары** and **Категории**, search runs against the full catalogue. Each page holds up to 120 matches. Changing the search returns to page one. Search and paging keep the open editor intact. Refreshing an edited record requires confirming that its unsaved changes can be discarded.

Deploy the API and module together, with the API first if releases are staggered. The workspace list endpoints accept `q`, `offset` and `limit` and return the matching `total` before pagination. Order queries use comma-separated status codes, `__mine__`, `__unassigned__` or a manager identity prefixed with `id:`, `email:` or `subject:`. Existing unprefixed manager searches use substring matching.

## Storefront links and draft preview

Storefront Ops reads `STOREFRONT_OPS_PREVIEW_BASE_URL` from the endpoint access profile. In Products and Categories, **Открыть на витрине** opens the canonical public page in a new tab. That page renders published overlays. The optional legacy Home panel also opens its canonical storefront page. These links retain the `cmsPreview=1` query marker.

Native Directus Live Preview establishes an authenticated session for pages, campaigns, and banners. The signed session and its item-level access check control access to those drafts.

## Cache Invalidation

Storefront Ops invalidates backend CMS cache after saving homepage content and curated collections. The backend now treats Redis invalidation failures as recoverable: it logs the failure and returns `deletedKeys=0` instead of failing the editorial save path.

## Dependency Hygiene

The extension packages use `@directus/extensions-sdk@17.1.4`, the latest compatible Directus 11 SDK version used during this hardening pass. Safe `npm audit fix` updates remove the resolved `lodash-es` and XML parser/builder advisories, but npm still reports upstream Directus SDK transitive findings through `axios@1.15.0` and `unhead@1.11.20`. Do not run `npm audit fix --force`: npm proposes `@directus/extensions-sdk@10.1.0`, which is a breaking downgrade for the Directus 11 extension host.

The build may still surface the SDK-owned Vite/esbuild peer mismatch (`vite@8.0.8` expects `esbuild@^0.27 || ^0.28`, while the SDK pins `esbuild@0.26.0`). Remove this note after a newer compatible `@directus/extensions-sdk` resolves both the remaining audit findings and the peer mismatch.

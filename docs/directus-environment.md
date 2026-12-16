# Directus Environment Contract

The backend now exposes a CMS facade under `/content/*` and consumes published Directus content through the server-side Directus client module.

For local development, the Directus compose stack now lives at `eshop/directus/docker-compose.yml` with its own local-only env file at `eshop/directus/.env`.

The database isolation decision for production is documented in [directus-db-isolation-decision.md](./directus-db-isolation-decision.md).
The content governance baseline for Directus roles, policies, and public-read rules is documented in [directus-content-governance.md](./directus-content-governance.md).
The editor onboarding and Keycloak role-mapping process is documented in [directus-editor-onboarding.md](./directus-editor-onboarding.md).
The editorial workflow and approval process are documented in [directus-editorial-workflow.md](./directus-editorial-workflow.md).
The approved CMS collection design is documented in [directus-content-model.md](./directus-content-model.md).
The schema versioning workflow is documented in [directus-schema-versioning.md](./directus-schema-versioning.md).
The initial content import workflow is documented in [directus-content-migration.md](./directus-content-migration.md).
The storefront/backend integration choice is documented in [directus-integration-pattern-decision.md](./directus-integration-pattern-decision.md).
The backend CMS cache strategy is documented in [directus-content-cache.md](./directus-content-cache.md).
The staging/production Directus deploy path is documented in [directus-deployment.md](./directus-deployment.md).
The current one-VM production-only bring-up procedure is documented in [single-vm-production-bringup.md](./single-vm-production-bringup.md).
The operational restart/restore/rollback procedures are documented in [directus-operations-runbook.md](./directus-operations-runbook.md).
The rollback scope and frontend flag contract are documented in [directus-rollback-strategy.md](./directus-rollback-strategy.md).
The production go-live sequence is documented in [directus-production-cutover.md](./directus-production-cutover.md).
The metrics, alerts, dashboards, and log-search contract are documented in [directus-observability.md](./directus-observability.md).
The custom Directus back-office module contract is documented in [directus-storefront-ops-module.md](./directus-storefront-ops-module.md).
The catalogue image upload and optimization contract is documented in [catalogue-media-upload-runbook.md](./catalogue-media-upload-runbook.md).
The storefront conversion and server-confirmed purchase tracking contract is documented in [yandex-metrika-operations.md](./yandex-metrika-operations.md).

## Planned Environment Variables

| Variable | Scope | Example | Notes |
| --- | --- | --- | --- |
| `DIRECTUS_BASE_URL` | backend | `http://localhost:8055` | Base URL for the Directus instance the backend should call. |
| `DIRECTUS_PUBLIC_URL` | backend + Directus | `https://cms.example.com` | Browser-reachable origin for published-media and native Studio asset URLs. If `DIRECTUS_BASE_URL` is private, this must still be browser-reachable. |
| `DIRECTUS_STATIC_TOKEN` | backend | unset in repo | Scoped, server-side token for published CMS reads and media metadata enrichment (`/files` width/height/type lookup). It has no Directus app access and no draft access. Keep it in local/prod env only. Never commit it. |
| `DIRECTUS_PREVIEW_TOKEN` | backend | unset in repo | Separate scoped, server-side token for draft/content-version reads after a signed preview claim is validated. It has no Directus app access and is never exposed to browser code. Never reuse the published reader token. |
| `CMS_PREVIEW_SECRET` | backend + Directus | unset in repo | HMAC secret for short-lived preview claims. Use at least 32 random characters and keep the same value in Directus and backend secrets. |
| `DIRECTUS_BRIDGE_TOKEN` | backend + Directus | unset in repo | Shared secret used by the Directus operator extensions when they call `/internal/directus/catalogue/**`. Keep it in env/secret storage only. |
| `CATALOGUE_MEDIA_UPLOAD_ENABLED` | backend | `false` | Environment default for creating new direct-to-storage upload batches. Keep false during deployment; the Redis feature override can enable it after smoke checks. |
| `CATALOGUE_MEDIA_PROCESSOR_ENABLED` | backend | `true` | Keeps queued optimization work running even when creation of new uploads is disabled. |
| `CATALOGUE_MEDIA_MAX_FILE_SIZE` | backend | `100MB` | Maximum accepted original size. |
| `CATALOGUE_MEDIA_MAX_PIXELS` | backend | `100000000` | Decoded pixel safety limit enforced by Sharp/libvips. |
| `MEDIA_DERIVATIVES_BUCKET` | backend | `yug-postel-image-derivative` | Private write target for optimized derivatives. Must differ from the originals bucket. |
| `MEDIA_DERIVATIVES_PUBLIC_BASE_URL` | backend | `https://img.yug-postel.ru` | Public CDN origin emitted in storefront media responses. |
| `CONTENT_SECURITY_POLICY_DIRECTIVES__CONNECT_SRC` | Directus | deployment-specific | Must allow the signed Object Storage PUT origin in addition to the existing API/WebSocket origins. |
| `DIRECTUS_CACHE_TTL` | backend | `PT5M` | Optional Redis TTL for CMS facade responses. Defaults to 5 minutes. Set `PT0S` to disable the cache. |
| `DIRECTUS_CACHE_STALE_TTL` | backend | `PT1H` | Optional stale published-content fallback TTL. If the active cache entry expires and Directus is unavailable, the backend can still serve the last good payload until this window expires. Set `PT0S` to disable the stale tier. |
| `DIRECTUS_CACHE_KEY_PREFIX` | backend | `cms:content` | Redis key prefix for backend CMS cache entries. |
| `DIRECTUS_RESPONSE_CACHE_MAX_AGE` | backend | `PT1M` | Public `Cache-Control: max-age` for published `/content/*` responses. This is for browser/intermediary caching, separate from the Redis TTL. |
| `DIRECTUS_RESPONSE_CACHE_STALE_WHILE_REVALIDATE` | backend | `PT5M` | Public `Cache-Control: stale-while-revalidate` for published `/content/*` responses. |
| `DIRECTUS_RESPONSE_CACHE_STALE_IF_ERROR` | backend | `PT1H` | Public `Cache-Control: stale-if-error` for published `/content/*` responses. |
| `DIRECTUS_CONNECT_TIMEOUT` | backend | `PT3S` | Optional Directus connect timeout. Defaults to 3 seconds. |
| `DIRECTUS_READ_TIMEOUT` | backend | `PT5S` | Optional Directus read timeout. Defaults to 5 seconds. |
| `SPRING_MAIL_HOST` | backend | `smtp.example.com` | SMTP relay host for transactional notifications. Required when `NOTIFICATIONS_ENABLED=true` outside local test stubs. |
| `SPRING_MAIL_PORT` | backend | `587` | SMTP relay port. Use the value required by the chosen provider. |
| `SPRING_MAIL_USERNAME` | backend | unset in repo | SMTP username or API-login value. Keep in secret storage. |
| `SPRING_MAIL_PASSWORD` | backend | unset in repo | SMTP password or API key. Keep in secret storage. |
| `SPRING_MAIL_PROPERTIES_MAIL_SMTP_AUTH` | backend | `true` | Enables SMTP AUTH for providers that require it. |
| `SPRING_MAIL_PROPERTIES_MAIL_SMTP_STARTTLS_ENABLE` | backend | `true` | Enables STARTTLS on port 587. |
| `MAIL_FROM` | backend | `no-reply@example.com` | Verified sender used in transactional notification From headers. |
| `MAIL_REPLY_TO` | backend | `support@example.com` | Optional Reply-To for customer replies. |
| `NOTIFICATIONS_ENABLED` | backend | `true` | Master switch for dispatching transactional notifications. Enqueued rows remain in the outbox when disabled. |
| `NOTIFICATIONS_DISPATCHER_ENABLED` | backend | `true` | Enables the scheduled outbox dispatcher. Tests may call `NotificationDispatcher.dispatchDue()` directly. |
| `NOTIFICATIONS_MAX_ATTEMPTS` | backend | `3` | Maximum SMTP attempts before an outbox row remains `FAILED`. |
| `NOTIFICATIONS_RETRY_DELAY` | backend | `5m` | Delay before retrying a failed notification. |
| `NOTIFICATIONS_BATCH_SIZE` | backend | `20` | Maximum due outbox rows processed per dispatcher tick. |
| `NOTIFICATIONS_DISPATCHER_FIXED_DELAY_MS` | backend | `30000` | Scheduler delay between dispatcher runs. |
| `YANDEX_METRIKA_ENABLED` | backend | `true` | Enables the backend Metrica integration. This alone does not upload server-confirmed conversions. |
| `YANDEX_METRIKA_COUNTER_ID` | backend | `109831177` | Counter that receives offline conversions. |
| `YANDEX_METRIKA_OAUTH_TOKEN` | backend secret | unset in repo | OAuth token with permission to upload offline conversions to the configured counter. Never commit it. |
| `YANDEX_METRIKA_OFFLINE_IMPORT_ENABLED` | backend | `true` | Enables upload of queued `order_created`, `purchase_paid`, cancellation, and refund events. Startup fails if the counter or OAuth token is missing. |
| `YANDEX_METRIKA_DISPATCHER_ENABLED` | backend | `true` | Runs the scheduled conversion outbox dispatcher. |
| `NOTIFICATIONS_TRACKING_URL_CDEK` | backend | `https://www.cdek.ru/ru/tracking?order_id={trackingNumber}` | Carrier-specific tracking URL template for NTF-02. |
| `NOTIFICATIONS_TRACKING_URL_POCHTA` | backend | `https://www.pochta.ru/tracking#{trackingNumber}` | Carrier-specific tracking URL template for NTF-02. |
| `NOTIFICATIONS_TRACKING_URL_BOXBERRY` | backend | `https://boxberry.ru/tracking-page?id={trackingNumber}` | Carrier-specific tracking URL template for NTF-02. |

## Local Directus Compose Variables

These are used only by the local Directus stack:

| Variable | Example | Notes |
| --- | --- | --- |
| `DIRECTUS_VERSION` | `11.17.2` | Pinned current Directus image tag for local development. |
| `DIRECTUS_KEY` | `local-directus-key-please-change-if-needed` | Required by Directus. Safe as a local default, but keep production values out of git. |
| `DIRECTUS_SECRET` | `local-directus-secret-please-change-if-needed` | Required by Directus. Safe as a local default, but keep production values out of git. |
| `DIRECTUS_ADMIN_EMAIL` | `directus-admin@example.com` | Break-glass Directus local admin created on first boot. Keep it distinct from Keycloak editor/admin users. |
| `DIRECTUS_ADMIN_PASSWORD` | `Admin123!` | Used on first boot. Rotate locally by rebuilding volumes if needed. |
| `DIRECTUS_PUBLIC_URL` | `http://localhost:8055` | Local Studio/API URL. |
| `DIRECTUS_IP_TRUST_PROXY` | `true` | Lets Directus honor the reverse-proxy scheme/host headers when it sits behind nginx in staging/production. |
| `DIRECTUS_DEFAULT_LANGUAGE` | `ru-RU` | Project default language for Directus Studio and fallback language for newly provisioned local users. |
| `DIRECTUS_SCHEMA_ADMIN_TOKEN` | unset in repo | Optional static token used by schema snapshot/apply/check scripts. When set, it is preferred over admin email/password login. |
| `DIRECTUS_AUTH_DISABLE_DEFAULT` | `false` | Set to `true` when you want to hide Directus email/password login and require SSO. |
| `DIRECTUS_AUTH_KEYCLOAK_CLIENT_ID` | `directus` | Local Keycloak OIDC client ID for Directus Studio login. |
| `DIRECTUS_AUTH_KEYCLOAK_CLIENT_SECRET` | `directus-local-secret` | Local Keycloak client secret for the Directus OIDC client. |
| `DIRECTUS_AUTH_KEYCLOAK_ISSUER_URL` | `http://keycloak.lvh.me:8081/realms/cozyhome/.well-known/openid-configuration` | Shared browser/container issuer URL used by local Directus SSO. |
| `DIRECTUS_AUTH_KEYCLOAK_IDENTIFIER_KEY` | `email` | Directus external identifier source for matching or creating users. |
| `DIRECTUS_AUTH_KEYCLOAK_ALLOW_PUBLIC_REGISTRATION` | `true` | Allows Directus to auto-create SSO users on first login. |
| `DIRECTUS_AUTH_KEYCLOAK_REQUIRE_VERIFIED_EMAIL` | `true` | Rejects SSO users whose Keycloak email is not verified. |
| `DIRECTUS_AUTH_KEYCLOAK_SYNC_USER_INFO` | `true` | Syncs first name, last name, and email from Keycloak on each login. |
| `DIRECTUS_AUTH_KEYCLOAK_GROUP_CLAIM_NAME` | `groups` | Claim used for Directus role mapping. |
| `DIRECTUS_SESSION_COOKIE_TTL` | `12h` | Directus Studio app-session lifetime. Keep this short; month-scale remembered login persistence belongs to Keycloak SSO. |
| `DIRECTUS_REFRESH_TOKEN_TTL` | `7d` | Directus refresh-token lifetime. Must stay greater than `DIRECTUS_SESSION_COOKIE_TTL`. |
| `DIRECTUS_ROLE_CMS_ADMIN_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f10001` | Stable local Directus role id for CMS Administrator. |
| `DIRECTUS_ROLE_CMS_EDITOR_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f10002` | Stable local Directus role id for CMS Editor. |
| `DIRECTUS_ROLE_CMS_PUBLISHER_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f10003` | Stable local Directus role id for CMS Publisher/Reviewer. |
| `DIRECTUS_POLICY_CMS_ADMIN_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f20001` | Stable local Directus policy id for CMS Administrator. |
| `DIRECTUS_POLICY_CMS_EDITOR_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f20002` | Stable local Directus policy id for CMS Editor. |
| `DIRECTUS_POLICY_CMS_PUBLISHER_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f20003` | Stable local Directus policy id for CMS Publisher/Reviewer. |
| `DIRECTUS_ACCESS_CMS_ADMIN_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f30001` | Stable local Directus access junction id for CMS Administrator. |
| `DIRECTUS_ACCESS_CMS_EDITOR_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f30002` | Stable local Directus access junction id for CMS Editor. |
| `DIRECTUS_ACCESS_CMS_PUBLISHER_ID` | `4c4cc8d0-9b7f-4d56-84d2-1d64f5f30003` | Stable local Directus access junction id for CMS Publisher/Reviewer. |
| `DIRECTUS_CMS_CONTENT_COLLECTIONS` | `site_settings,navigation,navigation_items,...` | Allowlist of CMS-managed collections that receive editor/publisher permissions. |
| `DIRECTUS_CMS_PUBLIC_COLLECTIONS` | `site_settings,navigation,navigation_items,...` | Subset of content collections that the Directus public policy may read. |
| `DIRECTUS_CMS_STATUS_FIELD` | `status` | Required publish-state field used by governance rules. |
| `DIRECTUS_DB_DATABASE` | `directus` | Internal Postgres database name for the Directus stack. |
| `DIRECTUS_DB_USER` | `directus` | Internal Postgres user for the Directus stack. |
| `DIRECTUS_DB_PASSWORD` | `directus` | Internal Postgres password for the Directus stack. |
| `DIRECTUS_DATA_CACHE_ENABLED` | `false` | Optional Directus API output cache switch for local testing. Keep disabled locally unless you want to test the extra cache layer. |
| `DIRECTUS_DATA_CACHE_TTL` | `5m` | Directus output-cache TTL when the local data cache is enabled. |
| `DIRECTUS_DATA_CACHE_AUTO_PURGE` | `true` | Automatically purges the Directus output cache after content changes. |
| `DIRECTUS_DATA_CACHE_STORE` | `redis` | Cache driver used by Directus when output caching is enabled. |
| `DIRECTUS_DATA_CACHE_STATUS_HEADER` | `X-Directus-Cache` | Optional response header name exposing Directus cache `HIT`/`MISS` status. |
| `DIRECTUS_REDIS_URL` | `redis://cache:6379` | Redis connection string used by Directus when its output cache is enabled. |
| `DIRECTUS_STORAGE_S3_KEY` | `minioadmin` | Access key used by the local S3-compatible storage service. |
| `DIRECTUS_STORAGE_S3_SECRET` | `minioadmin123` | Secret key used by the local S3-compatible storage service. |
| `DIRECTUS_STORAGE_S3_BUCKET` | `directus` | Bucket created automatically for local Directus uploads. |
| `DIRECTUS_STORAGE_S3_REGION` | `us-east-1` | Region value used by the S3 adapter. |
| `DIRECTUS_STORAGE_S3_ENDPOINT` | `http://storage:9000` | Internal endpoint used by the Directus container to reach MinIO. |
| `DIRECTUS_STORAGE_S3_FORCE_PATH_STYLE` | `true` | Required for the local MinIO endpoint. |
| `DIRECTUS_STORAGE_PUBLIC_BASE_URL` | `http://localhost:9000/directus` | Optional raw object URL base for local bucket access. |
| `DIRECTUS_STOREFRONT_OPS_BACKEND_URL` | `http://host.docker.internal:8080` | Backend base URL used by the local Directus operator endpoint extension. |
| `DIRECTUS_STOREFRONT_OPS_PREVIEW_BASE_URL` | `http://localhost:3000` | Browser-facing storefront origin used by Storefront Ops preview buttons. |
| `DIRECTUS_STOREFRONT_OPS_ADMIN_ROLE_IDS` | `<cms-admin-role-id>` | Directus role ids or tokens treated as Storefront Ops administrators. |
| `DIRECTUS_STOREFRONT_OPS_CATALOGUE_ROLE_IDS` | `<cms-admin-role-id>,<catalogue-operator-role-id>` | Directus role ids allowed to use catalogue-management bridge routes in the operator module. |
| `DIRECTUS_STOREFRONT_OPS_INVENTORY_ROLE_IDS` | `<cms-admin-role-id>,<inventory-operator-role-id>` | Directus role ids allowed to use variant/inventory bridge routes in the operator module. |
| `DIRECTUS_STOREFRONT_OPS_MANAGER_ROLE_IDS` | `<manager-role-id>` | Directus role ids allowed to use manager order/analytics surfaces. |
| `DIRECTUS_STOREFRONT_OPS_PICKER_ROLE_IDS` | `<picker-role-id>` | Directus role ids allowed to use picker order surfaces. |
| `DIRECTUS_STOREFRONT_OPS_CONTENT_ROLE_IDS` | `<content-manager-role-id>,...` | Directus role ids allowed to use editorial/catalogue content operations. |

The helper script `scripts/dev-infra-up.sh` auto-creates `keycloak/.env` and `directus/.env` from their matching `.env.example` files when they are missing.
The helper script `scripts/dev-api-up.sh` also sources `directus/.env`, defaults `DIRECTUS_BRIDGE_TOKEN` to `local-directus-bridge-token` when it is absent locally, and maps the local Directus MinIO settings into `YANDEX_STORAGE_*` so backend-owned catalogue media uploads work in `dev` without a second storage env file on the host.

The committed Directus schema snapshot lives at `directus/schema/schema.snapshot.json`. The helper scripts are:

- `scripts/directus-schema-snapshot.sh` to export the current Directus schema into the committed snapshot file
- `scripts/directus-schema-check.sh` to detect drift between a running instance and the committed snapshot
- `scripts/directus-schema-apply.sh` to apply the committed snapshot to a running Directus instance
- `scripts/directus-content-import.sh` to upsert the initial editorial dataset from the committed seed files
- `scripts/directus-storage-smoke-test.sh` to verify upload and asset delivery through the configured Directus storage path
- `scripts/directus-content-audit.js` to fail on missing media alt fallbacks, broken asset references, and incomplete required CMS URL pairs

The helper script `scripts/dev-infra-up.sh` applies the committed schema snapshot automatically on local startup. It also rebuilds the committed Directus operator runtime extensions before the Directus container starts.

The redesigned operator workspace lives at `/admin/storefront-ops`. Because custom-module icon visibility can be inconsistent in Studio navigation, the bootstrap also seeds an Insights dashboard `Оператор витрины` with the `Запуск рабочего места` panel as a permanent fallback entry path for both desktop and mobile operators.

The helper script `scripts/directus-published-at-bootstrap.sh` creates the DB trigger that stamps `published_at` when governed content enters `published` and clears it when content leaves `published`.

The helper script `scripts/directus-sso-bootstrap.sh` recreates the local Keycloak `directus` client and seeds the stable Directus roles/policies used by SSO and governance.

The helper script `scripts/keycloak-upsert-cms-user.sh` provides a repeatable local flow for creating or updating a Keycloak-backed CMS editor, publisher, or administrator.

The helper script `scripts/directus-content-model-bootstrap.sh` now acts as a compatibility wrapper around `scripts/directus-schema-apply.sh`.

The Directus schema tooling validates the committed snapshot against `DIRECTUS_CMS_CONTENT_COLLECTIONS` before it is written, checked, or applied. If someone adds commerce collections such as catalog, order, payment, stock, or shipment tables to the snapshot, the command fails fast.

The Directus operator extensions live in `directus/extensions/` as source packages and build into the committed runtime folder `directus/runtime-extensions/`, which is what the local and production Compose files mount at `/directus/extensions`.

Before pushing changes under `directus/extensions/`, run `scripts/directus-extensions-build.sh` and commit the resulting `directus/runtime-extensions/` files. To catch this locally before GitHub Actions, run `scripts/install-git-hooks.sh` once per checkout; the pre-push hook runs `scripts/directus-extensions-build.sh --check` whenever Directus extension or runtime files are part of the push.

## Database Isolation Bootstrap

The production shared-PostgreSQL hardening script `scripts/directus-db-init.sh` derives the commerce runtime connection from `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME`, and `SPRING_DATASOURCE_PASSWORD` by default.

Recommended production split:

- PostgreSQL bootstrap/admin role: `POSTGRES_USER=postgres_admin`
- Backend runtime role: `SPRING_DATASOURCE_USERNAME=eshop_app`

If you need explicit overrides for that script, set:

| Variable | Example | Notes |
| --- | --- | --- |
| `ESHOP_DB_DATABASE` | `eshop` | Optional explicit commerce database name used by `scripts/directus-db-init.sh`. Falls back to `SPRING_DATASOURCE_URL` parsing, then `POSTGRES_DB`. |
| `ESHOP_DB_USER` | `eshop_app` | Optional explicit commerce runtime database user used by `scripts/directus-db-init.sh`. Falls back to `SPRING_DATASOURCE_USERNAME`. |
| `ESHOP_DB_PASSWORD` | unset in repo | Optional explicit commerce runtime database password used by `scripts/directus-db-init.sh` when the commerce app role must be created or updated. Falls back to `SPRING_DATASOURCE_PASSWORD`. |

The phase-1 content schema expects every public CMS collection to include:

- `status` with workflow values `draft`, `in_review`, `published`, `archived`
- `published_at`

- Keycloak realm role `admin` -> Directus role `CMS Administrator`
- Keycloak realm role `manager` -> Directus role `CMS Editor`
- Keycloak realm role `publisher` -> Directus role `CMS Publisher`
- Keycloak realm role `catalogue_operator` -> Directus role `Catalogue Operator`
- Keycloak realm role `inventory_operator` -> Directus role `Inventory Operator`

For predictable onboarding, grant exactly one of those mapped realm roles to a Directus user.

Local Directus SSO uses `keycloak.lvh.me` instead of `localhost` for the issuer URL because the browser and the Directus container both need a hostname that resolves consistently.

The governance baseline assumes every public CMS collection includes a `status` field with `draft`, `in_review`, `published`, and `archived`, plus `published_at`. Public reads are filtered to `status = published`, editors can only move content between `draft` and `in_review`, publishers are the approval gate for `published`, and the governance bootstrap stamps/clears `published_at` automatically as records move into and out of `published`.

The schema snapshot covers the Directus data model only. Roles, policies, permissions, SSO client wiring, and seeded users remain outside the snapshot and continue to be handled by `scripts/directus-sso-bootstrap.sh`.

Initial content is also handled separately from the schema snapshot. The committed seed files live in:

- `directus/seed/initial-content.js`
- `directus/seed/legal/*.html`

The content importer authenticates with the same admin token or admin email/password used by the schema scripts.

## Directus File Storage

The local Directus stack is configured to use an S3-compatible storage adapter instead of filesystem uploads:

- `STORAGE_LOCATIONS=s3`
- `STORAGE_S3_DRIVER=s3`
- `STORAGE_S3_*` variables for bucket, credentials, region, endpoint, and path-style access

For local development, the S3-compatible provider is MinIO inside `eshop/directus/docker-compose.yml`. The `storage-init` service limits anonymous reads to commerce keys under `products/`, `categories/`, and their counterparts under `MEDIA_DERIVATIVES_PATH_PREFIX` (default `media`). CMS originals and pending uploads require signed storage access. Recreate `storage-init` to replace an older local bucket-wide download policy.

For production, point the Directus storage adapter at a dedicated private CMS bucket in Yandex Object Storage. Disable anonymous bucket and object reads and use Directus's signed storage access. Before enabling the published-media route, verify anonymous GET and HEAD are denied for a CMS object through every raw storage and CDN origin. An anonymously readable raw object can bypass publication checks.

Recommended production values:

| Variable | Example | Notes |
| --- | --- | --- |
| `STORAGE_LOCATIONS` | `s3` | Directus should upload new files to the S3 adapter. |
| `STORAGE_S3_DRIVER` | `s3` | Directus S3-compatible driver. |
| `STORAGE_S3_KEY` | unset in repo | Static access key for the Directus bucket. |
| `STORAGE_S3_SECRET` | unset in repo | Static secret key for the Directus bucket. |
| `STORAGE_S3_BUCKET` | `yug-postel-directus-assets` | Use a dedicated CMS bucket. |
| `STORAGE_S3_REGION` | `ru-central1` | Yandex Object Storage region. |
| `STORAGE_S3_ENDPOINT` | `https://storage.yandexcloud.net` | Official Yandex Object Storage S3 endpoint. |
| `STORAGE_S3_FORCE_PATH_STYLE` | deployment-specific | Keep `true` for local MinIO. Validate the required setting for Yandex Object Storage during production deployment. |

## Public Asset URL Strategy

Public site settings, page, and storefront collection payloads use
`DIRECTUS_PUBLIC_URL/storefront-ops-bridge/published-media/{id}` for the default
Open Graph image, page SEO image, desktop and mobile section images, and section
item images, as well as curated collection SEO, desktop hero, and mobile hero
images. Directus checks current publication status on each request. Section
images require both a published section and page. Item images require a published
item, section, and page. A curated collection reference requires a published
collection. An image remains accessible while any qualifying published
reference exists.

Published product and category overlays use the same route for SEO, desktop
and mobile hero images, desktop and mobile block images, and block item images.
A block must belong to the exact published overlay by owner kind and slug. Its
items also need published status. For these references, Directus asks the Java
API to confirm that at least one current owner exists and is active, using the
configured bridge token and backend URL. A cached storefront payload therefore
cannot keep serving the bytes after the last owner's deactivation.

With Marketing V2 enabled in Directus and Java, the same route serves desktop
and mobile banner images. A banner linked to a page requires a published
`page_section_banners` record, a published banner-rendering section, and a
published page. Sections of type `banner_group` and legacy `image_banner` can
render these links. A campaign creative requires a published campaign and
banner. Each banner and campaign window includes its start and excludes its
end. An empty start or end leaves that side of the window open.

Content-only campaigns qualify directly from Directus publication state. For a
promotion- or promo-code-linked campaign, Directus sends the exact image UUID
and up to 32 current creative, campaign, link-type, and definition references
to the Java API at `/internal/directus/content/campaign-media/eligible`. The
token-protected verifier compares those references with its content read and
rechecks the linked definition using the storefront campaign's current
availability rule. A stale definition ID cannot authorize a different
reference. Cart thresholds, redemption limits, and payment rules continue to
apply when a shopper uses an offer. The public media route returns 404 when no
qualifying reference remains, or 503 if the required verifier is unavailable.

The route supports GET and HEAD for original PNG, JPEG, GIF, WebP, and AVIF files
up to 20 MiB. For AVIF, the gateway checks for an AVIF major or compatible brand
in a complete file-type box within the first 4 KiB, alongside the declared MIME
type. Responsive layouts choose among the uploaded originals. GET sends complete
representations and HEAD sends headers only. The route ignores range and
conditional headers, rejects query parameters, and returns
`Cache-Control: no-store`. Configure any CDN or reverse proxy to honor this
header so an old payload cannot keep serving bytes after the last qualifying
reference is unpublished or removed.

Authenticated Studio keeps its native `/assets/{id}` URLs. The signed storefront
preview uses same-origin `/__cms-preview/media/{id}` URLs. The storefront passes
the short-lived preview session to the Java API, which checks that the current
preview record and version reference the exact file before retrieving the private
original with its server-side Directus preview reader. These responses use
`Cache-Control: private, no-store`.

Keep anonymous Directus file permissions restricted and the native CMS storage
bucket private so that asset bytes are reachable only through authorized routes.
`DIRECTUS_BASE_URL` can stay on the internal network.

### Rolling out the published-media route

1. Deploy the Directus extension, storefront SSR and Java API as a coordinated
   change. Make the public gateway and storefront preview proxy available before
   the API starts emitting the new URLs. Confirm the native CMS bucket and
   anonymous `/assets` permissions stay private.
2. Once the coordinated revisions are healthy, invalidate affected CMS DTOs
   through `POST /admin/content/cache/invalidate`. The `site_settings`, `page`,
   and `collection` scopes refresh specific content. Use `all` for the
   migration if old URLs span several keys, including stale Redis copies.
3. Purge affected storefront SSR and CDN document caches if they hold older
   markup. Verify an anonymous storefront page uses the gateway URL and that
   removing the last qualifying fixture reference makes the same GET and
   HEAD URLs return 404 immediately. Older markup can retain a link, but the
   gateway rechecks the reference before serving any bytes.

When using the [storefront Nginx template](../ops/nginx/yug-postel.ru.conf.example),
the public storefront image policy permits `https://cms.yug-postel.ru`, and only
`/__cms-preview/view` accepts that origin as an iframe parent. Keep the CDN from
adding a second restrictive frame policy on the preview document. The Studio
shell also needs its configured storefront origin in `frame-src`.

Run `bash scripts/tests/storefront-nginx-preview.test.sh` with the
`nginx:1.28-alpine` Docker image available locally to check the template in an
isolated container. After deployment, verify the effective headers at the public
edge and open an existing authorized CMS preview in Studio.

## Directus SSO Production Variables

Use the same Directus auth model in production, but with production hostnames, a production Keycloak client, and production role IDs:

| Variable | Example | Notes |
| --- | --- | --- |
| `AUTH_PROVIDERS` | `keycloak` | Directus SSO provider list. |
| `AUTH_DISABLE_DEFAULT` | `true` | Optional. Set to `true` once the break-glass login is no longer intended for daily use. |
| `AUTH_KEYCLOAK_DRIVER` | `openid` | Directus Keycloak SSO driver. |
| `AUTH_KEYCLOAK_CLIENT_ID` | `directus` | Production Keycloak client ID. |
| `AUTH_KEYCLOAK_CLIENT_SECRET` | unset in repo | Production Keycloak client secret. |
| `AUTH_KEYCLOAK_ISSUER_URL` | `https://<keycloak-host>/realms/cozyhome/.well-known/openid-configuration` | Must match the production Keycloak realm issuer. |
| `AUTH_KEYCLOAK_IDENTIFIER_KEY` | `email` | Human-readable external identifier for Directus users. |
| `AUTH_KEYCLOAK_ALLOW_PUBLIC_REGISTRATION` | `true` | Lets Directus auto-create editor/admin users on first SSO login. |
| `AUTH_KEYCLOAK_REQUIRE_VERIFIED_EMAIL` | `true` | Keeps unverified Keycloak users out of Directus. |
| `AUTH_KEYCLOAK_SYNC_USER_INFO` | `true` | Keeps Directus user names and email aligned with Keycloak. |
| `AUTH_KEYCLOAK_ISSUER_DISCOVERY_MUST_SUCCEED` | `false` | Recommended in production for resilience. When `false`, Directus does not crash the whole process if Keycloak issuer discovery is temporarily unavailable during startup. |
| `AUTH_KEYCLOAK_GROUP_CLAIM_NAME` | `groups` | Claim used for realm-role-to-Directus-role mapping. |
| `AUTH_KEYCLOAK_LABEL` | `Войти через Keycloak` | Russian login button label shown in Directus Studio. |
| `AUTH_KEYCLOAK_ROLE_MAPPING` | `json:{"admin":"<cms-admin-role-id>","manager":"<cms-editor-role-id>","publisher":"<cms-publisher-role-id>","catalogue_operator":"<catalogue-operator-role-id>","inventory_operator":"<inventory-operator-role-id>"}` | Include operator-role mappings when the Directus storefront bridge module is enabled. |
| `AUTH_KEYCLOAK_REDIRECT_ALLOW_LIST` | deployment-specific | Optional. Add external post-login redirect targets outside the Directus domain if you need them later. |

Do not set `AUTH_KEYCLOAK_PARAMS__PROMPT` or `DIRECTUS_AUTH_KEYCLOAK_PARAMS_PROMPT` for the Directus Keycloak provider. In particular, `prompt=login` forces Keycloak to ask for password and OTP even when a valid remembered SSO session exists.

Apply the Keycloak realm-side remembered-session policy with:

```bash
KEYCLOAK_ENV_FILE=/path/to/keycloak/.env ./scripts/keycloak-directus-session-policy.sh
```

The default policy enables Remember Me, keeps normal SSO sessions workday-scale, sets remembered SSO idle to 30 days, sets remembered SSO max to 90 days, and removes shorter Directus client-session overrides.

For production, Directus should keep a separate break-glass local admin email/password from the Keycloak editor/admin identities, just like the local setup does.

## Directus Deployment Variables

The production compose file also reads:

| Variable | Example | Notes |
| --- | --- | --- |
| `DIRECTUS_VERSION` | `11.17.2` | Keep the production Directus image pinned to the tested repo version. |
| `DIRECTUS_IP_TRUST_PROXY` | `true` | Recommended in staging/production so Directus generates canonical URLs behind the nginx TLS proxy. |
| `DIRECTUS_SCHEMA_ADMIN_TOKEN` | unset in repo | Recommended for staging/production schema automation, especially if `AUTH_DISABLE_DEFAULT=true`. |
| `DIRECTUS_DATA_CACHE_ENABLED` | `true` | Recommended in production. Enables Directus's own output cache for repeated upstream reads. |
| `DIRECTUS_DATA_CACHE_TTL` | `5m` | Directus output-cache TTL in production. |
| `DIRECTUS_DATA_CACHE_AUTO_PURGE` | `true` | Keeps Directus cache freshness acceptable after content changes. |
| `DIRECTUS_DATA_CACHE_STORE` | `redis` | Use Redis rather than Directus in-memory cache for production stability. |
| `DIRECTUS_DATA_CACHE_STATUS_HEADER` | `X-Directus-Cache` | Optional debugging header to confirm Directus cache hits/misses in staging or production. |
| `DIRECTUS_REDIS_URL` | `redis://redis:6379` | Directus Redis cache connection string for the production compose stack. |
| `DIRECTUS_STOREFRONT_OPS_BACKEND_URL` | `http://api:8080` | Internal backend base URL used by the Directus operator endpoint extension in staging/production. |
| `DIRECTUS_STOREFRONT_OPS_PREVIEW_BASE_URL` | `${STOREFRONT_PUBLIC_URL}` | Browser-facing storefront origin used by Storefront Ops preview buttons. |
| `DIRECTUS_STOREFRONT_OPS_CATALOGUE_ROLE_IDS` | `<cms-admin-role-id>,<catalogue-operator-role-id>` | Directus role ids allowed to use catalogue bridge routes. |
| `DIRECTUS_STOREFRONT_OPS_INVENTORY_ROLE_IDS` | `<cms-admin-role-id>,<inventory-operator-role-id>` | Directus role ids allowed to use variant/inventory bridge routes. |
| `PUBLIC_API_HEALTHCHECK_URL` | deployment-specific | Public post-cutover API probe used by blue-green deploys and scheduled ops checks. Example: `https://api.example.com/health/redis`. |
| `PUBLIC_DIRECTUS_HEALTHCHECK_URL` | deployment-specific | Optional public Directus override used after nginx cutover. Defaults to `${DIRECTUS_PUBLIC_URL}/server/health`. |
| `PUBLIC_CONTENT_HEALTHCHECK_URL` | deployment-specific | Public CMS facade smoke check used after nginx cutover. Example: `https://api.example.com/content/navigation?placement=header`. |
| `PUBLIC_STOREFRONT_HEALTHCHECK_URL` | deployment-specific | Public storefront probe used after nginx cutover. Defaults to `${STOREFRONT_PUBLIC_URL}/healthz`. Use the public edge URL, not a blue/green loopback slot; when this is accidentally set to `127.0.0.1` and `STOREFRONT_PUBLIC_URL` is available, deployment health checks fall back to the public URL. |
| `STOREFRONT_PUBLIC_URL` | deployment-specific | Canonical storefront origin. Example: `https://yug-postel.ru`. |
| `STOREFRONT_HOST_PORT` | `3000` | Loopback host port used by the destructive/in-place storefront container in `docker-compose.prod.yml`. |
| `STOREFRONT_SERVER_API_BASE` | `http://api:8080` | Internal API base URL injected into the Node SSR storefront container. |
| `STOREFRONT_IMAGE_REPOSITORY` | deployment-specific | Storefront container repository, for example `ghcr.io/<owner>/cozyhome-storefront`. |
| `STOREFRONT_IMAGE_TAG` | deployment-specific | Storefront container tag used by both destructive and blue-green deploy paths. |
| `REACT_APP_SITE_URL` | deployment-specific | Canonical public storefront URL injected into the SSR runtime. Example: `https://yug-postel.ru`. |
| `REACT_APP_API_BASE` | deployment-specific | Public browser-facing API base URL injected into the SSR runtime. Example: `https://api.example.com`. |
| `REACT_APP_KEYCLOAK_URL` | deployment-specific | Public Keycloak base URL injected into the SSR runtime. Example: `https://yug-postel.ru/auth`. |
| `REACT_APP_KEYCLOAK_REALM` | `cozyhome` | Storefront Keycloak realm name. |
| `REACT_APP_KEYCLOAK_CLIENT_ID` | `cozyhome-web` | Storefront Keycloak client id. |
| `API_HEALTHCHECK_URL` | deployment-specific | Optional internal override for `scripts/check-stack-health.sh`. Defaults to the live slot loopback API URL from `.deploy-state/runtime-live.env`, or `http://127.0.0.1:8080/health/redis` before the first blue-green cutover. |
| `DIRECTUS_HEALTHCHECK_URL` | deployment-specific | Optional internal override for `scripts/check-stack-health.sh`. Defaults to the live slot loopback Directus URL from `.deploy-state/runtime-live.env`, or `http://127.0.0.1:8055/server/health` before the first blue-green cutover. |
| `STOREFRONT_HEALTHCHECK_URL` | deployment-specific | Optional internal storefront probe override for `scripts/check-stack-health.sh`. Defaults to the live slot loopback storefront URL from `.deploy-state/runtime-live.env`, or `http://127.0.0.1:${STOREFRONT_HOST_PORT}/healthz` before the first blue-green cutover. |
| `CONTENT_HEALTHCHECK_URL` | deployment-specific | Optional internal CMS facade probe override for `scripts/check-stack-health.sh`. If unset, the runtime path uses the live slot loopback `/content/navigation?placement=header` smoke check. |
| `DEPLOY_RUNTIME_RELEASES_DIR` | `<deploy-path>/releases` | Root directory for immutable runtime releases created with `git worktree`. |
| `DEPLOY_RUNTIME_STATE_DIR` | `<deploy-path>/.deploy-state` | Stores runtime state, locks, summaries, and deploy logs. |
| `DEPLOY_RUNTIME_BLUE_API_PORT` | `18080` | Loopback host port for the blue API slot. |
| `DEPLOY_RUNTIME_BLUE_DIRECTUS_PORT` | `18055` | Loopback host port for the blue Directus slot. |
| `DEPLOY_RUNTIME_BLUE_STOREFRONT_PORT` | `13000` | Loopback host port for the blue storefront slot. |
| `DEPLOY_RUNTIME_GREEN_API_PORT` | `28080` | Loopback host port for the green API slot. |
| `DEPLOY_RUNTIME_GREEN_DIRECTUS_PORT` | `28055` | Loopback host port for the green Directus slot. |
| `DEPLOY_RUNTIME_GREEN_STOREFRONT_PORT` | `23000` | Loopback host port for the green storefront slot. |
| `DEPLOY_SHARED_DOCKER_NETWORK` | `eshop-shared` | External Docker network shared by the runtime slots and the infrastructure compose stack. |
| `DEPLOY_NGINX_API_UPSTREAM_INCLUDE` | `/etc/nginx/includes/eshop-api-upstream.conf` | Generated nginx include file that contains the active API `proxy_pass` target. |
| `DEPLOY_NGINX_CMS_UPSTREAM_INCLUDE` | `/etc/nginx/includes/eshop-cms-upstream.conf` | Generated nginx include file that contains the active Directus `proxy_pass` target. |
| `DEPLOY_NGINX_STOREFRONT_UPSTREAM_INCLUDE` | `/etc/nginx/includes/eshop-storefront-upstream.conf` | Generated nginx include file that contains the active storefront `proxy_pass` target. |
| `DEPLOY_RUNTIME_MIN_AVAILABLE_MEMORY_MB` | `1024` | Preflight floor for free memory before a candidate slot may start. |
| `DEPLOY_RUNTIME_MIN_AVAILABLE_DISK_MB` | `1024` | Preflight floor for free disk before a candidate release directory may be created. |
| `DEPLOY_RUNTIME_OBSERVATION_SECONDS` | `15` | Post-cutover observation window before the previous slot is retired. |
| `APP_OBSERVABILITY_PROMETHEUS_TOKEN` | unset in repo | Optional shared token required for `GET /actuator/prometheus` via the `X-Prometheus-Token` header. |
| `DIRECTUS_SLOW_REQUEST_THRESHOLD` | `PT2S` | Duration after which a backend Directus upstream call emits `event=cms_directus_request_slow`. |

## Frontend Pairing

The storefront repo uses the matching public names in its `.env.example`:

- `REACT_APP_DIRECTUS_BASE_URL`
- `REACT_APP_DIRECTUS_PUBLIC_TOKEN`

The frontend token must stay public/read-only. Do not reuse `DIRECTUS_STATIC_TOKEN` in the browser.

Current project decision: the preferred production storefront path is the backend facade described in [directus-integration-pattern-decision.md](./directus-integration-pattern-decision.md). That means the frontend should normally consume CMS content through the backend API, not directly from Directus. Keep the frontend Directus variables only for temporary local experiments or an explicitly chosen direct-read use case later.

Required frontend rollback contract for production cutover:

- `REACT_APP_CMS_MODE=legacy|mixed|cms`
- `REACT_APP_CMS_NAVIGATION_MODE=legacy|cms`
- `REACT_APP_CMS_PAGE_MODE=legacy|cms`
- `REACT_APP_CMS_SITE_SETTINGS_MODE=legacy|cms`

Those flags are defined as rollback controls in [directus-rollback-strategy.md](./directus-rollback-strategy.md). They should live in the frontend deployment environment or runtime config layer, not inside backend secrets.

## Backend CMS Facade

The backend content module currently exposes these public read endpoints:

- `GET /content/site-settings`
- `GET /content/navigation`
- `GET /content/navigation?placement=footer`
- `GET /content/pages/{slug}`
- `GET /content/collections/{key}`
- `GET /content/preview/site-settings`
- `GET /content/preview/navigation`
- `GET /content/preview/pages/{slug}`
- `GET /content/preview/collections/{key}`
- `GET /content/preview/catalogue/products/{productKey}`
- `GET /content/preview/catalogue/categories/{categoryKey}`

Current behavior:

- Reads only published CMS content from Directus
- Preview endpoints allow non-archived content so editors and publishers can review `draft` and `in_review` content before publication
- Resolves `page_sections` and `page_section_items` server-side instead of relying on Directus alias fields
- Returns `404 CONTENT_NOT_FOUND` when a published page slug does not exist
- Keeps CMS tokens and Redis-backed caching server-side, not in the browser
- Maintains a stale published-content fallback tier in Redis so expired CMS entries can survive short Directus outages
- Emits published-media gateway URLs from `DIRECTUS_PUBLIC_URL` for supported public CMS images and same-origin URLs for signed storefront preview images
- Emits `Cache-Control` on public `/content/*` responses using `DIRECTUS_RESPONSE_CACHE_*` and marks preview routes `private, no-store`
- Uses these cache keys by default: `cms:content:site-settings`, `cms:content:navigation:all`, `cms:content:navigation:<placement>`, `cms:content:page:<slug>`, `cms:content:collection:<key>`
- Supports admin-only manual invalidation through `POST /admin/content/cache/invalidate`
- Requires Keycloak-authenticated privileged roles for `GET /content/preview/**`; public routes remain published-only
- Extends public product/category responses with a nested `presentation` object sourced from `product_overlay` and `category_overlay` without moving commerce ownership into Directus

## CORS Note

The API currently reads allowed origins from:

- dev: `api/src/main/resources/application-dev.yml`
- prod: `api/src/main/resources/application-prod.yml` via `CORS_ALLOWED_ORIGINS`

Current defaults are:

- dev: `http://localhost:3000`
- prod: `https://yug-postel.ru`

For the CMS rollout, do not change backend CORS just because Directus exists. Only add the Directus origin to `CORS_ALLOWED_ORIGINS` if browser code served from the Directus domain needs to call this backend directly.

## Secret Handling

- Do not commit real Directus tokens.
- Keep backend Directus tokens only in deployment env files or secret storage.
- If public storefront reads can be served by Directus public permissions, leave both token variables empty.
- Local YooKassa test-contour credentials are also secrets: keep `YOOKASSA_SECRET_KEY` only in ignored local env files or CI secrets. The dev profile defaults to the test shop id `1348143`, keeps `YOOKASSA_ENABLED=false`, and never enables YooKassa without an explicit env override.

`YooKassaLiveSmokeTest` requires `RUN_YOOKASSA_LIVE_TESTS=true` and explicit `YOOKASSA_SHOP_ID` and `YOOKASSA_SECRET_KEY` for a test shop. Before creating a payment, it uses the same credentials to read `/me` and checks the account ID and `test: true`. The default base URL is the official YooKassa API. A numeric HTTP loopback override supports local test fixtures.

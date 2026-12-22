# CMS functional audit

These are opt-in checks from the December 2026 CMS release. Run commands from the repository root with Node 22 and Python 3.9 or later. Keep generated files and credentials in a private temporary directory outside the checkout.

## Preview checks

Run the Compose configuration checks with Docker Compose installed. The second command uses a local fetch mock to exercise the draft preview flow without contacting any services.

```sh
audit=scripts/tests/cms-audit
python3 "$audit/production-preview-fallback-test.py"
PREVIEW_SMOKE_ENABLE=approved-rollout DIRECTUS_SCHEMA_ADMIN_TOKEN=test-token \
  PREVIEW_SMOKE_STOREFRONT_ORIGIN=http://storefront:3000 \
  node --import "./$audit/preview/mock-fetch.mjs" "$audit/preview/draft-preview-smoke.mjs"
```

Set `MOCK_POST_TIMEOUT=1` or `MOCK_VIEW_BAD=1` on the mocked command to exercise each failure case. Both should exit with status 1 and print `offline_fixture_cleanup=ok`.

Without the mock, the draft check creates and deletes a page and version on the configured stack. Reserve live runs for approved rollouts. The separate `preview/public-smoke.mjs` check sends public GET requests to the production sites and requires its own rollout flag.

## Local fixtures

- Run `python3 "$audit/manager-link-keycloak-fixture.py" "$(mktemp -d)"` under `umask 077` to generate the realm import and environment file for `storefront-ops-manager-link-live.spec.mjs`. Both files contain the generated password. Import the realm into disposable Keycloak 26.5.5 and export the three variables from the environment file for the test.
- Run `checkout-provider.py` only inside an isolated Docker network with alias `provider` and no published ports. It serves synthetic payments, refunds and OIDC discovery on port 8080 for the fake-provider tests. The storefront origin is `http://localhost:13180`. Set `PROMO_CAP_TEST_EXPIRY_AGE` in seconds to delay expiry or settlement.
- Run `node "$audit/promo-hold-ui-browser.mjs" "$PWD"` after installing the Storefront Ops module dependencies and Playwright Chromium. The check renders six promo-code scenarios against local fixtures.

## Storage and schema

Run `python3 "$audit/storage-policy-test.py" "$PWD"` with Docker running. It starts disposable MinIO resources and verifies public derivative access, private objects and signed reads.

The Directus rehearsal checks the image relation changes introduced in commit `376e0e63`. It needs local images `postgres:16-alpine` and `directus/directus:11.17.2`.

```sh
work=$(mktemp -d)
git show 376e0e63^:directus/schema/schema.snapshot.json > "$work/head-snapshot.json"
git show 376e0e63:directus/schema/schema.snapshot.json > "$work/candidate-snapshot.json"
cp "$audit/directus-upgrade/directus-image-upgrade-fixture.mjs" "$work/"
bash "$audit/directus-upgrade/rehearse-directus-schema.sh" "$PWD" "$work"
```

## Promo hold migration

Use a fresh disposable PostgreSQL 15 database owned by `promo_flyway`. Set `PROMO_FLYWAY_AUDIT_JDBC` to its JDBC URL, `PROMO_FLYWAY_AUDIT_PASSWORD` to its password and `PROMO_FLYWAY_AUDIT_SQL_DIR` to the absolute path of `api/src/main/resources/db/migration`.

From `scripts/tests/cms-audit/promo-migration`, run the following sequence against that same database.

1. Run `mvn -Dflyway.target=202607290900 flyway:migrate` to install the 43 earlier migrations.
2. Apply `seed.sql` with psql and `ON_ERROR_STOP=1`.
3. Run `mvn -Dflyway.target=202612161900 flyway:migrate flyway:validate`.
4. Apply `assert.sql` with psql and `ON_ERROR_STOP=1` to verify all 11 synthetic orders and the migration history.

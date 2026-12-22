#!/usr/bin/env bash
set -euo pipefail
umask 077

repo="${1:?Repository path required}"
work="${2:?Scratch directory required}"
logs="$work/rehearse-logs"
credentials="$work/directus.env"
head_snapshot="$work/head-snapshot.json"
candidate_snapshot="$work/candidate-snapshot.json"
purpose=directus-runtime-upgrade-audit
prefix=directus-upgrade-$(uuidgen | tr '[:upper:]' '[:lower:]')
pg="$prefix-pg"
directus="$prefix-directus"
network="$prefix-net"
mkdir -p "$logs"
: >"$credentials"
printf '%s\n' "$prefix" >"$logs/resource-prefix.txt"

cleanup() {
    local rc=$? container
    for container in "$directus" "$pg"; do
        if [[ $(docker container inspect -f '{{index .Config.Labels "audit-run"}}' "$container" 2>/dev/null || true) == "$prefix" ]]; then
            if docker rm -fv "$container" >/dev/null 2>&1; then
                printf 'Removed %s\n' "$container" >>"$logs/cleanup.log"
            else
                printf 'Failed to remove %s\n' "$container" >>"$logs/cleanup.log"
                rc=1
            fi
        fi
    done
    if [[ $(docker network inspect -f '{{index .Labels "audit-run"}}' "$network" 2>/dev/null || true) == "$prefix" ]]; then
        if docker network rm "$network" >/dev/null 2>&1; then
            printf 'Removed %s\n' "$network" >>"$logs/cleanup.log"
        else
            printf 'Failed to remove %s\n' "$network" >>"$logs/cleanup.log"
            rc=1
        fi
    fi
    rm -f "$credentials"
    printf 'Run exit status: %s\n' "$rc" >>"$logs/cleanup.log"
    exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

cli() { env -i PATH="$PATH" HOME="$HOME" "$@"; }
run() {
    local stage=$1; shift
    if ! "$@" >"$logs/$stage.log" 2>&1; then
        printf 'Failed %s. See %s.\n' "$stage" "$logs/$stage.log" >&2
        exit 1
    fi
    printf 'Passed %s\n' "$stage"
}
expect_exit() {
    local stage=$1 expected=$2; shift 2
    local rc=0
    "$@" >"$logs/$stage.log" 2>&1 || rc=$?
    if [[ $rc != "$expected" ]]; then
        printf 'Unexpected exit at %s: %s. See %s.\n' "$stage" "$rc" "$logs/$stage.log" >&2
        exit 1
    fi
}

schema="$repo/scripts/directus-schema.js"
apply="$repo/scripts/directus-schema-apply.sh"
check="$repo/scripts/directus-schema-check.sh"
fixture="$work/directus-image-upgrade-fixture.mjs"
run validate-head cli node "$schema" validate --env-file "$credentials" --snapshot "$head_snapshot"
run validate-candidate cli node "$schema" validate --env-file "$credentials" --snapshot "$candidate_snapshot"

pg_password=$(openssl rand -hex 20)
directus_password=$(openssl rand -hex 24)
directus_secret=$(openssl rand -hex 32)
admin_email="audit-$prefix@example.com"

docker network create --label "purpose=$purpose" --label "audit-run=$prefix" "$network" >/dev/null
docker run --pull=never -d --name "$pg" --label "purpose=$purpose" --label "audit-run=$prefix" \
    --network "$network" --network-alias pg --memory 384m \
    -e POSTGRES_DB=schema_audit -e POSTGRES_USER=schema_audit -e POSTGRES_PASSWORD="$pg_password" \
    postgres:16-alpine >/dev/null
for attempt in {1..45}; do
    docker exec "$pg" pg_isready -U schema_audit -d schema_audit -h 127.0.0.1 >/dev/null 2>&1 && break
    sleep 1
done
docker exec "$pg" pg_isready -U schema_audit -d schema_audit -h 127.0.0.1 >/dev/null
docker run --pull=never -d --name "$directus" --label "purpose=$purpose" --label "audit-run=$prefix" \
    --network "$network" --memory 640m -p 127.0.0.1::8055 \
    -e DB_CLIENT=pg -e DB_HOST=pg -e DB_PORT=5432 -e DB_DATABASE=schema_audit \
    -e DB_USER=schema_audit -e DB_PASSWORD="$pg_password" -e SECRET="$directus_secret" \
    -e ADMIN_EMAIL="$admin_email" -e ADMIN_PASSWORD="$directus_password" \
    -e TELEMETRY=false -e CACHE_ENABLED=false -e NODE_OPTIONS=--max-old-space-size=512 \
    directus/directus:11.17.2 >/dev/null

binding=$(docker port "$directus" 8055/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:[0-9]+$ ]] || { echo 'Unexpected Directus binding'; exit 1; }
base="http://$binding"
for attempt in {1..75}; do
    curl --max-time 2 -fs "$base/server/health" >/dev/null && break
    [[ $(docker container inspect -f '{{.State.Running}}' "$directus") == true ]] || break
    sleep 1
done
if ! curl --max-time 3 -fs "$base/server/health" >"$logs/directus-health.json"; then
    docker logs --tail 100 "$directus" >"$logs/runtime-health-failure.log" 2>&1
    exit 1
fi

printf 'DIRECTUS_BASE_URL=%s\nDIRECTUS_ADMIN_EMAIL=%s\nDIRECTUS_ADMIN_PASSWORD=%s\n' \
    "$base" "$admin_email" "$directus_password" >"$credentials"
{
    printf 'Directus image: '
    docker container inspect -f '{{.Config.Image}}' "$directus"
    printf 'PostgreSQL version: '
    docker exec "$pg" psql -XAt -U schema_audit -d schema_audit -c 'show server_version'
    printf 'Directus loopback URL: %s\n' "$base"
    printf 'PostgreSQL published ports: '
    docker port "$pg" | paste -sd, -
} >"$logs/runtime.log"

run apply-head cli bash "$apply" --env-file "$credentials" --snapshot "$head_snapshot"
run check-head cli bash "$check" --env-file "$credentials" --snapshot "$head_snapshot"
run seed cli node "$fixture" seed "$work" "$pg"
run baseline cli node "$fixture" verify-baseline "$work" "$pg"
expect_exit candidate-diff-before 1 cli bash "$check" --env-file "$credentials" --snapshot "$candidate_snapshot"
grep -q 'Directus schema changes detected' "$logs/candidate-diff-before.log"

run orphan cli node "$fixture" orphan "$work" "$pg"
expect_exit orphan-preflight 3 cli node "$fixture" preflight "$work" "$pg"
grep -Fq 'banner.image|1' "$logs/orphan-preflight.log"
run remove-orphan cli node "$fixture" remove-orphan "$work" "$pg"
run preflight-clean cli node "$fixture" preflight "$work" "$pg"

run apply-candidate cli bash "$apply" --env-file "$credentials" --snapshot "$candidate_snapshot"
run verify-candidate cli node "$fixture" verify-candidate "$work" "$pg"
run check-candidate cli bash "$check" --env-file "$credentials" --snapshot "$candidate_snapshot"
run reapply-candidate cli bash "$apply" --env-file "$credentials" --snapshot "$candidate_snapshot"
run check-candidate-final cli bash "$check" --env-file "$credentials" --snapshot "$candidate_snapshot"
grep -q 'No Directus schema changes detected' "$logs/reapply-candidate.log"
printf 'Upgrade rehearsal complete.\n'

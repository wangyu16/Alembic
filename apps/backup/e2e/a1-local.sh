#!/usr/bin/env bash
# The A1 reset end to end on a throwaway local Postgres 17 (e2e/a1-roundtrip.ts): the rehearsal through the real restore
# drill (--then a1-reset, the docker stand-in) and the switch's runner (ops/production/a1-reset.ts), compared with a fresh
# build. Needs PostgreSQL 17 (initdb, pg_ctl, pg_dump, pg_restore, psql, pg_isready) on PATH or in E2E_BIN. Everything
# lives in a temp folder that is removed at the end; nothing real is touched.
#   E2E_BIN=/path/to/bin apps/backup/e2e/a1-local.sh
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -n "${E2E_BIN:-}" ]] && export PATH="$E2E_BIN:$PATH"
for b in initdb pg_ctl pg_dump pg_restore psql pg_isready; do command -v "$b" >/dev/null || { echo "missing: $b"; exit 1; }; done
W=$(mktemp -d /tmp/a1e2e.XXXX)
PGPORT=$((20000 + RANDOM % 20000))
cleanup() { pg_ctl -D "$W/pg" -m immediate stop >/dev/null 2>&1 || true; for d in "$W"/fd/*/data; do [[ -d "$d" ]] && pg_ctl -D "$d" -m immediate stop >/dev/null 2>&1 || true; done; rm -rf "$W"; }
trap cleanup EXIT
initdb -D "$W/pg" -U postgres --auth=trust >/dev/null
pg_ctl -D "$W/pg" -o "-p $PGPORT -c listen_addresses=127.0.0.1 -k $W" -l "$W/pg.log" start >/dev/null
mkdir -p "$W/fd" "$W/bin"; cp e2e/fake-docker.sh "$W/bin/docker"
E2E_REPO="$(cd ../.. && pwd)" E2E_WORK="$W" E2E_PGPORT="$PGPORT" FAKE_DOCKER_STATE="$W/fd" DRILL_DOCKER="$W/bin/docker" \
  ../../node_modules/.bin/tsx e2e/a1-roundtrip.ts

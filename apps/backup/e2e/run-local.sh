#!/usr/bin/env bash
# The backup + restore round trip on throwaway local services (e2e/roundtrip.ts). Needs on PATH (or in E2E_BIN):
# PostgreSQL 17 (initdb, pg_ctl, postgres, pg_dump, pg_restore, psql, pg_isready), minio, and age. Without Docker the
# restore drill runs through e2e/fake-docker.sh. Everything lives in a temp folder that is removed at the end.
#   E2E_BIN=/path/to/bin apps/backup/e2e/run-local.sh
set -euo pipefail
cd "$(dirname "$0")/.."
[[ -n "${E2E_BIN:-}" ]] && export PATH="$E2E_BIN:$PATH"
for b in initdb pg_ctl pg_dump pg_restore psql pg_isready minio age; do command -v "$b" >/dev/null || { echo "missing: $b"; exit 1; }; done
W=$(mktemp -d /tmp/abk.XXXX)
PGPORT=$((20000 + RANDOM % 20000)); S3PORT=$((PGPORT + 1))
cleanup() { pg_ctl -D "$W/pg" -m immediate stop >/dev/null 2>&1 || true; [[ -n "${MINIO_PID:-}" ]] && kill "$MINIO_PID" 2>/dev/null || true; rm -rf "$W"; }
trap cleanup EXIT
initdb -D "$W/pg" -U postgres --auth=trust >/dev/null
pg_ctl -D "$W/pg" -o "-p $PGPORT -c listen_addresses=127.0.0.1 -k $W" -l "$W/pg.log" start >/dev/null
MINIO_ROOT_USER=e2e-access MINIO_ROOT_PASSWORD=e2e-secret-key minio server "$W/s3" --address "127.0.0.1:$S3PORT" --console-address "127.0.0.1:$((S3PORT + 1))" >"$W/minio.log" 2>&1 &
MINIO_PID=$!
for _ in $(seq 1 30); do curl -s -o /dev/null "http://127.0.0.1:$S3PORT/minio/health/live" && break; sleep 0.5; done
../../node_modules/.bin/esbuild e2e/roundtrip.ts --bundle --platform=node --format=esm --target=node22 --outfile="$W/roundtrip.mjs" --log-level=warning \
  --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
mkdir -p "$W/fd" "$W/bin"; cp e2e/fake-docker.sh "$W/bin/docker"
E2E_REPO="$(cd ../.. && pwd)" E2E_WORK="$W" E2E_PGPORT="$PGPORT" E2E_S3="http://127.0.0.1:$S3PORT" FAKE_DOCKER_STATE="$W/fd" DRILL_DOCKER="$W/bin/docker" node "$W/roundtrip.mjs"

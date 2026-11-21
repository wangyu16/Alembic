#!/usr/bin/env bash
# Bundle the AI gateway and run it on the PRODUCTION VM, reachable only from the other Alembic containers
# (http://gateway:4100). The production twin of deploy-testing.sh: reads ~/alembic-production.env through the
# production guard (ops/production/guard.sh: production project only, never testing's, the production VM's marker).
#   apps/gateway/scripts/deploy-production.sh [--dry-run]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
[[ -n "${ANTHROPIC_API_KEY:-}" ]] || refuse "ANTHROPIC_API_KEY missing"

if is_dry_run; then
  echo "gateway (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE"
  plan "bundle apps/gateway/src/index.ts -> gateway/gateway.mjs"
  plan "write gateway.env (mode 600): NODE_ENV PORT=4100 GATEWAY_JOURNAL=/data/unrecorded-usage.jsonl DATABASE_URL(<- DATABASE_URL_POOLER) ANTHROPIC_API_KEY"
  plan "add the gateway service to compose.yaml if absent (runs as the VM user's uid:gid; journal volume ./gateway-data:/data, owned by the VM user so the nightly backup can read it; mem 256m, no published port); restart it; check web reaches it"
  exit 0
fi

on_vm "true"
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
../../node_modules/.bin/esbuild src/index.ts --bundle --platform=node --format=esm --target=node22 \
  --outfile="$OUT/gateway.mjs" --log-level=warning \
  --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
umask 077
{
  env_line NODE_ENV production
  env_line PORT 4100
  env_line GATEWAY_JOURNAL /data/unrecorded-usage.jsonl
  env_line DATABASE_URL "$DATABASE_URL_POOLER"
  env_line ANTHROPIC_API_KEY "$ANTHROPIC_API_KEY"
} > "$OUT/gateway.env"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$OUT" -czf - gateway.mjs gateway.env | "${SSH[@]}" "$VM" "$(remote_guard) set -e; R=~/$REMOTE; mkdir -p \$R/gateway \$R/gateway-data && tar -xzf - -C \$R/gateway && mv \$R/gateway/gateway.env \$R/gateway.env && chmod 600 \$R/gateway.env"
on_vm "cd ~/$REMOTE
grep -q '^  gateway:' compose.yaml || cat >> compose.yaml <<'Y'
  gateway:                      # AI gateway (C2): per-job keys, metering; holds the Anthropic key. Not published to the host.
    image: node:22-alpine
    command: [\"node\", \"/app/gateway.mjs\"]
    env_file: [gateway.env]
    volumes: [\"./gateway:/app:ro\", \"./gateway-data:/data\"]   # /data: the unrecorded-usage journal (copied to R2 by the nightly backup)
    dns: [1.1.1.1, 8.8.8.8]
    mem_limit: 256m
    restart: unless-stopped
Y
grep -q './gateway-data:/data' compose.yaml || { echo 'compose.yaml: gateway journal volume missing'; exit 1; }
# The gateway runs as the VM user, so its journal (mode 600) is the VM user's: the nightly backup (the same user, no
# capabilities) can read it. A journal left by an earlier root run is handed over first.
sed -n '/^  gateway:/,/restart:/p' compose.yaml | grep -q '^    user:' || sed -i \"/^  gateway:/a\\    user: \\\"\$(id -u):\$(id -g)\\\"\" compose.yaml
sed -n '/^  gateway:/,/restart:/p' compose.yaml | grep -q \"^    user: \\\"\$(id -u):\$(id -g)\\\"\" || { echo 'compose.yaml: the gateway does not run as the VM user'; exit 1; }
sudo chown -R \"\$(id -u):\$(id -g)\" gateway-data && chmod 700 gateway-data
sudo docker compose up -d gateway >/dev/null 2>&1; sudo docker compose restart gateway >/dev/null 2>&1; sleep 3
sudo docker compose logs --tail 3 gateway
sudo docker compose exec -T web wget -qO- http://gateway:4100/health || echo 'web cannot reach the gateway (is the web deployed yet?)'"

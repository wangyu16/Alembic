#!/usr/bin/env bash
# Bundle the AI gateway and run it on the PRODUCTION VM, reachable only from the other Alembic containers
# (http://gateway:4100). The production twin of deploy-testing.sh: reads ~/alembic-production.env through the
# production guard (ops/production/guard.sh: production project only, never testing's, the production VM's marker).
#   apps/gateway/scripts/deploy-production.sh [--dry-run] [--allow-pending-migrations=NNNN,…]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
[[ -n "${ANTHROPIC_API_KEY:-}" ]] || refuse "ANTHROPIC_API_KEY missing"

migration_guard   # every migration recorded in the database, before anything is built or sent (dry run too)

if is_dry_run; then
  echo "gateway (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE"
  plan "bundle apps/gateway/src/index.ts -> gateway/gateway.mjs"
  plan "write gateway.env (mode 600): NODE_ENV PORT=4100 GATEWAY_JOURNAL=/data/unrecorded-usage.jsonl DATABASE_URL(<- DATABASE_URL_POOLER) ANTHROPIC_API_KEY"
  plan_docker_mode
  if [[ "$VM_DOCKER" == rootless ]]; then who="root in the user namespace (0:0), which is $VM_USER on the host"; else who="the VM user's uid:gid"; fi
  plan "add the gateway service to compose.yaml if absent (runs as $who; journal volume ./gateway-data:/data, owned by $VM_USER on the host so the nightly backup can read it; no capabilities; mem 160m, no swap, cpu share 512, logs rotated, no published port); restart it; check web reaches it"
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
on_vm "set -e; cd ~/$REMOTE
grep -q '^  gateway:' compose.yaml || cat >> compose.yaml <<'Y'
  gateway:                      # AI gateway (C2): per-job keys, metering; holds the Anthropic key. Not published to the host.
    image: node:22-alpine
    user: \"UIDGID\"               # CUSER (below): the owner of gateway-data on the host
    command: [\"node\", \"/app/gateway.mjs\"]
    env_file: [gateway.env]
    volumes: [\"./gateway:/app:ro\", \"./gateway-data:/data\"]   # /data: the unrecorded-usage journal (copied to R2 by the nightly backup)
    dns: [1.1.1.1, 8.8.8.8]
    mem_limit: 160m             # a streaming relay: Node itself plus a few calls in flight
    memswap_limit: 160m
    cpu_shares: 512
    cap_drop: [ALL]
    security_opt: [\"no-new-privileges:true\"]
    logging: {driver: json-file, options: {max-size: 10m, max-file: \"3\"}}
    restart: unless-stopped
Y
grep -q './gateway-data:/data' compose.yaml || { echo 'compose.yaml: gateway journal volume missing'; exit 1; }
# The gateway runs as the user that owns gateway-data on the host (CUSER, from the VM-side guard): with the machine's
# Docker the VM user's uid:gid; with production's rootless Docker 0:0, root in the user namespace, which is the VM user
# on the host (any other uid in there would be one of its subordinate ids, which can't write the folder). So the
# journal (mode 600) is the VM user's, and the nightly backup (the same user, no capabilities) can read it. Anything
# an earlier run left there under another owner is handed over first (own).
sed -i \"s#^    user: \\\"UIDGID\\\"#    user: \\\"\$CUSER\\\"#\" compose.yaml
sed -n '/^  gateway:/,/restart:/p' compose.yaml | grep -q \"^    user: \\\"\$CUSER\\\"\" || { echo \"compose.yaml: the gateway does not run as \$CUSER, the owner of gateway-data\"; exit 1; }
own gateway-data
chmod 700 gateway-data
quiet dk compose up -d gateway; quiet dk compose restart gateway; sleep 3
dk compose logs --tail 3 gateway
dk compose exec -T web wget -qO- http://gateway:4100/health || echo 'web cannot reach the gateway (is the web deployed yet?)'"

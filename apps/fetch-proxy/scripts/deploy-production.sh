#!/usr/bin/env bash
# Bundle the fetch proxy (C6) and run it on the PRODUCTION VM, reachable only from the other Alembic containers
# (http://fetch-proxy:4200); never published to the host. The production twin of deploy-testing.sh: reads
# ~/alembic-production.env through the production guard (ops/production/guard.sh). Needs migration 0098 applied and
# the proxy's own role given a login (0098's OWNER STEP), its pooler address stored as FETCH_PROXY_DATABASE_URL: the
# proxy never gets the full-privilege address.
#   apps/fetch-proxy/scripts/deploy-production.sh [--dry-run] [--allow-pending-migrations=NNNN,…]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
# The proxy's own role only (it may call fetch_begin and fetch_end, nothing else); never fall back to another address.
[[ -n "${FETCH_PROXY_DATABASE_URL:-}" ]] || refuse "FETCH_PROXY_DATABASE_URL is not set (see migration 0098's OWNER STEP)"
[[ "$FETCH_PROXY_DATABASE_URL" == postgres*://alembic_fetch_proxy[.:]* ]] || refuse "FETCH_PROXY_DATABASE_URL is not the alembic_fetch_proxy role"
[[ "$FETCH_PROXY_DATABASE_URL" != "${DATABASE_URL_POOLER:-}" && "$FETCH_PROXY_DATABASE_URL" != "${DATABASE_URL:-}" ]] || refuse "FETCH_PROXY_DATABASE_URL is the full-privilege address"

migration_guard   # every migration recorded in the database, before anything is built or sent (dry run too)

if is_dry_run; then
  echo "fetch-proxy (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE"
  plan "bundle apps/fetch-proxy/src/index.ts -> fetch-proxy/fetch-proxy.mjs"
  plan_docker_mode
  plan "write fetch-proxy.env (mode 600): NODE_ENV PORT=4200 DATABASE_URL(<- FETCH_PROXY_DATABASE_URL, the alembic_fetch_proxy role) FETCH_PROXY_MEMORY_MB=64 FETCH_PROXY_MAX_READS=2"
  plan "add the fetch-proxy service to compose.yaml if absent (user nobody, read-only, no capabilities, mem 160m with Node's heap at 96 MB, no swap, cpu share 256, logs rotated, no published port); restart it; check web reaches it and the host doesn't"
  exit 0
fi

on_vm "true"
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
../../node_modules/.bin/esbuild src/index.ts --bundle --platform=node --format=esm --target=node22 \
  --outfile="$OUT/fetch-proxy.mjs" --log-level=warning \
  --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
umask 077
{
  env_line NODE_ENV production
  env_line PORT 4200
  env_line DATABASE_URL "$FETCH_PROXY_DATABASE_URL"
  # Sized for a 160 MB container on a shared machine (testing: 120 and 4 in 256 MB): 64 MB for reads at the proxy's
  # factor of 6 is two 5 MB pages at once, or one page up to ~10 MB (a larger page is cut there); see ProxyMemory.
  env_line FETCH_PROXY_MEMORY_MB 64
  env_line FETCH_PROXY_MAX_READS 2
} > "$OUT/fetch-proxy.env"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$OUT" -czf - fetch-proxy.mjs fetch-proxy.env | "${SSH[@]}" "$VM" "$(remote_guard) set -e; R=~/$REMOTE; mkdir -p \$R/fetch-proxy && tar -xzf - -C \$R/fetch-proxy && mv \$R/fetch-proxy/fetch-proxy.env \$R/fetch-proxy.env && chmod 600 \$R/fetch-proxy.env && chmod 755 \$R/fetch-proxy && chmod 644 \$R/fetch-proxy/fetch-proxy.mjs"
on_vm "set -e; cd ~/$REMOTE
grep -q '^  fetch-proxy:' compose.yaml || cat >> compose.yaml <<'Y'
  fetch-proxy:                  # fetch proxy (C6): the assistant reads web pages through it. Not published to the host.
    image: node:22-alpine
    user: \"65534:65534\"          # nobody: it reads untrusted pages and writes nothing (rootless: a subordinate id on the host, not the VM user)
    command: [\"node\", \"--max-old-space-size=96\", \"/app/fetch-proxy.mjs\"]
    env_file: [fetch-proxy.env]
    volumes: [\"./fetch-proxy:/app:ro\"]
    dns: [1.1.1.1, 8.8.8.8]     # upstream resolvers for outside names; Docker's own DNS still answers the compose service names, refused by the policy (single labels) and the address check (private)
    mem_limit: 160m             # reads: 64 MB budget (FETCH_PROXY_MEMORY_MB), the rest Node itself; see ProxyMemory
    memswap_limit: 160m
    cpu_shares: 256
    read_only: true
    cap_drop: [ALL]
    security_opt: [\"no-new-privileges:true\"]
    logging: {driver: json-file, options: {max-size: 10m, max-file: \"3\"}}
    restart: unless-stopped
Y
quiet dk compose up -d fetch-proxy; quiet dk compose restart fetch-proxy; sleep 3
dk compose logs --tail 3 fetch-proxy
dk compose exec -T web wget -qO- http://fetch-proxy:4200/health || echo 'web cannot reach the fetch proxy (is the web deployed yet?)'
if curl -s -m 3 -o /dev/null http://127.0.0.1:4200/health; then echo 'WARNING: the fetch proxy answers on the host'; fi"

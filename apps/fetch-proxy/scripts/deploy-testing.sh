#!/bin/zsh
# Bundle the fetch proxy (C6) and run it on the TESTING VM, reachable only from the other Alembic containers
# (http://fetch-proxy:4200); never published to the host. Sandboxes reach it only through the web app's
# /api/agent/fetch (the one public host they may reach), which passes the job's own fetch key.
# Reads ~/alembic-testing.env; testing project only. Needs migration 0098 applied first, and the proxy's own database
# role given a login by the owner, its address stored as FETCH_PROXY_DATABASE_URL (see 0098's OWNER STEP): the proxy
# never gets the full-privilege address.
set -euo pipefail
cd "$(dirname "$0")/.."
. ../../ops/testing/guard.sh   # reads ~/alembic-testing.env; every database address must be testing's, never production's
[[ "$SUPABASE_URL" == *whbhiqnzknxnaxlulqga* ]] || { echo "not the testing project; refusing"; exit 1; }
# The proxy's own role only (it may call fetch_begin and fetch_end, nothing else); never fall back to another address.
[[ -n "${FETCH_PROXY_DATABASE_URL:-}" ]] || { echo "FETCH_PROXY_DATABASE_URL is not set (see migration 0098's OWNER STEP); refusing"; exit 1; }
[[ "$FETCH_PROXY_DATABASE_URL" == postgres*://alembic_fetch_proxy[.:]* ]] || { echo "FETCH_PROXY_DATABASE_URL is not the alembic_fetch_proxy role; refusing"; exit 1; }
[[ "$FETCH_PROXY_DATABASE_URL" != "${DATABASE_URL_POOLER:-}" && "$FETCH_PROXY_DATABASE_URL" != "${DATABASE_URL:-}" ]] || { echo "FETCH_PROXY_DATABASE_URL is the full-privilege address; refusing"; exit 1; }
migration_guard   # every migration recorded in testing's database, before anything is built or sent (--dry-run stops here)
SSH=(ssh -i ~/.ssh/alembic_testing_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes)
VM="$VM_USER@$VM_HOST"
OUT=$(mktemp -d)
../../node_modules/.bin/esbuild src/index.ts --bundle --platform=node --format=esm --target=node22 \
  --outfile=$OUT/fetch-proxy.mjs --log-level=warning \
  --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
umask 077
printf 'NODE_ENV=production\nPORT=4200\nDATABASE_URL=%s\nFETCH_PROXY_MEMORY_MB=120\nFETCH_PROXY_MAX_READS=4\n' "$FETCH_PROXY_DATABASE_URL" > $OUT/fetch-proxy.env
COPYFILE_DISABLE=1 tar --no-xattrs -C $OUT -czf - fetch-proxy.mjs fetch-proxy.env | "${SSH[@]}" $VM 'set -e; mkdir -p ~/alembic-testing/fetch-proxy && tar -xzf - -C ~/alembic-testing/fetch-proxy && mv ~/alembic-testing/fetch-proxy/fetch-proxy.env ~/alembic-testing/fetch-proxy.env && chmod 600 ~/alembic-testing/fetch-proxy.env'
rm -rf $OUT
"${SSH[@]}" $VM 'set -e; cd ~/alembic-testing
grep -q "^  fetch-proxy:" compose.yaml || cat >> compose.yaml <<Y
  fetch-proxy:                  # fetch proxy (C6): the assistant reads web pages through it. Not published to the host.
    image: node:22-alpine
    command: ["node", "--max-old-space-size=160", "/app/fetch-proxy.mjs"]
    env_file: [fetch-proxy.env]
    volumes: ["./fetch-proxy:/app:ro"]
    dns: [1.1.1.1, 8.8.8.8]     # upstream resolvers for outside names; Docker'"'"'s own DNS still answers the compose service names (web, worker, gateway, ...), refused by the policy (single labels) and the address check (private)
    mem_limit: 256m             # reads: 120 MB budget (FETCH_PROXY_MEMORY_MB), the rest Node itself; see ProxyMemory
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    restart: unless-stopped
Y
# The web app passes sandboxes'"'"' reads to it (read at start: the web is restarted once when the line is added).
if ! grep -q "^FETCH_PROXY_URL=" web.env; then
  umask 077; if [ -s web.env ] && [ -n "$(tail -c 1 web.env)" ]; then printf "\n" >> web.env; fi  # a last line without its newline stays whole
  printf "FETCH_PROXY_URL=http://fetch-proxy:4200\n" >> web.env
  sudo docker compose up -d web >/dev/null 2>&1; sudo docker compose restart web >/dev/null 2>&1
fi
sudo docker compose up -d fetch-proxy >/dev/null 2>&1; sudo docker compose restart fetch-proxy >/dev/null 2>&1; sleep 3
sudo docker compose logs --tail 3 fetch-proxy
sudo docker compose exec -T web wget -qO- http://fetch-proxy:4200/health || echo "web cannot reach the fetch proxy"
# Not reachable from the host or the internet (no published port).
if curl -s -m 3 -o /dev/null http://127.0.0.1:4200/health; then echo "WARNING: the fetch proxy answers on the host"; fi'

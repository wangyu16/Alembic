#!/bin/zsh
# Bundle the AI gateway and run it on the TESTING VM, reachable only from the
# other Alembic containers (http://gateway:4100). Reads ~/alembic-testing.env.
set -euo pipefail
cd "$(dirname "$0")/.."
. ../../ops/testing/guard.sh   # reads ~/alembic-testing.env; every database address must be testing's, never production's
[[ "$SUPABASE_URL" == *whbhiqnzknxnaxlulqga* ]] || { echo "not the testing project; refusing"; exit 1; }
[[ -n "${ANTHROPIC_API_KEY:-}" ]] || { echo "ANTHROPIC_API_KEY missing"; exit 1; }
migration_guard   # every migration recorded in testing's database, before anything is built or sent (--dry-run stops here)
SSH=(ssh -i ~/.ssh/alembic_testing_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes)
VM="$VM_USER@$VM_HOST"
OUT=$(mktemp -d)
../../node_modules/.bin/esbuild src/index.ts --bundle --platform=node --format=esm --target=node22 \
  --outfile=$OUT/gateway.mjs --log-level=warning \
  --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
umask 077
printf 'NODE_ENV=production\nPORT=4100\nGATEWAY_JOURNAL=/data/unrecorded-usage.jsonl\nDATABASE_URL=%s\nANTHROPIC_API_KEY=%s\n' "$DATABASE_URL_POOLER" "$ANTHROPIC_API_KEY" > $OUT/gateway.env
COPYFILE_DISABLE=1 tar --no-xattrs -C $OUT -czf - gateway.mjs gateway.env | "${SSH[@]}" $VM 'set -e; mkdir -p ~/alembic-testing/gateway ~/alembic-testing/gateway-data && tar -xzf - -C ~/alembic-testing/gateway && mv ~/alembic-testing/gateway/gateway.env ~/alembic-testing/gateway.env && chmod 600 ~/alembic-testing/gateway.env'
rm -rf $OUT
"${SSH[@]}" $VM 'cd ~/alembic-testing
grep -q "^  gateway:" compose.yaml || cat >> compose.yaml <<Y
  gateway:                      # AI gateway (C2): per-job keys, metering; holds the Anthropic key. Not published to the host.
    image: node:22-alpine
    command: ["node", "/app/gateway.mjs"]
    env_file: [gateway.env]
    volumes: ["./gateway:/app:ro", "./gateway-data:/data"]   # /data: the unrecorded-usage journal (ledger G8 round 2)
    dns: [1.1.1.1, 8.8.8.8]
    mem_limit: 256m
    restart: unless-stopped
Y
# Older compose files: add the volume for the journal (writable, survives restarts and re-creates).
grep -q "./gateway-data:/data" compose.yaml || sed -i "s#    volumes: \[\"./gateway:/app:ro\"\]#    volumes: [\"./gateway:/app:ro\", \"./gateway-data:/data\"]#" compose.yaml
grep -q "./gateway-data:/data" compose.yaml || { echo "compose.yaml: gateway journal volume missing"; exit 1; }
# Run as the VM user (as on production, where the nightly backup reads the journal); a root-owned journal from
# earlier runs is handed over first.
sed -n "/^  gateway:/,/restart:/p" compose.yaml | grep -q "^    user:" || sed -i "/^  gateway:/a\\    user: \"$(id -u):$(id -g)\"" compose.yaml
sudo chown -R "$(id -u):$(id -g)" gateway-data && chmod 700 gateway-data
sudo docker compose up -d gateway >/dev/null 2>&1; sudo docker compose restart gateway >/dev/null 2>&1; sleep 3
sudo docker compose logs --tail 3 gateway
sudo docker compose exec -T web wget -qO- http://gateway:4100/health || echo "web cannot reach the gateway"'

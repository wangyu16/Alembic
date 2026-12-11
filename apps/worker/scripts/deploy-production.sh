#!/usr/bin/env bash
# Bundle the worker's background half (committer + schedules) and run it on the PRODUCTION VM next to the web app.
# The production twin of deploy-testing.sh: reads ~/alembic-production.env through the production guard
# (ops/production/guard.sh). Everything the worker needs comes from the env file on the Mac (the VM holds no unique
# data); a ~/alembic-production/agent.env on the VM is still appended when present, as on testing.
#   apps/worker/scripts/deploy-production.sh [--dry-run] [--allow-pending-migrations=NNNN,…]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
for v in SUPABASE_SECRET_KEY GITHUB_APP_ID GITHUB_TEMPLATE_OWNER GITHUB_PUBLIC_TEMPLATE ACTION_LINK_SECRET APP_URL RESEND_API_KEY EMAIL_FROM ANTHROPIC_API_KEY; do
  [[ -n "${!v:-}" ]] || refuse "$v is not set"
done
[[ -f "$APP_KEY_FILE" ]] || refuse "the GitHub App key $APP_KEY_FILE not found (GITHUB_APP_PRIVATE_KEY_FILE)"
# Optional settings passed through when the env file has them (the assistant's sandbox, pins, limits, models).
PASS=(VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT INSTABOX_API_KEY INSTABOX_SANDBOX_ID ALEMBIC_AGENT_HOST ALEMBIC_AGENT_KEYS
  ALEMBIC_ASSISTANT_PINS ALEMBIC_FETCH_LIMITS COURSEWERK_DIR AI_MODEL_STRONG AI_GATEWAY_HEADERS WORKER_TOKEN GEMINI_API_KEY)

worker_env() {
  env_line NODE_ENV production
  env_line DATABASE_URL "$DATABASE_URL_POOLER"
  local v
  for v in SUPABASE_URL SUPABASE_SECRET_KEY GITHUB_APP_ID GITHUB_TEMPLATE_OWNER GITHUB_PUBLIC_TEMPLATE ACTION_LINK_SECRET APP_URL RESEND_API_KEY EMAIL_FROM; do
    env_line "$v" "${!v}"
  done
  env_line GITHUB_APP_PRIVATE_KEY "$(app_key_line)"
  env_line AI_GATEWAY_URL "${WORKER_AI_GATEWAY_URL:-https://api.anthropic.com/v1}"
  env_line AI_GATEWAY_API_KEY "$ANTHROPIC_API_KEY"
  env_line AI_MODEL_DEFAULT "${WORKER_AI_MODEL_DEFAULT:-claude-haiku-5-5}"
  env_line AI_MODEL_FAST "${WORKER_AI_MODEL_FAST:-claude-haiku-5-5}"
  env_line CONTACT_TRIAGE_DAILY_CAP "${CONTACT_TRIAGE_DAILY_CAP:-200}"
  env_line ALEMBIC_BACKUPS_EXPECTED 1
  for v in "${PASS[@]}"; do [[ -n "${!v:-}" ]] && env_line "$v" "${!v}"; done
  return 0
}

migration_guard   # every migration recorded in the database, before anything is built or sent (dry run too)

if is_dry_run; then
  echo "worker (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE"
  plan "bundle apps/worker/src/background.ts + site-child.ts (orz-site and the carriers installed beside them, npm ci in node:22-alpine when the lock changes)"
  plan "write worker.env (mode 600) with: $(worker_env | cut -d= -f1 | tr '\n' ' ')"
  plan_docker_mode
  plan "add the worker service to compose.yaml if absent (mem 640m + 256m swap, cpu share 512, logs rotated); restart it; show its log"
  exit 0
fi

on_vm "true"
OUT=$(mktemp -d)
export OUT
trap 'rm -rf "$OUT"' EXIT
# orz-site and the 1.x carriers read their shells from disk: installed next to the bundle, not bundled.
SITE_DEPS=(orz-site orz-mdhtml orz-slides orz-paged orz-markdown)
EXTERNALS=()
for d in "${SITE_DEPS[@]}"; do EXTERNALS+=("--external:$d"); done
for entry in background:worker site-child:site-child; do
  ../../node_modules/.bin/esbuild "src/${entry%%:*}.ts" --bundle --platform=node --format=esm --target=node22 \
    "${EXTERNALS[@]}" --outfile="$OUT/${entry##*:}.mjs" --log-level=warning \
    --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
done
umask 077
worker_env > "$OUT/worker.env"
node -e '
const p = require("./package.json"); const deps = {};
for (const n of process.argv.slice(1)) deps[n] = p.dependencies[n];
require("fs").writeFileSync(process.env.OUT + "/package.json", JSON.stringify({ name: "alembic-worker-production", private: true, type: "module", dependencies: deps }, null, 2));
' "${SITE_DEPS[@]}"
(cd "$OUT" && npm install --package-lock-only --no-audit --no-fund --loglevel=error >/dev/null)
COPYFILE_DISABLE=1 tar --no-xattrs -C "$OUT" -czf - worker.mjs site-child.mjs worker.env package.json package-lock.json | "${SSH[@]}" "$VM" "$(remote_guard) set -e; R=~/$REMOTE
mkdir -p \$R/worker && tar -xzf - -C \$R/worker && mv \$R/worker/worker.env \$R/worker.env && chmod 600 \$R/worker.env
{ [ ! -f \$R/agent.env ] || cat \$R/agent.env >> \$R/worker.env; }
cd \$R/worker && if ! cmp -s package-lock.json .installed.json; then
  dk run --rm --network host --memory=512m -v \"\$PWD:/app\" -w /app node:22-alpine npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error && own node_modules && cp package-lock.json .installed.json; fi"
on_vm "set -e; cd ~/$REMOTE
grep -q '^  worker:' compose.yaml || cat >> compose.yaml <<'Y'
  worker:                       # committer + schedules, bundled off-box (apps/worker/src/background.ts)
    image: node:22-alpine
    command: [\"node\", \"/app/worker.mjs\"]
    env_file: [worker.env]
    volumes: [\"./worker:/app:ro\"]
    dns: [1.1.1.1, 8.8.8.8]
    mem_limit: 640m             # committer, schedules, site builds (a child process, in the same cap) and up to two commits' archives
    memswap_limit: 896m         # a big course's archive slows down in swap instead of being killed
    cpu_shares: 512             # background work yields to the web and the tunnel
    logging: {driver: json-file, options: {max-size: 10m, max-file: \"3\"}}
    restart: unless-stopped
Y
quiet dk compose up -d worker; quiet dk compose restart worker; sleep 4; dk compose logs --tail 6 worker"

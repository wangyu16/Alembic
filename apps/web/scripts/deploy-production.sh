#!/usr/bin/env bash
# shellcheck disable=SC2218  # shellcheck 0.11 false positive: web_env is defined above its use
# Build the web app as a standalone server with the PRODUCTION settings and run it on the production VM (behind the
# production tunnel: alembic.orz.how, or a temporary hostname before the switch). The production twin of
# deploy-testing.sh: reads ~/alembic-production.env through the production guard (ops/production/guard.sh).
# web.env is written whole on every deploy from the env file (so the VM holds nothing the Mac doesn't), with the
# database address from DATABASE_URL_POOLER, the fetch proxy's address, and ALEMBIC_BACKUPS_EXPECTED=1.
#   apps/web/scripts/deploy-production.sh [--dry-run] [--allow-pending-migrations=NNNN,…]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
[[ "${NEXT_PUBLIC_APP_URL:-}" == https://* ]] || refuse "NEXT_PUBLIC_APP_URL (the production address) is not set"
# The new workspace and its neighbours (testing had these set by hand on its server, so production first came up with
# the previous model's pages: 2026-11-25). The web never runs without them.
[[ "${ALEMBIC_V3_COURSES:-}" == 1 ]] || refuse "ALEMBIC_V3_COURSES=1 is not set (without it the web shows the previous model's pages)"
[[ "${ALEMBIC_CSP:-}" == enforce ]] || refuse "ALEMBIC_CSP=enforce is not set (the content security policy would only report)"
[[ "${TRY_GATEWAY_URL:-}" == http://gateway:4100 ]] || refuse "TRY_GATEWAY_URL=http://gateway:4100 is not set (the web's AI asks go through the gateway)"
[[ -f "$APP_KEY_FILE" ]] || refuse "the GitHub App key $APP_KEY_FILE not found (GITHUB_APP_PRIVATE_KEY_FILE)"
# The browser bundle is built with these (NEXT_PUBLIC_* are fixed at build time): they must be in the env file.
for v in NEXT_PUBLIC_SUPABASE_ANON_KEY NEXT_PUBLIC_VAPID_PUBLIC_KEY; do
  [[ -n "${!v:-}" ]] || refuse "$v is not set (the browser bundle is built with it)"
done
# The anon key must be the production project's: a legacy JWT names its project (ref) and role; a publishable key
# (sb_publishable_…) is checked by Supabase against the project it is sent to. A secret key never goes to the browser.
case "$NEXT_PUBLIC_SUPABASE_ANON_KEY" in
  sb_publishable_*) ;;
  sb_secret_*) refuse "NEXT_PUBLIC_SUPABASE_ANON_KEY is a secret key; the browser gets the anon (publishable) key" ;;
  *.*.*)
    # shellcheck disable=SC2016  # JavaScript, not shell
    claims=$(node -e 'try { const j = JSON.parse(Buffer.from(process.argv[1].split(".")[1], "base64url").toString()); process.stdout.write(`${j.ref ?? ""} ${j.role ?? ""}`); } catch { process.stdout.write("? ?"); }' "$NEXT_PUBLIC_SUPABASE_ANON_KEY")
    [[ "${claims%% *}" == "$PRODUCTION_REF" ]] || refuse "NEXT_PUBLIC_SUPABASE_ANON_KEY is not the production project's (its ref)"
    [[ "${claims##* }" == "anon" ]] || refuse "NEXT_PUBLIC_SUPABASE_ANON_KEY is not an anon key (its role)" ;;
  *) refuse "NEXT_PUBLIC_SUPABASE_ANON_KEY is neither a Supabase JWT nor a publishable key" ;;
esac

# Names in the env file that are for the deploy, other services or the backup, never the web.
web_skips() {
  case "$1" in
    VM_HOST|VM_USER|VM_DOCKER|PROD_SSH_KEY|DATABASE_URL|DATABASE_URL_POOLER|FETCH_PROXY_DATABASE_URL|CLOUDFLARE_TUNNEL_TOKEN) return 0 ;;
    ANTHROPIC_API_KEY|GITHUB_APP_PRIVATE_KEY|GITHUB_APP_PRIVATE_KEY_FILE|BACKUP_*|INSTABOX_*|WORKER_AI_*|ALEMBIC_*_ENV) return 0 ;;
  esac
  return 1
}
web_env() {
  env_line NODE_ENV production
  env_line DATABASE_URL "$DATABASE_URL_POOLER"
  env_line GITHUB_APP_PRIVATE_KEY "$(app_key_line)"
  env_line FETCH_PROXY_URL http://fetch-proxy:4200
  env_line ALEMBIC_BACKUPS_EXPECTED 1
  local n
  while IFS= read -r n; do
    web_skips "$n" && continue
    case "$n" in NODE_ENV|FETCH_PROXY_URL|ALEMBIC_BACKUPS_EXPECTED) continue ;; esac
    env_line "$n" "${!n:-}"
  done < <(env_names)
}

# The build's whole environment, explicit: web.env's settings (no App key), the tools' PATH/HOME, nothing else. No
# apps/web/.env* file is read (__NEXT_PROCESSED_ENV: Next takes the environment as already loaded), so a developer's
# .env.local can't leak testing settings into the production bundle.
build_env() {
  local line
  while IFS= read -r line; do
    case "$line" in GITHUB_APP_PRIVATE_KEY=*) continue ;; esac
    printf '%s\n' "$line"
  done < <(web_env)
  printf '%s\n' "PATH=$PATH" "HOME=$HOME" "TMPDIR=${TMPDIR:-/tmp}" __NEXT_PROCESSED_ENV=true ALEMBIC_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
  [[ -z "${NODE_OPTIONS:-}" ]] || printf '%s\n' "NODE_OPTIONS=$NODE_OPTIONS"
}

migration_guard   # every migration recorded in the database, before anything is built or sent (dry run too)

if is_dry_run; then
  echo "web (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE, for $NEXT_PUBLIC_APP_URL"
  plan_docker_mode
  plan "next build (standalone) with NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL, in an explicit environment (apps/web/.env* not read): $(build_env | cut -d= -f1 | tr '\n' ' ')"
  plan "check the browser bundle names the production project and never the testing one"
  plan "copy to ~/$REMOTE/web.new, check the build id, swap it in (the previous one kept as web.old)"
  plan "write web.env (mode 600) with: $(web_env | cut -d= -f1 | tr '\n' ' ')"
  plan "restart web; wait for it to answer inside the VM"
  exit 0
fi

on_vm "true"
BUILD_ENV=()
while IFS= read -r line; do BUILD_ENV+=("$line"); done < <(build_env)
env -i "${BUILD_ENV[@]}" npx next build >/tmp/next-build-production.log 2>&1 || { tail -20 /tmp/next-build-production.log; exit 1; }
unset BUILD_ENV
grep -rqF "$PRODUCTION_REF.supabase.co" .next/static || refuse "the browser bundle doesn't carry the production Supabase address"
! grep -rqF "$TESTING_REF" .next/static .next/standalone/apps/web/.next/server || refuse "the build carries the testing project's ref"
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
cp -a .next/standalone/. "$OUT/"
rm -f "$OUT"/apps/web/.env*   # no env file rides along with the server; web.env is its only settings
cp -a .next/static "$OUT/apps/web/.next/static"
[[ -d public ]] && cp -a public "$OUT/apps/web/public"
find "$OUT" -path "*sharp*darwin*" -prune -exec rm -rf {} +   # macOS-only image binaries
mkdir -p "$OUT/apps/web/.next/cache"   # mount point for the writable cache (tmpfs on the VM)
BUILD=$(cat .next/BUILD_ID)
# A tar stream into a fresh folder, then a swap: the VM never runs a half-copied app.
COPYFILE_DISABLE=1 tar --no-xattrs -C "$OUT" -czf - . | "${SSH[@]}" "$VM" "$(remote_guard) R=~/$REMOTE; rm -rf \$R/web.new && mkdir -p \$R/web.new && tar -xzf - -C \$R/web.new"
umask 077
web_env > "$OUT/web.env"
"${SSH[@]}" "$VM" "$(remote_guard) set -e; umask 077; cat > ~/$REMOTE/web.env.tmp && mv ~/$REMOTE/web.env.tmp ~/$REMOTE/web.env" < "$OUT/web.env"
on_vm "set -e; cd ~/$REMOTE
  [ \"\$(cat web.new/apps/web/.next/BUILD_ID)\" = \"$BUILD\" ] || { echo 'copy incomplete; keeping the running version'; exit 1; }
  rm -rf web.old; [ -d web ] && mv web web.old; mv web.new web
  quiet dk compose up -d web; quiet dk compose restart web
  ok=no; for i in \$(seq 1 30); do if dk compose exec -T web wget -q -O /dev/null http://127.0.0.1:3000/ 2>/dev/null; then ok=yes; break; fi; sleep 1; done
  echo \"web on VM answers: \$ok (build \$(cat web/apps/web/.next/BUILD_ID))\""
echo "deployed $(git rev-parse --short HEAD)$(git diff --quiet || echo '+local changes') to $NEXT_PUBLIC_APP_URL"

#!/usr/bin/env bash
# shellcheck disable=SC2218  # shellcheck 0.11 false positive: web_env is defined above its use
# Build the web app as a standalone server with the PRODUCTION settings and run it on the production VM (behind the
# production tunnel: alembic.orz.how, or a temporary hostname before the switch). The production twin of
# deploy-testing.sh: reads ~/alembic-production.env through the production guard (ops/production/guard.sh).
# web.env is written whole on every deploy from the env file (so the VM holds nothing the Mac doesn't), with the
# database address from DATABASE_URL_POOLER, the fetch proxy's address, and ALEMBIC_BACKUPS_EXPECTED=1.
#   apps/web/scripts/deploy-production.sh [--dry-run]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
[[ "${NEXT_PUBLIC_APP_URL:-}" == https://* ]] || refuse "NEXT_PUBLIC_APP_URL (the production address) is not set"
[[ -f "$APP_KEY_FILE" ]] || refuse "the GitHub App key $APP_KEY_FILE not found (GITHUB_APP_PRIVATE_KEY_FILE)"

# Names in the env file that are for the deploy, other services or the backup, never the web.
web_skips() {
  case "$1" in
    VM_HOST|VM_USER|PROD_SSH_KEY|DATABASE_URL|DATABASE_URL_POOLER|FETCH_PROXY_DATABASE_URL|CLOUDFLARE_TUNNEL_TOKEN) return 0 ;;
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

if is_dry_run; then
  echo "web (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE, for $NEXT_PUBLIC_APP_URL"
  plan "next build (standalone) with NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL"
  plan "copy to ~/$REMOTE/web.new, check the build id, swap it in (the previous one kept as web.old)"
  plan "write web.env (mode 600) with: $(web_env | cut -d= -f1 | tr '\n' ' ')"
  plan "restart web; wait for it to answer inside the VM"
  exit 0
fi

on_vm "true"
ALEMBIC_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1 npx next build >/tmp/next-build-production.log 2>&1 || { tail -20 /tmp/next-build-production.log; exit 1; }
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
cp -a .next/standalone/. "$OUT/"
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
  sudo docker compose up -d web >/dev/null && sudo docker compose restart web >/dev/null
  ok=no; for i in \$(seq 1 30); do if sudo docker compose exec -T web wget -q -O /dev/null http://127.0.0.1:3000/ 2>/dev/null; then ok=yes; break; fi; sleep 1; done
  echo \"web on VM answers: \$ok (build \$(cat web/apps/web/.next/BUILD_ID))\""
echo "deployed $(git rev-parse --short HEAD)$(git diff --quiet || echo '+local changes') to $NEXT_PUBLIC_APP_URL"

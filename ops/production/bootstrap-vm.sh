#!/usr/bin/env bash
# Set up a fresh production VM (S6; docs/runbooks/production.md §Rebuild the VM): Docker, the folder
# ~/alembic-production with its marker (.production-ref: every production deploy checks it), the base compose.yaml
# (web + the Cloudflare tunnel) and tunnel.env. Run once per VM, before the deploy scripts; running it again changes
# nothing that exists. Reads ~/alembic-production.env through the production guard.
#   ops/production/bootstrap-vm.sh [--dry-run]
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=guard.sh
. ./guard.sh
production_guard
[[ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]] || refuse "CLOUDFLARE_TUNNEL_TOKEN (the production tunnel's token) is not set"
[[ "${CLOUDFLARE_TUNNEL_TOKEN}" =~ ^[A-Za-z0-9=_-]{40,}$ ]] || refuse "CLOUDFLARE_TUNNEL_TOKEN doesn't look like a tunnel token"

if is_dry_run; then
  echo "bootstrap-vm (dry run): production $PRODUCTION_REF on $VM"
  plan "check ~/$REMOTE/.production-ref is absent or $PRODUCTION_REF; refuse a VM that holds a testing setup (any /home/*/alembic-testing or /root/alembic-testing, or a docker compose project named alembic-testing) unless ALLOW_SHARED_WITH_TESTING=1"
  plan "install docker.io + docker-compose-v2 (apt) when docker is missing"
  plan "create ~/$REMOTE (mode 700), its marker, compose.yaml (web, tunnel) if absent, tunnel.env (TUNNEL_TOKEN, mode 600)"
  plan "start the tunnel container"
  exit 0
fi

printf 'TUNNEL_TOKEN=%s\n' "$CLOUDFLARE_TUNNEL_TOKEN" | "${SSH[@]}" "$VM" "set -e
  R=~/$REMOTE; REF=$PRODUCTION_REF
  if [ -f \$R/.production-ref ] && [ \"\$(cat \$R/.production-ref)\" != \"\$REF\" ]; then echo 'refusing: this VM is set up for another production project'; exit 1; fi
  T=''; for d in /home/*/alembic-testing ~/alembic-testing; do [ -d \"\$d\" ] && T=\"\$T \$d\"; done
  if sudo test -d /root/alembic-testing 2>/dev/null; then T=\"\$T /root/alembic-testing\"; fi
  if command -v docker >/dev/null && sudo docker compose ls --all --quiet 2>/dev/null | grep -qx alembic-testing; then T=\"\$T (compose project alembic-testing)\"; fi
  if [ -n \"\$T\" ] && [ '${ALLOW_SHARED_WITH_TESTING:-0}' != 1 ]; then echo \"refusing: this VM holds the testing setup:\$T; production gets its own VM (ALLOW_SHARED_WITH_TESTING=1 for the fallback)\"; exit 1; fi
  if ! command -v docker >/dev/null; then sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 >/dev/null; sudo systemctl enable --now docker; fi
  sudo docker compose version >/dev/null || { echo 'docker compose is missing'; exit 1; }
  umask 077; mkdir -p \$R/web \$R/gateway-data \$R/backup-work; chmod 700 \$R
  printf '%s\n' \"\$REF\" > \$R/.production-ref
  IFS= read -r line; printf '%s\n' \"\$line\" > \$R/tunnel.env; chmod 600 \$R/tunnel.env
  cd \$R
  [ -f compose.yaml ] || cat > compose.yaml <<'Y'
name: alembic-production
services:
  web:                          # the Next.js standalone server (apps/web/scripts/deploy-production.sh). No published port: the tunnel reaches it.
    image: node:22-alpine
    working_dir: /app
    command: [\"node\", \"apps/web/server.js\"]
    env_file: [web.env]
    environment: [\"HOSTNAME=0.0.0.0\", \"PORT=3000\"]
    volumes: [\"./web:/app:ro\"]
    tmpfs: [\"/app/apps/web/.next/cache\"]
    dns: [1.1.1.1, 8.8.8.8]
    mem_limit: 1g
    restart: unless-stopped
  tunnel:                       # Cloudflare tunnel: alembic.orz.how (public hostname -> http://web:3000, set in the Cloudflare dashboard)
    image: cloudflare/cloudflared:latest
    command: [\"tunnel\", \"--no-autoupdate\", \"run\"]
    env_file: [tunnel.env]
    restart: unless-stopped
Y
  touch web.env; chmod 600 web.env
  sudo docker compose up -d tunnel >/dev/null 2>&1; sleep 3; sudo docker compose logs --tail 3 tunnel
  echo \"production VM ready: \$R (marker \$REF)\""

#!/usr/bin/env bash
# Set up a production VM (S6; docs/runbooks/production.md §Rebuild the VM, §Shared machine): Docker, the folder
# ~/alembic-production with its markers (.production-ref: every production deploy checks it; .docker-mode: how Docker
# runs there), the base compose.yaml (web + the Cloudflare tunnel) and tunnel.env. Run once per VM, before the deploy
# scripts; running it again changes nothing that exists. Reads ~/alembic-production.env through the production guard.
#   VM_DOCKER=system (default): a VM of its own; installs docker.io through sudo when it is missing.
#   VM_DOCKER=rootless: a machine shared with other services; never sudo. Checks (read-only) what the owner set up as
#     root and refuses with the missing step; installs production's own rootless Docker daemon as VM_USER
#     (dockerd-rootless-setuptool.sh, a systemd --user service) when it isn't there yet.
#   ops/production/bootstrap-vm.sh [--dry-run]
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=guard.sh
. ./guard.sh
production_guard
[[ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]] || refuse "CLOUDFLARE_TUNNEL_TOKEN (the production tunnel's token) is not set"
[[ "${CLOUDFLARE_TUNNEL_TOKEN}" =~ ^[A-Za-z0-9=_-]{40,}$ ]] || refuse "CLOUDFLARE_TUNNEL_TOKEN doesn't look like a tunnel token"
ALLOW="${ALLOW_SHARED_WITH_TESTING:-0}"
[[ "$ALLOW" == 0 || "$ALLOW" == 1 ]] || refuse "ALLOW_SHARED_WITH_TESTING must be 0 or 1"

if is_dry_run; then
  echo "bootstrap-vm (dry run): production $PRODUCTION_REF on $VM, Docker $VM_DOCKER"
  plan_docker_mode
  plan "check ~/$REMOTE/.production-ref is absent or $PRODUCTION_REF, and ~/$REMOTE/.docker-mode absent or $VM_DOCKER; refuse a VM that holds a testing setup (a /home/*/alembic-testing it can see, /root/alembic-testing with sudo, or a docker compose project named alembic-testing in the Docker it uses) unless ALLOW_SHARED_WITH_TESTING=1"
  if [[ "$VM_DOCKER" == rootless ]]; then
    plan "check (read-only) what the owner set up as root, refuse with the missing step: $VM_USER not root and in none of the groups docker/sudo/admin/wheel/lxd/incus-admin/libvirt/disk, can't write /var/run/docker.sock; linger on; 65536 ids in /etc/subuid and /etc/subgid, from 100000 up, shared with no other user or account; cgroup v2 with cpu, memory, pids delegated to $VM_USER's services; an AppArmor profile allowing userns for /usr/bin/rootlesskit (when AppArmor restricts them); rootlesskit, slirp4netns, newuidmap/newgidmap, dockerd-rootless-setuptool.sh, docker compose; the user's D-Bus"
    plan "write ~/.config/docker/daemon.json if absent (json-file logs, 10m x 3) and a docker.service drop-in that keeps containers off the host's 127.0.0.1"
    plan "dockerd-rootless-setuptool.sh install when ~/.config/systemd/user/docker.service is absent; systemctl --user enable --now docker; check the daemon is rootless and can cap memory and CPU, and that a container can't reach the host's 127.0.0.1"
    plan "add DOCKER_HOST for interactive logins to ~/.bashrc (production's daemon for docker ps / logs)"
  else
    plan "check $VM_USER can use sudo without a password (otherwise: VM_DOCKER=rootless)"
    plan "install docker.io + docker-compose-v2 (apt) when docker is missing"
  fi
  plan "create ~/$REMOTE (mode 700), its markers, compose.yaml (web 1024m, tunnel 96m; logs rotated; restart unless-stopped) if absent, tunnel.env (TUNNEL_TOKEN, mode 600)"
  plan "start the tunnel container"
  exit 0
fi

# The script that runs on the VM (bash). Quoted: nothing in it is expanded here; the four values below are put in by
# name. No secret is in it (the tunnel token comes on stdin), since a command line is visible to every user there.
IFS= read -r -d '' VM_SCRIPT <<'SH' || true
set -eu
# The tunnel token first, then stdin is closed: nothing below (apt, the rootless installer) can swallow or see it.
IFS= read -r TOKEN_LINE; exec </dev/null
R="$HOME/@REMOTE@"; REF="@REF@"; MODE="@MODE@"; ALLOW="@ALLOW@"
no() { echo "refusing: $*"; exit 1; }
if [ -f "$R/.production-ref" ]; then
  [ "$(cat "$R/.production-ref")" = "$REF" ] || no "this VM is set up for another production project"
  HAVE="$(cat "$R/.docker-mode" 2>/dev/null || echo system)"
  [ "$HAVE" = "$MODE" ] || no "this VM's production runs Docker as $HAVE, not $MODE (VM_DOCKER in the env file)"
fi
T=''; for d in /home/*/alembic-testing "$HOME/alembic-testing"; do [ -d "$d" ] && T="$T $d"; done

if [ "$MODE" = system ]; then
  sudo -n true 2>/dev/null || no "$(id -un) cannot use sudo here; on a machine shared with other services set VM_DOCKER=rootless (docs/runbooks/production.md, Shared machine)"
  dk() { sudo docker "$@"; }
  if sudo -n test -d /root/alembic-testing 2>/dev/null; then T="$T /root/alembic-testing"; fi
  if command -v docker >/dev/null && dk compose ls --all --quiet 2>/dev/null | grep -qx alembic-testing; then T="$T (compose project alembic-testing)"; fi
  if [ -n "$T" ] && [ "$ALLOW" != 1 ]; then no "this VM holds the testing setup:$T; production gets its own VM (ALLOW_SHARED_WITH_TESTING=1 for the fallback)"; fi
  if ! command -v docker >/dev/null; then sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 >/dev/null; sudo systemctl enable --now docker; fi
  dk compose version >/dev/null || no "docker compose is missing"
else
  # Rootless: production's own Docker daemon as this user. Everything below runs as the user; nothing uses sudo.
  # First, read-only, what the owner set up as root (each refusal names the root step that is missing).
  U="$(id -un)"; ID="$(id -u)"
  [ "$ID" != 0 ] || no "VM_DOCKER=rootless never runs as root (VM_USER)"
  for g in $(id -nG); do
    case "$g" in docker|sudo|admin|wheel|lxd|incus-admin|libvirt|disk) no "$U is in the $g group, which is root on this machine; on a shared machine production must not be (as root: gpasswd -d $U $g)" ;; esac
  done
  [ ! -w /var/run/docker.sock ] || no "$U can use the machine's Docker (/var/run/docker.sock), which is root on this machine"
  if [ -n "$T" ] && [ "$ALLOW" != 1 ]; then no "this machine holds the testing setup:$T; production gets its own (ALLOW_SHARED_WITH_TESTING=1 for the fallback)"; fi
  [ -e "/var/lib/systemd/linger/$U" ] || no "linger is off for $U: its Docker and the backup timer would stop when it logs out (as root: loginctl enable-linger $U)"
  # The subordinate ids: 65536 of them, above every account's uid, shared with no other user (else a container's user
  # would be a real account, or another user's container, on the host).
  for f in /etc/subuid /etc/subgid; do
    SR="$(awk -F: -v u="$U" -v i="$ID" '($1 == u || $1 == i) && $3 + 0 >= 65536 { print $2 + 0, $2 + $3; exit }' "$f" 2>/dev/null || true)"
    [ -n "$SR" ] || no "$f gives $U no range of 65536 ids (as root: usermod --add-subuids 231072-296607 --add-subgids 231072-296607 $U, with a range no other user has)"
    S="${SR% *}"; E="${SR#* }"
    [ "$S" -ge 100000 ] || no "$f: $U's range starts at $S, among the accounts' ids (as root: give it one from 100000 up that no other user has)"
    awk -F: -v u="$U" -v i="$ID" -v s="$S" -v e="$E" '$1 != u && $1 != i && $2 + 0 < e && $2 + $3 > s { bad = 1 } END { exit bad }' "$f" \
      || no "$f: $U's range overlaps another user's (their containers and production's would share ids; as root: give $U a range of its own)"
  done
  getent passwd | awk -F: -v s="$S" -v e="$E" '$3 >= s && $3 < e { bad = 1 } END { exit bad }' \
    || no "/etc/subuid: $U's range covers an account's uid (as root: give it a range above every account)"
  [ -f /sys/fs/cgroup/cgroup.controllers ] || no "this machine is not on cgroup v2: the containers' memory caps would not hold"
  C="/sys/fs/cgroup/user.slice/user-$ID.slice/user@$ID.service/cgroup.controllers"
  for c in cpu memory pids; do
    grep -qw "$c" "$C" 2>/dev/null || no "the $c controller is not delegated to $U's services, so the containers' caps can't hold (as root: /etc/systemd/system/user@.service.d/delegate.conf with [Service] Delegate=cpu cpuset io memory pids; systemctl daemon-reload; then reboot or restart user@$ID.service)"
  done
  for b in dockerd-rootless-setuptool.sh dockerd-rootless.sh rootlesskit slirp4netns newuidmap newgidmap docker; do
    command -v "$b" >/dev/null || no "$b is missing (as root: apt-get install docker-ce-rootless-extras uidmap slirp4netns)"
  done
  docker compose version >/dev/null 2>&1 || no "the docker compose plugin is missing (as root: apt-get install docker-compose-plugin)"
  if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ]; then
    P="$(grep -lsE '^[^#]*/usr/bin/rootlesskit' /etc/apparmor.d/* 2>/dev/null | xargs -r grep -lsE '^[[:space:]]*userns' 2>/dev/null || true)"
    [ -n "$P" ] || no "AppArmor restricts user namespaces and no profile in /etc/apparmor.d allows them for /usr/bin/rootlesskit (as root: write one with 'userns,' and apparmor_parser -r it)"
  fi
  export XDG_RUNTIME_DIR="/run/user/$ID"
  { [ -d "$XDG_RUNTIME_DIR" ] && [ -w "$XDG_RUNTIME_DIR" ]; } || no "$XDG_RUNTIME_DIR is missing (linger on? then log in once)"
  [ -S "$XDG_RUNTIME_DIR/bus" ] || no "$U has no D-Bus session at $XDG_RUNTIME_DIR/bus (as root: apt-get install dbus-user-session, then log in again)"
  systemctl --user show-environment >/dev/null 2>&1 || no "systemctl --user does not work for $U"
  # Production's own daemon, never the machine's: DOCKER_HOST is set here, nothing else is asked.
  export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"; unset DOCKER_CONTEXT
  dk() { command docker "$@"; }
  umask 077
  mkdir -p "$HOME/.config/docker" "$HOME/.config/systemd/user/docker.service.d" "$HOME/.cache"
  # Logs rotated for every container (the compose services set it too); only when the user has no daemon.json yet.
  [ -f "$HOME/.config/docker/daemon.json" ] || printf '%s\n' '{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }' > "$HOME/.config/docker/daemon.json"
  # The containers never reach the host's 127.0.0.1 (the other services' local ports): rootlesskit's default, pinned.
  DROPIN="$HOME/.config/systemd/user/docker.service.d/alembic.conf"
  WANT="$(printf '%s\n' '[Service]' 'Environment=DOCKERD_ROOTLESS_ROOTLESSKIT_DISABLE_HOST_LOOPBACK=true')"
  CHANGED=0; [ "$(cat "$DROPIN" 2>/dev/null)" = "$WANT" ] || { printf '%s\n' "$WANT" > "$DROPIN"; CHANGED=1; }
  if [ ! -f "$HOME/.config/systemd/user/docker.service" ]; then
    echo "installing production's rootless Docker for $U (dockerd-rootless-setuptool.sh install)"
    dockerd-rootless-setuptool.sh install > "$HOME/.cache/alembic-rootless-install.log" 2>&1 \
      || { tail -20 "$HOME/.cache/alembic-rootless-install.log"; no "dockerd-rootless-setuptool.sh install failed (above)"; }
    CHANGED=0
  fi
  systemctl --user daemon-reload
  systemctl --user enable docker >/dev/null 2>&1 || no "systemctl --user enable docker failed"
  if [ "$CHANGED" = 1 ] && systemctl --user -q is-active docker; then systemctl --user restart docker; else systemctl --user start docker; fi
  ok=no; for _ in $(seq 1 30); do if dk info >/dev/null 2>&1; then ok=yes; break; fi; sleep 1; done
  [ "$ok" = yes ] || no "production's rootless Docker does not start (journalctl --user -u docker -n 30)"
  dk info --format '{{json .SecurityOptions}}' | grep -q 'name=rootless' || no "the Docker at $DOCKER_HOST is not rootless"
  [ "$(dk info --format '{{.MemoryLimit}} {{.CPUShares}}')" = "true true" ] || no "production's Docker can't cap memory or CPU (delegation; journalctl --user -u docker)"
  [ "$(dk info --format '{{.SwapLimit}}')" = true ] || echo "note: this Docker can't limit swap; memswap_limit is ignored, mem_limit still holds"
  # The host's 127.0.0.1 (the other services' local ports) must be closed to the containers: a container that reaches
  # the host's sshd through slirp4netns's 10.0.2.2 means the drop-in isn't in force.
  if dk run --rm --memory=64m node:22-alpine node -e "const s=require('net').connect(22,'10.0.2.2');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),3000)" >/dev/null 2>&1; then
    no "containers reach the host's 127.0.0.1 (10.0.2.2); the docker.service drop-in $DROPIN is not in force (systemctl --user restart docker)"
  fi
  if dk compose ls --all --quiet 2>/dev/null | grep -qx alembic-testing && [ "$ALLOW" != 1 ]; then no "this Docker holds the compose project alembic-testing"; fi
  # shellcheck disable=SC2016  # the line is for later interactive logins; $(id -u) expands there
  grep -q '# alembic: production' "$HOME/.bashrc" 2>/dev/null \
    || printf '\n%s\n' 'export DOCKER_HOST="unix:///run/user/$(id -u)/docker.sock"  # alembic: production'"'"'s own rootless Docker' >> "$HOME/.bashrc"
fi

umask 077; mkdir -p "$R/web" "$R/gateway-data" "$R/backup-work"; chmod 700 "$R"
printf '%s\n' "$REF" > "$R/.production-ref"
printf '%s\n' "$MODE" > "$R/.docker-mode"
printf '%s\n' "$TOKEN_LINE" > "$R/tunnel.env"; chmod 600 "$R/tunnel.env"; unset TOKEN_LINE
cd "$R"
# Every service is capped (docs/runbooks/production.md §Memory and CPU): memory (swap only where a rare peak should
# slow down rather than be killed), a CPU share among production's own containers, logs rotated, restarted unless
# stopped. No service publishes a port: the tunnel dials out, the others are reached on the compose network only.
[ -f compose.yaml ] || cat > compose.yaml <<'Y'
name: alembic-production
services:
  web:                          # the Next.js standalone server (apps/web/scripts/deploy-production.sh). No published port: the tunnel reaches it.
    image: node:22-alpine
    working_dir: /app
    command: ["node", "apps/web/server.js"]
    env_file: [web.env]
    environment: ["HOSTNAME=0.0.0.0", "PORT=3000", "NODE_OPTIONS=--max-old-space-size=768"]
    volumes: ["./web:/app:ro"]
    tmpfs: ["/app/apps/web/.next/cache:size=64m"]   # counts against mem_limit: bounded
    dns: [1.1.1.1, 8.8.8.8]
    # 1 GB, heap 768 MB: bringing in a whole course (General Chemistry, ~360 files) ran out of a 512m cap's ~250 MB heap
    # (2026-11-26); testing's web has 1 GB.
    mem_limit: 1024m
    memswap_limit: 1280m        # a big course's archive (pull, hand-out bundle) slows down in swap instead of being killed
    cpu_shares: 1024
    logging: {driver: json-file, options: {max-size: 10m, max-file: "3"}}
    restart: unless-stopped
  tunnel:                       # Cloudflare tunnel: alembic.orz.how (public hostname -> http://web:3000, set in the Cloudflare dashboard)
    image: cloudflare/cloudflared:latest
    command: ["tunnel", "--no-autoupdate", "run"]
    env_file: [tunnel.env]
    mem_limit: 96m
    memswap_limit: 96m
    cpu_shares: 1024
    logging: {driver: json-file, options: {max-size: 10m, max-file: "3"}}
    restart: unless-stopped
Y
touch web.env; chmod 600 web.env
dk compose up -d tunnel >/dev/null 2>&1 || no "the tunnel did not start (docker compose logs tunnel)"
sleep 3; dk compose logs --tail 3 tunnel
echo "production VM ready: $R (marker $REF, Docker $MODE)"
SH
VM_SCRIPT="${VM_SCRIPT//@REMOTE@/$REMOTE}"
VM_SCRIPT="${VM_SCRIPT//@REF@/$PRODUCTION_REF}"
VM_SCRIPT="${VM_SCRIPT//@MODE@/$VM_DOCKER}"
VM_SCRIPT="${VM_SCRIPT//@ALLOW@/$ALLOW}"

printf 'TUNNEL_TOKEN=%s\n' "$CLOUDFLARE_TUNNEL_TOKEN" | "${SSH[@]}" "$VM" "$VM_SCRIPT"

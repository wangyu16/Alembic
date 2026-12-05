#!/usr/bin/env bash
# Install the nightly backup on the PRODUCTION VM (S6; docs/runbooks/production.md §Backups): the bundle
# (apps/backup/src/backup.ts), a small image (node:22-alpine + the PostgreSQL client), backup.env, a compose service
# under the "backup" profile (never started by `up`), and a systemd timer that runs it every night at 03:17 UTC.
# Reads ~/alembic-production.env through the production guard (ops/production/guard.sh).
#   apps/backup/scripts/deploy-production.sh [--dry-run] [--allow-pending-migrations=NNNN,…] [--run-now]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
RUN_NOW=0
for a in "$@"; do [[ "$a" == "--run-now" ]] && RUN_NOW=1; done
# pg_dump needs a session (port 5432) or direct connection as the database owner; the transaction pooler (6543) won't do.
[[ -n "${BACKUP_DATABASE_URL:-}" ]] || refuse "BACKUP_DATABASE_URL (session pooler, port 5432, postgres role) is not set"
[[ "$BACKUP_DATABASE_URL" != *:6543/* ]] || refuse "BACKUP_DATABASE_URL is the transaction pooler (6543); use the session pooler (5432)"
[[ "$BACKUP_DATABASE_URL" != *alembic_fetch_proxy* ]] || refuse "BACKUP_DATABASE_URL is the fetch proxy's role"
[[ "${BACKUP_AGE_RECIPIENT:-}" =~ ^age1[02-9ac-hj-np-z]{58}$ ]] || refuse "BACKUP_AGE_RECIPIENT is not an age public key (age1…)"
for v in BACKUP_R2_ACCOUNT_ID BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do
  [[ -n "${!v:-}" ]] || refuse "$v is not set"
done
[[ "$BACKUP_S3_BUCKET" != "${R2_BUCKET:-}" ]] || refuse "BACKUP_S3_BUCKET is the sources bucket; backups get their own"
[[ "$BACKUP_S3_ACCESS_KEY_ID" != "${R2_ACCESS_KEY_ID:-}" ]] || refuse "the backups bucket needs its own token, not the sources one"
# Optional: copy Supabase storage buckets (content-addressed ones, e.g. assistant-releases) with the backup.
if [[ -n "${BACKUP_STORAGE_BUCKETS:-}" ]]; then
  [[ "$BACKUP_STORAGE_BUCKETS" =~ ^[a-z0-9][a-z0-9_-]*(,[a-z0-9][a-z0-9_-]*)*$ ]] || refuse "BACKUP_STORAGE_BUCKETS is not a comma-separated list of bucket names"
  [[ -n "${SUPABASE_SECRET_KEY:-}" ]] || refuse "BACKUP_STORAGE_BUCKETS needs SUPABASE_SECRET_KEY"
fi
PG_MAJOR="${BACKUP_PG_MAJOR:-17}"
[[ "$PG_MAJOR" =~ ^1[5-9]$ ]] || refuse "BACKUP_PG_MAJOR must be the server's major version or newer (15-19)"

backup_env() {
  env_line BACKUP_DATABASE_URL "$BACKUP_DATABASE_URL"
  env_line BACKUP_EXPECTED_REF "$PRODUCTION_REF"
  env_line BACKUP_REFUSED_REFS "$TESTING_REF"
  env_line BACKUP_AGE_RECIPIENT "$BACKUP_AGE_RECIPIENT"
  env_line BACKUP_R2_ACCOUNT_ID "$BACKUP_R2_ACCOUNT_ID"
  env_line BACKUP_S3_BUCKET "$BACKUP_S3_BUCKET"
  env_line BACKUP_S3_ACCESS_KEY_ID "$BACKUP_S3_ACCESS_KEY_ID"
  env_line BACKUP_S3_SECRET_ACCESS_KEY "$BACKUP_S3_SECRET_ACCESS_KEY"
  env_line BACKUP_JOURNAL /journal/unrecorded-usage.jsonl
  env_line BACKUP_WORKDIR /work
  [[ -z "${BACKUP_PG_DUMP_ARGS:-}" ]] || env_line BACKUP_PG_DUMP_ARGS "$BACKUP_PG_DUMP_ARGS"
  if [[ -n "${BACKUP_STORAGE_BUCKETS:-}" ]]; then
    env_line BACKUP_STORAGE_BUCKETS "$BACKUP_STORAGE_BUCKETS"
    env_line BACKUP_STORAGE_URL "$SUPABASE_URL"
    env_line BACKUP_STORAGE_KEY "$SUPABASE_SECRET_KEY"
  fi
  return 0
}

migration_guard   # every migration recorded in the database, before anything is built or sent (dry run too)

if is_dry_run; then
  echo "backup (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE"
  plan "bundle apps/backup/src/backup.ts -> backup/backup.mjs; image alembic-backup:pg$PG_MAJOR (node:22-alpine + postgresql$PG_MAJOR-client)"
  plan "write backup.env (mode 600) with: $(backup_env | cut -d= -f1 | tr '\n' ' ')"
  plan_docker_mode
  if [[ "$VM_DOCKER" == rootless ]]; then
    plan "add the backup service (profile backup; root in the user namespace = $VM_USER on the host, like the gateway; journal ./gateway-data read-only; ./backup-work scratch; read-only, no capabilities; mem 384m, no swap, cpu share 128, logs rotated) to compose.yaml if absent"
    plan "install the user units ~/.config/systemd/user/alembic-backup.{service,timer} (systemctl --user; linger keeps them running): every night 03:17 UTC (+ up to 10 min), catch up after downtime"
    [[ "$RUN_NOW" == 1 ]] && plan "run one backup now (systemctl --user start) and show its log (journalctl --user)"
  else
    plan "add the backup service (profile backup; the VM user, like the gateway; journal ./gateway-data read-only; ./backup-work scratch; read-only, no capabilities; mem 384m, no swap, cpu share 128, logs rotated) to compose.yaml if absent"
    plan "install /etc/systemd/system/alembic-backup.{service,timer}: every night 03:17 UTC (+ up to 10 min), catch up after downtime"
    [[ "$RUN_NOW" == 1 ]] && plan "run one backup now and show its log"
  fi
  exit 0
fi

# The nightly units, chosen here so a rootless run never sends a sudo line: system units through sudo (the machine's
# Docker), or user units of the VM user (production's own rootless Docker, DOCKER_HOST set in the unit; linger keeps
# the user's systemd running without a login). sctl/jctl (the VM-side guard) are systemctl/journalctl to match.
if [[ "$VM_DOCKER" == rootless ]]; then
  # shellcheck disable=SC2016  # expanded on the VM
  UNITS_WHERE='[ "$DMODE" = rootless ] || exit 1; UD=$HOME/.config/systemd/user; mkdir -p "$UD"; put() { cat > "$UD/$1"; }
AFTER=docker.service; ENVL="Environment=DOCKER_HOST=unix://%t/docker.sock"; WD="%h/'"$REMOTE"'"'
else
  # shellcheck disable=SC2016
  UNITS_WHERE='[ "$DMODE" = system ] || exit 1; put() { sudo tee "/etc/systemd/system/$1" >/dev/null; }
AFTER="docker.service network-online.target"; ENVL=""; WD="$HOME/'"$REMOTE"'"'
fi

on_vm "true"
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
../../node_modules/.bin/esbuild src/backup.ts --bundle --platform=node --format=esm --target=node22 \
  --outfile="$OUT/backup.mjs" --log-level=warning \
  --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
printf 'FROM node:22-alpine\nRUN apk add --no-cache postgresql%s-client\n' "$PG_MAJOR" > "$OUT/Dockerfile"
umask 077
backup_env > "$OUT/backup.env"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$OUT" -czf - backup.mjs Dockerfile backup.env | "${SSH[@]}" "$VM" "$(remote_guard) set -e; R=~/$REMOTE
mkdir -p \$R/backup \$R/backup-work \$R/gateway-data && tar -xzf - -C \$R/backup && mv \$R/backup/backup.env \$R/backup.env && chmod 600 \$R/backup.env
dk build -q -t alembic-backup:pg$PG_MAJOR \$R/backup >/dev/null"
on_vm "set -e; cd ~/$REMOTE
grep -q '^  backup:' compose.yaml || cat >> compose.yaml <<'Y'
  backup:                       # nightly backup (apps/backup): run by the alembic-backup systemd timer, never by 'up'
    image: alembic-backup:pg$PG_MAJOR
    profiles: [backup]
    user: \"UIDGID\"               # CUSER: the owner of backup-work and the journal on the host (the VM user's uid:gid, or 0:0 under rootless Docker); no capabilities
    command: [\"node\", \"/app/backup.mjs\"]
    env_file: [backup.env]
    volumes: [\"./backup:/app:ro\", \"./gateway-data:/journal:ro\", \"./backup-work:/work\"]
    dns: [1.1.1.1, 8.8.8.8]
    mem_limit: 384m             # pg_dump streams to /work, age and the upload stream: Node plus pg_dump's own buffers
    memswap_limit: 384m
    cpu_shares: 128             # nightly batch: yields to everything else
    read_only: true
    tmpfs: [\"/tmp:size=64m\"]
    cap_drop: [ALL]
    security_opt: [\"no-new-privileges:true\"]
    logging: {driver: json-file, options: {max-size: 10m, max-file: \"3\"}}
Y
sed -i \"s#UIDGID#\$CUSER#; s#^    image: alembic-backup:pg[0-9]*#    image: alembic-backup:pg$PG_MAJOR#\" compose.yaml
sed -n '/^  backup:/,/^    logging:/p' compose.yaml | grep -q \"^    user: \\\"\$CUSER\\\"\" || { echo \"compose.yaml: the backup does not run as \$CUSER, the owner of backup-work and the journal\"; exit 1; }
own backup-work
$UNITS_WHERE
put alembic-backup.service <<U
[Unit]
Description=Alembic nightly backup (pg_dump, age, R2)
After=\$AFTER
Wants=\$AFTER
[Service]
Type=oneshot
WorkingDirectory=\$WD
\$ENVL
ExecStart=/usr/bin/docker compose --profile backup run --rm -T backup
TimeoutStartSec=45min
U
put alembic-backup.timer <<U
[Unit]
Description=Alembic nightly backup
[Timer]
OnCalendar=*-*-* 03:17:00 UTC
RandomizedDelaySec=10min
Persistent=true
[Install]
WantedBy=timers.target
U
sctl daemon-reload && sctl enable --now alembic-backup.timer >/dev/null 2>&1
sctl list-timers alembic-backup.timer --no-pager | head -3"
if [[ "$RUN_NOW" == 1 ]]; then
  on_vm "sctl start alembic-backup.service; jctl -u alembic-backup.service -n 12 --no-pager"
fi

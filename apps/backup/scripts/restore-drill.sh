#!/usr/bin/env bash
# The restore drill (S6; docs/runbooks/production.md §Restore drill), run by the owner on the Mac: the newest backup is
# downloaded, decrypted with the age private key (it never leaves the Mac's temp folder, which is removed), restored
# into a throwaway Postgres container with no network, checked, and the container removed. Never a real database.
#   apps/backup/scripts/restore-drill.sh --identity ~/path/alembic-backup.agekey [--on-vm] [--key db/<stamp>.dump.age] [--then a1-reset] [--dry-run]
# --on-vm: the throwaway container runs on the production VM (for a Mac without Docker); the decrypted dump goes there
# over SSH and stays inside the container, which is removed afterwards.
# --then a1-reset: before the container is removed, rehearse the A1 reset on the restored copy (runbook §The switch):
# the copy is marked as a rehearsal, the A1 dry run, the reset (psql, one transaction) and its verification are printed,
# and a second run must be refused. Only names and counts are printed.
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
ON_VM=0
A1=0
ARGS=()
for a in "$@"; do
  case "$a" in --on-vm) ON_VM=1 ;; --dry-run) ;; a1-reset) A1=1; ARGS+=("$a") ;; *) ARGS+=("$a") ;; esac
done
if [[ "$A1" == 1 ]]; then
  [[ -d ../../supabase/migrations ]] || refuse "--then a1-reset needs the repo's supabase/migrations"
  A1_MIGRATIONS_DIR="$(cd ../../supabase/migrations && pwd)"
  export A1_MIGRATIONS_DIR
fi
for v in BACKUP_R2_ACCOUNT_ID BACKUP_S3_BUCKET; do [[ -n "${!v:-}" ]] || refuse "$v is not set"; done
# A read-only token for the drill when there is one (BACKUP_READ_*), else the backup's own.
export BACKUP_S3_ACCESS_KEY_ID="${BACKUP_READ_ACCESS_KEY_ID:-${BACKUP_S3_ACCESS_KEY_ID:-}}"
export BACKUP_S3_SECRET_ACCESS_KEY="${BACKUP_READ_SECRET_ACCESS_KEY:-${BACKUP_S3_SECRET_ACCESS_KEY:-}}"

if is_dry_run; then
  echo "restore drill (dry run): backups bucket $BACKUP_S3_BUCKET"
  plan "download the newest db/<stamp>.dump.age (or ${ARGS[*]:-the newest}), decrypt it with the given age identity into a private temp folder"
  if [[ "$ON_VM" == 1 ]]; then
    plan "check the VM's marker (~/$REMOTE/.production-ref is $PRODUCTION_REF) before anything is sent there"
    plan_docker_mode
  fi
  plan "start a throwaway postgres container with no network $([[ "$ON_VM" == 1 ]] && echo "on $VM" || echo "on this Mac"), restore, count rows, read the newest migration"
  [[ "$A1" == 1 ]] && plan "A1 rehearsal on the restored copy: mark it (a1_rehearsal.marker), print the A1 dry run, run the reset through psql in one transaction ($(ls "$A1_MIGRATIONS_DIR"/*.sql | wc -l | tr -d ' ') migrations), print its verification, check that a second run is refused"
  plan "print the report; remove the container and the temp folder"
  [[ "$ON_VM" == 1 ]] || command -v docker >/dev/null || echo "  note: docker is not installed on this Mac; add --on-vm"
  exit 0
fi
if [[ "$ON_VM" == 1 ]]; then
  # The VM-side guard first: the decrypted dump only ever goes to the machine set up as this production.
  if [[ "$VM_DOCKER" == rootless ]]; then
    # Production's own rootless daemon, named explicitly (never the machine's Docker, never sudo); the guard above has
    # just checked the user and that this daemon answers and is rootless.
    VM_UID=$(on_vm "id -u") || { echo "$VM_UID" >&2; refuse "the VM did not pass its guard (above)"; }
    [[ "$VM_UID" =~ ^[1-9][0-9]*$ ]] || refuse "the VM answered no user id"
    export DRILL_DOCKER="ssh ${SSH_CONFIG_FILE:+-F $SSH_CONFIG_FILE} -i $PROD_SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes $VM DOCKER_HOST=unix:///run/user/$VM_UID/docker.sock docker"
  else
    on_vm "true"
    export DRILL_DOCKER="ssh ${SSH_CONFIG_FILE:+-F $SSH_CONFIG_FILE} -i $PROD_SSH_KEY -o IdentitiesOnly=yes -o BatchMode=yes $VM sudo docker"
  fi
elif ! command -v docker >/dev/null; then
  refuse "docker is not installed on this Mac; use --on-vm to run the throwaway container on the production VM"
fi

OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
../../node_modules/.bin/esbuild src/restore-drill.ts --bundle --platform=node --format=esm --target=node22 \
  --outfile="$OUT/restore-drill.mjs" --log-level=warning \
  --banner:js="import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);"
node "$OUT/restore-drill.mjs" ${ARGS[@]+"${ARGS[@]}"}

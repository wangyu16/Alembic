#!/usr/bin/env bash
# One permanent copy of the production database now (S6; docs/runbooks/production.md §The switch): runs the installed
# backup job on the production VM with `--keep <name>`, which dumps, encrypts and uploads keep/<name>.dump.age to the
# backups bucket (retention never touches keep/; an existing name is never overwritten), without the journal or
# retention. The cut-over's final dump of the old production: --name old-production-final-<YYYY-MM-DD>.
# Needs the backup installed first (apps/backup/scripts/deploy-production.sh). Reads ~/alembic-production.env through
# the production guard (ops/production/guard.sh).
#   apps/backup/scripts/keep-now.sh --name <name> [--dry-run]
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=../../../ops/production/guard.sh
. ../../ops/production/guard.sh
production_guard
NAME=""
while [[ $# -gt 0 ]]; do
  case "$1" in --name) NAME="${2:-}"; shift 2 ;; *) shift ;; esac
done
[[ "$NAME" =~ ^[a-z0-9][a-z0-9._-]{0,100}$ && "$NAME" != *..* ]] || refuse "--name <name> is required: lower-case letters, digits, . _ - (e.g. old-production-final-$(date -u +%F))"

if is_dry_run; then
  echo "keep-now (dry run): production $PRODUCTION_REF on $VM:~/$REMOTE"
  plan_docker_mode
  plan "run the backup job once with --keep $NAME: pg_dump, age, upload keep/$NAME.dump.age (refused if it exists), size and checksums checked"
  plan "show the job's log"
  exit 0
fi

on_vm "set -e; cd ~/$REMOTE; grep -q '^  backup:' compose.yaml || { echo 'the backup is not installed (apps/backup/scripts/deploy-production.sh)'; exit 1; }
dk compose --profile backup run --rm -T backup node /app/backup.mjs --keep '$NAME'"

# shellcheck shell=bash disable=SC2218  # SC2218: shellcheck 0.11 false positive (a $(...) in a function body), every function is defined above its use
# The production guard (S6 minimal-cost plan; docs/runbooks/production.md). Sourced by every production script
# (apps/*/scripts/deploy-production.sh, ops/production/*.sh) before anything is built or sent. It refuses unless the env
# file is production's in every place that names a project, a database or a host, and never testing's. The testing
# scripts keep their own guard (they refuse anything but testing); nothing here is shared with them.
#
# OWNER FILLS IN: the production Supabase project's ref (the 20 letters in https://<ref>.supabase.co). It is not a
# secret. Until it is filled in, every production script refuses.
PRODUCTION_REF=""
TESTING_REF="whbhiqnzknxnaxlulqga"
TESTING_HOST_NAME="alembic-test.orz.how"
TESTING_SSH_KEY="$HOME/.ssh/alembic_testing_ed25519"

refuse() { echo "refusing: $*" >&2; exit 1; }

# --dry-run (or DRY_RUN=1): guards run, then the plan is printed and nothing is built, sent or changed.
DRY_RUN="${DRY_RUN:-0}"
for __a in "$@"; do [[ "$__a" == "--dry-run" ]] && DRY_RUN=1; done
unset __a
is_dry_run() { [[ "$DRY_RUN" == "1" ]]; }
plan() { echo "  would: $*"; }

# Export every variable the env file sets.
load_env_file() {
  set -a
  # shellcheck disable=SC1090
  . "$1"
  set +a
}

# production_guard: load and check ~/alembic-production.env (ALEMBIC_PRODUCTION_ENV for tests; the checks below
# don't trust the file's name, only what is in it). Sets SSH (array), VM, REMOTE (the VM folder), APP_KEY_FILE.
production_guard() {
  local env_file="${ALEMBIC_PRODUCTION_ENV:-$HOME/alembic-production.env}"
  [[ "$PRODUCTION_REF" =~ ^[a-z]{20}$ ]] || refuse "PRODUCTION_REF is not filled in (ops/production/guard.sh)"
  [[ "$PRODUCTION_REF" != "$TESTING_REF" ]] || refuse "PRODUCTION_REF is the testing project"
  [[ -f "$env_file" ]] || refuse "$env_file not found"
  [[ "$env_file" != *alembic-testing* ]] || refuse "$env_file is a testing env file"
  # The testing project or host anywhere in the file (a pasted line, a comment) is a mistake: refuse the whole file.
  ! grep -q "$TESTING_REF" "$env_file" || refuse "the env file mentions the testing project ($TESTING_REF)"
  ! grep -q "$TESTING_HOST_NAME" "$env_file" || refuse "the env file mentions the testing site ($TESTING_HOST_NAME)"
  local mode
  if [[ "$(uname)" == "Darwin" ]]; then mode=$(stat -f %Lp "$env_file"); else mode=$(stat -c %a "$env_file"); fi
  case "$mode" in 400|500|600|700) ;; *) refuse "$env_file is readable by others (mode $mode); chmod 600 it" ;; esac

  load_env_file "$env_file"

  local want="https://$PRODUCTION_REF.supabase.co"
  [[ "${SUPABASE_URL:-}" == "$want" ]] || refuse "SUPABASE_URL is not $want"
  [[ "${NEXT_PUBLIC_SUPABASE_URL:-}" == "$want" ]] || refuse "NEXT_PUBLIC_SUPABASE_URL is not $want"
  [[ -n "${DATABASE_URL_POOLER:-}" ]] || refuse "DATABASE_URL_POOLER is not set"
  local v
  for v in DATABASE_URL DATABASE_URL_POOLER FETCH_PROXY_DATABASE_URL BACKUP_DATABASE_URL; do
    [[ -z "${!v:-}" ]] && continue
    [[ "${!v}" == postgres*://* ]] || refuse "$v is not a postgres address"
    # The pooler's user is <role>.<ref>; the direct host is db.<ref>.supabase.co: either way the ref is in it.
    [[ "${!v}" == *"$PRODUCTION_REF"* ]] || refuse "$v is not the production project's database"
  done
  for v in APP_URL NEXT_PUBLIC_APP_URL; do
    [[ -z "${!v:-}" || "${!v}" == https://* ]] || refuse "$v is not an https address"
  done

  [[ -n "${VM_HOST:-}" && -n "${VM_USER:-}" ]] || refuse "VM_HOST and VM_USER (the production VM) must be set"
  [[ "$VM_HOST" =~ ^[A-Za-z0-9.-]+$ && "$VM_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || refuse "VM_HOST or VM_USER has odd characters"
  # Never the testing VM: compare with the testing env file's VM_HOST line (only that line is read).
  local testing_env="${ALEMBIC_TESTING_ENV:-$HOME/alembic-testing.env}" testing_host=""
  if [[ -f "$testing_env" ]]; then
    testing_host=$(grep -E '^(export )?VM_HOST=' "$testing_env" | tail -1 | sed -E 's/^(export )?VM_HOST=//; s/^["'\'']//; s/["'\'']$//')
  fi
  [[ -z "$testing_host" || "$VM_HOST" != "$testing_host" ]] || refuse "VM_HOST is the testing VM ($testing_host)"

  PROD_SSH_KEY="${PROD_SSH_KEY:-$HOME/.ssh/alembic_production_ed25519}"
  [[ "$PROD_SSH_KEY" != "$TESTING_SSH_KEY" ]] || refuse "PROD_SSH_KEY is the testing key"
  is_dry_run || [[ -f "$PROD_SSH_KEY" ]] || refuse "PROD_SSH_KEY $PROD_SSH_KEY not found"
  APP_KEY_FILE="${GITHUB_APP_PRIVATE_KEY_FILE:-$HOME/alembic-production-app.pem}"

  SSH=(ssh -i "$PROD_SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes)
  VM="$VM_USER@$VM_HOST"
  REMOTE="alembic-production"
  export PRODUCTION_REF
}

# The VM side of the guard, put first in every remote command: the folder must carry the marker bootstrap-vm.sh wrote
# for this very project (so a deploy can't land on a machine that wasn't set up as this production).
remote_guard() {
  # shellcheck disable=SC2016  # the $(...) runs on the VM
  printf '[ "$(cat ~/%s/.production-ref 2>/dev/null)" = "%s" ] || { echo "refusing: this VM is not set up as production %s (ops/production/bootstrap-vm.sh)"; exit 1; }; ' \
    "$REMOTE" "$PRODUCTION_REF" "$PRODUCTION_REF"
}

# Run a command on the production VM after the VM-side guard.
on_vm() { "${SSH[@]}" "$VM" "$(remote_guard) $1"; }

# The env file's variable names, in order (for web.env and the dry-run listing).
env_names() {
  grep -oE '^(export +)?[A-Z_][A-Z0-9_]*=' "${ALEMBIC_PRODUCTION_ENV:-$HOME/alembic-production.env}" | sed -E 's/^export +//; s/=$//' | awk '!seen[$0]++'
}

# One line NAME=value for docker's env_file; refuses values that can't be one line.
env_line() {
  local name="$1" value="$2"
  [[ "$value" != *$'\n'* ]] || refuse "$name has a line break (docker env files hold one line per value)"
  printf '%s=%s\n' "$name" "$value"
}

# The GitHub App's private key as one line with \n escapes (the web and the worker turn them back).
app_key_line() {
  [[ -f "$APP_KEY_FILE" ]] || refuse "the GitHub App key $APP_KEY_FILE not found (GITHUB_APP_PRIVATE_KEY_FILE)"
  awk 'BEGIN{ORS="\\n"} {print}' "$APP_KEY_FILE"
}

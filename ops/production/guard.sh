# shellcheck shell=bash disable=SC2218  # SC2218: shellcheck 0.11 false positive (a $(...) in a function body), every function is defined above its use
# The production guard (S6 minimal-cost plan; docs/runbooks/production.md). Sourced by every production script
# (apps/*/scripts/deploy-production.sh, ops/production/*.sh) before anything is built or sent. It refuses unless the env
# file is production's in every place that names a project, a database or a host, and never testing's. The testing
# scripts keep their own guard (they refuse anything but testing); nothing here is shared with them.
#
# OWNER FILLS IN: the production Supabase project's ref (the 20 letters in https://<ref>.supabase.co). It is not a
# secret. Until it is filled in, every production script refuses.
PRODUCTION_REF="jmvflrhboiflqaiolloh"
TESTING_REF="whbhiqnzknxnaxlulqga"
TESTING_HOST_NAME="alembic-test.orz.how"
TESTING_SSH_KEY="$HOME/.ssh/alembic_testing_ed25519"

refuse() { echo "refusing: $*" >&2; exit 1; }

# --dry-run (or DRY_RUN=1): guards run, then the plan is printed and nothing is built, sent or changed.
DRY_RUN="${DRY_RUN:-0}"
for __a in "$@"; do [[ "$__a" == "--dry-run" ]] && DRY_RUN=1; done
unset __a
[[ "$DRY_RUN" == 0 || "$DRY_RUN" == 1 ]] || refuse "DRY_RUN must be 0 or 1"
# --allow-pending-migrations=NNNN[,NNNN…] (migration_guard): exactly these migrations may still be unapplied, for one
# whose header says the code goes first (it drops or narrows what the running code still uses). Never a blanket skip.
ALLOW_PENDING_MIGRATIONS=""
for __a in "$@"; do
  case "$__a" in
    --allow-pending-migrations=*) ALLOW_PENDING_MIGRATIONS="${__a#*=}" ;;
    --allow-pending-migrations) refuse "--allow-pending-migrations takes the migration numbers, e.g. --allow-pending-migrations=0109" ;;
  esac
done
unset __a
[[ -z "$ALLOW_PENDING_MIGRATIONS" || "$ALLOW_PENDING_MIGRATIONS" =~ ^[0-9]{4}(,[0-9]{4})*$ ]] || refuse "--allow-pending-migrations takes migration numbers, e.g. =0109 or =0109,0110"
is_dry_run() { [[ "$DRY_RUN" == "1" ]]; }
plan() { echo "  would: $*"; }

# Where the env files are (ALEMBIC_*_ENV and ALEMBIC_SSH_CONFIG only for tests), fixed before any env file is read.
PRODUCTION_ENV_FILE="${ALEMBIC_PRODUCTION_ENV:-$HOME/alembic-production.env}"
TESTING_ENV_FILE="${ALEMBIC_TESTING_ENV:-$HOME/alembic-testing.env}"
SSH_CONFIG_FILE="${ALEMBIC_SSH_CONFIG:-}"
# The guard's own variables: set here, read-only from now on, and an env file that sets any of them (or a shell
# variable the checks rely on) is refused before it is read.
GUARD_VARS="ALLOW_PENDING_MIGRATIONS ALEMBIC_MIGRATIONS_RECORDED PRODUCTION_REF TESTING_REF TESTING_HOST_NAME TESTING_SSH_KEY DRY_RUN PRODUCTION_ENV_FILE TESTING_ENV_FILE SSH_CONFIG_FILE GUARD_VARS GUARD_SNAPSHOT TESTING_COMPARED TESTING_LINES TV DBREF ENV_NAMES ALEMBIC_PRODUCTION_ENV ALEMBIC_TESTING_ENV ALEMBIC_SSH_CONFIG SSH VM REMOTE PATH HOME IFS BASH_ENV ENV SHELLOPTS BASHOPTS DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG XDG_RUNTIME_DIR"
GUARD_SNAPSHOT="$PRODUCTION_REF|$TESTING_REF|$TESTING_HOST_NAME|$TESTING_SSH_KEY|$DRY_RUN|$PRODUCTION_ENV_FILE|$TESTING_ENV_FILE|$SSH_CONFIG_FILE"
readonly ALLOW_PENDING_MIGRATIONS PRODUCTION_REF TESTING_REF TESTING_HOST_NAME TESTING_SSH_KEY DRY_RUN PRODUCTION_ENV_FILE TESTING_ENV_FILE SSH_CONFIG_FILE GUARD_VARS GUARD_SNAPSHOT

# Export every variable the env file sets. VM_DOCKER comes from the env file only (never from the caller's shell).
load_env_file() {
  unset VM_DOCKER
  set -a
  # shellcheck disable=SC1090
  . "$1"
  set +a
}

# The env file holds only NAME=value lines (comments and blank lines aside), and never a guard variable.
check_env_shape() {
  local file="$1" bad
  bad=$(grep -nvE '^[[:space:]]*(#.*)?$|^(export +)?[A-Za-z_][A-Za-z0-9_]*=' "$file" | head -1 | cut -d: -f1 || true)
  [[ -z "$bad" ]] || refuse "the env file's line $bad is not NAME=value (only settings, one per line)"
  # A value with spaces or < > must be quoted: a shell syntax error here would stop the script with a bare parse error.
  bash -n "$file" 2>/dev/null || refuse "the env file is not valid shell (quote values with spaces or < >, e.g. EMAIL_FROM=\"Alembic <alembic@orz.how>\")"
  bad=$(grep -oE "^(export +)?(${GUARD_VARS// /|})=" "$file" | head -1 || true)
  bad="${bad#export}"; bad="${bad// /}"
  [[ -z "$bad" ]] || refuse "the env file sets ${bad%=}, which only the guard sets"
}

# The Supabase ref a database address names, read only where Supabase puts it: the pooler's user (<role>.<ref>) or
# the direct host (db.<ref>.supabase.co). Empty when neither names one or they disagree; a ref in the password, the
# database name or a parameter counts for nothing. Prints it; db_ref_to_var sets DBREF instead (no subshell).
db_ref() { db_ref_to_var "$1"; echo "$DBREF"; }
db_ref_to_var() {
  local u="${1#*://}" ui hp user host r1="" r2=""
  u="${u%%\?*}"
  if [[ "$u" == *@* ]]; then ui="${u%@*}"; hp="${u##*@}"; else ui=""; hp="$u"; fi
  user="${ui%%:*}"; host="${hp%%[:/]*}"
  [[ "$user" =~ ^[A-Za-z_][A-Za-z0-9_-]*\.([a-z]{20})$ ]] && r1="${BASH_REMATCH[1]}"
  [[ "$host" =~ ^db\.([a-z]{20})\.supabase\.co$ ]] && r2="${BASH_REMATCH[1]}"
  if [[ -n "$r1" && -n "$r2" && "$r1" != "$r2" ]]; then DBREF=""; else DBREF="${r1:-$r2}"; fi
}

# Values from the testing env file: only the lines of the names compared below are read (never the whole file, never
# sourced). testing_value NAME sets TV (quotes around the value removed).
TESTING_COMPARED="VM_HOST R2_BUCKET R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY INSTABOX_API_KEY INSTABOX_SANDBOX_ID GITHUB_APP_ID RESEND_API_KEY SUPABASE_SECRET_KEY"
TESTING_LINES=""
ENV_NAMES=""
read_testing_lines() {
  [[ -f "$TESTING_ENV_FILE" ]] || return 0
  TESTING_LINES=$(grep -E "^(export +)?(${TESTING_COMPARED// /|})=" "$TESTING_ENV_FILE" || true)
}
testing_value() {
  local line
  TV=""
  while IFS= read -r line; do
    if [[ "$line" == export\ * ]]; then line="${line#export}"; line="${line#"${line%%[! ]*}"}"; fi
    [[ "$line" == "$1="* ]] && TV="${line#"$1="}"
  done <<< "$TESTING_LINES"
  TV="${TV#[\"\']}"; TV="${TV%[\"\']}"
}

# The host name ssh really connects to for a name (aliases in the ssh config resolved), lower-case.
ssh_hostname() {
  { ssh ${SSH_CONFIG_FILE:+-F "$SSH_CONFIG_FILE"} -G "$1" 2>/dev/null || true; } | awk '$1 == "hostname" { print tolower($2); exit }'
}

# The guard's settings, checked again after the env file has been read.
recheck_guard() {
  [[ "$GUARD_SNAPSHOT" == "$PRODUCTION_REF|$TESTING_REF|$TESTING_HOST_NAME|$TESTING_SSH_KEY|$DRY_RUN|$PRODUCTION_ENV_FILE|$TESTING_ENV_FILE|$SSH_CONFIG_FILE" ]] \
    || refuse "the env file changed the guard's settings"
  [[ "$PRODUCTION_REF" =~ ^[a-z]{20}$ && "$PRODUCTION_REF" != "$TESTING_REF" ]] || refuse "PRODUCTION_REF changed"
  [[ "$DRY_RUN" == 0 || "$DRY_RUN" == 1 ]] || refuse "DRY_RUN changed"
}

# production_guard: load and check ~/alembic-production.env (ALEMBIC_PRODUCTION_ENV for tests; the checks below
# don't trust the file's name, only what is in it). Sets SSH (array), VM, REMOTE (the VM folder), APP_KEY_FILE.
production_guard() {
  local env_file="$PRODUCTION_ENV_FILE"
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
  check_env_shape "$env_file"

  load_env_file "$env_file"
  recheck_guard
  # How Docker runs on the VM (VM_DOCKER, docs/runbooks/production.md §Shared machine): "system" (default: the
  # machine's Docker through sudo, for a VM of its own) or "rootless" (production's own rootless Docker daemon as
  # VM_USER, never sudo, for a machine shared with other services). Fixed from here on.
  VM_DOCKER="${VM_DOCKER:-system}"
  [[ "$VM_DOCKER" == system || "$VM_DOCKER" == rootless ]] || refuse "VM_DOCKER must be system or rootless"
  readonly VM_DOCKER

  local want="https://$PRODUCTION_REF.supabase.co"
  [[ "${SUPABASE_URL:-}" == "$want" ]] || refuse "SUPABASE_URL is not $want"
  [[ "${NEXT_PUBLIC_SUPABASE_URL:-}" == "$want" ]] || refuse "NEXT_PUBLIC_SUPABASE_URL is not $want"
  [[ -n "${DATABASE_URL_POOLER:-}" ]] || refuse "DATABASE_URL_POOLER is not set"
  # The session pooler (port 5432), never the transaction pooler (6543): from the production VM's rootless Docker, a
  # 6543 connection wedged after its first larger result and every worker pass then waited for ever (2026-11-25).
  for v in DATABASE_URL_POOLER FETCH_PROXY_DATABASE_URL BACKUP_DATABASE_URL; do
    [[ "${!v:-}" != *:6543/* ]] || refuse "$v uses the transaction pooler (port 6543); use the session pooler (port 5432)"
  done
  local v t
  # Every database address in the file (any name whose value is a postgres address, and the known names).
  ENV_NAMES=$(env_names)
  for v in DATABASE_URL DATABASE_URL_POOLER FETCH_PROXY_DATABASE_URL BACKUP_DATABASE_URL $ENV_NAMES; do
    [[ -z "${!v:-}" ]] && continue
    case "$v" in DATABASE_URL|DATABASE_URL_POOLER|FETCH_PROXY_DATABASE_URL|BACKUP_DATABASE_URL) ;; *) [[ "${!v}" == postgres*://* ]] || continue ;; esac
    [[ "${!v}" == postgres*://* ]] || refuse "$v is not a postgres address"
    # The pooler's user is <role>.<ref>; the direct host is db.<ref>.supabase.co: the ref must be there, not elsewhere.
    db_ref_to_var "${!v}"
    [[ "$DBREF" == "$PRODUCTION_REF" ]] || refuse "$v is not the production project's database (its user or host)"
  done
  for v in APP_URL NEXT_PUBLIC_APP_URL; do
    [[ -z "${!v:-}" || "${!v}" == https://* ]] || refuse "$v is not an https address"
  done

  # Never testing's services: these values are compared with the same lines of the testing env file (only those
  # lines are read; nothing is printed). Each production service gets its own bucket, token, key and machine.
  read_testing_lines
  for v in R2_BUCKET R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY INSTABOX_API_KEY INSTABOX_SANDBOX_ID GITHUB_APP_ID RESEND_API_KEY SUPABASE_SECRET_KEY; do
    testing_value "$v"; t="$TV"
    [[ -z "$t" || "${!v:-}" != "$t" ]] || refuse "$v is testing's value (the same line in the testing env file); production needs its own"
  done
  local pair
  for pair in BACKUP_S3_BUCKET:R2_BUCKET BACKUP_S3_ACCESS_KEY_ID:R2_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY:R2_SECRET_ACCESS_KEY; do
    testing_value "${pair#*:}"; t="$TV"
    v="${pair%%:*}"
    [[ -z "$t" || "${!v:-}" != "$t" ]] || refuse "$v is testing's ${pair#*:}; the backups get their own"
  done

  [[ -n "${VM_HOST:-}" && -n "${VM_USER:-}" ]] || refuse "VM_HOST and VM_USER (the production VM) must be set"
  [[ "$VM_HOST" =~ ^[A-Za-z0-9.-]+$ && "$VM_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] || refuse "VM_HOST or VM_USER has odd characters"
  [[ "$VM_DOCKER" != rootless || "$VM_USER" != root ]] || refuse "VM_DOCKER=rootless runs as an ordinary user, never root (VM_USER)"
  # Never the testing VM: compare with the testing env file's VM_HOST line (only that line is read), as written and as
  # ssh resolves both (an alias in ~/.ssh/config that points at the testing machine counts as the testing VM).
  local testing_host a b
  testing_value VM_HOST; testing_host="$TV"
  if [[ -n "$testing_host" ]]; then
    for a in "$(echo "$VM_HOST" | tr '[:upper:]' '[:lower:]')" "$(ssh_hostname "$VM_HOST")"; do
      for b in "$(echo "$testing_host" | tr '[:upper:]' '[:lower:]')" "$(ssh_hostname "$testing_host")"; do
        [[ -z "$a" || "$a" != "$b" ]] || refuse "VM_HOST is the testing VM ($testing_host)"
      done
    done
  fi

  PROD_SSH_KEY="${PROD_SSH_KEY:-$HOME/.ssh/alembic_production_ed25519}"
  [[ "$PROD_SSH_KEY" != "$TESTING_SSH_KEY" ]] || refuse "PROD_SSH_KEY is the testing key"
  is_dry_run || [[ -f "$PROD_SSH_KEY" ]] || refuse "PROD_SSH_KEY $PROD_SSH_KEY not found"
  APP_KEY_FILE="${GITHUB_APP_PRIVATE_KEY_FILE:-$HOME/alembic-production-app.pem}"

  SSH=(ssh ${SSH_CONFIG_FILE:+-F "$SSH_CONFIG_FILE"} -i "$PROD_SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes)
  VM="$VM_USER@$VM_HOST"
  REMOTE="alembic-production"
  export PRODUCTION_REF
}

# The VM side of the guard, put first in every remote command: the folder must carry the marker bootstrap-vm.sh wrote
# for this very project (so a deploy can't land on a machine that wasn't set up as this production), and the Docker
# mode the VM was set up with (~/alembic-production/.docker-mode; none = system) must be VM_DOCKER's. Then it defines
# what the scripts use on the VM: dk (docker), sctl (systemctl), jctl (journalctl), own DIR… (hand a folder the
# containers write to the VM user), quiet CMD… (runs CMD silently; on failure shows its last lines and fails), DMODE (system|rootless) and CUSER (the user the gateway and the backup run as
# inside their containers).
#   system:   dk = sudo docker, sctl = sudo systemctl (system units), own = sudo chown, CUSER = the VM user's uid:gid;
#             refused when the user has a rootless Docker of its own (a rootless VM whose marker went missing).
#   rootless: never sudo. DOCKER_HOST is production's own daemon (/run/user/<uid>/docker.sock), set here and nowhere
#             else; the VM user must not be in a group that is root on the machine (docker, sudo, admin, wheel, lxd,
#             incus-admin, libvirt, disk) nor able to write the
#             machine's Docker socket; the daemon must answer and say it is rootless. dk = docker, sctl/jctl =
#             --user, CUSER = 0:0 (root in the user namespace, which is the VM user on the host: the bind-mounted
#             folders are the VM user's, so container and host agree on who owns them); own chowns to 0:0 from inside
#             a throwaway container, only when something there belongs to a subordinate id.
remote_guard() {
  local mode="${VM_DOCKER:-system}"
  # shellcheck disable=SC2016  # the $(...) runs on the VM
  printf '[ "$(cat ~/%s/.production-ref 2>/dev/null)" = "%s" ] || { echo "refusing: this VM is not set up as production %s (ops/production/bootstrap-vm.sh)"; exit 1; }; ' \
    "$REMOTE" "$PRODUCTION_REF" "$PRODUCTION_REF"
  # shellcheck disable=SC2016
  printf '__m="$(cat ~/%s/.docker-mode 2>/dev/null || echo system)"; [ "$__m" = "%s" ] || { echo "refusing: this VM runs Docker as $__m but VM_DOCKER is %s (set VM_DOCKER=$__m in the env file)"; exit 1; }; ' \
    "$REMOTE" "$mode" "$mode"
  if [[ "$mode" == rootless ]]; then
    # shellcheck disable=SC2016
    printf '%s' '[ "$(id -u)" != 0 ] || { echo "refusing: rootless production never runs as root"; exit 1; }; ' \
      'case " $(id -nG) " in *" docker "*|*" sudo "*|*" admin "*|*" wheel "*|*" lxd "*|*" incus-admin "*|*" libvirt "*|*" disk "*) echo "refusing: the production user is in a group that is root on this machine ($(id -nG)); on a shared machine it must not be (ops/production/bootstrap-vm.sh)"; exit 1;; esac; ' \
      '[ ! -w /var/run/docker.sock ] || { echo "refusing: the production user can use the machine'"'"'s Docker (root on the host); remove it from the docker group"; exit 1; }; ' \
      'export XDG_RUNTIME_DIR="/run/user/$(id -u)"; export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"; unset DOCKER_CONTEXT; ' \
      'quiet() { __o="$("$@" 2>&1)" || { printf "%s\n" "$__o" | tail -5; return 1; }; }; ' \
      'DMODE=rootless; CUSER=0:0; dk() { command docker "$@"; }; sctl() { command systemctl --user "$@"; }; jctl() { command journalctl --user "$@"; }; ' \
      'own() { for __d in "$@"; do [ -z "$(find "$__d" ! -user "$(id -u)" -print -quit 2>&1)" ] || dk run --rm --network none --memory=128m -v "$(cd "$__d" && pwd):/d" node:22-alpine chown -R 0:0 /d || return 1; done; }; ' \
      'dk info --format "{{json .SecurityOptions}}" </dev/null 2>/dev/null | grep -q "name=rootless" || { echo "refusing: production'"'"'s rootless Docker does not answer at $DOCKER_HOST (systemctl --user status docker; ops/production/bootstrap-vm.sh)"; exit 1; }; '
  else
    # shellcheck disable=SC2016
    printf '%s' '[ ! -e ~/.config/systemd/user/docker.service ] || { echo "refusing: this user runs its own rootless Docker; set VM_DOCKER=rootless in the env file"; exit 1; }; ' \
      'quiet() { __o="$("$@" 2>&1)" || { printf "%s\n" "$__o" | tail -5; return 1; }; }; ' \
      'DMODE=system; CUSER="$(id -u):$(id -g)"; dk() { sudo docker "$@"; }; sctl() { sudo systemctl "$@"; }; jctl() { sudo journalctl "$@"; }; ' \
      'own() { sudo chown -R "$(id -u):$(id -g)" "$@"; }; '
  fi
}

# migration_guard: called by every deploy script after its own checks, before anything is built or sent (a dry run
# too). Every migration in supabase/migrations must be recorded in production's supabase_migrations.schema_migrations,
# or it refuses with the missing files in order and the SQL-editor form to apply them (ops/check-migrations.ts: ONE
# read-only query on DATABASE_URL_POOLER, read from the environment, never printed). Found 2026-11-30: a deploy whose
# code needed unapplied migrations crash-looped the worker and stopped saving.
migration_guard() {
  local root tsx
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  tsx="$root/node_modules/.bin/tsx"
  [[ -x "$tsx" ]] || refuse "the migration check needs tsx ($tsx); run pnpm install"
  "$tsx" "$root/ops/check-migrations.ts" --migrations "$root/supabase/migrations" --address-from DATABASE_URL_POOLER \
    --target production ${ALLOW_PENDING_MIGRATIONS:+--allow "$ALLOW_PENDING_MIGRATIONS"} || exit 1
}

# The dry run's line on how Docker runs on the VM.
plan_docker_mode() {
  if [[ "$VM_DOCKER" == rootless ]]; then
    plan "use production's own rootless Docker as $VM_USER (DOCKER_HOST=unix:///run/user/<uid>/docker.sock), never sudo; refuse if $VM_USER is in the docker/sudo group or the daemon is not rootless"
  else
    plan "use the VM's Docker through sudo (VM_DOCKER=system, a VM of its own)"
  fi
}

# Run a command on the production VM after the VM-side guard.
on_vm() { "${SSH[@]}" "$VM" "$(remote_guard) $1"; }

# The env file's variable names, in order (for web.env and the dry-run listing).
env_names() {
  if [[ -n "${ENV_NAMES:-}" ]]; then printf '%s\n' "$ENV_NAMES"; return 0; fi
  { grep -oE '^(export +)?[A-Z_][A-Z0-9_]*=' "$PRODUCTION_ENV_FILE" || true; } | sed -E 's/^export +//; s/=$//' | awk '!seen[$0]++'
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

# The guard's functions can't be replaced either (by an env file or a script).
readonly -f refuse is_dry_run plan migration_guard load_env_file check_env_shape db_ref db_ref_to_var read_testing_lines testing_value ssh_hostname recheck_guard production_guard remote_guard plan_docker_mode on_vm env_names env_line app_key_line

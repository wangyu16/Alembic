# shellcheck shell=bash
# The TESTING deploy scripts' guard (apps/{web,worker,gateway,fetch-proxy}/scripts/deploy-testing.sh, zsh). Sourced
# after the script's `cd apps/<app>`, in place of reading the env file itself: it reads ~/alembic-testing.env (exported,
# as before) and refuses unless every database address in it is the testing project's, read where Supabase puts the ref
# (the pooler's user <role>.<ref>, or the direct host db.<ref>.supabase.co; never the password or a parameter), and the
# file never mentions the production project (once its ref is filled in, in ops/production/guard.sh: only that line is
# read; the production guard is never sourced here). The scripts keep their own SUPABASE_URL check after it.
# Check the testing env file without deploying: zsh -c 'cd apps/web && . ../../ops/testing/guard.sh && echo passes'
__tg_testing_ref="whbhiqnzknxnaxlulqga"
__tg_env="$HOME/alembic-testing.env"
__tg_root="$(cd ../.. && pwd)"   # every deploy script has already done `cd apps/<app>`; $0 differs between bash and zsh
[[ -f "$__tg_env" ]] || { echo "$__tg_env not found; refusing"; exit 1; }
__tg_prod=$(sed -n 's/^PRODUCTION_REF="\([a-z]*\)"$/\1/p' "$__tg_root/ops/production/guard.sh" 2>/dev/null || true)
if [[ -n "$__tg_prod" ]] && grep -q "$__tg_prod" "$__tg_env"; then
  echo "$__tg_env mentions the production project ($__tg_prod); refusing"; exit 1
fi
# ALEMBIC_MIGRATIONS_RECORDED is for the tests only (migration_guard below): never from the env file.
if grep -qE '^(export +)?ALEMBIC_MIGRATIONS_RECORDED=' "$__tg_env"; then
  echo "$__tg_env sets ALEMBIC_MIGRATIONS_RECORDED (tests only); refusing"; exit 1
fi
set -a
# shellcheck disable=SC1090
. "$__tg_env"
set +a

# The ref of a database address from its user (<role>.<ref>) or host (db.<ref>.supabase.co); empty if neither or they differ.
__tg_db_ref() {
  local u="${1#*://}" ui hp user host r1="" r2=""
  u="${u%%\?*}"
  if [[ "$u" == *@* ]]; then ui="${u%@*}"; hp="${u##*@}"; else ui=""; hp="$u"; fi
  user="${ui%%:*}"; host="${hp%%[:/]*}"
  case "$user" in *.*) r1="${user##*.}" ;; esac
  case "$host" in db.*.supabase.co) r2="${host#db.}"; r2="${r2%.supabase.co}" ;; esac
  if [[ -n "$r1" && -n "$r2" && "$r1" != "$r2" ]]; then echo ""; else echo "${r1:-$r2}"; fi
}
# Every name the file sets whose value is a postgres address, and the known database names.
for __tg_v in DATABASE_URL DATABASE_URL_POOLER DIRECT_URL FETCH_PROXY_DATABASE_URL BACKUP_DATABASE_URL \
    $(grep -oE '^(export +)?[A-Za-z_][A-Za-z0-9_]*=' "$__tg_env" | sed -E 's/^export +//; s/=$//' | sort -u); do
  eval "__tg_u=\"\${$__tg_v:-}\""
  [[ -z "$__tg_u" ]] && continue
  case "$__tg_v" in
    DATABASE_URL|DATABASE_URL_POOLER|DIRECT_URL|FETCH_PROXY_DATABASE_URL|BACKUP_DATABASE_URL) ;;
    *) [[ "$__tg_u" == postgres*://* ]] || continue ;;
  esac
  [[ "$(__tg_db_ref "$__tg_u")" == "$__tg_testing_ref" ]] || { echo "$__tg_v is not the testing project's database (its user or host); refusing"; exit 1; }
done
unset __tg_v __tg_u __tg_prod __tg_root __tg_env
unfunction __tg_db_ref 2>/dev/null || unset -f __tg_db_ref

# --dry-run: the guard and the migration check run, then the script stops (nothing built or sent).
# --allow-pending-migrations=NNNN[,NNNN…]: exactly these migrations may still be unapplied, for one whose header says the
# code goes first (it drops or narrows what the running code still uses). Never a blanket skip.
TESTING_DRY_RUN=0
TESTING_ALLOW_PENDING=""
for __tg_a in "$@"; do
  case "$__tg_a" in
    --dry-run) TESTING_DRY_RUN=1 ;;
    --allow-pending-migrations=*) TESTING_ALLOW_PENDING="${__tg_a#*=}" ;;
    --allow-pending-migrations) echo "--allow-pending-migrations takes the migration numbers, e.g. --allow-pending-migrations=0109; refusing"; exit 1 ;;
  esac
done
unset __tg_a
[[ -z "$TESTING_ALLOW_PENDING" ]] || printf '%s\n' "$TESTING_ALLOW_PENDING" | grep -qxE '[0-9]{4}(,[0-9]{4})*' || { echo "--allow-pending-migrations takes migration numbers, e.g. =0109 or =0109,0110; refusing"; exit 1; }
readonly TESTING_DRY_RUN TESTING_ALLOW_PENDING

# migration_guard: called by every testing deploy script after its own checks, before anything is built or sent. Every
# migration in supabase/migrations must be recorded in testing's supabase_migrations.schema_migrations, or it refuses
# with the missing files in order and the SQL-editor form to apply them (ops/check-migrations.ts: ONE read-only query
# on DATABASE_URL_POOLER, read from the environment, never printed). Found 2026-11-30: a worker deploy whose code
# needed 0107/0108 before they were applied crash-looped on "column j.kind does not exist" and saving stopped.
# With --dry-run the script stops here.
migration_guard() {
  local root tsx
  local -a allow=()
  root="$(cd ../.. && pwd)"   # the scripts are in apps/<app> (their own cd) when they call it
  if [[ -n "$TESTING_ALLOW_PENDING" ]]; then allow=(--allow "$TESTING_ALLOW_PENDING"); fi
  tsx="$root/node_modules/.bin/tsx"
  [[ -x "$tsx" ]] || { echo "the migration check needs tsx ($tsx); run pnpm install; refusing"; exit 1; }
  "$tsx" "$root/ops/check-migrations.ts" --migrations "$root/supabase/migrations" --address-from DATABASE_URL_POOLER \
    --target testing ${allow[@]+"${allow[@]}"} || exit 1
  if [[ "$TESTING_DRY_RUN" == 1 ]]; then echo "dry run: the guard and the migration check pass; nothing built or sent"; exit 0; fi
}

/**
 * A1: the cut-over reset of the production database (docs/runbooks/production.md §The switch; DecisionLog 2026-11-24
 * "A1 keeps accounts"). Turns the old production database (the pre-v3 schema, migrations 0001…0035) into the v3 schema
 * built by every migration in supabase/migrations, keeping people's accounts.
 *
 * One SQL program, run in ONE transaction by any of three runners: postgres.js (ops/production/a1-reset.ts, the
 * switch), psql in the restore drill's throwaway container (the rehearsal, `restore-drill.sh --then a1-reset`), PGlite
 * (the tests). The program:
 *   1. checks the target again inside the transaction (mode, sentinel, Supabase or not, not v3 yet, the old schema
 *      as expected or explicitly accepted, nothing outside `public` that a drop would take but the known few);
 *   2. saves the kept rows into temporary tables (gone at commit);
 *   3. drops every object in `public` (the schema itself, its grants and default privileges stay as Supabase made them);
 *   4. applies 0001…0035 in file order, restores the kept rows, applies 0036…the newest in file order (each recorded in
 *      supabase_migrations.schema_migrations as testing's script records them: version = the number, name = the rest,
 *      the first file of a shared number wins), so v3's migrations meet the accounts as they met testing's, and 0097 /
 *      0102 repair production's old auth rows;
 *   5. gives every account without a profile one (as the sign-up trigger would);
 *   6. verifies (kept rows identical, one profile per account, the sign-in columns non-null, every migration recorded,
 *      the schema's fingerprint, optionally equal to an expected one) and raises on any failure, so nothing commits.
 *
 * Kept (DecisionLog 2026-11-24): auth.* untouched except 0097/0102's repairs; public.profiles (every column),
 * public.admin_bootstrap_logins, public.admin_audit. Everything else in `public` (courses, documents, discovery, research
 * events, AI logs, reports, counters) is left behind: the final kept dump holds it, the repos hold the courses (A14).
 *
 * Never prints a row's values: only names, counts and hashes.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { EXPECTED_OLD_SCHEMA } from "./a1-old-schema";
import { redact, refOfDatabaseUrl } from "./backup";

/** The first v3 migration: files before it are the old (pre-v3) set production runs on. */
export const V3_FIRST = "0036";

/** Tables any v3 database has (from 0036, 0037, 0039, 0042, 0101): one of them present = not the old schema. */
export const V3_MARKERS = ["course_members", "write_queue", "course_installations", "ledger_accounts", "publish_runs", "sources", "backup_runs"] as const;

/** What is kept, and the exact columns (identical in the 0035 and the v3 schema; the test checks both). */
export const KEPT = {
  profiles: ["id", "github_username", "display_name", "created_at", "github_installation_id", "is_admin", "ai_status", "ai_requested_at", "ai_decided_at", "ai_decided_by"],
  admin_bootstrap_logins: ["login"],
  admin_audit: ["id", "actor_id", "target_id", "action", "reason", "created_at"],
} as const;
export type KeptTable = keyof typeof KEPT;

/** auth.users columns the sign-in service reads as non-null strings (0097). */
export const AUTH_TOKEN_COLUMNS = ["confirmation_token", "recovery_token", "email_change_token_new", "email_change", "phone_change",
  "phone_change_token", "email_change_token_current", "reauthentication_token"] as const;

/**
 * Objects outside `public` that depend on something in it, which the drop takes with it and the migrations make again
 * (pg_describe_object text). Anything else depending on `public` refuses the reset: it would be lost.
 */
export const ALLOWED_DEPENDENTS: readonly RegExp[] = [
  /^trigger on_auth_user_created on table auth\.users$/, // 0001
  /^policy staging owner (reads|uploads|updates|deletes) on table storage\.objects$/, // 0020
  /^policy course members (see|share) document presence on table realtime\.messages$/, // 0058 (v3 only)
  /^publication of table public\.\S+ in publication supabase_realtime$/, // 0056 (v3 only)
];

export type Mode = "production" | "rehearsal";
export interface Migration { file: string; version: string; name: string; sql: string }

export function readMigrations(dir: string): Migration[] {
  const files = readdirSync(dir).filter((f) => /^\d{4}_[A-Za-z0-9_]+\.sql$/.test(f)).sort();
  if (!files.length) throw new Error(`no migrations in ${dir}`);
  return files.map((file) => {
    const [version, ...rest] = file.replace(/\.sql$/, "").split("_");
    return { file, version: version!, name: rest.join("_"), sql: readFileSync(join(dir, file), "utf8") };
  });
}

/** sha256 of every migration's name and bytes: the same set at the rehearsal and at the switch. */
export function migrationsDigest(ms: readonly Migration[]): string {
  const h = createHash("sha256");
  for (const m of ms) h.update(`\0${m.file}\0`).update(m.sql);
  return h.digest("hex");
}

// ---------------------------------------------------------------------------------------------------------------
// SQL building blocks. Literals are made only by lit() (single quotes doubled) and from values checked here.
// ---------------------------------------------------------------------------------------------------------------

const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const HEX64 = /^[0-9a-f]{64}$/;
function hashOrEmpty(h: string | undefined, what: string): string {
  if (h === undefined || h === "") return "";
  if (!HEX64.test(h)) throw new Error(`${what} must be a 64-character sha256 hex`);
  return h;
}

/**
 * The schema's fingerprint as lines (one object or property per line; names and definitions, never data).
 * "old": coarse (tables, columns and types, functions, indexes, constraints, triggers, policies by name): stable
 * across Postgres versions, compared with the 0001…0035 build. "full": every definition and grant, the owner
 * written as OWNER: the v3 schema the reset made, compared with a fresh build (tests) or testing's (--expect-schema).
 * Run it with search_path = '' (every A1Db.rows does; the program sets it around its own uses) so names come out
 * qualified alike.
 */
export function fingerprintSql(level: "old" | "full"): string {
  const full = level === "full";
  const who = (oidExpr: string, ownerExpr: string) =>
    `case when ${oidExpr} = 0 then 'public' when ${oidExpr} = ${ownerExpr} then 'OWNER' else (select rolname from pg_catalog.pg_roles where oid = ${oidExpr}) end`;
  const parts = [
    `select 'rel ' || c.relkind::text || ' ' || c.relname${full ? ` || ' rls=' || c.relrowsecurity::text || ' force=' || c.relforcerowsecurity::text` : ""} as line
       from pg_catalog.pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S','f')`,
    `select 'col ' || c.relname || '.' || a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod)
            || case when a.attnotnull then ' not null' else '' end
            ${full ? `|| ' default=' || coalesce(pg_catalog.pg_get_expr(d.adbin, d.adrelid), '-') || ' identity=' || a.attidentity::text || ' generated=' || a.attgenerated::text` : ""}
       from pg_catalog.pg_class c join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
       left join pg_catalog.pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','f')`,
    `select 'fn ' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')'
            ${full ? `|| ' returns ' || coalesce(pg_catalog.pg_get_function_result(p.oid), '-') || ' kind=' || p.prokind::text || ' definer=' || p.prosecdef::text
            || ' volatile=' || p.provolatile::text || ' strict=' || p.proisstrict::text || ' config=' || coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-')
            || ' body=' || pg_catalog.md5(coalesce(p.prosrc, ''))` : ""}
       from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace`,
    `select 'idx ' || ic.relname${full ? ` || ' ' || pg_catalog.pg_get_indexdef(i.indexrelid)` : ""}
       from pg_catalog.pg_index i join pg_catalog.pg_class ic on ic.oid = i.indexrelid
      where ic.relnamespace = 'public'::regnamespace`,
    `select 'con ' || c.relname || '.' || k.conname${full ? ` || ' ' || pg_catalog.pg_get_constraintdef(k.oid)` : ""}
       from pg_catalog.pg_constraint k join pg_catalog.pg_class c on c.oid = k.conrelid
      where c.relnamespace = 'public'::regnamespace and k.contype <> 'n'`,
    `select 'trg ' || n.nspname || '.' || c.relname || '.' || t.tgname${full ? ` || ' ' || pg_catalog.pg_get_triggerdef(t.oid)` : ""}
       from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid = t.tgrelid join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       join pg_catalog.pg_proc f on f.oid = t.tgfoid
      where not t.tgisinternal and (c.relnamespace = 'public'::regnamespace or f.pronamespace = 'public'::regnamespace)`,
    `select 'pol ' || n.nspname || '.' || c.relname || '.' || p.polname
            ${full ? `|| ' cmd=' || p.polcmd::text || ' permissive=' || p.polpermissive::text
            || ' roles=' || coalesce((select pg_catalog.string_agg(${who("r", "c.relowner")}, ',' order by 1) from pg_catalog.unnest(p.polroles) r), '-')
            || ' using=' || coalesce(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '-')
            || ' check=' || coalesce(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '-')` : ""}
       from pg_catalog.pg_policy p join pg_catalog.pg_class c on c.oid = p.polrelid join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'${full ? ` or (n.nspname, c.relname) in (('storage', 'objects'), ('realtime', 'messages'))` : ""}`,
  ];
  if (full) {
    parts.push(
      `select 'view ' || c.relname || ' ' || pg_catalog.md5(pg_catalog.pg_get_viewdef(c.oid))
         from pg_catalog.pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('v','m')`,
      `select 'grant ' || c.relname || ' ' || ${who("x.grantee", "c.relowner")} || ' ' || x.privilege_type || case when x.is_grantable then ' +grant' else '' end
         from pg_catalog.pg_class c,
              pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner))) x
        where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S','f')`,
      `select 'grant ' || c.relname || '.' || a.attname || ' ' || ${who("x.grantee", "c.relowner")} || ' ' || x.privilege_type
         from pg_catalog.pg_class c join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped and a.attacl is not null,
              pg_catalog.aclexplode(a.attacl) x
        where c.relnamespace = 'public'::regnamespace`,
      `select 'grant ' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ') ' || ${who("x.grantee", "p.proowner")} || ' ' || x.privilege_type
         from pg_catalog.pg_proc p, pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f'::"char", p.proowner))) x
        where p.pronamespace = 'public'::regnamespace`,
      `select 'pub ' || pb.pubname || ' ' || c.relname
         from pg_catalog.pg_publication_rel pr join pg_catalog.pg_publication pb on pb.oid = pr.prpubid join pg_catalog.pg_class c on c.oid = pr.prrelid
        where c.relnamespace = 'public'::regnamespace`,
    );
  }
  return parts.join("\nunion all\n");
}

/** sha256 hex of the lines (sorted bytewise, one per line), in SQL. */
const hashOf = (linesQuery: string) =>
  `pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce((select pg_catalog.string_agg(line, E'\\n' order by line collate "C") from (${linesQuery}) h), ''), 'UTF8')), 'hex')`;

/** The same hash in TypeScript (for lines read back from a database). */
export function hashLines(lines: readonly string[]): string {
  const sorted = [...lines].sort((a, b) => (Buffer.compare(Buffer.from(a), Buffer.from(b))));
  return createHash("sha256").update(sorted.join("\n")).digest("hex");
}

export const EXPECTED_OLD_HASH = hashLines(EXPECTED_OLD_SCHEMA);

/** The expected old-schema lines as a SQL set. */
function expectedOldSql(): string {
  const body = EXPECTED_OLD_SCHEMA.join("\n");
  if (body.includes("$a1x$")) throw new Error("unexpected text in the expected schema");
  return `select pg_catalog.unnest(pg_catalog.string_to_array($a1x$${body}$a1x$, E'\\n')) as line`;
}

/** Objects outside `public` that depend on an object in it, as (description, allowed). */
function dependentsSql(): string {
  return `
    with pub as (
      select 'pg_catalog.pg_class'::regclass as cls, oid from pg_catalog.pg_class where relnamespace = 'public'::regnamespace
      union all select 'pg_catalog.pg_proc'::regclass, oid from pg_catalog.pg_proc where pronamespace = 'public'::regnamespace
      union all select 'pg_catalog.pg_type'::regclass, oid from pg_catalog.pg_type where typnamespace = 'public'::regnamespace
    ), dep as (
      select distinct d.classid, d.objid, d.objsubid
        from pg_catalog.pg_depend d join pub on pub.cls = d.refclassid and pub.oid = d.refobjid
       where d.deptype in ('n', 'a')
    ), outside as (
      select pg_catalog.pg_describe_object(dep.classid, dep.objid, dep.objsubid) as what,
             case dep.classid
               when 'pg_catalog.pg_class'::regclass then (select relnamespace from pg_catalog.pg_class where oid = dep.objid)
               when 'pg_catalog.pg_proc'::regclass then (select pronamespace from pg_catalog.pg_proc where oid = dep.objid)
               when 'pg_catalog.pg_type'::regclass then (select typnamespace from pg_catalog.pg_type where oid = dep.objid)
               when 'pg_catalog.pg_trigger'::regclass then (select c.relnamespace from pg_catalog.pg_trigger t join pg_catalog.pg_class c on c.oid = t.tgrelid where t.oid = dep.objid)
               when 'pg_catalog.pg_policy'::regclass then (select c.relnamespace from pg_catalog.pg_policy p join pg_catalog.pg_class c on c.oid = p.polrelid where p.oid = dep.objid)
               when 'pg_catalog.pg_rewrite'::regclass then (select c.relnamespace from pg_catalog.pg_rewrite r join pg_catalog.pg_class c on c.oid = r.ev_class where r.oid = dep.objid)
               when 'pg_catalog.pg_attrdef'::regclass then (select c.relnamespace from pg_catalog.pg_attrdef a join pg_catalog.pg_class c on c.oid = a.adrelid where a.oid = dep.objid)
               when 'pg_catalog.pg_constraint'::regclass then (select connamespace from pg_catalog.pg_constraint where oid = dep.objid)
               else 0::oid
             end as ns
        from dep
    )
    select what from outside where ns is distinct from 'public'::regnamespace`;
}

const allowedDependent = (what: string) => ALLOWED_DEPENDENTS.some((re) => re.test(what));

/** Columns the kept tables must have (in the old schema now, and in the v3 schema after). */
function keptColumnsMissingSql(): string {
  const rows = Object.entries(KEPT).flatMap(([t, cols]) => cols.map((c) => `(${lit(t)}, ${lit(c)})`));
  return `select k.t || '.' || k.c as line from (values ${rows.join(", ")}) k(t, c)
           where not exists (select 1 from information_schema.columns ic where ic.table_schema = 'public' and ic.table_name = k.t and ic.column_name = k.c)`;
}

const AUTH_NEEDED = {
  users: ["id", "raw_user_meta_data", "raw_app_meta_data", "banned_until", "created_at", "updated_at", ...AUTH_TOKEN_COLUMNS],
  identities: ["id", "user_id", "provider", "provider_id", "identity_data", "created_at", "updated_at"],
};
function authColumnsMissingSql(): string {
  const rows = Object.entries(AUTH_NEEDED).flatMap(([t, cols]) => cols.map((c) => `(${lit(t)}, ${lit(c)})`));
  return `select 'auth.' || k.t || '.' || k.c as line from (values ${rows.join(", ")}) k(t, c)
           where not exists (select 1 from information_schema.columns ic where ic.table_schema = 'auth' and ic.table_name = k.t and ic.column_name = k.c)`;
}

export interface CheckOptions {
  mode: Mode;
  acceptOldSchema?: string;
  /** supabase_migrations.schema_migrations exists (a query can't name a missing table, even in a branch not taken). */
  migrationTable?: boolean;
}

/**
 * The refusal checks as one query: rows (ord, name, ok, detail). Read-only; the dry run prints them, the program runs
 * them first and raises unless every row is ok. Details carry names and counts only.
 */
export function checksSql(o: CheckOptions): string {
  if (o.mode !== "production" && o.mode !== "rehearsal") throw new Error("mode must be production or rehearsal");
  const accept = hashOrEmpty(o.acceptOldSchema, "--accept-old-schema");
  const markers = V3_MARKERS.map((t) => `pg_catalog.to_regclass(${lit(`public.${t}`)})`).join(", ");
  return `
  with env as (
    select
      exists (select 1 from pg_catalog.pg_extension where extname in ('supabase_vault', 'pg_graphql', 'pgsodium'))
        or exists (select 1 from pg_catalog.pg_roles where rolname = 'supabase_admin' and rolsuper) as supabase,
      pg_catalog.to_regclass('a1_rehearsal.marker') is not null as sentinel
  ), old as (select ${hashOf(fingerprintSql("old"))} as h)
  select 1 as ord, 'target' as name,
         case ${lit(o.mode)}
           when 'production' then env.supabase and not env.sentinel and pg_catalog.current_database() = 'postgres'
           else env.sentinel and not env.supabase end as ok,
         ${lit(o.mode)} || ' mode; ' || case when env.supabase then 'a Supabase database' else 'not a Supabase database' end
           || '; rehearsal marker ' || case when env.sentinel then 'present' else 'absent' end
           || '; database ' || pg_catalog.current_database() as detail
    from env
  union all
  select 2, 'not v3 yet',
         coalesce((select count(*) from pg_catalog.unnest(array[${markers}]::regclass[]) m where m is not null), 0) = 0,
         coalesce('v3 tables present: ' || (select pg_catalog.string_agg(m::text, ', ') from pg_catalog.unnest(array[${markers}]::regclass[]) m where m is not null)
                  || ' (A1 has already run here, or this is not the old production)', 'no v3 table')
  union all
  select 3, 'migration records',
         ${o.migrationTable === false ? "true" : `(select count(*) = 0 from supabase_migrations.schema_migrations where version ~ '^[0-9]{4}$' and version >= ${lit(V3_FIRST)})`},
         ${o.migrationTable === false ? "'no supabase_migrations.schema_migrations yet (the reset makes it)'" : `(select count(*) || ' recorded, newest ' || coalesce(max(version) filter (where version ~ '^[0-9]{4}$'), 'none')
                           || coalesce('; v3 versions recorded: ' || nullif(count(*) filter (where version ~ '^[0-9]{4}$' and version >= ${lit(V3_FIRST)}), 0), '')
                           || coalesce('; records in another format (left as they are): ' || nullif(count(*) filter (where version !~ '^[0-9]{4}$'), 0), '')
                      from supabase_migrations.schema_migrations)`}
  union all
  select 4, 'kept tables', (select count(*) = 0 from (${keptColumnsMissingSql()}) m),
         coalesce('missing: ' || (select pg_catalog.string_agg(line, ', ') from (${keptColumnsMissingSql()}) m), 'profiles, admin_bootstrap_logins, admin_audit with every kept column')
  union all
  select 5, 'auth tables', (select count(*) = 0 from (${authColumnsMissingSql()}) m),
         coalesce('missing: ' || (select pg_catalog.string_agg(line, ', ') from (${authColumnsMissingSql()}) m), 'auth.users and auth.identities with the columns the checks read')
  union all
  select 6, 'old schema', old.h in (${lit(EXPECTED_OLD_HASH)}${accept ? `, ${lit(accept)}` : ""}),
         'fingerprint ' || old.h || case when old.h = ${lit(EXPECTED_OLD_HASH)} then ' = the 0001-0035 build'
           when old.h = ${lit(accept || "-")} then ' (differs from the 0001-0035 build; accepted with --accept-old-schema)'
           else ' differs from the 0001-0035 build ' || ${lit(EXPECTED_OLD_HASH)} || ': ' ||
             (select count(*) from ((${fingerprintSql("old")}) except (${expectedOldSql()})) x) || ' extra, ' ||
             (select count(*) from ((${expectedOldSql()}) except (${fingerprintSql("old")})) x) || ' missing (the dry run lists them); pass --accept-old-schema ' || old.h || ' once they are understood' end
    from old
  union all
  select 7, 'no extension in public', (select count(*) = 0 from pg_catalog.pg_extension where extnamespace = 'public'::regnamespace),
         coalesce('in public: ' || (select pg_catalog.string_agg(extname, ', ') from pg_catalog.pg_extension where extnamespace = 'public'::regnamespace)
                  || ' (the drop would take it; move it first, e.g. alter extension pg_trgm set schema extensions)', 'none')
  union all
  select 8, 'public objects are ours',
         (select count(*) = 0 from pg_catalog.pg_class where relnamespace = 'public'::regnamespace and relowner <> (select oid from pg_catalog.pg_roles where rolname = current_user))
           and (select count(*) = 0 from pg_catalog.pg_proc where pronamespace = 'public'::regnamespace and proowner <> (select oid from pg_catalog.pg_roles where rolname = current_user)),
         coalesce('owned by another role: ' || (select pg_catalog.string_agg(relname, ', ') from (
             select relname from pg_catalog.pg_class where relnamespace = 'public'::regnamespace and relowner <> (select oid from pg_catalog.pg_roles where rolname = current_user)
             union all select proname from pg_catalog.pg_proc where pronamespace = 'public'::regnamespace and proowner <> (select oid from pg_catalog.pg_roles where rolname = current_user)) o),
           'every table and function in public is ' || current_user || '''s')
  union all
  select 9, 'no other kind of object in public',
         (select count(*) = 0 from (
            select 1 from pg_catalog.pg_operator where oprnamespace = 'public'::regnamespace
            union all select 1 from pg_catalog.pg_opclass where opcnamespace = 'public'::regnamespace
            union all select 1 from pg_catalog.pg_opfamily where opfnamespace = 'public'::regnamespace
            union all select 1 from pg_catalog.pg_collation where collnamespace = 'public'::regnamespace
            union all select 1 from pg_catalog.pg_conversion where connamespace = 'public'::regnamespace
            union all select 1 from pg_catalog.pg_ts_config where cfgnamespace = 'public'::regnamespace
            union all select 1 from pg_catalog.pg_ts_dict where dictnamespace = 'public'::regnamespace) x),
         'operators, operator classes, collations, conversions, text search objects'
  union all
  select 10, 'nothing outside public depends on it but the known few',
         (select count(*) = 0 from (${dependentsSql()}) d where not (${ALLOWED_DEPENDENTS.map((re) => `d.what ~ ${lit(re.source)}`).join(" or ")})),
         coalesce('would be lost: ' || (select pg_catalog.string_agg(what, '; ') from (${dependentsSql()}) d where not (${ALLOWED_DEPENDENTS.map((re) => `d.what ~ ${lit(re.source)}`).join(" or ")})),
                  (select count(*) from (${dependentsSql()}) d) || ' known (made again by the migrations)')
  order by 1`;
}

export interface ProgramOptions {
  mode: Mode;
  migrations: readonly Migration[];
  /** The old schema's fingerprint, when it differs from the 0001..0035 build and the difference is understood. */
  acceptOldSchema?: string;
  /** The v3 schema's full fingerprint must equal this (e.g. testing's, from --fingerprint), or nothing commits. */
  expectSchema?: string;
  /** Tests only: change a migration's text before it is put in the program. */
  transform?: (file: string, sql: string) => string;
}

/** Report lines the program returns start with this (psql mixes other output in). */
export const REPORT_PREFIX = "A1|";
/** Lines of the `inspect` query (runProgram) start with this. */
export const INSPECT_PREFIX = "A1-INSPECT|";

/** The whole reset as one SQL text, to run inside one transaction. */
export function buildProgram(o: ProgramOptions): string {
  if (checksSql(o).includes("..")) throw new Error("the checks' text holds '..', which PL/pgSQL's FOR would misread");
  const expect = hashOrEmpty(o.expectSchema, "--expect-schema");
  const ms = o.migrations;
  if (!ms.length || ms[0]!.file >= V3_FIRST || !ms.some((m) => m.version >= V3_FIRST)) throw new Error("the migrations must hold the old set and the v3 set");
  for (const m of ms) if (/\$a1\$/.test(m.sql)) throw new Error(`${m.file} uses the program's own quote tag`);
  const cols = (t: KeptTable) => KEPT[t].join(", ");
  const apply = (m: Migration) => {
    const sql = o.transform ? o.transform(m.file, m.sql) : m.sql;
    return `
-- ===== ${m.file} =====
${sql}
;
insert into supabase_migrations.schema_migrations (version, name) values (${lit(m.version)}, ${lit(m.name)}) on conflict (version) do nothing;
do $a1$ begin
  if current_user <> pg_catalog.current_setting('a1.user') or pg_catalog.current_setting('search_path') <> pg_catalog.current_setting('a1.search_path') then
    raise exception 'A1: % changed the session (role or search_path); nothing is committed', ${lit(m.file)};
  end if;
  insert into a1_report (line) values (${lit(`applied ${m.file}`)});
end $a1$;`;
  };
  const tokenNull = AUTH_TOKEN_COLUMNS.map((c) => `u.${c} is null`).join(" or ");
  return `-- A1 reset program (generated; apps/backup/src/a1-reset.ts). Runs inside ONE transaction.
create temporary table a1_report (ord serial, line text not null) on commit drop;
do $a1$ begin
  perform pg_catalog.set_config('a1.user', current_user, true);
  perform pg_catalog.set_config('a1.search_path', pg_catalog.current_setting('search_path'), true);
end $a1$;

-- The migration records' table, only where there is none (Supabase's may belong to another role: never touched then).
do $a1$ begin
  if pg_catalog.to_regclass('supabase_migrations.schema_migrations') is null then
    if not exists (select 1 from pg_catalog.pg_namespace where nspname = 'supabase_migrations') then
      create schema supabase_migrations;
    end if;
    create table supabase_migrations.schema_migrations (version text not null primary key, statements text[], name text);
  end if;
end $a1$;

-- 1. The checks, again, inside the transaction.
do $a1$
declare a1_r record; a1_bad text := '';
begin
  perform pg_catalog.set_config('search_path', '', true);
  -- (FOR … IN with a query: the text must not hold two dots in a row, or PL/pgSQL reads an integer range.)
  for a1_r in ${checksSql({ mode: o.mode, acceptOldSchema: o.acceptOldSchema })} loop
    if not a1_r.ok then a1_bad := a1_bad || pg_catalog.chr(10) || '  ' || a1_r.name || ': ' || a1_r.detail; end if;
  end loop;
  if a1_bad <> '' then raise exception 'A1 refused:%', a1_bad; end if;
  perform pg_catalog.set_config('search_path', pg_catalog.current_setting('a1.search_path'), true);
end $a1$;
insert into a1_report (line) values ('checks passed (${o.mode})');

-- 2. The kept rows, saved (temporary: gone at commit or rollback).
create temporary table a1_kept_profiles on commit drop as select ${cols("profiles")} from public.profiles;
create temporary table a1_kept_bootstrap on commit drop as select ${cols("admin_bootstrap_logins")} from public.admin_bootstrap_logins;
create temporary table a1_kept_audit on commit drop as select ${cols("admin_audit")} from public.admin_audit;
create temporary table a1_counts on commit drop as select
  (select count(*) from a1_kept_profiles) as profiles, (select count(*) from a1_kept_bootstrap) as bootstrap,
  (select count(*) from a1_kept_audit) as audit, (select count(*) from auth.users) as users, (select count(*) from auth.identities) as identities;
insert into a1_report (line) select 'kept: ' || profiles || ' profiles, ' || bootstrap || ' bootstrap logins, ' || audit || ' admin audit rows; '
  || users || ' accounts, ' || identities || ' sign-in identities (auth, untouched)' from a1_counts;

-- 3. Every object in public dropped (the schema, its grants and default privileges stay).
do $a1$
declare a1_s text; a1_n int := 0;
begin
  perform pg_catalog.set_config('search_path', '', true);
  for a1_s in select pg_catalog.format('drop %s if exists %I.%I cascade', case c.relkind when 'f' then 'foreign table' else 'table' end, 'public', c.relname)
             from pg_catalog.pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','f') order by c.relname loop
    execute a1_s; a1_n := a1_n + 1;
  end loop;
  for a1_s in select pg_catalog.format('drop %s if exists %I.%I cascade', case c.relkind when 'm' then 'materialized view' when 'S' then 'sequence' else 'view' end, 'public', c.relname)
             from pg_catalog.pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('v','m','S') order by c.relname loop
    execute a1_s; a1_n := a1_n + 1;
  end loop;
  loop
    select pg_catalog.format('drop %s %s cascade', case p.prokind when 'a' then 'aggregate' when 'p' then 'procedure' else 'function' end, p.oid::regprocedure)
      into a1_s from pg_catalog.pg_proc p where p.pronamespace = 'public'::regnamespace order by p.oid limit 1;
    exit when a1_s is null;
    execute a1_s; a1_n := a1_n + 1;
  end loop;
  loop
    select pg_catalog.format('drop %s %s cascade', case t.typtype when 'd' then 'domain' else 'type' end, t.oid::regtype)
      into a1_s from pg_catalog.pg_type t
     where t.typnamespace = 'public'::regnamespace
       and not exists (select 1 from pg_catalog.pg_type e where e.typarray = t.oid)
       and (t.typtype <> 'c' or (select relkind from pg_catalog.pg_class where oid = t.typrelid) = 'c')
     order by t.oid limit 1;
    exit when a1_s is null;
    execute a1_s; a1_n := a1_n + 1;
  end loop;
  if exists (select 1 from pg_catalog.pg_class where relnamespace = 'public'::regnamespace)
     or exists (select 1 from pg_catalog.pg_proc where pronamespace = 'public'::regnamespace)
     or exists (select 1 from pg_catalog.pg_type where typnamespace = 'public'::regnamespace) then
    raise exception 'A1: public is not empty after the drop; nothing is committed';
  end if;
  perform pg_catalog.set_config('search_path', pg_catalog.current_setting('a1.search_path'), true);
  insert into a1_report (line) values ('dropped ' || a1_n || ' objects in public (and with them the trigger and policies the migrations make again)');
end $a1$;

-- 4a. The old set, 0001..0035.
${ms.filter((m) => m.file < V3_FIRST).map(apply).join("\n")}

-- 4b. The kept rows back (the 0035 shape is theirs).
insert into public.profiles (${cols("profiles")}) select ${cols("profiles")} from a1_kept_profiles;
insert into public.admin_bootstrap_logins (${cols("admin_bootstrap_logins")}) select ${cols("admin_bootstrap_logins")} from a1_kept_bootstrap on conflict (login) do nothing;
-- 0017 seeds the owner's login; a login production had removed stays removed.
delete from public.admin_bootstrap_logins b where not exists (select 1 from a1_kept_bootstrap k where k.login = b.login);
insert into public.admin_audit (${cols("admin_audit")}) overriding system value select ${cols("admin_audit")} from a1_kept_audit;
do $a1$ begin
  if exists (select 1 from public.admin_audit) then
    perform pg_catalog.setval(pg_catalog.pg_get_serial_sequence('public.admin_audit', 'id'), (select max(id) from public.admin_audit));
  end if;
  insert into a1_report (line) values ('kept rows restored');
end $a1$;

-- 4c. The v3 set, ${V3_FIRST}..the newest.
${ms.filter((m) => m.file >= V3_FIRST).map(apply).join("\n")}

-- 5. A profile for every account without one (as public.handle_new_user would have made it).
with made as (
  insert into public.profiles (id, github_username, display_name, is_admin, ai_status, ai_decided_at)
  select u.id, u.raw_user_meta_data ->> 'user_name',
         coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'user_name'),
         b.login is not null, case when b.login is not null then 'approved' else 'none' end, case when b.login is not null then now() end
    from auth.users u left join public.admin_bootstrap_logins b on b.login = u.raw_user_meta_data ->> 'user_name'
   where not exists (select 1 from public.profiles p where p.id = u.id)
  returning 1)
insert into a1_report (line) select 'profiles made for accounts without one: ' || count(*) from made;

-- 6. Verify; any failure raises and nothing commits.
do $a1$
declare a1_n bigint; a1_h text; a1_want text := ${lit(expect)}; a1_c record;
begin
  select * into a1_c from a1_counts;
  if (select count(*) from auth.users) <> a1_c.users then raise exception 'A1 verify: auth.users count changed'; end if;
  if (select count(*) from auth.identities) <> a1_c.identities then raise exception 'A1 verify: auth.identities count changed'; end if;
  select count(*) into a1_n from (select ${cols("profiles")} from a1_kept_profiles except select ${cols("profiles")} from public.profiles) x;
  if a1_n > 0 then raise exception 'A1 verify: % kept profile(s) not restored as they were', a1_n; end if;
  select count(*) into a1_n from (select ${cols("admin_bootstrap_logins")} from a1_kept_bootstrap except select ${cols("admin_bootstrap_logins")} from public.admin_bootstrap_logins) x;
  if a1_n > 0 or (select count(*) from public.admin_bootstrap_logins) <> a1_c.bootstrap then raise exception 'A1 verify: bootstrap logins differ'; end if;
  select count(*) into a1_n from (select ${cols("admin_audit")} from a1_kept_audit except select ${cols("admin_audit")} from public.admin_audit) x;
  if a1_n > 0 or (select count(*) from public.admin_audit) <> a1_c.audit then raise exception 'A1 verify: admin audit rows differ'; end if;
  select count(*) into a1_n from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id);
  if a1_n > 0 then raise exception 'A1 verify: % account(s) without a profile', a1_n; end if;
  if (select count(*) from public.profiles) <> a1_c.users then raise exception 'A1 verify: profiles (%) and accounts (%) differ', (select count(*) from public.profiles), a1_c.users; end if;
  select count(*) into a1_n from auth.users u where ${tokenNull} or u.created_at is null or u.updated_at is null
     or u.raw_app_meta_data is null or u.raw_user_meta_data is null
     or pg_catalog.jsonb_typeof(u.raw_app_meta_data) <> 'object' or pg_catalog.jsonb_typeof(u.raw_user_meta_data) <> 'object';
  if a1_n > 0 then raise exception 'A1 verify: % account(s) the sign-in service cannot read (null token/time/metadata)', a1_n; end if;
  select count(*) into a1_n from auth.identities i where i.created_at is null or i.updated_at is null
     or i.identity_data is null or pg_catalog.jsonb_typeof(i.identity_data) <> 'object';
  if a1_n > 0 then raise exception 'A1 verify: % identity row(s) the sign-in service cannot read', a1_n; end if;
  select count(*) into a1_n from (values ${ms.map((m) => `(${lit(m.version)})`).join(", ")}) v(version)
   where not exists (select 1 from supabase_migrations.schema_migrations s where s.version = v.version);
  if a1_n > 0 then raise exception 'A1 verify: % migration version(s) not recorded', a1_n; end if;
  if ${V3_MARKERS.map((t) => `pg_catalog.to_regclass(${lit(`public.${t}`)}) is null`).join(" or ")} then raise exception 'A1 verify: a v3 table is missing'; end if;
  perform pg_catalog.set_config('search_path', '', true);
  a1_h := ${hashOf(fingerprintSql("full"))};
  perform pg_catalog.set_config('search_path', pg_catalog.current_setting('a1.search_path'), true);
  if a1_want <> '' and a1_h <> a1_want then raise exception 'A1 verify: the schema fingerprint % is not the expected %', a1_h, a1_want; end if;
  insert into a1_report (line) values
    ('verified: ' || a1_c.users || ' accounts, ' || a1_c.identities || ' identities, ' || (select count(*) from public.profiles) || ' profiles ('
       || a1_c.profiles || ' kept), ' || a1_c.audit || ' audit rows, every account readable by the sign-in service'),
    ('migrations: ${ms.length} applied and recorded, ${ms[0]!.file} .. ${ms[ms.length - 1]!.file}'),
    ('schema fingerprint ' || a1_h || case when a1_want = '' then '' else ' = the expected one' end);
end $a1$;

select ${lit(REPORT_PREFIX)} || line as a1 from a1_report order by ord;
`;
}

// ---------------------------------------------------------------------------------------------------------------
// Runners
// ---------------------------------------------------------------------------------------------------------------

/** What the dry run and the reset need from a database connection. */
export interface A1Db {
  /** A read-only query (the adapter runs it in a read-only transaction where it can) → rows as plain objects. */
  rows(sql: string): Promise<Record<string, unknown>[]>;
  /**
   * The program inside ONE transaction; commit only when `commit`. Returns the a1 column's values (the report). With
   * `inspect`, that read-only query runs inside the same transaction after the program and its `line` values are
   * returned too (a trial's full fingerprint lines, before the rollback).
   */
  runProgram(program: string, commit: boolean, inspect?: string): Promise<string[]>;
}

export interface Check { ord: number; name: string; ok: boolean; detail: string }

export interface Plan {
  checks: Check[];
  ok: boolean;
  oldHash: string;
  lines: string[];
}

/** The dry run: the checks and the plan, read-only; names and counts, never values. */
export async function plan(db: A1Db, o: CheckOptions & { migrations: readonly Migration[] }): Promise<Plan> {
  const has = String(Object.values((await db.rows(`select pg_catalog.to_regclass('supabase_migrations.schema_migrations') is not null as x`))[0] ?? {})[0]);
  const checks = (await db.rows(checksSql({ ...o, migrationTable: has === "true" || has === "t" }))).map((r) => ({ ord: Number(r["ord"]), name: String(r["name"]), ok: r["ok"] === true || r["ok"] === "t", detail: String(r["detail"]) }));
  const ok = checks.every((c) => c.ok);
  const lines: string[] = [];
  const one = async (sql: string) => String(Object.values((await db.rows(sql))[0] ?? {})[0] ?? "");
  lines.push("A1 plan (dry run: nothing is changed)");
  lines.push(`  migrations: ${o.migrations.length} files, ${o.migrations[0]!.file} .. ${o.migrations[o.migrations.length - 1]!.file}; digest ${migrationsDigest(o.migrations)}`);
  lines.push("  checks:");
  for (const c of checks) lines.push(`    [${c.ok ? "ok" : "REFUSE"}] ${c.name}: ${c.detail}`);
  const oldLines = (await db.rows(`select line from (${fingerprintSql("old")}) f`)).map((r) => String(r["line"]));
  const oldHash = hashLines(oldLines);
  if (oldHash !== EXPECTED_OLD_HASH) {
    const want = new Set(EXPECTED_OLD_SCHEMA), have = new Set(oldLines);
    const extra = oldLines.filter((l) => !want.has(l)).sort(), missing = EXPECTED_OLD_SCHEMA.filter((l) => !have.has(l)).sort();
    lines.push(`  old schema differs from the 0001..0035 build: ${extra.length} extra, ${missing.length} missing (names only):`);
    for (const l of extra.slice(0, 60)) lines.push(`    + ${l}`);
    if (extra.length > 60) lines.push(`    + … ${extra.length - 60} more`);
    for (const l of missing.slice(0, 60)) lines.push(`    - ${l}`);
    if (missing.length > 60) lines.push(`    - … ${missing.length - 60} more`);
  }
  if (await one(`select pg_catalog.to_regclass('public.profiles') is not null and pg_catalog.to_regclass('auth.users') is not null`).then((v) => v === "true" || v === "t")) {
    lines.push("  kept (restored into the v3 tables):");
    for (const t of Object.keys(KEPT)) {
      const exists = await one(`select pg_catalog.to_regclass(${lit(`public.${t}`)}) is not null`);
      lines.push(`    public.${t}: ${exists === "true" || exists === "t" ? await one(`select count(*) from public.${t}`) : "absent"}`);
    }
    const u = (sql: string) => one(`select count(*) from auth.users u where ${sql}`);
    const i = (sql: string) => one(`select count(*) from auth.identities i where ${sql}`);
    lines.push("  accounts (auth schema, kept as they are):");
    lines.push(`    auth.users: ${await u("true")} (banned now: ${await u("u.banned_until > now()")}); auth.identities: ${await i("true")} (github: ${await i("i.provider = 'github'")})`);
    lines.push(`    accounts without a profile (the reset makes one): ${await u("not exists (select 1 from public.profiles p where p.id = u.id)")}`);
    lines.push("  sign-in repairs the reset runs (0097, 0102), rows affected:");
    lines.push(`    null token columns: ${await u(AUTH_TOKEN_COLUMNS.map((c) => `u.${c} is null`).join(" or "))}; null created/updated: ${await u("u.created_at is null or u.updated_at is null")}`);
    lines.push(`    null metadata: ${await u("u.raw_app_meta_data is null or u.raw_user_meta_data is null")}; metadata stored as a JSON string: ${await u("jsonb_typeof(u.raw_app_meta_data) = 'string' or jsonb_typeof(u.raw_user_meta_data) = 'string'")}`);
    lines.push(`    identities with null times: ${await i("i.created_at is null or i.updated_at is null")}; identity data as a JSON string: ${await i("jsonb_typeof(i.identity_data) = 'string'")}`);
  }
  const tables = (await db.rows(`select pg_catalog.format('%I', c.relname) as q, c.relname as n from pg_catalog.pg_class c
      where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') order by c.relname`)).map((r) => ({ q: String(r["q"]), n: String(r["n"]) }));
  lines.push(`  left behind (dropped; in the final kept dump), rows per table:`);
  for (const t of tables) if (!(t.n in KEPT)) lines.push(`    public.${t.n}: ${await one(`select count(*) from public.${t.q}`)}`);
  const deps = (await db.rows(`select what from (${dependentsSql()}) d order by 1`)).map((r) => String(r["what"]));
  lines.push(`  outside public, dropped with it and made again by the migrations: ${deps.length ? "" : "none"}`);
  for (const d of deps) lines.push(`    ${allowedDependent(d) ? "" : "NOT KNOWN: "}${d}`);
  // Who else is connected (by role and application name only): the old Fly worker or a forgotten script shows here.
  // The reset takes locks on every table and gives up after 15 s if a writer holds one (lock_timeout).
  const others = await db.rows(`select coalesce(usename::text, '?') as u, coalesce(nullif(application_name, ''), '-') as a, count(*) as n
      from pg_catalog.pg_stat_activity where datname = pg_catalog.current_database() and pid <> pg_catalog.pg_backend_pid()
       and backend_type = 'client backend' group by 1, 2 order by 3 desc, 1, 2`).catch(() => null);
  if (others) {
    lines.push(`  other sessions on this database now: ${others.length ? "" : "none"}`);
    for (const r of others.slice(0, 15)) lines.push(`    ${String(r["n"])} × role ${String(r["u"])}, application ${String(r["a"]).slice(0, 60)}`);
  }
  const cron = await db.rows(`select jobname::text as j, active::text as a from cron.job order by 1`).catch(() => null);
  if (cron) {
    lines.push(`  pg_cron jobs: ${cron.length ? cron.map((r) => `${String(r["j"])}${String(r["a"]) === "true" ? "" : " (inactive)"}`).join(", ") : "none"}`
      + (cron.length ? " (a job that runs during the reset can hold a lock past the 15 s lock timeout: the reset then fails safely; pause it first)" : ""));
  }
  lines.push(ok ? "  => the reset would run" : "  => the reset REFUSES (see [REFUSE] above)");
  return { checks, ok, oldHash, lines };
}

/** Every `a1` value in a result (one result set, or a list of them from a multi-statement text). */
export function collectReport(res: unknown): string[] {
  const out: string[] = [];
  const walk = (x: unknown) => {
    if (Array.isArray(x)) { for (const y of x) walk(y); return; }
    if (x && typeof x === "object") {
      const o = x as Record<string, unknown>;
      if (typeof o["a1"] === "string") out.push(o["a1"]);
      else if (Array.isArray(o["rows"])) walk(o["rows"]);
    }
  };
  walk(res);
  return out;
}

const TRIAL_ROLLBACK = Symbol("a1-trial-rollback");

/**
 * A1Db over postgres.js (the switch). rows(): a read-only transaction with search_path ''. runProgram(): one
 * transaction (statement timeout 30 min, lock timeout 15 s, so a writer left running makes it fail instead of wait),
 * rolled back unless `commit`.
 */
export function postgresJsDb(sql: postgres.Sql): A1Db {
  return {
    async rows(q) {
      return (await sql.begin("read only", async (tx) => {
        await tx.unsafe("set local search_path = ''");
        return [...(await tx.unsafe(q))];
      })) as unknown as Record<string, unknown>[];
    },
    async runProgram(program, commit, inspect) {
      let lines: string[] = [];
      try {
        await sql.begin(async (tx) => {
          await tx.unsafe("set local statement_timeout = '30min'");
          await tx.unsafe("set local lock_timeout = '15s'");
          lines = collectReport(await tx.unsafe(program));
          if (inspect) {
            await tx.unsafe("set local search_path = ''");
            lines.push(...[...(await tx.unsafe(inspect))].map((r) => `${INSPECT_PREFIX}${String((r as Record<string, unknown>)["line"])}`));
          }
          if (!commit) throw TRIAL_ROLLBACK;
        });
      } catch (e) {
        if (e !== TRIAL_ROLLBACK) throw e;
      }
      return lines;
    },
  };
}

/** A postgres.js connection for the runner: one connection, TLS for Supabase, notices collected (they are static migration texts). */
export function connect(url: string, mode: Mode, notices: string[]): postgres.Sql {
  return postgres(url, {
    max: 1, prepare: false, connect_timeout: 20, idle_timeout: 0,
    ssl: mode === "production" ? "require" : false,
    onnotice: (n) => { notices.push(String(n.message ?? "")); },
  });
}

/** Run the reset: the checks first (read-only), then the program in one transaction. Returns the report lines. */
export async function reset(db: A1Db, o: ProgramOptions & { commit: boolean; inspectFingerprint?: boolean }): Promise<{ plan: Plan; report: string[]; fingerprintLines: string[] }> {
  const p = await plan(db, o);
  if (!p.ok) {
    const why = p.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`).join("; ");
    throw new Error(`A1 refused: ${why}`);
  }
  const out = await db.runProgram(buildProgram(o), o.commit, o.inspectFingerprint ? `select line from (${fingerprintSql("full")}) f` : undefined);
  const report = out.filter((l) => l.startsWith(REPORT_PREFIX)).map((l) => l.slice(REPORT_PREFIX.length));
  const fingerprintLines = out.filter((l) => l.startsWith(INSPECT_PREFIX)).map((l) => l.slice(INSPECT_PREFIX.length));
  if (!report.some((l) => l.startsWith("verified:"))) {
    throw new Error(`A1: the program finished without its verification line${o.commit ? " (it may have committed: check the state)" : ""}`);
  }
  return { plan: p, report, fingerprintLines };
}

/** After a failure: is this still the old schema ("old"), already v3 ("v3"), or neither? Read-only. */
export async function stateOf(db: A1Db): Promise<"old" | "v3" | "unknown"> {
  const markers = V3_MARKERS.map((t) => `pg_catalog.to_regclass(${lit(`public.${t}`)})`).join(", ");
  const r = await db.rows(`select (select count(*) from pg_catalog.unnest(array[${markers}]::regclass[]) m where m is not null) as v3,
                                  pg_catalog.to_regclass('public.profiles') is not null as profiles`);
  const v3 = Number(r[0]?.["v3"] ?? -1), profiles = String(r[0]?.["profiles"]);
  if (v3 === 0 && (profiles === "true" || profiles === "t")) return "old";
  if (v3 === V3_MARKERS.length) return "v3";
  return "unknown";
}

/** The full fingerprint of a database (read-only): its hash and lines. */
export async function fingerprint(db: A1Db): Promise<{ hash: string; lines: string[] }> {
  const lines = (await db.rows(`select line from (${fingerprintSql("full")}) f`)).map((r) => String(r["line"]));
  return { hash: hashLines(lines), lines };
}

// ---------------------------------------------------------------------------------------------------------------
// The target guard (the runner's, before anything is sent; the program checks the database itself again).
// ---------------------------------------------------------------------------------------------------------------

export interface Refs { production: string; testing: string }

/** The refs from ops/production/guard.sh (the one place they are written). */
export function refsFromGuard(guardText: string): Refs {
  const production = /^PRODUCTION_REF="([a-z]{20})"$/m.exec(guardText)?.[1];
  const testing = /^TESTING_REF="([a-z]{20})"$/m.exec(guardText)?.[1];
  if (!production || !testing) throw new Error("ops/production/guard.sh has no PRODUCTION_REF / TESTING_REF; refusing");
  if (production === testing) throw new Error("the production and testing refs are the same; refusing");
  return { production, testing };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Refuses unless the address fits the mode. production: the production ref in the pooler user or the direct host,
 * the testing ref nowhere, and the confirmation equal to the production ref. rehearsal: a local address (localhost,
 * 127.0.0.1, ::1 or a unix socket) naming no Supabase host and neither ref anywhere. read-only (--fingerprint, and the
 * dry run in either mode): the same per mode, without the confirmation.
 */
export function checkTargetUrl(url: string, mode: Mode, refs: Refs, opts: { write: boolean; confirm?: string }): void {
  if (!/^postgres(ql)?:\/\//.test(url)) throw new Error("A1_DATABASE_URL is not a postgres address; refusing");
  let u: URL;
  try { u = new URL(url); } catch { throw new Error("A1_DATABASE_URL is not a valid address; refusing"); }
  const all = url.toLowerCase();
  if (all.includes(refs.testing)) throw new Error("the address names the testing project; refusing");
  if (mode === "production") {
    if (refOfDatabaseUrl(url) !== refs.production) throw new Error("the address is not the production project (its pooler user or db.<ref> host); refusing");
    if (opts.write && opts.confirm !== refs.production) throw new Error(`a production reset needs --confirm ${refs.production}; refusing`);
  } else {
    if (all.includes(refs.production)) throw new Error("--rehearsal, but the address names the production project; refusing");
    if (/supabase\.(co|com)|pooler\./.test(u.hostname.toLowerCase())) throw new Error("--rehearsal needs a throwaway local Postgres, not a Supabase host; refusing");
    const socket = u.hostname === "" && (u.searchParams.get("host") ?? "").startsWith("/");
    if (!LOCAL_HOSTS.has(u.hostname.toLowerCase()) && !socket) throw new Error("--rehearsal needs a local address (localhost, 127.0.0.1, ::1 or a unix socket); refusing");
  }
}

/** The address for messages: user@host:port/db, never the password. */
export function describeTarget(url: string): string {
  try {
    const u = new URL(url);
    return `${decodeURIComponent(u.username) || "(default user)"}@${u.hostname || u.searchParams.get("host") || "(socket)"}${u.port ? `:${u.port}` : ""}${u.pathname}`;
  } catch {
    return "(unparsable address)";
  }
}

export { redact };
export const refOfUrl = refOfDatabaseUrl;

export interface CliArgs {
  mode: Mode;
  action: "dry-run" | "reset" | "trial" | "fingerprint";
  confirm?: string;
  acceptOldSchema?: string;
  expectSchema?: string;
  printLines: boolean;
}

export function parseCli(argv: readonly string[]): CliArgs {
  const known = new Set(["--rehearsal", "--dry-run", "--trial", "--fingerprint", "--lines", "--confirm", "--accept-old-schema", "--expect-schema"]);
  const takesValue = new Set(["--confirm", "--accept-old-schema", "--expect-schema"]);
  const vals: Record<string, string> = {};
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!known.has(a)) throw new Error(`unknown argument ${a.startsWith("postgres") ? "(an address? it goes in A1_DATABASE_URL, never on the command line)" : a}`);
    if (takesValue.has(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      vals[a] = v;
    } else flags.add(a);
  }
  const acts = ["--dry-run", "--trial", "--fingerprint"].filter((f) => flags.has(f));
  if (acts.length > 1) throw new Error("choose one of --dry-run, --trial, --fingerprint");
  const action = acts[0] === "--dry-run" ? "dry-run" : acts[0] === "--trial" ? "trial" : acts[0] === "--fingerprint" ? "fingerprint" : "reset";
  hashOrEmpty(vals["--accept-old-schema"], "--accept-old-schema");
  hashOrEmpty(vals["--expect-schema"], "--expect-schema");
  return {
    mode: flags.has("--rehearsal") ? "rehearsal" : "production",
    action,
    confirm: vals["--confirm"],
    acceptOldSchema: vals["--accept-old-schema"],
    expectSchema: vals["--expect-schema"],
    printLines: flags.has("--lines"),
  };
}

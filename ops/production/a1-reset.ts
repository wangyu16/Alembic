/**
 * A1: reset the old production database to the v3 schema, keeping accounts (docs/runbooks/production.md §The switch).
 * The work is in apps/backup/src/a1-reset.ts; this only reads the address and the arguments and prints.
 *
 *   A1_DATABASE_URL=… npx tsx ops/production/a1-reset.ts --dry-run                       # the checks and the plan; changes nothing
 *   A1_DATABASE_URL=… npx tsx ops/production/a1-reset.ts --trial --confirm <ref> [--lines]  # everything, verified, then rolled back
 *   A1_DATABASE_URL=… npx tsx ops/production/a1-reset.ts --confirm <ref>                 # the reset (one transaction)
 *   A1_DATABASE_URL=… npx tsx ops/production/a1-reset.ts --fingerprint [--lines]         # the schema's fingerprint, read-only, any database
 *   … --rehearsal                       a throwaway local copy (local address + the a1_rehearsal.marker table) instead of production
 *   … --accept-old-schema <sha256>      the old schema differs from the 0001-0035 build and that difference is understood
 *   … --expect-schema <sha256>          the v3 schema's fingerprint must equal this (e.g. testing's), or nothing commits
 *
 * The address comes only from A1_DATABASE_URL (the session pooler, port 5432, as the backup uses), never from the
 * command line; the refs from ops/production/guard.sh. Never prints the password or any row's values.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as a1 from "../../apps/backup/src/a1-reset";

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = resolve(here, "../../supabase/migrations");

async function main(): Promise<number> {
  const args = a1.parseCli(process.argv.slice(2));
  const url = process.env["A1_DATABASE_URL"] ?? "";
  if (!url) throw new Error("A1_DATABASE_URL is not set");
  const refs = a1.refsFromGuard(readFileSync(resolve(here, "guard.sh"), "utf8"));
  if (args.action !== "fingerprint") {
    a1.checkTargetUrl(url, args.mode, refs, { write: args.action === "reset" || args.action === "trial", confirm: args.confirm });
  } else if (!/^postgres(ql)?:\/\//.test(url)) {
    throw new Error("A1_DATABASE_URL is not a postgres address");
  }
  const migrations = a1.readMigrations(MIGRATIONS);
  const notices: string[] = [];
  const local = args.mode === "rehearsal" || (args.action === "fingerprint" && a1.refOfUrl(url) === null);
  const sql = a1.connect(url, local ? "rehearsal" : "production", notices);
  const db = a1.postgresJsDb(sql);
  console.log(`A1 ${args.action} (${args.mode}) on ${a1.describeTarget(url)}`);
  try {
    if (args.action === "fingerprint") {
      const f = await a1.fingerprint(db);
      console.log(`schema fingerprint ${f.hash} (${f.lines.length} lines)`);
      if (args.printLines) for (const l of [...f.lines].sort()) console.log(l);
      return 0;
    }
    if (args.action === "dry-run") {
      const p = await a1.plan(db, { mode: args.mode, acceptOldSchema: args.acceptOldSchema, migrations });
      for (const l of p.lines) console.log(l);
      return p.ok ? 0 : 2;
    }
    const commit = args.action === "reset";
    let result: Awaited<ReturnType<typeof a1.reset>>;
    try {
      result = await a1.reset(db, { mode: args.mode, migrations, commit, acceptOldSchema: args.acceptOldSchema, expectSchema: args.expectSchema,
        inspectFingerprint: !commit && args.printLines });
    } catch (e) {
      const msg = a1.redact((e as Error).message);
      if (msg.startsWith("A1 refused:")) { console.error(msg); return 1; } // the read-only checks refused: the program was never sent
      console.error(`A1 FAILED: ${msg}`);
      if (!commit) { console.error("A trial always rolls back: no change to the schema, data, roles or jobs."); return 1; }
      // Whatever the error, look at the database itself (a new connection) rather than guess from the message.
      const check = a1.connect(url, local ? "rehearsal" : "production", []);
      try {
        const state = await a1.stateOf(a1.postgresJsDb(check));
        console.error(state === "old"
          ? "Checked on a new connection: the old schema is still there, nothing was committed (no change to the schema, data, roles or jobs)."
          : state === "v3"
            ? "Checked on a new connection: the v3 schema IS there: the reset committed. Do not roll back blindly: run --dry-run and compare its counts with the trial's."
            : "Checked on a new connection: the state is neither the old nor the v3 schema. Stop and look (--dry-run); the rollback is the final kept dump.");
      } catch (e2) {
        console.error(`Could not check the state (${a1.redact((e2 as Error).message)}): whether it committed is UNKNOWN. Run --dry-run before anything else.`);
      } finally {
        await check.end({ timeout: 5 });
      }
      return 1;
    }
    for (const l of result.report.filter((x) => !x.startsWith("applied "))) console.log(`  ${l}`);
    const distinct = [...new Set(notices)];
    if (distinct.length) console.log(`  ${notices.length} notice(s) from the migrations, e.g.: ${distinct.slice(0, 3).map((n) => n.slice(0, 120)).join(" | ")}`);
    if (!commit) {
      if (args.printLines) for (const l of [...result.fingerprintLines].sort()) console.log(`fp ${l}`);
      console.log("A1 TRIAL PASSED: everything ran and verified, then was rolled back (no change to the schema, data, roles or jobs).");
      return 0;
    }
    console.log("A1 DONE: committed. A second run is refused:");
    const again = await a1.plan(db, { mode: args.mode, migrations });
    for (const c of again.checks.filter((x) => !x.ok)) console.log(`  [REFUSE] ${c.name}: ${c.detail}`);
    return 0;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().then((code) => { process.exitCode = code; }, (e: Error) => {
  console.error(`A1 refused: ${a1.redact(e.message)}`);
  process.exitCode = 1;
});

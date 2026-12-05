/** The nightly backup's record and its age in monitor_signals (migration 0101; S6 minimal-cost production plan). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { evaluateSignals, type RawSignals } from "@alembic/notify";
import { asRole, freshDatabase } from "./discovery-pglite";

let db: PGlite;
const svc = <T,>(sql: string, p: unknown[] = []) => asRole(db, "service_role", () => db.query<T>(sql, p));
async function attempt(fn: () => Promise<unknown>): Promise<string> { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } }
const signals = async () => (await svc<{ s: RawSignals & Record<string, unknown> }>(`select public.monitor_signals() as s`)).rows[0]!.s;
const record = (ok: boolean, object: string | null, bytes: number | null, detail: string | null) =>
  svc(`select public.backup_record($1, $2, $3, $4)`, [ok, object, bytes, detail]);
const backupReading = async (expected: boolean) => evaluateSignals(await signals(), { backupsExpected: expected }).find((r) => r.signal === "backup")!;

beforeAll(async () => { db = await freshDatabase(); }, 120_000);
afterAll(async () => { await db?.close(); });

describe("[S6] backup_runs and the backup signal (0101)", () => {
  it("no run yet: null age; quiet where backups aren't expected, red where they are", async () => {
    const s = await signals();
    expect(s.backup_age_s).toBeNull();
    expect(s.backup_last_bytes).toBeNull();
    expect(s.backup_last_error).toBeNull();
    // 0100's keys are all still there (create or replace kept the whole function).
    expect(s).toHaveProperty("setup_problems");
    expect(s).toHaveProperty("worker_age_s");
    expect((await backupReading(false)).state).toBe("green");
    expect((await backupReading(true))).toMatchObject({ state: "red", value: "never backed up" });
  });

  it("a good run: age from its finish, its size; a later failure shows its error and is amber; ages turn amber and red", async () => {
    await record(true, "db/20261121T031700Z.dump.age", 2_200_000, null);
    let s = await signals();
    expect(Number(s.backup_age_s)).toBeLessThan(5);
    expect(Number(s.backup_last_bytes)).toBe(2_200_000);
    expect((await backupReading(true)).state).toBe("green");

    await record(false, null, null, "upload refused (403)");
    s = await signals();
    expect(s.backup_last_error).toBe("upload refused (403)");
    expect((await backupReading(true)).state).toBe("amber");

    // Time passes: 30 h since the good run (amber), then 51 h (red).
    await db.query(`update public.backup_runs set finished_at = finished_at - interval '30 hours'`);
    expect((await backupReading(true)).state).toBe("amber");
    await db.query(`update public.backup_runs set finished_at = finished_at - interval '21 hours'`);
    s = await signals();
    expect(Number(s.backup_age_s)).toBeGreaterThanOrEqual(51 * 3600 - 5);
    expect((await backupReading(false)).state).toBe("red"); // once one ran, it ages anywhere

    // A new good run clears the old error.
    await record(true, "db/20261123T031700Z.dump.age", 2_300_000, null);
    s = await signals();
    expect(s.backup_last_error).toBeNull();
    expect(Number(s.backup_last_bytes)).toBe(2_300_000);
    expect((await backupReading(true)).state).toBe("green");
  });

  it("refuses a good run without its object and size, and odd object names", async () => {
    expect(await attempt(() => record(true, null, null, null))).not.toBe("ok");
    expect(await attempt(() => record(true, "db/x; drop table", 1, null))).not.toBe("ok");
    expect(await attempt(() => record(false, null, null, "x".repeat(900)))).toBe("ok"); // detail cut to 500
    expect((await db.query<{ n: number }>(`select max(length(detail)) as n from public.backup_runs`)).rows[0]!.n).toBe(500);
  });

  it("keeps only the newest 400 rows", async () => {
    await db.query(`insert into public.backup_runs (ok, object_key, bytes, finished_at)
                    select true, 'db/old.dump.age', 1, now() - make_interval(days => 400 + g) from generate_series(1, 450) g`);
    await record(true, "db/20261124T031700Z.dump.age", 5, null);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from public.backup_runs`)).rows[0]!.n).toBe(400);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from public.backup_runs where object_key = 'db/20261124T031700Z.dump.age'`)).rows[0]!.n).toBe(1);
  });

  it("service role only: the API roles can neither record nor read", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      expect(await attempt(() => asRole(db, role, () => db.query(`select public.backup_record(true, 'db/a.dump.age', 1, null)`)))).toMatch(/permission denied/);
      expect(await attempt(() => asRole(db, role, () => db.query(`select * from public.backup_runs`)))).toMatch(/permission denied/);
      expect(await attempt(() => asRole(db, role, () => db.query(`select public.monitor_signals()`)))).toMatch(/permission denied/);
    }
  });
});

/**
 * The largest private file (owner 2026-12-03; Admin → Credit → "Largest private file"; `public.max_private_file_mb()`,
 * 0111): the most one file in a course's Private tab may be, in MB (1–95; 25 while none is set).
 */
import { clampPrivateFileMb, MB, PRIVATE_FILE_DEFAULT_MB } from "@alembic/package-contract";
import type { SqlClient } from "./sql-queue-store";

/** The limit in force, in MB. A database without 0111 reads the default (and logs it). */
export async function privateFileLimitMb(sql: SqlClient, log: (m: string) => void = (m) => console.warn(m)): Promise<number> {
  try {
    const { rows } = await sql.query<{ mb: string | null }>(`select public.max_private_file_mb()::text as mb`);
    return clampPrivateFileMb(rows[0]?.mb ?? null);
  } catch (e) {
    log(`largest private file: ${(e as Error).message}; using ${PRIVATE_FILE_DEFAULT_MB} MB`);
    return PRIVATE_FILE_DEFAULT_MB;
  }
}

/** The same limit in bytes. */
export async function privateFileLimitBytes(sql: SqlClient, log?: (m: string) => void): Promise<number> {
  return (await privateFileLimitMb(sql, log)) * MB;
}

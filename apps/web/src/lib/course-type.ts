import "server-only";
/**
 * A course's own type (extension-seams-v3 §6) where only its id is in hand: from its projected settings
 * (`packages.manifest->>'type'`); a course that records none follows the default type. Callers refuse a type this
 * Alembic doesn't carry (`SITE_TYPES.has`), never reading it as the default.
 */
import { siteTypeKeyOf, SITE_TYPES, type SiteType } from "@alembic/package-contract";
import { directDb } from "./db";

export async function courseTypeKey(packageId: string): Promise<string> {
  const sql = directDb();
  const { rows } = sql ? await sql.query<{ type: string | null }>(`select manifest->>'type' as type from public.packages where id = $1`, [packageId]) : { rows: [] };
  return siteTypeKeyOf(rows[0]);
}

/** The course's own type definition, or null for a type this Alembic doesn't carry. */
export async function courseDefinition(packageId: string): Promise<SiteType | null> {
  return SITE_TYPES.get(await courseTypeKey(packageId))?.definition ?? null;
}

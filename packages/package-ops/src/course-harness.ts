/**
 * Recording which release of the type package's tools last worked on a course (D5/D6,
 * docs/specs/v3/course-type-upgrades.md): `harness` in the course settings, written by a system row after an
 * assistant change of that release lands. The value comes from the server (the hand-in), never from the job. Pure.
 */
import { WorkingManifestV3Schema, type Harness } from "@alembic/package-contract";

/** The settings with `harness` set, or null when it already says so (or the settings can't be read). */
export function withHarness(manifestText: string | null, harness: Harness): string | null {
  if (manifestText === null) return null;
  let parsed;
  try { parsed = WorkingManifestV3Schema.safeParse(JSON.parse(manifestText)); } catch { return null; }
  if (!parsed.success) return null;
  const now = parsed.data.harness;
  if (now && now.name === harness.name && now.version === harness.version) return null;
  return `${JSON.stringify({ ...parsed.data, harness: { name: harness.name, version: harness.version } }, null, 2)}\n`;
}

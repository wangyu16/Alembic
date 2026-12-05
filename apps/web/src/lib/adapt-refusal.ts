/**
 * Why an address names no course that can be adapted (adapt-suggest-update-v3 §2; blind round G9, A1), in plain words.
 * A member of the course an address names reads the actual reason; anyone else reads what a course needs to be adapted
 * and what to check, the same whether or not a course is there (a private course is never disclosed, §2 "not changed").
 */
import { canAdapt, licenseLabel, LicenseSchema } from "@alembic/package-contract";

export interface AdaptTarget {
  /** The person asking is a member of that course. */
  member: boolean;
  v3: boolean;
  archived: boolean;
  /** It has a committed Publish. */
  published: boolean;
  /** Its licence id, or null. */
  licence: string | null;
}

const GENERIC =
  "No course that can be adapted was found at that address. A course can be adapted once its owner has published it, and only if its licence allows adapting. Check the address: paste the course's website, or its link in Alembic.";

export function adaptRefusal(c: AdaptTarget | null): string {
  if (!c || !c.member) return GENERIC;
  if (c.archived) return "This course is archived, so it can't be adapted. Restore it first (under your archived courses, on your workspace).";
  if (!c.v3) return "This course is in an older format that can't be adapted.";
  if (!c.published) return "This course isn't published yet: publish it first, then it can be adapted.";
  const lic = LicenseSchema.safeParse(c.licence);
  if (!lic.success) return "This course has no open licence, so it can't be adapted. Once its owner chooses an open licence and publishes it, it can be adapted.";
  if (!canAdapt(lic.data, lic.data).ok) return `This course's licence (${licenseLabel(lic.data)}) doesn't allow adapting. Once its owner chooses an open licence and publishes it, it can be adapted.`;
  return GENERIC;
}

import type { SupabaseClient } from "@supabase/supabase-js";
import { titleLine } from "@/lib/profile-details";

/**
 * Who made a course, as Discover's cards say it (owner request 2026-11-26): the course owner's name, then their title
 * and affiliation when filled in (migration 0105). Read for a whole results page in ONE call to
 * `discovery_course_owners(ids)` (migration 0106: listed courses only, the owner only, never a co-author).
 */

/** A listed course's owner, as a card shows them. */
export interface CardOwner {
  display_name: string | null;
  github_username: string | null;
  title: string | null;
  affiliation: string | null;
}

/** The most ids one call may carry (0106 refuses more; Discover's largest page, MAX_PAGE_SIZE). */
export const OWNERS_PER_CALL = 50;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * The owners of the listed courses among `ids`, keyed by course id, in one call. A course with no answer (unlisted,
 * or the function isn't there yet) is simply missing; a failed call is an empty map. Never throws.
 */
export async function fetchCourseOwners(
  client: Pick<SupabaseClient, "rpc">,
  ids: readonly string[],
): Promise<Record<string, CardOwner>> {
  const unique = [...new Set(ids)].slice(0, OWNERS_PER_CALL);
  if (!unique.length) return {};
  try {
    const { data, error } = await client.rpc("discovery_course_owners", { p_package_ids: unique });
    if (error || !Array.isArray(data)) return {};
    const out: Record<string, CardOwner> = {};
    for (const row of data as Array<Record<string, unknown> | null>) {
      const id = text(row?.["package_id"]);
      if (!row || !id || !unique.includes(id)) continue;
      out[id] = {
        display_name: text(row["display_name"]),
        github_username: text(row["github_username"]),
        title: text(row["title"]),
        affiliation: text(row["affiliation"]),
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** The owner's name: the display name, else the GitHub name. Never an email address (a name that is one is skipped). */
export function ownerName(o: CardOwner | null | undefined): string | null {
  const shown = o?.display_name?.trim();
  if (shown && !EMAIL.test(shown)) return shown;
  const gh = o?.github_username?.trim();
  return gh && !EMAIL.test(gh) ? gh : null;
}

/**
 * "Yu Wang · Associate Professor · University of Louisiana at Lafayette": the name, then the title and affiliation
 * that are filled in. Null when there is no name to show (the card then credits the course as before).
 */
export function authorLine(o: CardOwner | null | undefined): string | null {
  const name = ownerName(o);
  if (!name) return null;
  const rest = titleLine(o);
  return rest ? `${name} · ${rest}` : name;
}

import "server-only";
/**
 * The course type's update offer (D5, docs/specs/v3/course-type-upgrades.md): when the pinned release of the type
 * package's tools differs from the one the course records, and the release declares an offered task, Needs you holds
 * one "update" item for the owner and deputy. Keyed by the release: answered (started or dismissed) it never comes back
 * until the next release; once the course records the release, a live one goes away.
 */
import { assistantReleaseFor, SITE_TYPES, siteTypeKeyOf, updateOffer, type Harness } from "@alembic/package-contract";
import { createServiceClient } from "@/lib/supabase/service";

export const UPDATE_TARGET = "alembic.json";

/**
 * One offer at a time, for every member (blind re-check R3): an offer of an earlier release goes as soon as a newer one
 * exists, whoever opens the course (update_offers_retire, migration 0081). Never throws.
 */
export async function retireOldOffers(packageId: string): Promise<void> {
  const admin = createServiceClient();
  if (!admin) return;
  await admin.rpc("update_offers_retire", { p_package: packageId }).then(() => {}, () => {});
}

/** `typeKey`: the course's own type (`type@major`; a course that records none follows the default type). */
export async function raiseUpdateOffer(packageId: string, recorded: Harness | undefined, type: string | undefined): Promise<void> {
  const typeKey = siteTypeKeyOf({ type });
  // A course type that offers nothing (or one this Alembic doesn't carry) costs nothing here.
  const def = SITE_TYPES.get(typeKey)?.definition;
  if (!def?.tasks?.some((t) => t.offer)) return;
  const admin = createServiceClient();
  if (!admin) return;
  const release = assistantReleaseFor(typeKey, process.env["ALEMBIC_ASSISTANT_PINS"]);
  const task = updateOffer(recorded, release, def);
  if (!task || !release) {
    await admin.rpc("needs_you_obsolete", { p_package: packageId, p_target: UPDATE_TARGET, p_kinds: ["update"] });
    return;
  }
  // One offer at a time: an offer of an earlier release goes once a newer one is offered (blind round A M2: two showed).
  await admin.from("needs_you").update({ state: "obsolete" }).eq("package_id", packageId).eq("kind", "update")
    .eq("payload->>from", "course-type").in("state", ["waiting", "shown"]).neq("dedupe_key", `update:${release.version}`);
  await admin.rpc("needs_you_raise", {
    p_package: packageId, p_kind: "update", p_origin: "platform", p_dedupe: `update:${release.version}`, p_target: UPDATE_TARGET,
    // Its own plain title (blind round 3 P4), never confused with the updates of a course adapted from another.
    p_payload: { from: "course-type", task: task.id, release: release.version, title: "Course checks can be brought up to date",
      detail: "Optional. The assistant has a newer version of the checks it runs on courses like this one; updating lets it read your course again with them. Your pages stay as they are; anything it would change comes to you as a question. It uses credits because the assistant does the work. If you choose Not now, it keeps helping as it does today.", size: task.size },
    p_supersede: false,
  });
}

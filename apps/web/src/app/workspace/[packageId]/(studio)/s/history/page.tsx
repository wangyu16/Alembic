import Link from "next/link";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { LocalTime } from "@/lib/local-time";
import { sectionHref } from "@/lib/course-sections";
import { SubmitButton } from "../../../../submit-button";
import { createSnapshotAction } from "../../history/actions";
import { Outcome, SectionHead, SectionMain } from "../section-ui";

export const dynamic = "force-dynamic";

/**
 * History & snapshots (⋯ menu, course-map-v3 §2). Step 2a: the course's snapshots, moved here from the overview's
 * Snapshots panel (name the course as it is now, see what changed since); each page's History stays on its page.
 * Step 2b adds the course-wide History.
 */
export default async function HistorySection({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ m?: string }> }) {
  const { packageId } = await params;
  const { m: message } = await searchParams;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(sectionHref(packageId, "history"))}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const { data: snapRows } = await supabase.from("course_snapshots").select("slug, name, created_at").eq("package_id", packageId).order("created_at", { ascending: false });
  const snaps = (snapRows ?? []) as Array<{ slug: string; name: string; created_at: string }>;
  return (
    <SectionMain>
      <SectionHead title="History & snapshots" lead="Name the course as it is now (for example “Fall 2026”), and later see what changed since. Each page’s own History is on that page (its page menu)." />
      <Outcome message={message} />
      <section className="panel p-4" data-testid="snapshots" aria-labelledby="snapshots-h">
        <h2 id="snapshots-h" className="font-medium">Snapshots ({snaps.length})</h2>
        <form action={createSnapshotAction.bind(null, packageId)} className="mt-2 flex flex-wrap gap-2">
          <input name="name" required maxLength={120} placeholder="Fall 2026" aria-label="Name of the snapshot" className="input min-w-0 flex-1 basis-40" />
          <SubmitButton className="btn btn-ghost" pending="Saving…">Save a snapshot</SubmitButton>
        </form>
        {snaps.length ? (
          <ul className="mt-3 space-y-1 text-sm">
            {snaps.map((sn) => (
              <li key={sn.slug}><Link prefetch={false} className="underline" href={`/workspace/${packageId}/snapshots/${sn.slug}`}>{sn.name}</Link> <span className="text-muted">· <LocalTime at={sn.created_at} /></span></li>
            ))}
          </ul>
        ) : <p className="mt-3 text-sm text-muted">No snapshots yet.</p>}
      </section>
    </SectionMain>
  );
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { can, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { MEMBER_COLUMNS, viewOf, type SourceRow } from "@/lib/sources";
import { MoveSources } from "./move-sources";

export const dynamic = "force-dynamic";

/**
 * Sources moved (owner 2026-12-05: "all private files in one place"): the per-person Sources page is retired; files
 * the course works from are kept in Private → Files, and the course type marks the ones the teacher registers as
 * sources. A person who still has entries on the old list moves them there in one step (their files into the folder
 * "Sources", their links and books onto one private page); anything that couldn't move stays listed here.
 */
export default async function SourcesPage({ params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/sources`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const { data: rows } = await supabase.from("sources").select(MEMBER_COLUMNS).eq("package_id", packageId).eq("uploader_id", user.id).is("removed_at", null).order("created_at", { ascending: true });
  const mine = ((rows ?? []) as unknown as Array<Omit<SourceRow, "storage_key" | "package_id" | "sha256">>).map(viewOf);
  const files = `/workspace/${packageId}/s/private/files`;
  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
      <h1 className="page-title">Sources moved to Private → Files</h1>
      <p className="mt-2 text-sm text-muted">
        The files you work from are now kept with the course’s other private files, in <Link className="underline" href={files}>Private → Files</Link>:
        all private files in one place, never published. There you choose which ones the course uses as sources.
      </p>
      {mine.length && can(role as Role, "edit.private") ? (
        <MoveSources packageId={packageId} filesHref={files}
          items={mine.map((s) => ({ id: s.id, title: s.title, kind: s.kind, href: s.kind === "file" ? `/api/sources/${encodeURIComponent(packageId)}/${encodeURIComponent(s.id)}` : s.address }))} />
      ) : mine.length ? (
        <p className="mt-4 text-sm text-muted">You still have {mine.length === 1 ? "an entry" : `${mine.length} entries`} on the old list; the people working on this course can move them to Private → Files.</p>
      ) : (
        <p className="mt-4"><Link className="btn btn-primary btn-sm" href={files}>Open Private → Files</Link></p>
      )}
    </main>
  );
}

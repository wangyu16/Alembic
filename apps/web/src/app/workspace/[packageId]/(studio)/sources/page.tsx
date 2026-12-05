import { redirect } from "next/navigation";
import { can, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { v3Enabled } from "@/lib/db";
import { MEMBER_COLUMNS, SOURCE_MAX_BYTES, SOURCE_MAX_LABEL, sourceDeps, viewOf, type SourceRow } from "@/lib/sources";
import { SourcesList } from "./sources-list";

export const dynamic = "force-dynamic";

const PROBLEM: Record<string, string> = {
  "not-yours": "Only the person who added that file can open it, unless they share it with the course.",
  "not-found": "That source isn't here any more.",
  unavailable: "Files can't be opened here right now.",
};

/**
 * Sources (workspace v3, module B4): the files, links and books each person keeps for their work on the course.
 * Read through the member's own connection, which can't see where a file is stored.
 */
export default async function SourcesPage({ params, searchParams }: { params: Promise<{ packageId: string }>; searchParams: Promise<{ problem?: string }> }) {
  const { packageId } = await params;
  const { problem } = await searchParams;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/sources`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const [{ data: rows }, { data: members }] = await Promise.all([
    supabase.from("sources").select(MEMBER_COLUMNS).eq("package_id", packageId).is("removed_at", null).order("created_at", { ascending: false }),
    supabase.rpc("course_member_profiles", { p: packageId }),
  ]);
  const names = new Map(((members ?? []) as Array<{ user_id: string; display_name: string | null; github_username: string | null }>)
    .map((m) => [m.user_id, m.display_name || m.github_username || "Someone"]));
  const items = ((rows ?? []) as unknown as Array<Omit<SourceRow, "storage_key" | "package_id" | "sha256">>).map((r) => {
    const v = viewOf(r);
    return { ...v, addedBy: v.uploaderId === user.id ? "You" : names.get(v.uploaderId) ?? "A former member", mine: v.uploaderId === user.id };
  });
  return (
    <main className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
      <h1 className="page-title">Sources</h1>
      <p className="mt-1 text-sm text-muted">
        Files, links and books you work from. A file stays private to the person who added it unless they share it with the course,
        and the assistant reads it only if they allow it. Sources are never part of the website.
      </p>
      {problem && PROBLEM[problem] ? <p role="alert" className="mt-3 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm text-ink">{PROBLEM[problem]}</p> : null}
      <SourcesList
        packageId={packageId}
        items={items}
        canAdd={can(role as Role, "source.upload")}
        isOwner={role === "owner"}
        filesAvailable={sourceDeps() !== null}
        maxBytes={SOURCE_MAX_BYTES}
        maxLabel={SOURCE_MAX_LABEL}
      />
    </main>
  );
}

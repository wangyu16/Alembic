import { renderDocument } from "@alembic/renderer";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { courseRepo, freshHead } from "@/lib/course-v3";
import { relatedDocs } from "@/lib/related-docs";
import { pageName } from "@/lib/page-name";
import { docHref } from "@/lib/studio";
import { getRenderTheme } from "@/lib/theme";

/**
 * A page related to the open one by the course type (its plan, what it plans, its pair), read beside it
 * (workspace UI v3 §7). Read-only here; "Open it" opens it to edit. Shown in a sealed frame (no scripts).
 */
export async function BesideView({ packageId, from, show }: { packageId: string; from: string; show: string }) {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: role } = user ? await supabase.rpc("course_role", { p: packageId }) : { data: null };
  if (!role) return <p className="px-4 py-4 text-sm text-muted">This page can&apos;t be shown here.</p>;
  const c = await courseRepo(packageId);
  if (!c) return <p className="px-4 py-4 text-sm text-muted">The course can&apos;t be reached right now.</p>;
  const head = await freshHead(packageId, c);
  // Only a page the course type relates to this one (never any path someone puts in the address).
  const rel = relatedDocs(from, () => true).find((r) => r.path === show);
  const text = rel ? await c.repo.readFile(head, show) : null;
  if (!rel || text === null) return <p className="px-4 py-4 text-sm text-muted">There is no such page beside this one.</p>;
  // Read-only: the rendered page without its scripts (formulas are rendered already; the frame runs nothing).
  const html = renderDocument(pageName(show), text, await getRenderTheme()).replace(/<script\b[\s\S]*?<\/script>/gi, "");
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-edge-soft px-4 py-2 text-sm">
        <span className="min-w-0 flex-1 truncate text-muted">{pageName(show)}</span>
        <a href={docHref(packageId, show)} className="btn btn-ghost btn-sm shrink-0">Open it</a>
      </div>
      <iframe title={pageName(show)} sandbox="" srcDoc={html} className="min-h-0 w-full flex-1 bg-canvas" data-testid="beside-frame" />
    </div>
  );
}

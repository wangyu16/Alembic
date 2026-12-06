import { redirect } from "next/navigation";
import { can, readAbout, type About, type Role } from "@alembic/package-contract";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { directDb, v3Enabled } from "@/lib/db";
import { assetsIndex } from "@/lib/assets-index";
import { assetSecret, assetUrlMap } from "@/lib/course-assets";
import { courseRepo } from "@/lib/course-v3";
import { pageName } from "@/lib/page-name";
import { githubBusy, GithubBusy } from "@/lib/github-busy";
import { AssetsBrowser } from "./assets-browser";

export const dynamic = "force-dynamic";

/** Assets (workspace UI v3 §6): every asset of the course, what it shows, where it is used, described in place. */
async function AssetsInner({ params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/signin?next=${encodeURIComponent(`/workspace/${packageId}/assets`)}`);
  const { data: role } = await supabase.rpc("course_role", { p: packageId });
  if (!role) redirect("/workspace");
  const idx = await assetsIndex(packageId);
  const saving = await savingDescriptions(packageId);
  if (!idx) return <main className="mx-auto max-w-2xl p-6"><p>This course can’t be reached right now.</p></main>;
  const mayPrivate = can(role as Role, "edit.private");
  const secret = assetSecret();
  const urls = secret ? assetUrlMap(packageId, idx.items.map((i) => ({ path: i.path, sha: i.sha })), mayPrivate, secret) : new Map<string, string>();
  // The groups by the course's own names for its units (a unit's folder is its slug).
  const c = await courseRepo(packageId);
  let units: Array<{ slug: string; title: string }> = [];
  try { const m = JSON.parse((c ? await c.repo.readFile(idx.head, "alembic.json") : null) ?? "{}") as { units?: typeof units; chapters?: typeof units }; units = m.units ?? m.chapters ?? []; } catch { units = []; }
  const unitTitle = new Map(units.map((u) => [u.slug, u.title]));
  const order = new Map(units.map((u, k) => [u.slug, k]));
  // An asset's chapter: its folder when it has one (a unit's slug), else the chapter of the first page that shows it.
  const unitOfPage = (page: string) => { const stem = (page.split("/").pop() ?? "").replace(/\.(slides|paged)?\.?md$/i, ""); return unitTitle.has(stem) ? stem : null; };
  const items = idx.items.filter((i) => mayPrivate || !i.private).map((i) => {
    const fromPages = i.usedBy.map(unitOfPage).find((x): x is string => Boolean(x));
    const key = (i.group && (unitTitle.has(i.group) || i.usedBy.length) ? i.group : "") || fromPages || "";
    const group = unitTitle.get(key) ?? (key ? key.replace(/[-_]+/g, " ").replace(/^\w/, (x) => x.toUpperCase()) : i.usedBy.length ? "Course" : "Not on any page");
    return {
    path: i.path, url: urls.get(i.path) ?? null, private: i.private,
    group,
    groupOrder: order.get(key) ?? (i.usedBy.length ? 900 : 999),
    file: i.path.split("/").pop() ?? i.path,
    // A description still on its way into the course shows as it will be, marked Saving… (G9 blind run).
    about: saving.get(i.path) ?? i.about, unreadable: i.about === null && !saving.has(i.path), saving: saving.has(i.path),
    usedBy: i.usedBy.map((p) => { const u = unitOfPage(p); const part = pageName(p).split(" · ")[1]; return { path: p, name: u && part ? `${unitTitle.get(u)} · ${part}` : pageName(p) }; }),
    alt: i.alt,
  };
  });
  return (
    <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <h1 className="page-title">Pictures &amp; media</h1>
      <p className="mt-1 text-sm text-muted">The pictures and files the course’s pages use. Describe each one (what it shows, its subject and topic) so it can be found by what it is about.</p>
      {/* A public place says so, every time (course-map-v3 V7); pictures of private pages are kept with Private. */}
      <p className="mt-3 flex flex-wrap items-baseline gap-2 rounded-lg border border-edge px-3 py-2 text-sm text-muted" data-testid="public-note">
        <span className="rounded border border-edge px-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink">Public</span>
        <span className="min-w-0 flex-1">Pictures and files public pages use are in your course’s public copy when you Publish, shown where the pages use them.{mayPrivate ? " Those marked private belong to private pages and are never published." : ""}</span>
      </p>
      <AssetsBrowser packageId={packageId} items={items} canEdit={can(role as Role, "edit.materials")} />
    </main>
  );
}

/** Descriptions saved but not in the course yet (the write queue's waiting changes to `.about.json` files), newest last. */
async function savingDescriptions(packageId: string): Promise<Map<string, About>> {
  const out = new Map<string, About>();
  const sql = directDb();
  if (!sql) return out;
  try {
    const { rows } = await sql.query<{ files: Array<{ path?: unknown; text?: unknown }> | null }>(
      `select payload->'files' as files from public.write_queue where package_id = $1 and kind = 'sync' and status in ('queued', 'processing', 'retry') order by created_at limit 200`, [packageId]);
    for (const r of rows) for (const f of Array.isArray(r.files) ? r.files : []) {
      if (typeof f.path !== "string" || !f.path.endsWith(".about.json") || typeof f.text !== "string") continue;
      const a = readAbout(f.text);
      if (a) out.set(f.path.slice(0, -".about.json".length), a.about);
    }
  } catch { /* the queue can't be read: the course's own descriptions are shown */ }
  return out;
}

export default async function AssetsPage(props: Parameters<typeof AssetsInner>[0]) {
  try { return await AssetsInner(props); } catch (e) {
    const busy = githubBusy(e);
    if (!busy) throw e;
    return <GithubBusy until={busy.until} back={`/workspace/${(await props.params).packageId}/course`} />;
  }
}

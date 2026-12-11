import { redirect } from "next/navigation";
import { can, readAbout, type About } from "@alembic/package-contract";
import { directDb, v3Enabled } from "@/lib/db";
import { assetsIndex } from "@/lib/assets-index";
import { assetSecret, assetUrlMap } from "@/lib/course-assets";
import { courseContext } from "@/lib/course-section-data";
import { pageName } from "@/lib/page-name";
import { githubBusy, GithubBusy } from "@/lib/github-busy";
import { moveTargets, placeFiles, placeView, readingPlaces, type DriveReading } from "@/lib/file-drive-views";
import { driveAction } from "../drive-actions";
import { MediaDrive } from "./assets-browser";

export const dynamic = "force-dynamic";

/**
 * Pictures & media (workspace UI v3 §6; a drive since file-drive-v3, owner 2026-12-10): every picture of the course in
 * its folders, with its preview, where it is used and its description; upload, move, rename, delete, download. Public
 * (V7). For people who may see Private, the pictures of private pages follow as their own place, marked Private.
 */
async function AssetsInner({ params }: { params: Promise<{ packageId: string }> }) {
  const { packageId } = await params;
  if (!v3Enabled()) redirect(`/workspace/${packageId}`);
  const ctx = await courseContext(packageId, `/workspace/${packageId}/assets`);
  if (!ctx) return <main className="mx-auto max-w-2xl p-6"><p>This course can’t be reached right now.</p></main>;
  const role = ctx.role;
  const idx = await assetsIndex(packageId);
  const saving = await savingDescriptions(packageId);
  if (!idx) return <main className="mx-auto max-w-2xl p-6"><p>This course can’t be reached right now.</p></main>;
  const mayPrivate = can(role, "edit.private");
  const secret = assetSecret();
  const urls = secret ? assetUrlMap(packageId, idx.items.map((i) => ({ path: i.path, sha: i.sha })), mayPrivate, secret) : new Map<string, string>();
  // The course's own names for its units: a unit's pictures' folder (its slug) is shown by the unit's title.
  let units: Array<{ slug: string; title: string }> = [];
  try { const m = (ctx.manifest ?? {}) as { units?: typeof units; chapters?: typeof units }; units = m.units ?? m.chapters ?? []; } catch { units = []; }
  const unitTitle = new Map(units.map((u) => [u.slug, u.title]));
  const items = idx.items.filter((i) => mayPrivate || !i.private).map((i) => ({
    path: i.path, url: urls.get(i.path) ?? null, private: i.private, file: i.path.split("/").pop() ?? i.path,
    // A description still on its way into the course shows as it will be, marked Saving… (G9 blind run).
    about: saving.get(i.path) ?? i.about, unreadable: i.about === null && !saving.has(i.path), saving: saving.has(i.path),
    usedBy: i.usedBy.map((p) => ({ path: p, name: pageName(p) })),
    alt: i.alt,
  }));
  const reading: DriveReading = { packageId, role, tree: ctx.tree, settings: (ctx.manifest ?? {}) as Record<string, unknown>, def: ctx.def, pageTitles: ctx.pageTitles, isPage: (p) => /\.md$/i.test(p), privateLimitBytes: 25 * 1024 * 1024 };
  const places = readingPlaces(reading);
  const canEdit = can(role, "edit.materials");
  const view = (key: string) => {
    const place = places.get(key);
    if (!place) return null;
    const v = placeView(reading, place);
    return { place, view: { ...v, folders: v.folders.map((f) => ({ ...f, label: unitTitle.get(f.label) ?? f.label })) }, files: placeFiles(reading, place) };
  };
  const media = view("media");
  const privateMedia = mayPrivate ? view("media-private") : null;
  const action = driveAction.bind(null, packageId);
  return (
    <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <h1 className="page-title">Pictures &amp; media</h1>
      <p className="mt-1 text-sm text-muted">The pictures the course’s pages use, in folders. Describe each one (what it shows, its subject and topic) so it can be found by what it is about. Moving or renaming a picture updates the pages that show it.</p>
      {media ? (
        <section className="mt-4" data-testid="assets-public">
          {/* A public place says so, every time (course-map-v3 V7): the drive labels itself by its place (Public). */}
          <MediaDrive packageId={packageId} place={media.view} files={media.files} others={moveTargets(reading, places, "media", ctx.site.on ? ctx.site.current : null)}
            items={items.filter((i) => !i.private)} canEdit={canEdit} mayAdd={canEdit} mayChange={canEdit} action={action} testId="media-drive" emptyText="No pictures yet. Pictures added to a page appear here, or add some." />
        </section>
      ) : <p className="mt-4 text-sm text-muted">This course’s type keeps no pictures.</p>}
      {privateMedia ? (
        <section className="mt-8 border-t border-edge-soft pt-4" data-testid="assets-private">
          <h2 className="font-medium text-ink">Pictures of private pages</h2>
          <MediaDrive packageId={packageId} place={privateMedia.view} files={privateMedia.files} others={[]}
            items={items.filter((i) => i.private)} canEdit={canEdit} mayAdd={false} mayChange={can(role, "delete.private")} action={action} testId="media-private-drive" emptyText="No pictures of private pages." />
        </section>
      ) : null}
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

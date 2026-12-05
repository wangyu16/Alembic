import "server-only";
/**
 * A course's chapter list (slug and title as written), for naming pages by their chapter's title (blind round 4 S5).
 * Empty when it can't be read: names then fall back to the file name, never fail.
 */
import type { ChapterTitles } from "@alembic/package-ops";
import { courseRepo } from "@/lib/course-v3";

export function chaptersFromManifest(text: string | null | undefined): ChapterTitles {
  try {
    const m = JSON.parse(text ?? "{}") as { units?: unknown; chapters?: unknown };
    const list = Array.isArray(m.units) ? m.units : Array.isArray(m.chapters) ? m.chapters : [];
    return list.filter((c): c is { slug: string; title: string } => !!c && typeof (c as { slug?: unknown }).slug === "string" && typeof (c as { title?: unknown }).title === "string")
      .map((c) => ({ slug: c.slug, title: c.title }));
  } catch {
    return [];
  }
}

export async function chapterTitles(packageId: string): Promise<ChapterTitles> {
  try {
    const c = await courseRepo(packageId);
    if (!c) return [];
    return chaptersFromManifest(await c.repo.readFile(await c.repo.head(), "alembic.json"));
  } catch {
    return [];
  }
}

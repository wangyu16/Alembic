import "server-only";
/**
 * Go to…'s index of a course (workspace UI v3 §4): each page's title and section headings at the course's head.
 * A file's headings are read once per version (its blob id) and remembered; at most 8 reads at a time.
 */
import { isServerOnlyPath } from "@alembic/package-contract";
import { courseRepo, freshHead } from "./course-v3";
import { kindOfPath } from "./orz-editor/kit";
import { headingsOf } from "./headings";

export interface GotoPage { path: string; title: string | null; sections: string[] }

const byBlob = new Map<string, { title: string | null; sections: string[] }>();
const byHead = new Map<string, GotoPage[]>(); // a course at one commit never changes

export async function gotoIndex(packageId: string): Promise<GotoPage[] | null> {
  const c = await courseRepo(packageId);
  if (!c) return null;
  const coords = { owner: c.owner, repo: c.name };
  const head = await freshHead(packageId, c);
  const known = byHead.get(`${packageId}@${head}`);
  if (known) return known;
  const tree = await c.client.listTreeEntries(coords, head);
  const docs = tree.entries.filter((e) => e.type === "blob" && kindOfPath(e.path) && !e.path.startsWith(".") && !isServerOnlyPath(e.path));
  const out: GotoPage[] = new Array(docs.length);
  let next = 0;
  const worker = async () => {
    for (let k = next++; k < docs.length; k = next++) {
      const e = docs[k]!;
      let h = byBlob.get(e.sha);
      if (!h) {
        h = headingsOf(Buffer.from(await c.client.getBlob(coords, e.sha)).toString("utf8"));
        if (byBlob.size >= 20_000) byBlob.delete(byBlob.keys().next().value!);
        byBlob.set(e.sha, h);
      }
      out[k] = { path: e.path, ...h };
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, docs.length) }, worker));
  if (byHead.size >= 200) byHead.delete(byHead.keys().next().value!);
  byHead.set(`${packageId}@${head}`, out);
  return out;
}

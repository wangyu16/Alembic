/**
 * What a course brought in from a computer left out, for the top of its overview (G9 re-check): in plain words by
 * kind ("1 source record, 2 pictures"), never a path; the files and why stay in a details toggle below it.
 */

type LeftOut = { path: string; why: string };

const KINDS: ReadonlyArray<{ test: (p: string) => boolean; one: string; many: string }> = [
  { test: (p) => p.startsWith("private/sources/"), one: "source record", many: "source records" },
  { test: (p) => p === "alembic.json" || p.split("/").some((s) => s.startsWith(".")), one: "settings file", many: "settings files" },
  { test: (p) => /\.md$/i.test(p), one: "page", many: "pages" },
  { test: (p) => /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(p), one: "picture", many: "pictures" },
];

/** "1 source record and 2 pages": each kind once, in the order above, then other files. */
export function leftOutWords(leftOut: ReadonlyArray<LeftOut>): string {
  const counts = new Map<string, { n: number; one: string; many: string }>();
  for (const x of leftOut) {
    const k = KINDS.find((k) => k.test(x.path)) ?? { one: "other file", many: "other files" };
    const c = counts.get(k.one) ?? { n: 0, one: k.one, many: k.many };
    c.n++;
    counts.set(k.one, c);
  }
  const parts = [...KINDS.map((k) => k.one), "other file"].flatMap((one) => { const c = counts.get(one); return c ? [`${c.n} ${c.n === 1 ? c.one : c.many}`] : []; });
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] ?? "";
}

/** The overview's message (`m`) and its details (`lo`: one "path: why" per line, the first 50). */
export function leftOutNote(title: string, leftOut: ReadonlyArray<LeftOut>): { m: string; lo: string } {
  const n = leftOut.length;
  const m = `“${title}” was brought in. Left out: ${leftOutWords(leftOut)}.`.slice(0, 600);
  const lo = leftOut.slice(0, 50).map((x) => `${x.path}: ${x.why}`).join("\n") + (n > 50 ? `\nand ${n - 50} more` : "");
  return { m, lo: lo.slice(0, 4000) };
}

import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SITE_TYPE, siteType } from "@alembic/package-contract";
import { cleanFile, runTry, slugOf, type TryDeps, type TryEvent } from "./pipeline";
import { EXAMPLES } from "./examples";
import { PARTS } from "./guides";
import { INTERIM_GUIDES } from "./interim-guides";

const def = siteType(DEFAULT_SITE_TYPE).definition;
const docOf = (id: string) => def.documents.find((d) => d.id === id)!;
const planning = new Set((def.relations ?? []).filter((r) => r.kind === "plans").map((r) => r.from));

const doc = (t: string) => `{{nyml\nkind: document\nformat: 1\ntitle: ${t}\n}}\n\n# ${t}\n`;
function deps(over: Partial<TryDeps> = {}): TryDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    write: vi.fn(async (system: string) => { calls.push(system.slice(0, 40)); return doc("x"); }),
    topicOk: vi.fn(async () => true),
    sources: vi.fn(async () => [{ title: "Photosynthesis", url: "https://en.wikipedia.org/wiki/Photosynthesis", extract: "Plants..." }]),
    check: vi.fn(() => []),
    example: vi.fn((part) => ({ path: `example/${part}.md`, text: doc("example") })),
    ...over,
  };
}
const collect = async (d: TryDeps, topic = "Photosynthesis") => { const ev: TryEvent[] = []; await runTry({ topic }, d, (e) => ev.push(e)); return ev; };

describe("runTry", () => {
  it("makes every part with an interim guide, the planning documents first, each at the definition's path and label", async () => {
    const ev = await collect(deps());
    const files = ev.filter((e) => e.type === "file") as Extract<TryEvent, { type: "file" }>[];
    const expected = def.documents.filter((d) => d.scope === "unit" && INTERIM_GUIDES[d.id]);
    expect(files).toHaveLength(expected.length);
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) {
      const d = docOf(f.part);
      expect(d.scope).toBe("unit");
      expect(f.path).toBe(d.path.replace("{unit}", "photosynthesis"));
      expect(f.kind).toBe(d.format);
    }
    for (const s of ev.filter((e) => e.type === "step") as Extract<TryEvent, { type: "step" }>[]) expect(s.title).toBe(docOf(s.part).label);
    const firstMaterial = files.findIndex((f) => !planning.has(f.part));
    expect(files.slice(firstMaterial).some((f) => planning.has(f.part))).toBe(false);
    expect(planning.size).toBeGreaterThan(0);
    expect(ev.at(-1)).toEqual({ type: "done" });
  });
  it("the document marked for sources ends with its Wikipedia attribution; the others don't", async () => {
    const files = (await collect(deps())).filter((e) => e.type === "file") as Extract<TryEvent, { type: "file" }>[];
    const withSources = files.filter((f) => INTERIM_GUIDES[f.part]!.sources);
    expect(withSources.length).toBeGreaterThan(0);
    for (const f of withSources) { expect(f.text).toContain("## Sources"); expect(f.text).toContain("CC BY-SA 4.0"); }
    for (const f of files.filter((x) => !INTERIM_GUIDES[x.part]!.sources)) expect(f.text).not.toContain("## Sources");
  });
  it("later parts are given the planning documents already made", async () => {
    const d = deps();
    await collect(d);
    const users = (d.write as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => c[1] as string);
    const plan = PARTS.find((p) => planning.has(p.id))!;
    expect(users[0]).not.toContain("(follow it)");
    expect(users.at(-1)).toContain(`${plan.title.toLowerCase()} (follow it)`);
  });
  it("has a ready-made example for every part, at the definition's path", () => {
    for (const p of PARTS) {
      expect(EXAMPLES[p.id], p.id).toBeDefined();
      expect(EXAMPLES[p.id]!.path).toBe(docOf(p.id).path.replace("{unit}", "photosynthesis"));
    }
  });
  it("retries a part that fails its check once, then uses the ready-made example", async () => {
    const check = vi.fn((_k: string, t: string) => (t.includes("bad") ? ["header"] : []));
    let n = 0;
    const d = deps({ check, write: vi.fn(async () => (++n <= 2 ? "bad" : doc("ok"))) });
    const ev = await collect(d);
    expect(ev.find((e) => e.type === "step" && e.part === PARTS[0]!.id && e.status === "example")).toBeTruthy();
    expect(ev.find((e) => e.type === "step" && e.part === PARTS[1]!.id && e.status === "done")).toBeTruthy();
  });
  it("a refused topic gets the ready-made sample, with no model writing", async () => {
    const d = deps({ topicOk: vi.fn(async () => false) });
    const ev = await collect(d, "something inappropriate");
    expect(ev[0]!.type).toBe("refused");
    expect(d.write).not.toHaveBeenCalled();
    expect(ev.filter((e) => e.type === "file")).toHaveLength(PARTS.length);
  });
});

describe("helpers", () => {
  it("slugs and cleans model output", () => {
    expect(slugOf("Photosynthesis & Light!")).toBe("photosynthesis-light");
    expect(slugOf("…")).toBe("sample");
    expect(cleanFile("```markdown\n{{nyml\nkind: document\n}}\n\n# A\n```")).toBe("{{nyml\nkind: document\n}}\n\n# A\n");
    expect(cleanFile("Here you go:\n{{nyml\nkind: document\n}}\n# A")).toBe("{{nyml\nkind: document\n}}\n# A\n");
  });
});

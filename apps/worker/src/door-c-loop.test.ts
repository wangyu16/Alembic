import { describe, expect, it } from "vitest";
import { classifyOutside } from "@alembic/package-ops";
import { CompareIncompleteError } from "@alembic/github-bridge";
import { changedBetween, doorCPass, EDITED_ITEMS_MAX, editedItems, newestOwnCommit, notWhileRecording, pushedByAlembic } from "./door-c-loop";

const tree = (files: Record<string, string>) => ({ entries: Object.entries(files).map(([path, sha]) => ({ path, mode: "100644", type: "blob", sha })), truncated: false });

describe("Door C at real-course size", () => {
  it("[RC.7] a push of more than 300 files is compared tree to tree (GitHub's compare can't list it), so forbidden content in it is still found", async () => {
    const before: Record<string, string> = { "study-guide/a.md": "s1" };
    const after: Record<string, string> = { "study-guide/a.md": "s2", ".alembic/injected.json": "x" };
    for (let k = 0; k < 330; k++) after[`assets/fig-${k}.png`] = `b${k}`;
    const client = {
      async compareCommits(): Promise<never> { throw new CompareIncompleteError("too-many-files"); },
      async listTreeEntries(_c: unknown, ref: string) { return tree(ref === "B" ? before : after); },
    };
    const changed = await changedBetween(client as never, { owner: "o", repo: "r" }, "B", "A");
    expect(changed.length).toBe(332);
    expect(changed).toContainEqual({ path: "study-guide/a.md", status: "modified" });
    const verdict = classifyOutside(changed.map((c) => ({ path: c.path, mode: "100644" })));
    expect(verdict.undo.map((u) => u.path)).toEqual([".alembic/injected.json"]);
  });

  it("[RC.7] more than EDITED_ITEMS_MAX edited files raise one item naming the count, not one item per file", () => {
    const edits = Array.from({ length: 280 }, (_, k) => `study-guide/ch${k}.md`);
    const items = editedItems(edits, new Map(edits.map((p) => [p, "added"])), "yu", "A");
    expect(items).toHaveLength(1);
    expect(items[0]!.payload["title"]).toBe("280 files were changed on GitHub by yu");
    expect(editedItems(edits.slice(0, EDITED_ITEMS_MAX), new Map(), "yu", "A")).toHaveLength(EDITED_ITEMS_MAX);
  });
});

describe("Alembic's last commit for the force-push check (write-batching round 3)", () => {
  // History: c1 (a batch's row, recovered after a crash) ← s1 (a priority system row committed on top of it meanwhile).
  const parent: Record<string, string> = { s1: "c1", c1: "c0" };
  const isAncestor = async (a: string, b: string) => { for (let x: string | undefined = b; x; x = parent[x]) if (x === a) return true; return false; };
  it("a recovered row finished after a row that committed on top of it: the newer commit is Alembic's last", async () => {
    expect(await newestOwnCommit(["c1", "s1"], isAncestor)).toBe("s1");
  });
  it("a recovered row whose commit is the newest stays; one candidate or none is taken as it is; GitHub not answering is thrown (the event is retried)", async () => {
    expect(await newestOwnCommit(["s1", "c1"], isAncestor)).toBe("s1");
    expect(await newestOwnCommit(["c1"], isAncestor)).toBe("c1");
    expect(await newestOwnCommit([], isAncestor)).toBeNull();
    await expect(newestOwnCommit(["c1", "s1"], async () => { throw new Error("GitHub down"); })).rejects.toThrow("GitHub down");
  });
});

describe("a force-push while changes are being recorded (write-batching round 5, E3)", () => {
  const sqlWith = (n: number) => {
    const seen: Array<{ text: string; params?: unknown[] }> = [];
    return { seen, sql: { query: async <T,>(text: string, params?: unknown[]) => { seen.push({ text, params }); return { rows: [{ n } as T] }; } } };
  };
  it("is handled later (thrown) while any row of the course is being processed, and goes ahead when none is", async () => {
    const busy = sqlWith(2);
    await expect(notWhileRecording(busy.sql, "pkg-1")).rejects.toThrow(/being saved/);
    expect(busy.seen[0]!.text).toMatch(/status = 'processing'/);
    expect(busy.seen[0]!.params).toEqual(["pkg-1"]);
    await expect(notWhileRecording(sqlWith(0).sql, "pkg-1")).resolves.toBeUndefined();
  });
});


describe("Alembic's own pushes (blind round A M5)", () => {
  it("a push by the App's own login is Alembic's, whatever it holds; anyone else's, or an unknown App login, is checked", () => {
    expect(pushedByAlembic("alembic-testing[bot]", "alembic-testing[bot]")).toBe(true);
    expect(pushedByAlembic("Alembic-Testing[bot]", "alembic-testing[bot]")).toBe(true);
    expect(pushedByAlembic("fishdream25", "alembic-testing[bot]")).toBe(false);
    expect(pushedByAlembic("dependabot[bot]", "alembic-testing[bot]")).toBe(false);
    expect(pushedByAlembic("alembic-testing[bot]", null)).toBe(false); // GitHub couldn't say who the App is: checked as before
    expect(pushedByAlembic(null, "alembic-testing[bot]")).toBe(false);
  });

  it("the course's first push (all files added) by the App raises nothing and reads nothing", async () => {
    const seen: string[] = [];
    const sql = { query: async <T,>(text: string) => {
      seen.push(text);
      if (/from public.github_events/.test(text)) return { rows: [{ delivery_id: "d1", repo_full_name: "fish/tc1-private", ref: "refs/heads/main", before_sha: "a".repeat(40), after_sha: "b".repeat(40), forced: false, pusher_login: "alembic-testing[bot]", commit_ids: ["b".repeat(40)] } as T] };
      if (/from public.packages p join public.course_installations/.test(text)) return { rows: [{ id: "pkg-tc1", installation_id: "1", working: true } as T] };
      return { rows: [] as T[] };
    } };
    expect(await doorCPass({ sql, appId: "1", privateKey: "k", appBotLogin: "alembic-testing[bot]" })).toBe(1);
    expect(seen.some((t) => /needs_you|write_queue \(|queue_insert/.test(t) && !/processed_at/.test(t))).toBe(false);
  });
});

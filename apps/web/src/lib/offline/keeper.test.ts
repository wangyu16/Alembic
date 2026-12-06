import { describe, expect, it } from "vitest";
import { OfflineKeeper, type KeeperDeps } from "./keeper";
import { MemorySnapshotStore } from "./snapshot-store";
import { CachePictureStore, MemoryPictureStore, PICTURE_CACHE } from "./pictures";
import { DEFAULT_ALLOWANCE } from "./policy";
import type { StudioOutline } from "@/lib/studio-outline";

const MB = 1024 * 1024;
const DAY = 86_400_000;

const outline: StudioOutline = {
  units: [{ slug: "gases", title: "Gases", items: [{ label: "Study guide", path: "units/gases/study-guide.md", state: "draft" }, { label: "Key", path: "private/gases-key.md", state: null, private: true }] }],
  unitsLabel: "Units",
  course: [{ label: "Syllabus", path: "course/syllabus.md", state: null }],
  semester: null,
  assets: 2,
  private: [{ label: "Answer key", path: "private/answer-key.md", state: null, private: true }],
};

/** A course on the server: its files, who may open it, and a record of what the device asked. */
function server(o: { files?: Record<string, string>; pictures?: Array<{ path: string; size: number }>; members?: Record<string, string[]>; mayPrivate?: boolean; user?: string } = {}) {
  const files = o.files ?? { "units/gases/study-guide.md": "# Gases", "course/syllabus.md": "# Syllabus", "private/answer-key.md": "# KEY", "private/gases-key.md": "# key" };
  const asked: Array<{ url: string; body: { have?: Record<string, string>; instructor?: boolean; ids?: string[] } }> = [];
  const state = { user: o.user ?? "u1", members: o.members ?? { u1: ["gc", "bio", "c0", "c1", "c2", "c3", "c4", "c5", "c6"] }, files, pictures: o.pictures ?? [] };
  const post: KeeperDeps["post"] = async (url, body) => {
    asked.push({ url, body: body as never });
    if (url === "/workspace/offline-access") {
      const ids = (body as { ids: string[] }).ids;
      return { status: 200, json: { ok: true, userId: state.user, allowed: ids.filter((i) => state.members[state.user]?.includes(i)) } };
    }
    const id = decodeURIComponent(/^\/workspace\/([^/]+)\/offline-snapshot$/.exec(url)![1]!);
    if (!state.members[state.user]?.includes(id)) return { status: 404, json: { ok: false, gone: true } };
    const have = (body as { have: Record<string, string> }).have;
    // Like the route: everything the course has, the server-side filter applied loosely on purpose (the device checks too).
    const pages = Object.entries(state.files).map(([path, text]) => {
      const blob = `blob:${text}`;
      return have[path] === blob ? { path, blob } : { path, blob, text, version: `v:${text}` };
    });
    return { status: 200, json: { ok: true, userId: state.user, head: "h1", mayPrivate: o.mayPrivate ?? true, pages, pictures: state.pictures.map((p) => ({ ...p, blob: `pb:${p.path}`, url: `/sig/${p.path}` })) } };
  };
  return { post, asked, state };
}

function keeper(srv = server(), at = { now: 100 * DAY }) {
  const store = new MemorySnapshotStore();
  const pictures = new MemoryPictureStore();
  const fetched: string[] = [];
  const k = new OfflineKeeper({
    store, pictures, post: srv.post, now: () => at.now,
    fetchBlob: async (url) => { fetched.push(url); const size = srv.state.pictures.find((p) => url.endsWith(p.path))?.size ?? 10; return new Blob([new Uint8Array(size)], { type: "image/png" }); },
    estimate: async () => ({ quota: 5_000 * MB, usage: 10 * MB }),
  });
  return { k, store, pictures, srv, fetched, at };
}

describe("keeping a course when it opens online", () => {
  it("keeps the page texts with their versions and the outline", async () => {
    const t = keeper();
    expect(await t.k.refresh({ packageId: "gc", title: "General Chemistry", outline })).toEqual({ kind: "kept" });
    const s = (await t.store.get("gc"))!;
    expect(s.title).toBe("General Chemistry");
    expect(s.pages["units/gases/study-guide.md"]).toEqual({ blob: "blob:# Gases", version: "v:# Gases", text: "# Gases", private: false });
    expect((s.outline as StudioOutline).units[0]!.items.map((i) => i.path)).toEqual(["units/gases/study-guide.md"]);
  });

  it("[claim] stores nothing private unless chosen: not the pages, not their names in the outline, even if the server sent them", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    const s = (await t.store.get("gc"))!;
    expect(Object.keys(s.pages).sort()).toEqual(["course/syllabus.md", "units/gases/study-guide.md"]);
    expect(JSON.stringify(s)).not.toMatch(/KEY|key\.md|answer-key|gases-key/i);
    expect(t.srv.asked[0]!.body.instructor).toBe(false);
  });

  it("keeps private pages once turned on for the course, and removes them at once when turned off", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    await t.k.setInstructor("gc", true);
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    expect(t.srv.asked.at(-1)!.body.instructor).toBe(true);
    expect(Object.keys((await t.store.get("gc"))!.pages)).toContain("private/answer-key.md");
    await t.k.setInstructor("gc", false);
    const s = (await t.store.get("gc"))!;
    expect(JSON.stringify(s)).not.toMatch(/answer-key|gases-key|KEY/);
    expect(s.instructor).toBe(false);
  });

  it("never keeps private pages for someone the course doesn't let see them, even with the switch on", async () => {
    const t = keeper(server({ mayPrivate: false }));
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    await t.k.setInstructor("gc", true);
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    expect(JSON.stringify(await t.store.get("gc"))).not.toMatch(/answer-key|gases-key|KEY/);
  });

  it("asks only for what changed since it was kept", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    t.srv.state.files["units/gases/study-guide.md"] = "# Gases v2";
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    expect(t.srv.asked.at(-1)!.body.have).toEqual({ "units/gases/study-guide.md": "blob:# Gases", "course/syllabus.md": "blob:# Syllabus" });
    const s = (await t.store.get("gc"))!;
    expect(s.pages["units/gases/study-guide.md"]!.text).toBe("# Gases v2");
    expect(s.pages["course/syllabus.md"]!.text).toBe("# Syllabus");
  });

  it("follows a page's newer version seen online (its own save coming back), for kept courses only", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    await t.k.noteVersion("gc", "units/gases/study-guide.md", "# Gases edited", "v9");
    expect((await t.store.get("gc"))!.pages["units/gases/study-guide.md"]).toEqual({ blob: "", version: "v9", text: "# Gases edited", private: false });
    await t.k.noteVersion("gc", "private/answer-key.md", "# KEY", "vk");
    expect((await t.store.get("gc"))!.pages["private/answer-key.md"]).toBeUndefined();
    await t.k.noteVersion("other", "a.md", "x", "v");
    expect(await t.store.get("other")).toBeNull();
  });

  it("keeps pictures up to 40 MB; a course with more is kept without them", async () => {
    const t = keeper(server({ pictures: [{ path: "units/gases/figures/a.png", size: 1000 }, { path: "private/k.png", size: 10 }] }));
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    expect(t.fetched).toEqual(["/sig/units/gases/figures/a.png"]);
    expect(await t.pictures.get("gc", "units/gases/figures/a.png")).not.toBeNull();
    expect((await t.store.get("gc"))!.pictures).toMatchObject({ kept: true, paths: { "units/gases/figures/a.png": "pb:units/gases/figures/a.png" } });
    const big = keeper(server({ pictures: [{ path: "a.png", size: 30 * MB }, { path: "b.png", size: 11 * MB }] }));
    await big.k.refresh({ packageId: "gc", title: "GC", outline });
    expect(big.fetched).toEqual([]);
    expect((await big.store.get("gc"))!.pictures).toEqual({ kept: false, paths: {}, bytes: 0, skipped: "too-large" });
    expect(Object.keys((await big.store.get("gc"))!.pages).length).toBeGreaterThan(0);
  });

  it("keeps the five most recent courses; one marked Keep on this device stays beyond them", async () => {
    const t = keeper();
    for (let k = 0; k < 7; k++) {
      t.at.now += 1000;
      await t.k.refresh({ packageId: `c${k}`, title: `C${k}`, outline });
      if (k === 0) await t.k.setKeep("c0", true);
    }
    expect((await t.store.list()).map((s) => s.packageId).sort()).toEqual(["c0", "c2", "c3", "c4", "c5", "c6"]);
  });

  it("drops a snapshot older than 30 days unless marked Keep", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "c1", title: "C1", outline });
    await t.k.refresh({ packageId: "c2", title: "C2", outline });
    await t.k.setKeep("c2", true);
    t.at.now += 31 * DAY;
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    expect((await t.store.list()).map((s) => s.packageId).sort()).toEqual(["c2", "gc"]);
  });
});

describe("room to keep more", () => {
  it("near 80% of 100 MB it asks once; no keeps 100 MB and drops the oldest; the question returns only after the allowance changes", async () => {
    const big = (mb: number) => "x".repeat((mb * MB) / 2);
    const t = keeper(server({ files: { "a.md": big(30) } }));
    for (const id of ["c0", "c1"]) { t.at.now += 1000; await t.k.refresh({ packageId: id, title: id, outline: null }); }
    expect((await t.k.summary("c1")).offer).toBeNull(); // 60 MB of 100
    t.at.now += 1000;
    await t.k.refresh({ packageId: "c2", title: "c2", outline: null }); // 90 MB
    const asked = await t.k.summary("c2");
    expect(asked.allowance).toBe(DEFAULT_ALLOWANCE);
    expect(asked.offer).toEqual([250 * MB, 500 * MB]);
    await t.k.answerRoom(null, "c2");
    expect((await t.k.summary("c2")).offer).toBeNull();
    t.at.now += 1000;
    await t.k.refresh({ packageId: "c3", title: "c3", outline: null }); // would be 120 MB: the oldest goes
    expect((await t.store.list()).map((s) => s.packageId).sort()).toEqual(["c1", "c2", "c3"]);
    expect((await t.k.summary("c3")).offer).toBeNull();
    // Yes: a larger allowance; nothing more is dropped; asked again near 80% of the new one.
    await t.k.answerRoom(250 * MB, "c3");
    for (const id of ["c4", "c5", "c6"]) { t.at.now += 1000; await t.k.refresh({ packageId: id, title: id, outline: null }); }
    const s = await t.k.summary("c6");
    expect(s.allowance).toBe(250 * MB);
    expect(s.courses).toBe(5); // 150 MB: the five automatic, all within 250 MB
  }, 30_000); // 30 MB texts: slower on a busy machine (audit round 1 L4)
});

describe("leaving and losing access", () => {
  it("[claim] signing out empties the store: every course, its pictures and the person's settings", async () => {
    const t = keeper(server({ pictures: [{ path: "a.png", size: 10 }] }));
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    await t.k.refresh({ packageId: "bio", title: "Bio", outline });
    await t.k.clearAll();
    expect(await t.store.list()).toEqual([]);
    expect((await t.store.settings()).userId).toBeNull();
    expect(t.pictures.m.size).toBe(0);
  });

  it("losing access to a course clears that course at the next connection, and only that one", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    await t.k.refresh({ packageId: "bio", title: "Bio", outline });
    t.srv.state.members["u1"] = ["bio"];
    expect(await t.k.checkAccess()).toEqual({ userId: "u1" });
    expect((await t.store.list()).map((s) => s.packageId)).toEqual(["bio"]);
    // Opening it again (a page of it still open somewhere): the server says it's gone, and it goes.
    await t.k.refresh({ packageId: "bio", title: "Bio", outline });
    t.srv.state.members["u1"] = [];
    expect(await t.k.refresh({ packageId: "bio", title: "Bio", outline })).toEqual({ kind: "gone" });
    expect(await t.store.list()).toEqual([]);
  });

  it("another person signing in on this device never sees the first person's courses", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    t.srv.state.user = "u2";
    t.srv.state.members["u2"] = ["bio"];
    await t.k.checkAccess();
    expect(await t.store.list()).toEqual([]);
    await t.k.refresh({ packageId: "bio", title: "Bio", outline });
    expect((await t.store.list()).map((s) => [s.packageId, s.userId])).toEqual([["bio", "u2"]]);
  });

  it("a failed or signed-out answer changes nothing", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    const failing = new OfflineKeeper({ store: t.store, pictures: t.pictures, post: async () => ({ status: 0, json: null }), fetchBlob: async () => null, now: () => t.at.now });
    expect(await failing.checkAccess()).toBeNull();
    expect(await failing.refresh({ packageId: "gc", title: "GC", outline })).toEqual({ kind: "failed" });
    expect((await t.store.list()).map((s) => s.packageId)).toEqual(["gc"]);
  });
});

describe("pictures in the browser's cache", () => {
  it("are kept under device-only addresses per course and cleared per course or all at once", async () => {
    const stores = new Map<string, Map<string, Response>>();
    const fake = {
      open: async (n: string) => {
        const m = stores.get(n) ?? new Map<string, Response>(); stores.set(n, m);
        return {
          put: async (k: string, r: Response) => { m.set(k, r); },
          match: async (k: string) => m.get(k)?.clone(),
          keys: async () => [...m.keys()].map((k) => ({ url: k })),
          delete: async (k: { url: string }) => m.delete(k.url),
        };
      },
      delete: async (n: string) => stores.delete(n),
    } as unknown as CacheStorage;
    const c = new CachePictureStore(fake, "https://a.example");
    await c.put("gc", "units/a b.png", new Blob(["1"], { type: "image/png" }));
    await c.put("gc2", "x.png", new Blob(["2"]));
    expect([...stores.get(PICTURE_CACHE)!.keys()].sort()).toEqual(["https://a.example/__offline-pictures/gc/units/a%20b.png", "https://a.example/__offline-pictures/gc2/x.png"]);
    expect(await (await c.get("gc", "units/a b.png"))!.text()).toBe("1");
    await c.deleteCourse("gc");
    expect(await c.get("gc", "units/a b.png")).toBeNull();
    expect(await c.get("gc2", "x.png")).not.toBeNull();
    await c.clear();
    expect(stores.has(PICTURE_CACHE)).toBe(false);
  });
});

describe("audit round 1", () => {
  it("[ML1] a refresh never brings back what the person cleared meanwhile (signing out, access lost)", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    let release: () => void = () => {};
    const slow = new OfflineKeeper({ store: t.store, pictures: t.pictures, now: () => t.at.now, fetchBlob: async () => null,
      post: async (url, body) => { const r = await t.srv.post(url, body); await new Promise<void>((d) => { release = d; }); return r; } });
    const r = slow.refresh({ packageId: "gc", title: "GC", outline });
    await new Promise((d) => setTimeout(d, 0));
    await t.k.clearAll();
    release();
    expect(await r).toEqual({ kind: "failed" });
    expect(await t.store.list()).toEqual([]);
  });
  it("[M4] the person's own save reaching the course updates the kept page (its base version stays)", async () => {
    const t = keeper();
    await t.k.refresh({ packageId: "gc", title: "GC", outline });
    await t.k.noteLanded("gc", "units/gases/study-guide.md", "# Gases, saved later");
    expect((await t.store.get("gc"))!.pages["units/gases/study-guide.md"]).toMatchObject({ text: "# Gases, saved later", version: "v:# Gases", blob: "" });
    await t.k.noteLanded("gc", "private/answer-key.md", "# KEY");
    expect((await t.store.get("gc"))!.pages["private/answer-key.md"]).toBeUndefined();
  });
});

describe("the panel's counts on the device (course-map-v3 step 2a)", () => {
  it("[claim] not even how many private things there are is kept, unless private pages are kept", async () => {
    const { outlineForDevice } = await import("./keeper");
    const o = { units: [], unitsLabel: "Chapters", course: [], semester: null, assets: 0, private: [], privateCounts: { pages: 2, exams: 1, files: 9 } } as StudioOutline;
    expect(outlineForDevice(o, false)!.privateCounts).toEqual({ pages: 0, exams: 0, files: 0 });
    expect(outlineForDevice(o, true)!.privateCounts).toEqual({ pages: 2, exams: 1, files: 9 });
    expect(outlineForDevice({ ...o, privateCounts: undefined }, false)!.privateCounts).toBeUndefined();
  });
});

/**
 * 2026-11-12 hands-on check (HIGH): one teacher alone on a slides page types, the save lands ("Saved to the course"),
 * types again and presses Save now: Needs you showed "Two versions of 'Introduction · Slides'". The editor's version
 * moved on only when the saved text came back as a live update, a few seconds after "Saved to the course"; Save now
 * in between was sent from the version before the save that had just landed, and a whole-page kind (slides, handouts)
 * can never combine two changes. These tests run the editor's saving against a course that applies the real version
 * rule, with the live update not (yet) arrived.
 */
import { describe, expect, it } from "vitest";
import { decideFile, kindForPath, ownLandedVersion } from "@alembic/package-ops";
import { sha256Hex } from "@alembic/package-contract";
import { SyncScheduler, type Draft, type SendResult } from "@/lib/device-save/scheduler";
import { rebasedKept, sendAndConfirm, type OwnLanded } from "./own-landing";

type Row = { syncId: string; path: string; text: string; baseVersion: string | null; status: "queued" | "done"; result: { head: string; files: Array<{ path: string; outcome: string }> } | null };

/** A course with one page: the worker writes queued syncs by the version rule when it gets a turn. */
class Course {
  head: string;
  commits = 0;
  versions = new Map<string, string>(); // version → text (doc_versions)
  rows: Row[] = [];
  constructor(readonly path: string, public text: string) { this.head = this.commit(); }
  private commit() { return String(++this.commits).padStart(40, "0"); }
  async record(text: string) { const v = await sha256Hex(text); this.versions.set(v, text); return v; }
  enqueue(d: Draft, syncId: string): SendResult {
    if (!this.rows.some((r) => r.syncId === syncId)) this.rows.push({ syncId, path: this.path, text: d.text, baseVersion: d.baseVersion, status: "queued", result: null });
    return { ok: true };
  }
  /** One turn of the worker. */
  async work() {
    for (const r of this.rows.filter((x) => x.status === "queued")) {
      const d = await decideFile({
        path: r.path, kind: kindForPath(r.path), baseVersion: r.baseVersion,
        baseText: r.baseVersion === null ? null : this.versions.get(r.baseVersion), currentText: this.text, incomingText: r.text, fromOpenEditor: true,
      });
      if (d.outcome === "landed" || d.outcome === "combined") this.text = d.write ?? this.text;
      if (d.outcome === "both-changed") this.text = d.top ?? this.text;
      this.head = this.commit();
      await this.record(this.text);
      r.status = "done";
      r.result = { head: this.head, files: [{ path: r.path, outcome: d.outcome }] };
    }
  }
  status(id: string): "pending" | "done" | "none" { const r = this.rows.find((x) => x.syncId === id); return !r ? "none" : r.status === "done" ? "done" : "pending"; }
  async own(id: string) { const r = this.rows.find((x) => x.syncId === id); return r ? ownLandedVersion({ status: r.status, payload: { files: [{ path: r.path, text: r.text }] }, result: r.result }, r.path) : null; }
  get bothChanged() { return this.rows.filter((r) => r.result?.files.some((f) => f.outcome === "both-changed")).length; }
}

/** The open editor's saving, as `EmbeddedEditor` does it (no live updates arrive in these tests). */
async function openEditor(course: Course, opts: { learnsOwnVersion: boolean; waits?: boolean }) {
  const ed = { base: await course.record(course.text) as string | null, baseText: course.text, lastSent: null as string | null };
  let timer: (() => void) | null = null;
  let n = 0;
  const s: SyncScheduler = new SyncScheduler({
    now: () => 0,
    setTimer: (fn) => { timer = fn; return 1; },
    clearTimer: () => { timer = null; },
    newSyncId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    send: (d, syncId) => {
      const sentFrom = d.baseVersion;
      return sendAndConfirm(d, syncId, {
        send: async () => course.enqueue(d, syncId),
        syncStatus: async (id) => course.status(id),
        ...(opts.learnsOwnVersion ? { ownLanded: (id: string) => course.own(id) } : {}),
        // The server's wait (save speed, 2026-12-08): the worker gets its turn while the server waits.
        ...(opts.waits ? { waitLanded: async (id: string) => { await course.work(); return { status: course.status(id), own: await course.own(id) }; } } : {}),
        sleep: () => course.work(), // the worker gets a turn while the editor waits
        onOwnVersion: (landed: OwnLanded, text: string) => {
          if (ed.base !== sentFrom && ed.base !== landed.version) return;
          ed.base = landed.version; ed.baseText = text; ed.lastSent = text;
          s.rebase(landed.version);
        },
      });
    },
    onSynced: (d) => { ed.lastSent = d.text; },
  });
  return {
    type: (text: string) => s.edit({ text, baseVersion: ed.base }),
    /** The idle wait runs out: the autosave. */
    autosave: async () => { const fn = timer; timer = null; fn?.(); await s.syncNow(); },
    saveNow: () => s.syncNow(),
    get status() { return s.current.kind; },
  };
}

const PAGES = [
  ["slides", "slides/introduction.slides.md", "{{nyml\nkind: slides\ntitle: Introduction\n}}\n\n## Learning objectives\n- One\n\n---\n\n## Summary\n- Key point\n"],
  ["study guide", "study-guide/introduction.md", "{{nyml\ntitle: Introduction\n}}\n\n# Introduction\n\n## Gases\nText.\n\n## Summary\nKey point.\n"],
  ["paged", "handouts/lab-safety.paged.md", "{{nyml\ntitle: Lab safety\n}}\n\n# Lab safety\n\nGoggles on.\n"],
] as const;

describe("Save now right after a save landed (one person alone)", () => {
  for (const [name, path, text] of PAGES) {
    it(`${name}: no Two versions item, and the course has the newest text`, async () => {
      const course = new Course(path, text);
      const ed = await openEditor(course, { learnsOwnVersion: true });
      ed.type(text + " FIX CHECK A");
      await ed.autosave();
      expect(ed.status).toBe("synced"); // "Saved to the course"
      ed.type(text + " FIX CHECK A B");
      await ed.saveNow();
      expect(course.bothChanged).toBe(0);
      expect(course.text).toBe(text + " FIX CHECK A B");
      expect(course.rows.map((r) => r.result?.files[0]?.outcome)).toEqual(["landed", "landed"]);
    });
  }

  it("Save now pressed while the autosave is still on its way goes from the autosave's version", async () => {
    const [, path, text] = PAGES[0];
    const course = new Course(path, text);
    const ed = await openEditor(course, { learnsOwnVersion: true });
    ed.type(text + " A");
    const auto = ed.autosave(); // not awaited: Save now comes while it waits for the worker
    ed.type(text + " A B");
    await ed.saveNow();
    await auto;
    expect(course.bothChanged).toBe(0);
    expect(course.text).toBe(text + " A B");
  });

  for (const [name, path, text] of PAGES) {
    it(`${name}, before the fix (the version moved only with the live update): the same steps made a Two versions item`, async () => {
      const course = new Course(path, text);
      const ed = await openEditor(course, { learnsOwnVersion: false });
      ed.type(text + " A");
      await ed.autosave();
      ed.type(text + " A B");
      await ed.saveNow();
      expect(course.bothChanged).toBe(1);
    });
  }
});

describe("Save now right after a save landed, learnt through the server's wait (save speed, 2026-12-08)", () => {
  for (const [name, path, text] of PAGES) {
    it(`[SP.4] ${name}: "Saved" only once the course has it, no Two versions item, the newest text`, async () => {
      const course = new Course(path, text);
      const ed = await openEditor(course, { learnsOwnVersion: true, waits: true });
      ed.type(text + " FIX CHECK A");
      await ed.autosave();
      expect(ed.status).toBe("synced");
      expect(course.rows.every((r) => r.status === "done")).toBe(true); // "Saved to the course" came after the worker wrote it
      ed.type(text + " FIX CHECK A B");
      await ed.saveNow();
      expect(course.bothChanged).toBe(0);
      expect(course.text).toBe(text + " FIX CHECK A B");
    });
  }
});

describe("sendAndConfirm", () => {
  const d = { text: "t", baseVersion: null };
  it("learns nothing for a sync not written yet, refused, or combined", async () => {
    const seen: OwnLanded[] = [];
    const base = { send: async () => ({ ok: true }) as SendResult, sleep: async () => {}, onOwnVersion: (l: OwnLanded) => { seen.push(l); }, maxWaitMs: 3000 };
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "pending", ownLanded: async () => ({ version: "v", commit: null }) });
    await sendAndConfirm(d, "x", { ...base, send: async () => ({ ok: false, retryable: true, reason: "offline" }), syncStatus: async () => "done", ownLanded: async () => ({ version: "v", commit: null }) });
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "done", ownLanded: async () => null });
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "done", ownLanded: async () => { throw new Error("network"); } });
    expect(seen).toEqual([]);
    await sendAndConfirm(d, "x", { ...base, syncStatus: async () => "done", ownLanded: async () => ({ version: "v", commit: "c" }) });
    expect(seen).toEqual([{ version: "v", commit: "c" }]);
  });
});

describe("rebasedKept (audit 1 MEDIUM-1)", () => {
  const rec = (text: string, extra: Partial<{ baseVersion: string | null; synced: boolean; userId: string }> = {}) => ({ key: "k", text, baseVersion: "v0", synced: false, userId: "u", savedAt: 1, private: false, ...extra });
  const a = { sentText: "A", sentFrom: "v0", lastKeptHere: "A B", userId: "u", version: "v1" };
  it("moves only the text this tab kept after its save, by this person, unsent, from the version the save went from", () => {
    expect(rebasedKept(rec("A B"), a)?.baseVersion).toBe("v1");
    expect(rebasedKept(rec("other tab's text"), a)).toBeUndefined();
    expect(rebasedKept(rec("A B", { userId: "someone else" }), a)).toBeUndefined();
    expect(rebasedKept(rec("A B", { synced: true }), a)).toBeUndefined();
    expect(rebasedKept(rec("A B", { baseVersion: "v9" }), a)).toBeUndefined();
    expect(rebasedKept(rec("A"), { ...a, lastKeptHere: "A" })).toBeUndefined(); // the sent text itself: onSynced's
    expect(rebasedKept(rec("A B"), { ...a, lastKeptHere: null })).toBeUndefined();
    expect(rebasedKept(null, a)).toBeUndefined();
  });
});

describe("sendAndConfirm through the server's wait (save speed, 2026-12-08)", () => {
  const d = { text: "t", baseVersion: null };
  type W = { status: "pending" | "done" | "none"; own?: OwnLanded | null };
  const setup = (answers: Array<W | Error>) => {
    const seen: OwnLanded[] = [];
    const asked = { wait: 0, status: 0, own: 0, slept: [] as number[] };
    const x = {
      send: async () => ({ ok: true }) as SendResult,
      waitLanded: async () => { asked.wait++; const a = answers.shift() ?? { status: "pending" }; if (a instanceof Error) throw a; return a; },
      syncStatus: async () => { asked.status++; return "done" as const; },
      ownLanded: async () => { asked.own++; return { version: "fallback", commit: "c" }; },
      sleep: async (ms: number) => { asked.slept.push(ms); },
      onOwnVersion: (l: OwnLanded) => { seen.push(l); },
    };
    return { x, seen, asked };
  };

  it("[SP.4] one request: done with its version, no polling, no separate ask, no fixed wait first", async () => {
    const { x, seen, asked } = setup([{ status: "done", own: { version: "v", commit: "c" } }]);
    await sendAndConfirm(d, "s", x);
    expect(seen).toEqual([{ version: "v", commit: "c" }]);
    expect(asked).toEqual({ wait: 1, status: 0, own: 0, slept: [] });
  });

  it("[SP.4] still on its way after one wait: asked again; done without a version of its own (combined): nothing adopted", async () => {
    const { x, seen, asked } = setup([{ status: "pending" }, { status: "done", own: null }]);
    await sendAndConfirm(d, "s", x);
    expect(seen).toEqual([]);
    expect(asked.wait).toBe(2);
    expect(asked.own).toBe(0);
  });

  it("[SP.4] the version not learnt by the wait: asked the older way (ownLandedVersionAction stays the fallback)", async () => {
    const { x, seen, asked } = setup([{ status: "done" }]);
    await sendAndConfirm(d, "s", x);
    expect(seen).toEqual([{ version: "fallback", commit: "c" }]);
    expect(asked.own).toBe(1);
  });

  it("[SP.4] the wait fails (an older server, the network): polled as before", async () => {
    const { x, seen, asked } = setup([new Error("404")]);
    await sendAndConfirm(d, "s", x);
    expect(asked.status).toBe(1);
    expect(asked.slept[0]).toBe(600);
    expect(seen).toEqual([{ version: "fallback", commit: "c" }]);
  });

  it("[SP.4] a save that never lands stops waiting after the bound and counts as sent (a slow worker never holds the person)", async () => {
    const { x, asked } = setup([]);
    const r = await sendAndConfirm(d, "s", { ...x, maxWaitMs: 30_000 });
    expect(r.ok).toBe(true);
    expect(asked.wait).toBe(3);
    expect(asked.status).toBe(0);
  });
});

/**
 * The 2026-12-10 live re-check of This semester's forms (Alembic 50d55e9a on testing, rounds r1–r7), replayed through the
 * page editor's own saving and live updates (own-landing.harness: two `openLiveEditor`s on one course applying the real
 * version rule) with the form's own queue (term-form-queue.ts) and ops, at the timings seen there: B's save still in
 * flight while A saves; A offline; A idle; the incoming version's read delayed, failing, then succeeding.
 *
 * What must hold in every round: both people's changes to DIFFERENT fields are in the course (never one over the
 * other), no Needs-you conflict is made for them, and A's form never says "Saved to the course" while a change of its
 * waits. A change to the SAME field (r7) is never made over the other person's value silently: the person chooses.
 */
import { describe, expect, it } from "vitest";
import { coursePageText, readTermForm, type TermFormValues } from "@alembic/package-contract";
import { itemsForLandedChange } from "@alembic/package-ops";
import { Course, openLiveEditor } from "@/lib/orz-editor/own-landing.harness";
import { readLive } from "@/lib/orz-editor/live-read";
import { IN_COURSE, saveWords } from "@/lib/orz-editor/device-status";
import type { SyncStatus } from "@/lib/device-save/scheduler";
import * as ops from "./term-form-ops";
import { flushQueue, FormQueue, formSaveWords, WAITING_TO_SAVE, type OpResult } from "./term-form-queue";

type Field = "who" | "when" | "where" | "book";
const OH = "current/fall-2026/office-hours.md";
const HEAD = coursePageText("Office hours — Fall 2026", "doc-abc123");
const PAGE = `${HEAD}**Who:** Dr. Lee\n\n**When:** Mon and Wed, 2–4 pm\n\n**Where:** Room 401\n\n**How to book:** Drop in\n`;
const fields = (t: string) => readTermForm("office-hours", t)!.value;

/** One tab: its editor (the page editor's saving and live updates) and its form's queue, as TermItemForm wires them. */
async function openTab(course: Course) {
  const ed = await openLiveEditor(course);
  let reading = 0; // versions of others being read into this editor (DocEditor's `reading`)
  let offline = false;
  const q = new FormQueue({ current: () => ed.getText(), type: (t) => ed.typeText(t), canApply: () => reading === 0 });
  const saves: Array<Promise<void>> = [];
  const save = () => { const p = ed.saveNow(); saves.push(p); return p; };
  /** Waiting changes made (the newer version is in), then saved, as the form does after a version comes in. */
  const drained = () => { const made = q.drain(); if (made.some((r) => r.kind === "done")) void save(); return made; };
  const sync = (): SyncStatus => {
    switch (ed.status) {
      case "synced": return { kind: "synced", at: null };
      case "retrying": return { kind: "retrying", reason: "offline" };
      case "refused": return { kind: "refused", reason: "refused" };
      default: return { kind: ed.status };
    }
  };
  return {
    ed, q,
    text: () => ed.getText(),
    /** What the form's save words say now (unsent: a field still holds text not taken). */
    words: (unsent = false) => formSaveWords(saveWords({ sync: sync(), offline, dirty: false, saving: false }), { pending: q.pending, unsent })!.text,
    setOffline(on: boolean) { offline = on; ed.setOffline(on); },
    /**
     * The person types `value` into a field and leaves it: `was` is the value the form showed when they started typing
     * (drawn from the editor's text then), the change made from the editor's text as it is when it can be made.
     */
    setField(key: Field, value: string, was = fields(ed.getText())[key], settle?: (r: OpResult) => void): OpResult {
      return q.run({ key: `field:${key}`, change: (t) => ops.setField(t, key, was, value), force: (t) => ops.setFieldOver(t, key, value) }, settle);
    },
    save,
    /** Save now, as the form's button does it: waiting changes first (after the incoming version, at most `waitMs`). */
    async saveNowButton(waitMs = 35_000, tick: () => Promise<void> = async () => {}) {
      let t = 0;
      await flushQueue(q, { sleep: async (ms) => { t += ms; await tick(); }, now: () => t, waitMs });
      await save();
    },
    /**
     * The newest version of the course is on its way into this editor (its live update), read after `fails` failed tries
     * (null: never readable, readLive gives up). Returns `arrive()`: the read ends, the version is put in, waiting changes
     * are made and saved (DocEditor.take, then the form's drain).
     */
    incoming(fails: number | null = 0) {
      reading += 1;
      return {
        async arrive() {
          let tries = 0;
          const text = await readLive(async () => (fails === null || ++tries <= fails ? null : { text: course.text }), { sleep: async () => {}, superseded: () => false });
          if (text !== null) ed.applyRemote(text, await course.record(text));
          reading -= 1;
          return drained();
        },
      };
    },
    /** The live update comes in at once (read on the first try). */
    async live() { await this.incoming(0).arrive(); },
    /** Every save started so far has finished. */
    async settled() { await Promise.all(saves); },
  };
}

/** B changes When and its save lands; A's form changes Where (r1–r6's two people, two fields). */
async function bSavesWhen(b: Awaited<ReturnType<typeof openTab>>, when: string) {
  expect(b.setField("when", when).kind).toBe("done");
  await b.save();
}

const expectBoth = (course: Course, when: string, where: string) => {
  expect(fields(course.text)).toEqual({ intro: "", who: "Dr. Lee", when, where, book: "Drop in" });
  expect(course.bothChanged).toBe(0);
};

describe("2026-12-10 re-check rounds, office hours (two tabs, the course's real version rule)", () => {
  it("r1: A's Where while B's version is being read: kept as waiting (never 'Saved to the course'), made once B's is in, then saved; the course has both", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    await bSavesWhen(b, "Tue 1–3 pm");
    const coming = a.incoming(2); // B's version: two reads fail first (the host just made the commit)
    expect(a.setField("where", "Room 201").kind).toBe("queued");
    expect(a.words()).toBe(WAITING_TO_SAVE);
    expect(a.words()).not.toBe(IN_COURSE);
    expect(fields(a.text()).where).toBe("Room 401"); // not typed in yet: the editor still has the older text
    const made = await coming.arrive();
    expect(made).toEqual([{ kind: "done" }]);
    await a.settled();
    expectBoth(course, "Tue 1–3 pm", "Room 201");
    expect(a.words()).toBe(IN_COURSE);
  });

  it("r1 (Save now pressed while waiting): Save now makes the waiting change first, once the version is in, and sends it", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    await bSavesWhen(b, "Tue 1–3 pm");
    const coming = a.incoming(1);
    a.setField("where", "Room 201");
    // The version comes in while Save now waits for it (its first wait tick).
    let arrived = false;
    await a.saveNowButton(35_000, async () => { if (!arrived) { arrived = true; await coming.arrive(); } });
    await a.settled();
    expectBoth(course, "Tue 1–3 pm", "Room 201");
    expect(a.q.pending).toBe(0);
  });

  it("r2: A idle, B's version came in a while ago: A's Where goes from it; both kept", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    await bSavesWhen(b, "Tue 2–4 pm");
    await a.live();
    expect(a.setField("where", "Room 202").kind).toBe("done");
    await a.save();
    expectBoth(course, "Tue 2–4 pm", "Room 202");
    expect(course.rows.map((r) => r.result?.files[0]?.outcome)).toEqual(["landed", "landed"]);
  });

  it("r3: A never got B's version (a live update missed): A's Where is sent from the older text, and the course combines it (each field its own block)", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    await bSavesWhen(b, "Tue 3–5 pm");
    expect(a.setField("where", "Room 203").kind).toBe("done");
    await a.save();
    expectBoth(course, "Tue 3–5 pm", "Room 203");
    expect(course.rows[1]!.result?.files[0]?.outcome).toBe("combined");
    await a.live(); // and A's screen catches up with both
    expect(fields(a.text())).toMatchObject({ when: "Tue 3–5 pm", where: "Room 203" });
  });

  it("r4: A offline: its Where is kept on the device (never 'Saved to the course'), and when back online goes over B's When without losing it", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    a.setOffline(true);
    await bSavesWhen(b, "Tue 4–6 pm");
    const coming = a.incoming(null); // offline: B's version can't be read (readLive gives up)
    expect(a.setField("where", "Room 204").kind).toBe("queued");
    expect(a.words()).toBe(WAITING_TO_SAVE);
    await coming.arrive(); // the read gave up: the change is made from the text A has, kept on the device
    expect(a.q.pending).toBe(0);
    await a.settled();
    expect(a.ed.unsynced).toBe(true);
    expect(a.words()).not.toBe(IN_COURSE);
    expect(fields(course.text).where).toBe("Room 401");
    a.setOffline(false); // back online: what waits goes at once; B's version comes in after
    await a.save();
    expectBoth(course, "Tue 4–6 pm", "Room 204");
    await a.live();
    expect(fields(a.text())).toMatchObject({ when: "Tue 4–6 pm", where: "Room 204" });
    expect(a.words()).toBe(IN_COURSE);
  });

  it("r5: B's save still in flight when A saves (neither can have the other's text): the course keeps B's When and A's Where, no Two versions", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    const release = course.hold(); // the worker is busy: B's save waits in the queue
    b.setField("when", "Tue 5–7 pm");
    const bSave = b.save();
    expect(a.setField("where", "Room 205").kind).toBe("done"); // A's editor has no newer version to wait for
    const aSave = a.save();
    await release();
    await Promise.all([bSave, aSave]);
    expectBoth(course, "Tue 5–7 pm", "Room 205");
    expect(course.rows.map((r) => r.result?.files[0]?.outcome)).toEqual(["landed", "combined"]);
    // Both tabs end with both values once the versions come in.
    await a.live();
    await b.live();
    expect(fields(a.text())).toMatchObject({ when: "Tue 5–7 pm", where: "Room 205" });
    expect(fields(b.text())).toMatchObject({ when: "Tue 5–7 pm", where: "Room 205" });
  });

  it("r6: B's version can never be read (every try fails): A's waiting change is made anyway once the reads end, then saved; both kept", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    await bSavesWhen(b, "Tue 6–8 pm");
    const coming = a.incoming(null);
    a.setField("where", "Room 206");
    await coming.arrive();
    await a.settled();
    expectBoth(course, "Tue 6–8 pm", "Room 206");
  });

  it("r7: the same field: A's typed When met B's When: not made over it, not dropped; A chooses Save mine (or Discard)", async () => {
    for (const choice of ["mine", "discard"] as const) {
      const course = new Course(OH, PAGE);
      const a = await openTab(course);
      const b = await openTab(course);
      const wasA = fields(a.text()).when; // A starts typing in When
      await bSavesWhen(b, "Tue 7–9 pm");
      await a.live();
      const r = a.setField("when", "Mon only", wasA);
      expect(r.kind).toBe("conflict");
      expect(a.q.pending).toBe(0);
      expect(a.words(true)).not.toBe(IN_COURSE); // the field still holds A's text
      if (choice === "mine") {
        expect(a.q.replace({ key: "field:when", change: (t) => ops.setField(t, "when", wasA, "Mon only"), force: (t) => ops.setFieldOver(t, "when", "Mon only") }).kind).toBe("done");
        await a.save();
        expect(fields(course.text).when).toBe("Mon only");
      } else {
        expect(fields(course.text).when).toBe("Tue 7–9 pm");
      }
      expect(course.bothChanged).toBe(0);
    }
  });

  it("r7 while waiting: A's typed When is queued behind B's incoming version; once that is in, it is a conflict for A to decide (settle tells the field)", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    const wasA = fields(a.text()).when;
    await bSavesWhen(b, "Tue 7–9 pm");
    const coming = a.incoming(1);
    const ended: OpResult[] = [];
    expect(a.setField("when", "Mon only", wasA, (x) => ended.push(x)).kind).toBe("queued");
    await coming.arrive();
    expect(ended).toEqual([{ kind: "conflict" }]);
    expect(fields(course.text).when).toBe("Tue 7–9 pm");
  });

  it("a later change of the same field while one waits takes its place (the field's newest text goes in, once)", async () => {
    const course = new Course(OH, PAGE);
    const a = await openTab(course);
    const b = await openTab(course);
    await bSavesWhen(b, "Tue 1–3 pm");
    const coming = a.incoming(1);
    const was = fields(a.text()).where;
    a.setField("where", "Room 2", was);
    a.setField("where", "Room 210", was);
    expect(a.q.pending).toBe(1);
    await coming.arrive();
    await a.settled();
    expectBoth(course, "Tue 1–3 pm", "Room 210");
  });
});

describe("tables stay one block: simultaneous changes keep both versions, never silently", () => {
  it("two cells of the schedule changed at once (one save in flight): Two versions, raised in Needs you", async () => {
    const SCHED = `${coursePageText("Schedule — Fall 2026", "doc-abc123")}| Week | Dates | Topics | Readings | Due |\n|---|---|---|---|---|\n| 1 | Aug 24 | Atoms | Ch. 1 |  |\n`;
    const course = new Course("current/fall-2026/schedule.md", SCHED);
    const a = await openLiveEditor(course);
    const b = await openLiveEditor(course);
    const row = ["1", "Aug 24", "Atoms", "Ch. 1", ""];
    const release = course.hold();
    b.typeText((ops.setCell("schedule", b.getText(), 0, 2, row, "Atoms and ions") as { text: string }).text);
    const bs = b.saveNow();
    a.typeText((ops.setCell("schedule", a.getText(), 0, 4, row, "PS 1") as { text: string }).text);
    const as = a.saveNow();
    await release();
    await Promise.all([bs, as]);
    expect(course.rows[1]!.result?.files[0]?.outcome).toBe("both-changed");
    const items = itemsForLandedChange({ rowId: "r", actorId: "a", files: course.rows[1]!.result!.files as never, commits: ["c"], removed: new Map(), deciders: [] });
    expect(items.map((i) => i.payload.title)).toEqual([expect.stringMatching(/^Two versions of/)]);
  });
});

describe("the editor never claims a version it wasn't edited from (F2b)", () => {
  it("a draft naming a version whose text the screen never held is sent from the screen's own version", async () => {
    const course = new Course(OH, PAGE);
    const a = await openLiveEditor(course);
    const b = await openLiveEditor(course);
    b.typeText(ops.setFieldOver(b.getText(), "when", "Tue 1–3 pm").ok ? (ops.setFieldOver(b.getText(), "when", "Tue 1–3 pm") as { text: string }).text : "");
    await b.saveNow();
    const bVersion = await course.record(course.text);
    // A's draft claims B's version, though A's screen never took it in (the case that put a stale field over a newer one).
    a.typeClaiming((ops.setField(a.getText(), "where", "Room 401", "Room 512") as { text: string }).text, bVersion);
    await a.saveNow();
    expect(course.rows[1]!.baseVersion).toBe(await course.record(PAGE));
    expect(fields(course.text)).toMatchObject({ when: "Tue 1–3 pm", where: "Room 512" });
  });
});

// ——— property: any interleaving of two tabs' changes to different fields keeps both ———

function rng(seed: number) {
  let x = seed >>> 0;
  return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 2 ** 32; };
}

type Tab = Awaited<ReturnType<typeof openTab>>;

describe("property: two tabs, random interleavings, changes to different fields always land (no Two versions)", () => {
  const KEYS: Field[] = ["who", "when", "where", "book"];
  for (let seed = 1; seed <= 60; seed++) {
    it(`office hours, seed ${seed}`, async () => {
      const r = rng(seed * 7919);
      const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
      const course = new Course(OH, PAGE);
      const tabs: Tab[] = [await openTab(course), await openTab(course)];
      // Each tab owns two fields (a random split): its last value of each must be in the course at the end.
      const shuffled = [...KEYS].sort(() => r() - 0.5);
      const owns = [shuffled.slice(0, 2), shuffled.slice(2)];
      const last: Partial<Record<Field, string>> = {};
      const pendingArrivals: Array<{ arrive(): Promise<unknown> }> = [];
      let release: (() => Promise<void>) | null = null;
      let n = 0;
      for (let step = 0; step < 14; step++) {
        const k = Math.floor(r() * 2);
        const t = tabs[k]!;
        const act = r();
        if (act < 0.4) {
          const key = pick(owns[k]!);
          const value = `${key}-${k}-${++n}`;
          const res = t.setField(key, value);
          expect(["done", "queued"]).toContain(res.kind);
          last[key] = value;
        } else if (act < 0.6) {
          void t.save();
        } else if (act < 0.75) {
          pendingArrivals.push(t.incoming(r() < 0.3 ? null : Math.floor(r() * 3)));
        } else if (act < 0.85 && pendingArrivals.length) {
          await pendingArrivals.shift()!.arrive();
        } else if (act < 0.92) {
          if (release) { const go = release; release = null; await go(); } else release = course.hold();
        } else if (act < 0.96) {
          t.setOffline(r() < 0.5);
        } else {
          t.ed.setCatchUpFails(r() < 0.6); // the read after a combined save fails: the live update brings it later
        }
      }
      // Settle: online, the worker free, every version read, every change made and saved, then everyone caught up.
      for (const t of tabs) { t.setOffline(false); t.ed.setCatchUpFails(false); }
      if (release) await (release as () => Promise<void>)();
      while (pendingArrivals.length) await pendingArrivals.shift()!.arrive();
      for (let round = 0; round < 3; round++) {
        for (const t of tabs) { t.q.drain(true); await t.save(); await t.settled(); }
        for (const t of tabs) await t.live();
      }
      const now = fields(course.text);
      for (const [key, value] of Object.entries(last)) expect(now[key as Field], `${key} (seed ${seed})`).toBe(value);
      expect(course.bothChanged).toBe(0);
    });
  }
});

describe("property: links and announcements, each tab editing its own entries", () => {
  const LINKS = `${coursePageText("Links — Fall 2026", "doc-abc123")}[Textbook](https://book.example)\n\n[Lab manual](https://lab.example)\n\n[Calendar](https://cal.example)\n\n[Forum](https://forum.example)\n`;
  const ANN = `${coursePageText("Announcements — Fall 2026", "doc-abc123")}## Exam 2\n\n*2026-12-05*\n\nFriday.\n\n## Lab closed\n\n*2026-11-20*\n\n## Office hours\n\n*2026-10-01*\n\nMoved.\n\n## Welcome\n\n*2026-08-20*\n`;
  for (let seed = 1; seed <= 20; seed++) {
    it(`seed ${seed}`, async () => {
      const r = rng(seed * 104729);
      for (const kind of ["links", "announcements"] as const) {
        const page = kind === "links" ? LINKS : ANN;
        const path = `current/fall-2026/${kind}.md`;
        const course = new Course(path, page);
        const eds = [await openLiveEditor(course), await openLiveEditor(course)];
        const order = [0, 1, 2, 3].sort(() => r() - 0.5);
        const owns = [order.slice(0, 2), order.slice(2)];
        const want = new Map<number, string>();
        const release = r() < 0.5 ? course.hold() : null;
        const saves: Array<Promise<void>> = [];
        for (let step = 0; step < 4; step++) {
          const k = Math.floor(r() * 2);
          const ed = eds[k]!;
          const i = owns[k]![Math.floor(r() * 2)]!;
          const text = ed.getText();
          const v = `${kind}-${k}-${step}`;
          let next: ops.FormEdit;
          if (kind === "links") {
            const was = readTermForm("links", text)!.value.links[i]!;
            next = ops.editLink(text, i, was, { title: v, url: was.url });
          } else {
            const was = readTermForm("announcements", text)!.value.items[i]!;
            next = ops.editAnnouncement(text, i, was, { ...was, text: v });
          }
          expect(next.ok).toBe(true);
          ed.typeText((next as { text: string }).text);
          want.set(i, v);
          saves.push(ed.saveNow());
          if (r() < 0.4) await ed.live();
        }
        if (release) await release();
        await Promise.all(saves);
        for (const ed of eds) await ed.saveNow();
        const v = readTermForm(kind, course.text)!.value as TermFormValues["links"] & TermFormValues["announcements"];
        for (const [i, text] of want) expect(kind === "links" ? v.links[i]!.title : v.items[i]!.text, `${kind} entry ${i} (seed ${seed})`).toBe(text);
        expect(course.bothChanged).toBe(0);
      }
    });
  }
});

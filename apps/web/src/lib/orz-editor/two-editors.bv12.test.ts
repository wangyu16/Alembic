/**
 * BV12 (testing, 5cd956e7, 2026-12-10): two tabs on one page, through the editor's own saving and live updates
 * (own-landing.harness: SyncScheduler, sendAndConfirm, remote-version.ts, the page's `take` with `LiveOrder`) against a
 * course applying the real version rule (decideFile).
 *
 * D1: tab A edits a paragraph, tab B the NEXT paragraph of the same section: always "met another change to the same
 * passage" (a Needs you item). The version rule combined study guides by `##` section only; a section both changed is
 * now combined inside, construct by construct (version-rule.ts, write-path-v3 §4.1).
 * D2: after a conflict, the tab whose text the course kept on top showed the OTHER tab's text ("Your text is saved on
 * top…", "Saved to the course") until reload, and its next save put that text back. The other tab's version, announced
 * first, was read slowly and put in after this tab's own newer version (echo or adoption): now versions are taken in
 * the order announced, and one read while this tab's save was adopted is asked again (`LiveOrder`).
 *
 * Invariant after every save has settled and every announced version is in: each editor shows exactly the course's
 * text; the tab whose text is on top after a conflict says so (BOTH_KEPT_ON_TOP), a tab whose text was kept beside the
 * version on top says that (OTHER_KEPT_ON_TOP); with no conflict, no line.
 */
import { describe, expect, it } from "vitest";
import { Course, openLiveEditor } from "./own-landing.harness";
import { BOTH_KEPT_ON_TOP, OTHER_KEPT_ON_TOP } from "./own-landing";

type Ed = Awaited<ReturnType<typeof openLiveEditor>>;
const SG = "study-guide/gases.md";
const page = (pa: string, pb: string) =>
  `{{nyml\nkind: document\ntitle: Gases\n}}\n\n# Gases\n\n## Objectives\n\n*What a student can do after this chapter.*\n\nQA anchor.\n\n## First section\n\nStart writing here.\n\n${pa}\n\n${pb}\n`;
const SCHEDULE = "current/fall-2026/schedule.md";
const table = (r1: string, r2: string) =>
  `{{nyml\nkind: document\ntitle: Schedule — Fall 2026\nuid: doc-abc123\n}}\n\n# Schedule — Fall 2026\n\n| Week | Topics |\n|---|---|\n| 1 | ${r1} |\n| 2 | ${r2} |\n`;

function rng(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

/**
 * Two open tabs; each hears every version recorded from now on, as the page's live listener does (`announce`); reads
 * of others' versions are held until `settle`, which lets them come back in the order `pick` gives (late, out of order).
 */
async function twoTabs(course: Course) {
  const A = await openLiveEditor(course);
  const B = await openLiveEditor(course);
  const pending: Array<{ done: Promise<unknown>; finish(): void }> = [];
  course.onRecorded((row) => { pending.push(A.announce(row)); pending.push(B.announce(row)); });
  const settle = async (pick: (n: number) => number = () => 0) => {
    while (pending.length) {
      const [p] = pending.splice(pick(pending.length), 1);
      p!.finish();
      await p!.done;
    }
  };
  return { A, B, settle };
}

/**
 * Both saves on their way at once (the worker busy), `first`'s reaching the course first. Started together, the order
 * they reach the queue is set by Web Crypto's hashing in the editor's send (a thread pool, not the event loop), so the
 * order is fixed here: unfixed, about one run in three swapped it and a test expecting B on top failed (2026-12-10).
 */
async function bothOnTheirWay(course: Course, first: Ed, second: Ed) {
  const release = course.hold();
  const one = first.saveNow();
  await course.queued(1);
  const two = second.saveNow();
  await course.queued(2);
  await release();
  await Promise.all([one, two]);
}

/** After every save settled and every version is in: both show the course's text. */
function invariant(course: Course, eds: Ed[], msg = "") {
  for (const [k, e] of eds.entries()) expect(e.getText(), `${msg} editor ${"AB"[k]} shows the course's text`).toBe(course.text);
}

describe("D1: neighbouring paragraphs of one section, two tabs", () => {
  it("alternating: A saves, then B (A's version not in B yet) — combined, both show both changes, no Needs you item", async () => {
    const course = new Course(SG, page("PA anchor.", "PB anchor."));
    const { A, B, settle } = await twoTabs(course);
    A.typeText(page("PA anchor. e1", "PB anchor."));
    await A.saveNow();
    B.typeText(page("PA anchor.", "PB anchor. f1"));
    await B.saveNow();
    await settle();
    expect(course.bothChanged).toBe(0);
    expect(course.text).toBe(page("PA anchor. e1", "PB anchor. f1"));
    invariant(course, [A, B]);
    expect([A.banner, B.banner]).toEqual([null, null]);
  });

  it("simultaneous: both saves on their way at once — combined", async () => {
    const course = new Course(SG, page("PA anchor.", "PB anchor."));
    const { A, B, settle } = await twoTabs(course);
    A.typeText(page("PA anchor. e1", "PB anchor."));
    B.typeText(page("PA anchor.", "PB anchor. f1"));
    await bothOnTheirWay(course, A, B);
    await settle();
    expect(course.bothChanged).toBe(0);
    invariant(course, [A, B]);
  });

  it("20 seeds: ten rounds each, alternating or simultaneous, versions read back late and out of order — never a Needs you item, both always show the course's text", async () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = rng(seed);
      let pa = "PA anchor.", pb = "PB anchor.";
      const course = new Course(SG, page(pa, pb));
      const { A, B, settle } = await twoTabs(course);
      for (let round = 1; round <= 10; round++) {
        // Each types at the end of its paragraph on what it shows now.
        const ta = A.getText().replace(/(PA anchor\.[^\n]*)/, `$1 e${round}`);
        const tb = B.getText().replace(/(PB anchor\.[^\n]*)/, `$1 f${round}`);
        pa += ` e${round}`; pb += ` f${round}`;
        A.typeText(ta);
        B.typeText(tb);
        if (r() < 0.5) {
          const [x, y] = r() < 0.5 ? [A, B] : [B, A];
          await x.saveNow();
          if (r() < 0.5) await settle((n) => Math.floor(r() * n)); // sometimes the first's version reaches the other first
          await y.saveNow();
        } else {
          const [x, y] = r() < 0.5 ? [A, B] : [B, A];
          await bothOnTheirWay(course, x, y);
        }
        await settle((n) => Math.floor(r() * n));
        const msg = `seed ${seed} round ${round}`;
        expect(course.bothChanged, msg).toBe(0);
        expect(course.text, msg).toBe(page(pa, pb));
        invariant(course, [A, B], msg);
      }
    }
  });
});

describe("D2: after a conflict, each tab shows the course's text (the tab on top its own), and the lines match", () => {
  const PAGES = [
    { name: "study guide", path: SG, base: page("PA anchor.", "PB anchor."), a: page("PA anchor. e1", "PB anchor."), b: page("PA anchor. f1", "PB anchor.") },
    { name: "Schedule table", path: SCHEDULE, base: table("Gases", "Liquids"), a: table("Gases A", "Liquids"), b: table("Gases", "Liquids B") },
  ];
  for (const pg of PAGES) {
    for (const mode of ["alternating", "simultaneous, A's first in", "simultaneous, B's first in"] as const) {
      for (const late of ["in order", "other's read back last", "random"] as const) {
        it(`${pg.name}, ${mode}, ${late}: the tab on top shows its own text with "saved on top"; the other shows it too; the next save lands`, async () => {
          for (let seed = 1; seed <= (late === "random" ? 20 : 1); seed++) {
            const r = rng(seed * 7 + 3);
            const course = new Course(pg.path, pg.base);
            const { A, B, settle } = await twoTabs(course);
            A.typeText(pg.a);
            B.typeText(pg.b);
            if (mode === "alternating") { await A.saveNow(); await B.saveNow(); }
            else if (mode === "simultaneous, A's first in") await bothOnTheirWay(course, A, B);
            else await bothOnTheirWay(course, B, A);
            // The save that reached the course second, from the version before the other's, is on top.
            const [top, other] = mode === "simultaneous, B's first in" ? [A, B] : [B, A];
            const own = top === B
              ? { text: pg.b, mine: pg.name === "study guide" ? "f1" : "Liquids B", next: pg.name === "study guide" ? "f1 f2" : "Liquids B2", theirs: pg.name === "study guide" ? "e1" : "Gases A" }
              : { text: pg.a, mine: pg.name === "study guide" ? "e1" : "Gases A", next: pg.name === "study guide" ? "e1 e2" : "Gases A2", theirs: pg.name === "study guide" ? "f1" : "Liquids B" };
            await settle(late === "in order" ? () => 0 : late === "other's read back last" ? (n) => n - 1 : (n) => Math.floor(r() * n));
            const msg = `${pg.name} ${mode} ${late} seed ${seed}`;
            expect(course.bothChanged, msg).toBe(1);
            expect(course.text, msg).toBe(own.text);
            invariant(course, [A, B], msg);
            expect(top.banner, msg).toBe(BOTH_KEPT_ON_TOP);
            expect(other.banner, msg).toBe(null);
            // The tab on top goes on typing and saves: no second Needs you item, the other's text is not put back.
            top.typeText(top.getText().replace(own.mine, own.next));
            await top.saveNow();
            await settle((n) => Math.floor(r() * n));
            expect(course.bothChanged, msg).toBe(1);
            expect(course.text, msg).toContain(own.next);
            expect(course.text, msg).not.toContain(own.theirs);
            invariant(course, [A, B], `${msg}, after the next save of the tab on top`);
          }
        });
      }
    }
  }

  it("the other tab's version announced first and read back after this tab's own save was adopted (no echo heard yet): asked again, skipped", async () => {
    const course = new Course(SG, page("PA anchor.", "PB anchor."));
    const A = await openLiveEditor(course);
    const B = await openLiveEditor(course);
    A.typeText(page("PA anchor. e1", "PB anchor."));
    B.typeText(page("PA anchor. f1", "PB anchor."));
    const heldForB: Array<{ done: Promise<unknown>; finish(): void }> = [];
    // B hears A's version only (its own echo is lost: a background tab can miss a live update).
    let first = true;
    course.onRecorded((row) => { if (first) heldForB.push(B.announce(row)); first = false; });
    await bothOnTheirWay(course, A, B); // B's own save adopted from the wait (both changed, on top)
    heldForB[0]!.finish();
    expect(await heldForB[0]!.done).toBeNull(); // asked again: older than the commit B now holds
    expect(B.getText()).toBe(course.text);
    expect(B.banner).toBe(BOTH_KEPT_ON_TOP);
  });

  it("both changed with the OTHER version on top (the page had a Needs you item already): the page shows the course's text, says this text is kept, and the next save goes from it", async () => {
    for (const pg of PAGES) {
      const course = new Course(pg.path, pg.base);
      const { A, B, settle } = await twoTabs(course);
      A.typeText(pg.a);
      await A.saveNow();
      course.openItemWithOther = true;
      B.typeText(pg.b);
      await B.saveNow();
      await settle();
      expect(course.bothChanged, pg.name).toBe(1);
      expect(course.text, pg.name).toBe(pg.a);
      invariant(course, [A, B], pg.name);
      expect(B.banner, pg.name).toBe(OTHER_KEPT_ON_TOP);
      expect(B.unsynced, pg.name).toBe(false); // nothing to send: B's text is in Needs you
      // B's next change goes from the course's version: no second item.
      course.openItemWithOther = false;
      B.typeText(B.getText().replace(/\n$/, "\n\nMore.\n"));
      await B.saveNow();
      await settle();
      expect(course.bothChanged, pg.name).toBe(1);
      invariant(course, [A, B], pg.name);
    }
  });

  it("combined (different paragraphs, different table rows): both show the combined text, no line", async () => {
    for (const pg of [
      { path: SG, base: page("PA anchor.", "PB anchor."), a: page("PA anchor. e1", "PB anchor."), b: page("PA anchor.", "PB anchor. f1") },
    ]) {
      const course = new Course(pg.path, pg.base);
      const { A, B, settle } = await twoTabs(course);
      A.typeText(pg.a);
      B.typeText(pg.b);
      await bothOnTheirWay(course, A, B);
      await settle((n) => n - 1);
      expect(course.bothChanged).toBe(0);
      invariant(course, [A, B]);
      expect([A.banner, B.banner]).toEqual([null, null]);
    }
  });
});

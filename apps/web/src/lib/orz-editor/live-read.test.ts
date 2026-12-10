/**
 * A live version whose text can't be read at once is read again (2026-12-08: it was dropped, and a second tab's editor
 * and form stayed on the older text for 40–110 s; a form change from it put the older value back on top).
 */
import { describe, expect, it } from "vitest";
import { LIVE_READ_DELAYS, readLive } from "./live-read";

describe("readLive", () => {
  it("reads again after each wait until it has the text", async () => {
    const waits: number[] = [];
    let n = 0;
    const r = await readLive(async () => (++n < 3 ? null : { text: "v2" }), { sleep: async (ms) => { waits.push(ms); }, superseded: () => false });
    expect(r).toBe("v2");
    expect(waits).toEqual(LIVE_READ_DELAYS.slice(0, 2));
  });
  it("a read that fails (throws) is tried again too", async () => {
    let n = 0;
    expect(await readLive(async () => { if (++n === 1) throw new Error("busy"); return { text: "v2" }; }, { sleep: async () => {}, superseded: () => false })).toBe("v2");
  });
  it("never taken: an older commit or another text (skip) is not read again", async () => {
    let n = 0;
    expect(await readLive(async () => { n++; return "skip"; }, { sleep: async () => {}, superseded: () => false })).toBeNull();
    expect(n).toBe(1);
  });
  it("a newer version that came meanwhile wins: the older one's read stops, and its text, even if read, is not applied", async () => {
    let newer = false;
    expect(await readLive(async () => { newer = true; return { text: "old" }; }, { sleep: async () => {}, superseded: () => newer })).toBeNull();
  });
  it("gives up after the last wait (about half a minute in all)", async () => {
    let n = 0;
    expect(await readLive(async () => { n++; return null; }, { sleep: async () => {}, superseded: () => false })).toBeNull();
    expect(n).toBe(LIVE_READ_DELAYS.length + 1);
    expect(LIVE_READ_DELAYS.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(35_000);
  });
});

describe("LiveOrder (BV12 D2: an older version read back late never goes over a newer one)", () => {
  it("a version announced before one already taken is dropped; in order, each is taken", async () => {
    const { LiveOrder } = await import("./live-read");
    const o = new LiveOrder();
    const a = o.announce(); // the other tab's version, read slowly
    const b = o.announce(); // our own echo, taken at once
    expect(o.verdict(b)).toBe("take");
    o.took(b);
    expect(o.verdict(a)).toBe("drop");
    const c = o.announce();
    expect(o.verdict(c)).toBe("take");
  });
  it("one being read while our own save was adopted is asked again, keeping its place", async () => {
    const { LiveOrder } = await import("./live-read");
    const o = new LiveOrder();
    const a = o.announce();
    o.adopted();
    expect(o.verdict(a)).toBe("ask-again");
    const again = o.again(a);
    expect(again.n).toBe(a.n);
    expect(o.verdict(again)).toBe("take");
    const later = o.announce();
    o.took(later);
    expect(o.verdict(again)).toBe("drop");
  });
});

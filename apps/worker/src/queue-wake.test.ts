import { describe, expect, it } from "vitest";
import { oneAtATime, startQueueWake, WAKE_CHANNEL, type WakeConnection, type WakeTimers } from "./queue-wake";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Timers the test runs by hand. */
function handTimers() {
  let n = 0;
  const due = new Map<number, { fn: () => void; every?: number }>();
  const timers: WakeTimers = {
    setTimeout: (fn) => { due.set(++n, { fn }); return n; },
    clearTimeout: (h) => { due.delete(h as number); },
    setInterval: (fn, ms) => { due.set(++n, { fn, every: ms }); return n; },
    clearInterval: (h) => { due.delete(h as number); },
  };
  return {
    timers,
    /** Run every one-shot timer once and every interval once. */
    fire() { for (const [k, t] of [...due]) { if (!t.every) due.delete(k); t.fn(); } },
    pending: () => due.size,
  };
}

/** A listening connection the test controls. */
function fakeDb(opts: { failListen?: number } = {}) {
  const conns: Array<{ notify(p: string): void; ended: boolean; listened: boolean }> = [];
  let failures = opts.failListen ?? 0;
  const connect = (): WakeConnection => {
    let fn: ((p: string) => void) | null = null;
    const c = { ended: false, listened: false, notify(p: string) { if (!c.ended) fn?.(p); } };
    conns.push(c);
    return {
      async listen(channel, onNotify, onListen) {
        expect(channel).toBe(WAKE_CHANNEL);
        if (failures > 0) { failures--; throw new Error("connection refused"); }
        fn = onNotify;
        c.listened = true;
        onListen();
        return {};
      },
      async end() { c.ended = true; },
    };
  };
  /** Notify every live connection (Postgres's NOTIFY). */
  const notify = async (p: string) => { for (const c of conns) c.notify(p); };
  return { conns, connect, notify };
}

describe("one committer pass at a time (save speed, 2026-12-08)", () => {
  it("[SP.3] never runs two passes together; a wake during a pass runs exactly one more after it", async () => {
    let active = 0, most = 0, runs = 0;
    let release: (() => void) | null = null;
    const pass = async () => {
      active++; runs++; most = Math.max(most, active);
      await new Promise<void>((r) => { release = r; });
      active--;
      return 1;
    };
    const c = oneAtATime(pass);
    const first = c.run();
    const a = c.run(), b = c.run(); // two wakes while it runs: one more pass, not two
    expect(c.running).toBe(true);
    release!(); await tick();
    expect(runs).toBe(2);
    release!();
    expect(await first).toBe(2);
    expect(await a).toBe(2);
    expect(await b).toBe(2);
    expect(most).toBe(1);
    expect(c.running).toBe(false);
  });
});

describe("a queued change wakes the committer at once", () => {
  it("[SP.3] a notification for a course wakes it; a ping does not; connecting wakes once (changes queued meanwhile)", async () => {
    const db = fakeDb();
    const h = handTimers();
    const woken: Array<string | null> = [];
    const logs: string[] = [];
    const w = startQueueWake({ connect: db.connect, notify: db.notify, wake: (p) => woken.push(p), log: (m) => logs.push(m), timers: h.timers });
    await tick();
    expect(w.listening).toBe(true);
    expect(woken).toEqual([null]);
    await db.notify("pkg-a");
    await db.notify("ping:other-worker:1");
    expect(woken).toEqual([null, "pkg-a"]);
    await w.stop();
    expect(db.conns[0]!.ended).toBe(true);
  });

  it("[SP.3] a connection that stops answering the ping is opened again; the poll is the fallback meanwhile", async () => {
    const db = fakeDb();
    const h = handTimers();
    const woken: Array<string | null> = [];
    const logs: string[] = [];
    const w = startQueueWake({ connect: db.connect, notify: db.notify, wake: (p) => woken.push(p), log: (m) => logs.push(m), timers: h.timers });
    await tick();
    // A healthy ping is heard: nothing happens.
    h.fire(); await tick();
    h.fire(); await tick(); // the ping's time limit was cleared when it was heard: still one connection
    expect(db.conns).toHaveLength(1);
    // The connection dies without a word (no close event): the ping isn't heard.
    db.conns[0]!.ended = true;
    h.fire(); await tick(); // ping sent, unheard
    h.fire(); await tick(); // its time limit: opened again
    expect(logs.some((l) => /didn't answer; opening it again/.test(l))).toBe(true);
    expect(db.conns).toHaveLength(2);
    expect(w.listening).toBe(true);
    await db.notify("pkg-b");
    expect(woken.at(-1)).toBe("pkg-b");
    await w.stop();
  });

  it("[SP.3] a listen that fails is tried again with a growing pause, and works once the database is back", async () => {
    const db = fakeDb({ failListen: 2 });
    const h = handTimers();
    const woken: Array<string | null> = [];
    const logs: string[] = [];
    const w = startQueueWake({ connect: db.connect, notify: db.notify, wake: (p) => woken.push(p), log: (m) => logs.push(m), timers: h.timers });
    await tick();
    expect(w.listening).toBe(false);
    expect(logs.filter((l) => /can't listen/.test(l))).toHaveLength(1);
    h.fire(); await tick(); // retry 1 fails
    expect(logs.filter((l) => /can't listen/.test(l))).toHaveLength(2);
    expect(logs.at(-1)).toMatch(/trying again in 2 s/);
    h.fire(); await tick(); // retry 2 works
    expect(w.listening).toBe(true);
    expect(db.conns.slice(0, -1).every((c) => c.ended)).toBe(true); // a failed connection is thrown away, never reused
    await db.notify("pkg-c");
    expect(woken.at(-1)).toBe("pkg-c");
    await w.stop();
  });
});

/** The health schedule (C9.5, C9.6; monitoring-v3 §3): one email per operator when an episode opens, one when it closes. */
import { describe, expect, it, vi } from "vitest";
import { MemoryMailer, type Email, type EpisodeChange, type Mailer, type RawSignals } from "@alembic/notify";
import { DB_FAILURES_TO_ALERT, GIVE_UP_AFTER_MS, createHealthCheck, isUnreachable, monitorSchedules } from "./monitor-job";
import { MAX_EVENT_ATTEMPTS } from "./door-c-loop";
import { RpcHttpError, type Rpc } from "./schedules";

const calm: RawSignals = {
  worker_age_s: 10, write_queue_waiting: 0, write_queue_oldest_s: null, github_failed_1h: 0, gateway_pending: 0, gateway_oldest_s: null,
  publish_failed_24h: 0, agent_overdue: 0, agent_overdue_oldest_s: null, orphan_holds: 0, orphan_hold_oldest_s: null,
};

/** A fake database that keeps episodes like monitor_record does. */
function fakeDb(operators = ["op@uni.edu", "two@uni.edu", "fake@x.test"], clock: () => Date = () => new Date()) {
  let signals: RawSignals = calm;
  let down = false;
  let queryFails = false;
  /** monitor_record answers with this error (the database answers but won't record). */
  let recordFails: Error | null = null;
  let nextId = 1;
  const episodes: Array<{ id: number; signal: string; opened_at: string; closed_at: string | null; open_value: string | null; openTold: boolean; closeTold: boolean;
    attempted: string | null; toldOpen: string[]; toldClose: string[] }> = [];
  const calls: string[] = [];
  const rpc: Rpc = async (fn, args = {}) => {
    calls.push(fn);
    if (down) throw new Error("fetch failed");
    if (fn === "monitor_signals") {
      if (queryFails) throw new RpcHttpError(`monitor_signals failed: 400 {"code":"42703","message":"column does not exist"}`, 400);
      return signals;
    }
    if (fn === "monitor_operators") return operators.map((email) => ({ user_id: "u", email }));
    if (fn === "monitor_record") {
      if (recordFails) throw recordFails;
      for (const s of args["p_states"] as Array<{ signal: string; state: string; value: string }>) {
        const open = episodes.find((e) => e.signal === s.signal && !e.closed_at);
        if (s.state === "red" && !open) episodes.push({ id: nextId++, signal: s.signal, opened_at: clock().toISOString(), closed_at: null, open_value: s.value, openTold: false, closeTold: false,
          attempted: null, toldOpen: [], toldClose: [] });
        if (s.state !== "red" && open) open.closed_at = clock().toISOString();
      }
      for (const e of episodes) if (e.closed_at && !e.openTold && !e.attempted) { e.openTold = true; e.closeTold = true; }
      return episodes.filter((e) => (!e.closed_at && !e.openTold) || (e.closed_at && !e.closeTold))
        .map((e): EpisodeChange => ({ id: e.id, signal: e.signal, change: e.closed_at ? "closed" : "opened", opened_at: e.opened_at, closed_at: e.closed_at, open_value: e.open_value,
          told: e.closed_at ? [...e.toldClose] : [...e.toldOpen], attempted_at: e.closed_at ?? e.attempted }));
    }
    if (fn === "monitor_mark_told") {
      const e = episodes.find((x) => x.id === args["p_id"])!;
      const list = args["p_change"] === "opened" ? e.toldOpen : e.toldClose;
      for (const a of args["p_to"] as string[]) if (!list.includes(a)) list.push(a);
      return null;
    }
    if (fn === "monitor_mark_notified") {
      if (args["p_change"] === "attempted") {
        const ok = episodes.filter((e) => (args["p_ids"] as number[]).includes(e.id) && !e.closed_at && !e.openTold);
        for (const e of ok) e.attempted ??= clock().toISOString();
        return ok.map((e) => e.id);
      }
      for (const id of args["p_ids"] as number[]) {
        const e = episodes.find((x) => x.id === id)!;
        if (args["p_change"] === "opened") e.openTold = true; else e.closeTold = true;
      }
      return null;
    }
    if (fn === "monitor_heartbeat") return null;
    throw new Error(`unexpected ${fn}`);
  };
  return { rpc, calls, episodes, set: (s: Partial<RawSignals>) => { signals = { ...calm, ...s }; }, setDown: (d: boolean) => { down = d; },
    setQueryFails: (f: boolean) => { queryFails = f; }, setRecordFails: (e: Error | null) => { recordFails = e; } };
}

class FlakyMailer implements Mailer {
  readonly inner = new MemoryMailer();
  failing = false;
  /** Only these addresses fail (when `failing` is off). */
  failFor = new Set<string>();
  readonly tries: Email[] = [];
  async send(e: Email) {
    this.tries.push(e);
    if (this.failing || this.failFor.has(e.to)) throw new Error("email service returned 503");
    return this.inner.send(e);
  }
}

describe("health check", () => {
  it("[C9.5] one email per operator when a problem begins, none while it lasts, one when it ends", async () => {
    const db = fakeDb();
    const mailer = new MemoryMailer();
    const check = createHealthCheck({ mailer, appUrl: "https://a.example/", log: () => {} });
    expect(await check(db.rpc)).toBe(0);
    db.set({ write_queue_waiting: 9, write_queue_oldest_s: 45 * 60 });
    expect(await check(db.rpc)).toBe(1);
    expect(mailer.sent.map((m) => [m.to, m.subject])).toEqual([
      ["op@uni.edu", "Alembic: Saving to courses needs attention"],
      ["two@uni.edu", "Alembic: Saving to courses needs attention"],
    ]); // reserved test domains are never mailed
    expect(mailer.sent[0]!.text).toContain("https://a.example/admin/health");
    await check(db.rpc);
    db.set({ write_queue_waiting: 9, write_queue_oldest_s: 45 * 60 }); // still red: the same episode
    await check(db.rpc);
    expect(mailer.sent).toHaveLength(2);
    db.set({ write_queue_waiting: 9, write_queue_oldest_s: 10 * 60 }); // amber: below red ends it (C9.11)
    expect(await check(db.rpc)).toBe(1);
    expect(mailer.sent.slice(2).map((m) => m.subject)).toEqual(["Alembic: Saving to courses is back to normal", "Alembic: Saving to courses is back to normal"]);
    await check(db.rpc);
    expect(mailer.sent).toHaveLength(4);
  });

  it("[C9.5] a failed send stays owed and goes out at the next check; without email set up nothing is marked told", async () => {
    const db = fakeDb(["op@uni.edu"]);
    const mailer = new FlakyMailer();
    mailer.failing = true;
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", log: () => {} });
    db.set({ worker_age_s: null });
    expect(await check(db.rpc)).toBe(0);
    expect(db.episodes[0]!.openTold).toBe(false);
    mailer.failing = false;
    expect(await check(db.rpc)).toBe(1);
    expect(mailer.inner.sent.map((m) => m.subject)).toEqual(["Alembic: Background worker needs attention"]);

    const quiet = fakeDb(["op@uni.edu"]);
    const noMail = createHealthCheck({ mailer: null, appUrl: null, log: () => {} });
    quiet.set({ publish_failed_24h: 5 });
    expect(await noMail(quiet.rpc)).toBe(0);
    expect(quiet.episodes).toHaveLength(1);
    expect(quiet.calls).not.toContain("monitor_mark_notified");
  });

  it(`[C9.6] the database unreachable ${DB_FAILURES_TO_ALERT} checks running: one email to the operators last known, one on recovery`, async () => {
    const db = fakeDb(["op@uni.edu"]);
    const mailer = new MemoryMailer();
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", log: () => {} });
    await check(db.rpc); // learns the operators
    db.setDown(true);
    for (let i = 1; i < DB_FAILURES_TO_ALERT; i++) await check(db.rpc);
    expect(mailer.sent).toHaveLength(0);
    await check(db.rpc);
    await check(db.rpc);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: Database needs attention"]);
    db.setDown(false);
    await check(db.rpc);
    await check(db.rpc);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: Database needs attention", "Alembic: Database is back to normal"]);
    // A short blip (fewer failures in a row) tells no one.
    db.setDown(true);
    await check(db.rpc);
    db.setDown(false);
    await check(db.rpc);
    expect(mailer.sent).toHaveLength(2);
  });

  it("[C9.16] a send counts only when every operator got it: the others are retried at the next check (audit L2)", async () => {
    const db = fakeDb(["op@uni.edu", "two@uni.edu"]);
    const mailer = new FlakyMailer();
    mailer.failFor.add("two@uni.edu");
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", log: () => {} });
    db.set({ publish_failed_24h: 5 });
    expect(await check(db.rpc)).toBe(0);
    expect(db.episodes[0]!.openTold).toBe(false);
    mailer.failFor.clear();
    expect(await check(db.rpc)).toBe(1);
    // Only the operator not yet told is tried again (round 2 LOW-2); op isn't sent it twice.
    expect(mailer.tries.map((m) => m.to)).toEqual(["op@uni.edu", "two@uni.edu", "two@uni.edu"]);
    expect(mailer.tries[1]!.idempotencyKey).toBe(mailer.tries[2]!.idempotencyKey);
    expect(mailer.inner.sent.map((m) => m.to)).toEqual(["op@uni.edu", "two@uni.edu"]);
  });

  it("[C9.14] an 'opened' email sent but never marked told is still followed by 'back to normal' (audit M3)", async () => {
    const db = fakeDb(["op@uni.edu"]);
    const mailer = new MemoryMailer();
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", log: () => {} });
    db.set({ publish_failed_24h: 5 });
    // The email goes; marking it told fails (the database blinked).
    const flaky: Rpc = async (fn, args) => {
      if (fn === "monitor_mark_notified" && args?.["p_change"] === "opened") throw new Error("fetch failed");
      return db.rpc(fn, args);
    };
    await check(flaky).catch(() => 0);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: Publish needs attention"]);
    db.set({});
    expect(await check(db.rpc)).toBe(1);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: Publish needs attention", "Alembic: Publish is back to normal"]);
  });

  it("[C9.13] a query the database answers with an error is the health check's own red signal, not 'the database is down' (audit L7)", async () => {
    const db = fakeDb(["op@uni.edu"]);
    const mailer = new MemoryMailer();
    const logs: string[] = [];
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", log: (m) => logs.push(m) });
    await check(db.rpc);
    db.setQueryFails(true);
    for (let i = 0; i < DB_FAILURES_TO_ALERT + 1; i++) await check(db.rpc);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: The health check itself needs attention"]);
    expect(logs.some((l) => /health query failed: .*42703/.test(l))).toBe(true);
    expect(db.episodes.map((e) => e.signal)).toEqual(["monitor"]);
    db.setQueryFails(false);
    await check(db.rpc);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: The health check itself needs attention", "Alembic: The health check itself is back to normal"]);
    // Which failures mean "unreachable": no answer at all, or the API saying the database is unavailable.
    expect(isUnreachable(new TypeError("fetch failed"))).toBe(true);
    expect(isUnreachable(new RpcHttpError("x failed: 503", 503))).toBe(true);
    expect(isUnreachable(new RpcHttpError("x failed: 504", 504))).toBe(true);
    expect(isUnreachable(new RpcHttpError("x failed: 400", 400))).toBe(false);
    expect(isUnreachable(new RpcHttpError("x failed: 500", 500))).toBe(false);
  });

  it("[C9.17] the database episode keeps one id and the end it had when the database first answered again, however long the email takes (audit L3)", async () => {
    const db = fakeDb(["op@uni.edu"]);
    const mailer = new FlakyMailer();
    let t = Date.parse("2026-11-13T10:00:00Z");
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", now: () => new Date(t), log: () => {} });
    await check(db.rpc);
    db.setDown(true);
    const firstFailure = t + 120_000;
    for (let i = 0; i < DB_FAILURES_TO_ALERT; i++) { t += 120_000; await check(db.rpc); }
    expect(mailer.inner.sent.map((m) => m.subject)).toEqual(["Alembic: Database needs attention"]);
    db.setDown(false);
    mailer.failing = true;
    t += 120_000;
    const recovered = t;
    await check(db.rpc); // answers again; the "back to normal" fails
    mailer.failing = false;
    t += 30 * 60_000;
    await check(db.rpc);
    const [opened, closed] = mailer.inner.sent;
    expect(closed!.subject).toBe("Alembic: Database is back to normal");
    expect(opened!.idempotencyKey).toBe(`monitor:db-${firstFailure}:opened:op@uni.edu`);
    expect(closed!.idempotencyKey).toBe(`monitor:db-${firstFailure}:closed:op@uni.edu`);
    // Lasted from the first failure to the first answer (6 min), not to when the email finally went.
    expect(closed!.text).toContain("lasted 6 min");
    expect(recovered - firstFailure).toBe(6 * 60_000);
  });

  it("[C9.21] the database answers but won't record (401 on every call): the operators last known get one email, and one when it records again (round 2 MEDIUM-1)", async () => {
    const db = fakeDb(["op@uni.edu"]);
    const mailer = new MemoryMailer();
    const logs: string[] = [];
    let wrongKey = false;
    const rpc: Rpc = async (fn, args) => {
      if (wrongKey && fn !== "monitor_heartbeat") throw new RpcHttpError(`${fn} failed: 401 {"message":"Invalid API key"}`, 401);
      return db.rpc(fn, args);
    };
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", log: (m) => logs.push(m) });
    await check(rpc); // learns the operators
    wrongKey = true;
    for (let i = 1; i < DB_FAILURES_TO_ALERT; i++) await check(rpc);
    expect(mailer.sent).toHaveLength(0);
    for (let i = 0; i < 3; i++) await check(rpc);
    expect(mailer.sent.map((m) => [m.to, m.subject])).toEqual([["op@uni.edu", "Alembic: The health check itself needs attention"]]);
    expect(mailer.sent[0]!.text).toContain("couldn't record its results");
    expect(logs.some((l) => /couldn't record its results: .*401/.test(l))).toBe(true);
    wrongKey = false;
    await check(rpc);
    await check(rpc);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: The health check itself needs attention", "Alembic: The health check itself is back to normal"]);
    expect(db.episodes).toEqual([]); // nothing reached the database's own record
  });

  it("[C9.21] a recording failure of any kind (500 after the numbers were read) is told; handed over to the database's episode without a second email", async () => {
    const db = fakeDb(["op@uni.edu"]);
    const mailer = new MemoryMailer();
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", log: () => {} });
    await check(db.rpc);
    db.setQueryFails(true);
    db.setRecordFails(new RpcHttpError(`monitor_record failed: 500 {"message":"function broken"}`, 500));
    for (let i = 0; i < DB_FAILURES_TO_ALERT; i++) await check(db.rpc);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: The health check itself needs attention"]);
    // It records again but its numbers still fail: the database's "monitor" episode goes on from here, no second email.
    db.setRecordFails(null);
    await check(db.rpc);
    await check(db.rpc);
    expect(mailer.sent).toHaveLength(1);
    expect(db.episodes.map((e) => [e.signal, e.openTold])).toEqual([["monitor", true]]);
    db.setQueryFails(false);
    await check(db.rpc);
    expect(mailer.sent.map((m) => m.subject)).toEqual(["Alembic: The health check itself needs attention", "Alembic: The health check itself is back to normal"]);
  });

  it("[C9.23] down again after a 'back to normal' went to some operators: a new episode, so each email key carries one body (round 2 LOW-1)", async () => {
    let t = Date.parse("2026-11-13T10:00:00Z");
    const db = fakeDb(["op@uni.edu", "two@uni.edu"]);
    const mailer = new FlakyMailer();
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", now: () => new Date(t), log: () => {} });
    const step = async () => { await check(db.rpc); t += 120_000; };
    await step();
    db.setDown(true);
    for (let i = 0; i < DB_FAILURES_TO_ALERT; i++) await step(); // opened, to both
    db.setDown(false);
    mailer.failFor.add("two@uni.edu");
    await step(); // back to normal: op told, two failed
    db.setDown(true);
    for (let i = 0; i < DB_FAILURES_TO_ALERT; i++) await step(); // down again while two's "back to normal" still fails
    mailer.failFor.clear();
    await step(); // still down: two now gets the first episode's end and the second's start
    db.setDown(false);
    await step();
    await step();
    const sent = mailer.inner.sent;
    const bodies = new Map<string, Set<string>>();
    for (const e of sent) bodies.set(e.idempotencyKey!, (bodies.get(e.idempotencyKey!) ?? new Set()).add(e.text));
    for (const [k, b] of bodies) expect(b.size, k).toBe(1);
    const ids = [...new Set(sent.map((e) => e.idempotencyKey!.split(":")[1]))];
    expect(ids).toHaveLength(2);
    // Every operator got both episodes' "needs attention" and "back to normal" once.
    for (const to of ["op@uni.edu", "two@uni.edu"]) {
      expect(sent.filter((e) => e.to === to).map((e) => e.subject)).toEqual([
        "Alembic: Database needs attention", "Alembic: Database is back to normal", "Alembic: Database needs attention", "Alembic: Database is back to normal"]);
    }
  });

  it("[C9.22] a refused address doesn't re-send the others, and is given up on (and logged) after a day (round 2 LOW-2)", async () => {
    let t = Date.parse("2026-11-13T10:00:00Z");
    const clock = () => new Date(t);
    const db = fakeDb(["op@uni.edu", "gone@uni.edu"], clock);
    const mailer = new FlakyMailer();
    mailer.failFor.add("gone@uni.edu");
    const logs: string[] = [];
    const check = createHealthCheck({ mailer, appUrl: "https://a.example", now: clock, log: (m) => logs.push(m) });
    db.set({ publish_failed_24h: 5 });
    for (let i = 0; i < 5; i++) { await check(db.rpc); t += 120_000; }
    expect(mailer.tries.filter((m) => m.to === "op@uni.edu")).toHaveLength(1);
    expect(db.episodes[0]!.openTold).toBe(false);
    t += GIVE_UP_AFTER_MS;
    expect(await check(db.rpc)).toBe(1);
    expect(db.episodes[0]!.openTold).toBe(true);
    expect(logs.some((l) => /gave up emailing gone@uni\.edu that "Publish" needs attention/.test(l))).toBe(true);
    db.set({});
    const before = mailer.tries.length;
    await check(db.rpc);
    t += 120_000;
    await check(db.rpc);
    expect(mailer.tries.slice(before).map((m) => [m.to, m.subject])).toEqual([
      ["op@uni.edu", "Alembic: Publish is back to normal"], ["gone@uni.edu", "Alembic: Publish is back to normal"], ["gone@uni.edu", "Alembic: Publish is back to normal"]]);
    t += GIVE_UP_AFTER_MS;
    expect(await check(db.rpc)).toBe(1);
    expect(db.episodes[0]!.closeTold).toBe(true);

    // The same for the in-memory database episode.
    const mem = fakeDb(["op@uni.edu", "gone@uni.edu"], clock);
    const m2 = new FlakyMailer();
    m2.failFor.add("gone@uni.edu");
    const c2 = createHealthCheck({ mailer: m2, appUrl: "https://a.example", now: clock, log: () => {} });
    await c2(mem.rpc);
    mem.setDown(true);
    for (let i = 0; i < DB_FAILURES_TO_ALERT + 3; i++) { await c2(mem.rpc); t += 120_000; }
    expect(m2.tries.filter((m) => m.to === "op@uni.edu").map((m) => m.subject)).toEqual(["Alembic: Database needs attention"]);
    t += GIVE_UP_AFTER_MS;
    await c2(mem.rpc);
    const n = m2.tries.length;
    await c2(mem.rpc);
    expect(m2.tries.length).toBe(n); // given up: no more tries while it lasts
  });

  it("[C9.9] the GitHub signal's give-up count is Door C's", () => {
    // 0090 monitor_signals counts a processed push as given up at attempts >= 10.
    expect(MAX_EVENT_ATTEMPTS).toBe(10);
  });

  it("registers a heartbeat every minute and the health check every two", async () => {
    const db = fakeDb();
    const rpc = vi.fn(db.rpc);
    const [hb, health] = monitorSchedules("background@host", { mailer: null, appUrl: null, log: () => {} });
    expect([hb!.name, hb!.everyMs, health!.name, health!.everyMs]).toEqual(["heartbeat", 60_000, "health", 120_000]);
    await hb!.run!(rpc);
    expect(rpc).toHaveBeenCalledWith("monitor_heartbeat", { p_worker: "background@host" });
  });
});

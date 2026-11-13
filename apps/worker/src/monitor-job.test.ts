/** The health schedule (C9.5, C9.6; monitoring-v3 §3): one email per operator when an episode opens, one when it closes. */
import { describe, expect, it, vi } from "vitest";
import { MemoryMailer, type Email, type EpisodeChange, type Mailer, type RawSignals } from "@alembic/notify";
import { DB_FAILURES_TO_ALERT, createHealthCheck, monitorSchedules } from "./monitor-job";
import type { Rpc } from "./schedules";

const calm: RawSignals = {
  worker_age_s: 10, write_queue_waiting: 0, write_queue_oldest_s: null, github_failed_1h: 0, gateway_pending: 0, gateway_oldest_s: null,
  publish_failed_24h: 0, agent_overdue: 0, agent_overdue_oldest_s: null, orphan_holds: 0, orphan_hold_oldest_s: null,
};

/** A fake database that keeps episodes like monitor_record does. */
function fakeDb(operators = ["op@uni.edu", "two@uni.edu", "fake@x.test"]) {
  let signals: RawSignals = calm;
  let down = false;
  let nextId = 1;
  const episodes: Array<{ id: number; signal: string; opened_at: string; closed_at: string | null; open_value: string | null; openTold: boolean; closeTold: boolean }> = [];
  const calls: string[] = [];
  const rpc: Rpc = async (fn, args = {}) => {
    calls.push(fn);
    if (down) throw new Error("fetch failed");
    if (fn === "monitor_signals") return signals;
    if (fn === "monitor_operators") return operators.map((email) => ({ user_id: "u", email }));
    if (fn === "monitor_record") {
      for (const s of args["p_states"] as Array<{ signal: string; state: string; value: string }>) {
        const open = episodes.find((e) => e.signal === s.signal && !e.closed_at);
        if (s.state === "red" && !open) episodes.push({ id: nextId++, signal: s.signal, opened_at: new Date().toISOString(), closed_at: null, open_value: s.value, openTold: false, closeTold: false });
        if (s.state === "green" && open) open.closed_at = new Date().toISOString();
      }
      for (const e of episodes) if (e.closed_at && !e.openTold) { e.openTold = true; e.closeTold = true; }
      return episodes.filter((e) => (!e.closed_at && !e.openTold) || (e.closed_at && !e.closeTold))
        .map((e): EpisodeChange => ({ id: e.id, signal: e.signal, change: e.closed_at ? "closed" : "opened", opened_at: e.opened_at, closed_at: e.closed_at, open_value: e.open_value }));
    }
    if (fn === "monitor_mark_notified") {
      for (const id of args["p_ids"] as number[]) {
        const e = episodes.find((x) => x.id === id)!;
        if (args["p_change"] === "opened") e.openTold = true; else e.closeTold = true;
      }
      return null;
    }
    if (fn === "monitor_heartbeat") return null;
    throw new Error(`unexpected ${fn}`);
  };
  return { rpc, calls, episodes, set: (s: Partial<RawSignals>) => { signals = { ...calm, ...s }; }, setDown: (d: boolean) => { down = d; } };
}

class FlakyMailer implements Mailer {
  readonly inner = new MemoryMailer();
  failing = false;
  async send(e: Email) { if (this.failing) throw new Error("email service returned 503"); return this.inner.send(e); }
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
    db.set({ write_queue_waiting: 9, write_queue_oldest_s: 10 * 60 }); // amber: still the same episode
    await check(db.rpc);
    expect(mailer.sent).toHaveLength(2);
    db.set({});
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

  it("registers a heartbeat every minute and the health check every two", async () => {
    const db = fakeDb();
    const rpc = vi.fn(db.rpc);
    const [hb, health] = monitorSchedules("background@host", { mailer: null, appUrl: null, log: () => {} });
    expect([hb!.name, hb!.everyMs, health!.name, health!.everyMs]).toEqual(["heartbeat", 60_000, "health", 120_000]);
    await hb!.run!(rpc);
    expect(rpc).toHaveBeenCalledWith("monitor_heartbeat", { p_worker: "background@host" });
  });
});

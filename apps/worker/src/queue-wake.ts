/**
 * Waking the committer when a change is queued (save speed, 2026-12-08). Every insert into the write queue notifies
 * `alembic_write_queue` with its course (migration 0115, a trigger, so every way in is covered: saves, Keep, hand-ins,
 * Door C, course operations, system rows). The worker listens on ONE connection of its own and starts a committer pass
 * at once; the 3-second poll stays as the fallback (a notification is lost while the connection is down).
 *
 * LISTEN needs a session of its own: production reaches Postgres through Supabase's SESSION pooler (5432), where a
 * LISTEN holds for the connection's life (the transaction pooler, 6543, can't hold one). A lost connection is noticed
 * by a ping: every minute the worker notifies its own channel through the main pool and expects to hear it on the
 * listening connection within 15 s; when it doesn't (a connection dropped without a word, a reconnect that failed), the
 * listening connection is thrown away and opened again, with a growing pause while that fails.
 *
 * Passes never overlap: `oneAtATime` runs one pass at a time, and a wake during a pass runs one more right after it
 * (the row may belong to a course the running pass already passed over).
 */

export const WAKE_CHANNEL = "alembic_write_queue";
const PING = "ping:";

/** A pass that runs one at a time: asked while running, it runs once more when the current one ends. */
export function oneAtATime(pass: () => Promise<number>): { run(): Promise<number>; readonly running: boolean } {
  let running: Promise<number> | null = null;
  let again = false;
  return {
    run() {
      again = true;
      running ??= (async () => {
        let n = 0;
        try {
          while (again) {
            again = false;
            n += await pass();
          }
          return n;
        } finally {
          running = null; // no wait between the loop's last check and here: a wake can't fall in between
        }
      })();
      return running;
    },
    get running() { return running !== null; },
  };
}

/** One listening connection (postgres.js: `postgres(url, { max: 1 })`, its `listen` and `end`). */
export interface WakeConnection {
  listen(channel: string, onNotify: (payload: string) => void, onListen: () => void): Promise<unknown>;
  end(): Promise<void>;
}

export interface WakeTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(h: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

const realTimers: WakeTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

export function startQueueWake(o: {
  /** A new listening connection (the old one is ended first). */
  connect(): WakeConnection;
  /** Notify the channel through the main pool (the ping). */
  notify(payload: string): Promise<void>;
  /** Start a committer pass now (never overlapping: `oneAtATime`). */
  wake(packageId: string | null): void;
  log(m: string): void;
  pingEveryMs?: number;
  pingTimeoutMs?: number;
  timers?: WakeTimers;
}): { stop(): Promise<void>; readonly listening: boolean } {
  const t = o.timers ?? realTimers;
  const every = o.pingEveryMs ?? 60_000;
  const timeout = o.pingTimeoutMs ?? 15_000;
  let conn: WakeConnection | null = null;
  let listening = false;
  let stopped = false;
  let backoffMs = 1_000;
  let retry: unknown = null;
  let waiting: { payload: string; timer: unknown } | null = null;
  let pings = 0;
  let saidOnce = false;

  const onNotify = (payload: string) => {
    if (payload.startsWith(PING)) {
      if (waiting && payload === waiting.payload) { t.clearTimeout(waiting.timer); waiting = null; }
      return; // a ping (ours or another worker's) is not a queued change
    }
    o.wake(payload || null);
  };

  const subscribe = async () => {
    retry = null;
    if (stopped) return;
    const old = conn;
    conn = null;
    listening = false;
    if (old) await old.end().catch(() => {});
    const c = o.connect();
    conn = c;
    try {
      await c.listen(WAKE_CHANNEL, onNotify, () => {
        if (conn !== c) return;
        listening = true;
        backoffMs = 1_000;
        if (!saidOnce) { o.log(`write queue: listening for queued changes (${WAKE_CHANNEL})`); saidOnce = true; }
        // Changes queued while the connection was being (re)made: the pass picks them up now, not at the next poll.
        o.wake(null);
      });
    } catch (e) {
      if (conn !== c || stopped) return;
      listening = false;
      o.log(`write queue: can't listen (${e instanceof Error ? e.message : String(e)}); the 3 s poll goes on, trying again in ${Math.round(backoffMs / 1000)} s`);
      retry = t.setTimeout(() => void subscribe(), backoffMs);
      backoffMs = Math.min(backoffMs * 2, 60_000);
    }
  };

  const ping = async () => {
    if (stopped || retry !== null || waiting) return;
    if (!listening) return; // still connecting; its own failure schedules the retry
    const payload = `${PING}${process.pid}:${++pings}`;
    waiting = {
      payload,
      timer: t.setTimeout(() => {
        waiting = null;
        if (stopped) return;
        o.log("write queue: the listening connection didn't answer; opening it again (the 3 s poll goes on meanwhile)");
        void subscribe();
      }, timeout),
    };
    await o.notify(payload).catch((e: unknown) => {
      // The main pool can't reach the database: not the listener's fault; asked again at the next ping.
      if (waiting?.payload === payload) { t.clearTimeout(waiting.timer); waiting = null; }
      o.log(`write queue: ping not sent (${e instanceof Error ? e.message : String(e)})`);
    });
  };

  void subscribe();
  const pinger = t.setInterval(() => void ping(), every);
  return {
    async stop() {
      stopped = true;
      t.clearInterval(pinger);
      if (retry !== null) t.clearTimeout(retry);
      if (waiting) t.clearTimeout(waiting.timer);
      const c = conn;
      conn = null;
      listening = false;
      if (c) await c.end().catch(() => {});
    },
    get listening() { return listening; },
  };
}

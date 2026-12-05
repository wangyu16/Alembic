/**
 * Did every model call of a try run end cleanly (ledger G8 round 2, M-A)?
 *
 * A run whose calls all came back (2xx, answer read) has nothing left at the
 * gateway that could still charge: the gateway charges a non-streamed call
 * before it answers. Then `try_finish(job, true)` gives the hold back at once.
 * Anything else (a fetch that failed or timed out, which the SDK may retry
 * while the first attempt still runs at the gateway; a non-2xx answer, such as
 * 429 "a call in progress"; a call that threw; a call still pending) makes
 * the run unclean, and the hold keeps its settle delay (L.19).
 */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface CallTracker {
  /** Pass as the SDK client's `fetch`: sees every attempt, the SDK's own retries included. */
  fetch: FetchLike;
  /** Wrap each model call: a call that throws makes the run unclean. */
  guard<T>(call: () => Promise<T>): Promise<T>;
  /** True only if no attempt failed and none is still running. */
  clean(): boolean;
}

export function callTracker(inner: FetchLike = (i, init) => fetch(i, init)): CallTracker {
  let pending = 0;
  let troubled = false;
  return {
    async fetch(input, init) {
      pending++;
      try {
        const r = await inner(input, init);
        if (!r.ok) troubled = true;
        return r;
      } catch (e) {
        troubled = true;
        throw e;
      } finally {
        pending--;
      }
    },
    async guard(call) {
      pending++;
      try { return await call(); } catch (e) { troubled = true; throw e; } finally { pending--; }
    },
    clean: () => !troubled && pending === 0,
  };
}

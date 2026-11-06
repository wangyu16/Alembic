/* AUDIT ROUND 3 of write-batching-v3: what GitHubClient.moveRef throws when its OWN ref-update limit (moveTimeoutMs,
 * default 20 s, which the working-repo adapter never overrides) fires after GitHub already applied the update. */
import { describe, expect, it } from "vitest";
import { GitHubClient, type FetchLike, type FetchResponse } from "./index";

const ok = (json: unknown): FetchResponse => ({ ok: true, status: 200, json: async () => json, text: async () => "" });

describe("AUDIT round 3: moveRef's own timeout", () => {
  it("[C2] the update reaches GitHub, the answer is slow: moveRef throws a TimeoutError with no status (not an outage, not a TypeError)", async () => {
    const state = { head: "h0" };
    const fetchImpl: FetchLike = async (url, init) => {
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/git/ref/heads/")) return ok({ object: { sha: state.head } });
      if (method === "PATCH") {
        const signal = init?.signal as AbortSignal | undefined;
        if (signal?.aborted) throw signal.reason;
        state.head = JSON.parse(String(init!.body)).sha; // applied on GitHub's side
        return new Promise<FetchResponse>((_r, rej) => signal?.addEventListener("abort", () => rej(signal.reason))); // the answer never arrives in time
      }
      throw new Error(`${method} ${url}`);
    };
    const client = new GitHubClient("t", fetchImpl, { retry: { sleep: async () => {} } });
    const err = await client.moveRef({ coords: { owner: "o", repo: "r" }, expectedHead: "h0", to: "c1", moveTimeoutMs: 30 }).catch((e: unknown) => e);
    expect(state.head).toBe("c1"); // it landed
    expect((err as Error).name).toBe("TimeoutError");
    expect((err as { status?: unknown }).status).toBeUndefined();
    expect(err instanceof TypeError).toBe(false); // so classifyRepoError returns it unchanged: outcomeOfError → "failed" at MAX_ATTEMPTS
  });
});

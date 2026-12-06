/**
 * Owner decision O-DC1 (door-c-v3 §3, DC.40): the narrow removal write to a public repo deletes only private-space
 * files, by one guarded commit, and refuses anything else before any network call.
 */
import { describe, expect, it } from "vitest";
import { GitHubClient as Client, MoveOverturnedError, NotPrivateSpaceError, removePrivateFiles, type FetchLike, type FetchResponse, type GitHubClient } from "./index";

type Chain = Parameters<GitHubClient["commitChain"]>[0];

function stub() {
  const calls: Chain[] = [];
  const client: Pick<GitHubClient, "commitChain"> = {
    async commitChain(input) {
      calls.push(input);
      await input.beforeMove?.(["c1"]);
      return { commitShas: ["c1"], head: "c1" };
    },
  };
  return { client, calls };
}
const coords = { owner: "o", repo: "pub" };

describe("removePrivateFiles (O-DC1)", () => {
  it("[DC.40] deletes only the private-space paths given, by one commit on the expected head of that branch", async () => {
    const { client, calls } = stub();
    const seen: string[] = [];
    const head = await removePrivateFiles(client, {
      coords, branch: "draft", expectedHead: "h0", paths: ["private/instructor/key.md", "private/a.md", "private/a.md"], message: "m",
      beforeMove: async (c) => { seen.push(c); },
    });
    expect(head).toBe("c1");
    expect(seen).toEqual(["c1"]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ branch: "draft", expectedHead: "h0" });
    expect(calls[0]!.steps).toEqual([{ message: "m", files: [{ path: "private/instructor/key.md", content: null }, { path: "private/a.md", content: null }] }]);
  });

  it("[DC.40] refuses any path outside the private space, writing nothing", async () => {
    for (const bad of ["README.md", "study-guide/ch1.md", "privatex/a.md", "private", "private/", ".github/x.yml", "a/private/b.md"]) {
      const { client, calls } = stub();
      await expect(removePrivateFiles(client, { coords, branch: "main", expectedHead: "h0", paths: ["private/ok.md", bad], message: "m" }))
        .rejects.toBeInstanceOf(NotPrivateSpaceError);
      expect(calls).toHaveLength(0);
    }
  });

  it("[DC.40] nothing to remove: no commit", async () => {
    const { client, calls } = stub();
    expect(await removePrivateFiles(client, { coords, branch: "main", expectedHead: "h0", paths: [], message: "m" })).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

// O-DC1 audit (LOW 3, 4): a branch name is escaped segment by segment in ref paths, and a removal's move is confirmed.

const okJson = (json: unknown): FetchResponse => ({ ok: true, status: 200, json: async () => json, text: async () => "" });

function fake(opts: { afterPatch?: (s: { head: string }) => void } = {}) {
  const urls: string[] = [];
  const state = { head: "h0" };
  const fetchImpl: FetchLike = async (url, init) => {
    const method = init?.method ?? "GET";
    urls.push(`${method} ${url}`);
    if (method === "GET" && url.includes("/git/ref/")) return okJson({ object: { sha: state.head } });
    if (method === "GET" && url.includes("/git/commits/")) return okJson({ tree: { sha: "t0" } });
    if (method === "POST" && url.endsWith("/git/trees")) return okJson({ sha: "t1" });
    if (method === "POST" && url.endsWith("/git/commits")) return okJson({ sha: "c1" });
    if (method === "PATCH") { state.head = JSON.parse(String(init!.body)).sha; opts.afterPatch?.(state); return okJson({}); }
    if (method === "GET" && url.includes("/compare/")) return okJson({ status: "diverged" });
    throw new Error(`${method} ${url}`);
  };
  return { client: new Client("t", fetchImpl, { retry: { maxRetries: 0 } }), urls, state };
}

describe("ref paths and the confirmed move (O-DC1 audit)", () => {
  it("[DC.40] escapes each segment of a branch name (foo#bar, a%b) when reading and moving it", async () => {
    for (const [branch, enc] of [["foo#bar", "foo%23bar"], ["a%b", "a%25b"], ["feature/x#1", "feature/x%231"]] as const) {
      const { client, urls } = fake();
      await client.moveRef({ coords, branch, expectedHead: "h0", to: "c1" });
      expect(urls).toContain(`GET https://api.github.com/repos/o/pub/git/ref/heads/${enc}`);
      expect(urls).toContain(`PATCH https://api.github.com/repos/o/pub/git/refs/heads/${enc}`);
      const r = fake();
      await r.client.getRefSha(coords, `heads/${branch}`);
      expect(r.urls).toEqual([`GET https://api.github.com/repos/o/pub/git/ref/heads/${enc}`]);
    }
  });

  it("[DC.40] a rewind right after the removal's move is reported (MoveOverturnedError), not taken as removed", async () => {
    const { client } = fake({ afterPatch: (s) => { s.head = "h-older"; } });
    const err = await removePrivateFiles(client, { coords, branch: "main", expectedHead: "h0", paths: ["private/a.md"], message: "m" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MoveOverturnedError);
    expect(err).toMatchObject({ wrote: "c1", actual: "h-older" });
  });

  it("[DC.40] the move held (head is our commit): the removal returns it", async () => {
    const { client, urls } = fake();
    expect(await removePrivateFiles(client, { coords, branch: "main", expectedHead: "h0", paths: ["private/a.md"], message: "m" })).toBe("c1");
    expect(urls.filter((u) => u.startsWith("GET") && u.includes("/git/ref/"))).toHaveLength(2); // before and after the move
  });
});

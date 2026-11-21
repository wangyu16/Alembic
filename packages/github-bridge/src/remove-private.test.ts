/**
 * Owner decision O-DC1 (door-c-v3 §3, DC.40): the narrow removal write to a public repo deletes only private-space
 * files, by one guarded commit, and refuses anything else before any network call.
 */
import { describe, expect, it } from "vitest";
import { NotPrivateSpaceError, removePrivateFiles, type GitHubClient } from "./index";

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

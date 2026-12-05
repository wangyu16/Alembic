import { describe, expect, it } from "vitest";
import { GitHubClient } from "./client";
import type { FetchLike, FetchResponse } from "./http";

function ok(json: unknown): FetchResponse {
  return { ok: true, status: 200, json: async () => json, text: async () => "" };
}

const coords = { owner: "edu", repo: "thermo-oer" };
const sample = [
  { sha: "AAA", commit: { message: "Edit ch1", author: { date: "2026-06-18T10:00:00Z" } } },
];

describe("listCommits", () => {
  it("scopes history to one file when a path is given (per-chapter)", async () => {
    let calledUrl = "";
    const fetchImpl: FetchLike = async (url) => {
      calledUrl = url;
      return ok(sample);
    };
    const client = new GitHubClient("t", fetchImpl);
    const res = await client.listCommits(coords, { perPage: 15, path: "study-guide/02-acids.md" });
    expect(res).toEqual([{ sha: "AAA", message: "Edit ch1", date: "2026-06-18T10:00:00Z", login: null }]);
    expect(calledUrl).toContain("per_page=15");
    expect(calledUrl).toContain("path=study-guide%2F02-acids.md");
  });

  it("omits the path filter when none is given", async () => {
    let calledUrl = "";
    const fetchImpl: FetchLike = async (url) => {
      calledUrl = url;
      return ok(sample);
    };
    const client = new GitHubClient("t", fetchImpl);
    await client.listCommits(coords);
    expect(calledUrl).not.toContain("path=");
  });
});

describe("listBranchActivity (door-c-v3 §4: the sweep's pusher)", () => {
  it("asks for the branch's pushes and maps who, what kind, before and after", async () => {
    let calledUrl = "";
    const fetchImpl: FetchLike = async (url) => {
      calledUrl = url;
      return ok([
        { before: "a".repeat(40), after: "b".repeat(40), activity_type: "force_push", actor: { login: "yu" } },
        { before: "c".repeat(40), after: "a".repeat(40), activity_type: "push", actor: null },
      ]);
    };
    const res = await new GitHubClient("t", fetchImpl).listBranchActivity(coords, "main", 5);
    expect(calledUrl).toBe("https://api.github.com/repos/edu/thermo-oer/activity?ref=refs%2Fheads%2Fmain&per_page=5");
    expect(res).toEqual([
      { before: "a".repeat(40), after: "b".repeat(40), type: "force_push", login: "yu" },
      { before: "c".repeat(40), after: "a".repeat(40), type: "push", login: null },
    ]);
  });
});

describe("listBranches and getCommitFiles (door-c-v3 §3: every public ref, every pushed commit)", () => {
  it("lists branches with their heads", async () => {
    let calledUrl = "";
    const fetchImpl: FetchLike = async (url) => {
      calledUrl = url;
      return ok([{ name: "main", commit: { sha: "a".repeat(40) } }, { name: "draft", commit: { sha: "b".repeat(40) } }]);
    };
    const res = await new GitHubClient("t", fetchImpl).listBranches(coords);
    expect(calledUrl).toBe("https://api.github.com/repos/edu/thermo-oer/branches?per_page=100");
    expect(res).toEqual([{ name: "main", sha: "a".repeat(40) }, { name: "draft", sha: "b".repeat(40) }]);
  });

  it("maps one commit's files: added, modified, removed, a rename as both", async () => {
    let calledUrl = "";
    const fetchImpl: FetchLike = async (url) => {
      calledUrl = url;
      return ok({ files: [
        { filename: "private/instructor/key.md", status: "added" },
        { filename: "README.md", status: "modified" },
        { filename: "old.md", status: "removed" },
        { filename: "private/x.md", status: "renamed", previous_filename: "study-guide/x.md" },
      ] });
    };
    const res = await new GitHubClient("t", fetchImpl).getCommitFiles(coords, "c".repeat(40));
    expect(calledUrl).toBe(`https://api.github.com/repos/edu/thermo-oer/commits/${"c".repeat(40)}?per_page=300`);
    expect(res).toEqual({ truncated: false, files: [
      { path: "private/instructor/key.md", status: "added" },
      { path: "README.md", status: "modified" },
      { path: "old.md", status: "removed" },
      { path: "study-guide/x.md", status: "removed" },
      { path: "private/x.md", status: "added" },
    ] });
  });
});

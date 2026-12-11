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

describe("listCommitsWithFiles (course-map-v3 §2: a course-wide History)", () => {
  const sha = (c: string) => c.repeat(40);
  const listing = [
    { sha: sha("a"), commit: { message: "Saved\n\nAlembic-Door: sync", author: { date: "2026-12-06T10:00:00Z" } } },
    { sha: sha("b"), commit: { message: "Edit on GitHub", author: { date: "2026-12-05T10:00:00Z" } }, author: { login: "yu" } },
  ];
  const filesFor: Record<string, unknown> = {
    [sha("a")]: { files: [{ filename: "study-guide/gases.md", status: "modified" }] },
    [sha("b")]: { files: [{ filename: "private/exams/mid.md", status: "added" }] },
  };

  it("lists the branch's commits newest first, each with its files, from the branch named", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      const one = /\/commits\/([0-9a-f]{40})\?/.exec(url);
      return ok(one ? filesFor[one[1]!] : listing);
    };
    const res = await new GitHubClient("t", fetchImpl).listCommitsWithFiles(coords, { sha: "main", perPage: 30, page: 2 });
    expect(urls[0]).toBe("https://api.github.com/repos/edu/thermo-oer/commits?per_page=30&sha=main&page=2");
    expect(res).toEqual([
      { sha: sha("a"), message: "Saved\n\nAlembic-Door: sync", date: "2026-12-06T10:00:00Z", login: null, truncated: false, files: [{ path: "study-guide/gases.md", status: "modified" }] },
      { sha: sha("b"), message: "Edit on GitHub", date: "2026-12-05T10:00:00Z", login: "yu", truncated: false, files: [{ path: "private/exams/mid.md", status: "added" }] },
    ]);
  });

  it("skips the commits already known (their files never change) and remembers the new ones", async () => {
    const urls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      urls.push(url);
      const one = /\/commits\/([0-9a-f]{40})\?/.exec(url);
      return ok(one ? filesFor[one[1]!] : listing);
    };
    const store = new Map<string, { files: Array<{ path: string; status: "added" | "modified" | "removed" }>; truncated: boolean }>([
      [sha("a"), { files: [{ path: "cached.md", status: "modified" }], truncated: false }],
    ]);
    const res = await new GitHubClient("t", fetchImpl).listCommitsWithFiles(coords, { cache: store });
    expect(urls.filter((u) => u.includes(`/commits/${sha("a")}`))).toEqual([]);
    expect(urls.filter((u) => u.includes(`/commits/${sha("b")}`))).toHaveLength(1);
    expect(res[0]!.files).toEqual([{ path: "cached.md", status: "modified" }]);
    expect(store.get(sha("b"))?.files).toEqual([{ path: "private/exams/mid.md", status: "added" }]);
  });

  it("a rate limit on one commit's files rejects the whole call and caches nothing", async () => {
    const fetchImpl: FetchLike = async (url) => {
      if (url.includes(`/commits/${sha("b")}`)) {
        return { ok: false, status: 429, headers: { get: (h: string) => (h === "retry-after" ? "3600" : null) }, json: async () => ({}), text: async () => "rate limit" } as FetchResponse;
      }
      const one = /\/commits\/([0-9a-f]{40})\?/.exec(url);
      return ok(one ? filesFor[one[1]!] : listing);
    };
    const store = new Map();
    await expect(new GitHubClient("t", fetchImpl).listCommitsWithFiles(coords, { cache: store })).rejects.toMatchObject({ rateLimited: true });
    expect(store.size).toBe(0);
  });
});

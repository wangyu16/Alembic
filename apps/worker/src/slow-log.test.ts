import { describe, expect, it } from "vitest";
import { githubRoute, PhaseClock, timedFetch, timedSql } from "./slow-log";

describe("[slow] lines for the committer (save speed, 2026-12-08)", () => {
  it("[SP.5] names a GitHub request by its kind only: no repository, file path, commit id or query", () => {
    expect(githubRoute("GET", "https://api.github.com/repos/yu/gc-private/contents/private/instructor/answers.md?ref=abc")).toBe("GET contents");
    expect(githubRoute("GET", `https://api.github.com/repos/yu/gc-private/git/commits/${"a".repeat(40)}`)).toBe("GET git/commits/:sha");
    expect(githubRoute("GET", "https://api.github.com/repos/yu/gc-private/git/ref/heads/main")).toBe("GET git/ref");
    expect(githubRoute("PATCH", "https://api.github.com/repos/yu/gc-private/git/refs/heads/main")).toBe("PATCH git/refs");
    expect(githubRoute("GET", "https://api.github.com/repos/yu/gc-private/commits?per_page=100&sha=main")).toBe("GET commits");
    expect(githubRoute("POST", "https://api.github.com/app/installations/123/access_tokens")).toBe("POST app/installations/:id/access_tokens");
  });

  it("[SP.5] a row over 2 s is one line with each phase in ms; a quick one logs nothing; the clock starts again per row", async () => {
    let now = 0;
    const clock = new PhaseClock(() => now);
    const f = timedFetch(async () => { now += 400; return { ok: true, status: 200, json: async () => ({}), text: async () => "" }; }, clock, () => now);
    const sql = timedSql({ query: async () => { now += 30; return { rows: [] }; } }, clock, () => now);
    await clock.time("token", async () => { now += 5; return "t"; });
    await f("https://api.github.com/repos/o/r/git/ref/heads/main", { method: "GET" });
    await f("https://api.github.com/repos/o/r/git/trees", { method: "POST" });
    for (let i = 0; i < 4; i++) await sql.query("select 1");
    await clock.time("record", async () => { now += 20; });
    expect(clock.take("committer row r1 (done)")).toBeNull(); // 945 ms: quiet
    for (let i = 0; i < 6; i++) await f("https://api.github.com/repos/o/r/contents/a.md?ref=x", { method: "GET" });
    await sql.query("select 1");
    const line = clock.take("committer row r2 (done)");
    expect(line).toBe("[slow] committer row r2 (done) 2430 ms: token 0 ms, github 6 calls 2400 ms (GET contents 400, GET contents 400, GET contents 400, GET contents 400, GET contents 400, GET contents 400), db 1 statements 30 ms, record version 0 ms");
    expect(clock.take("next")).toBeNull();
  });
});

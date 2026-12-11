/**
 * The testing deploy script (C6 audit round 1, LOW-3/4/5/6): its guards run for real in a shell here; the VM is never
 * touched. The proxy gets only its own database role's address, the web.env line is appended whole, and the
 * container's memory matches the proxy's budget.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PROXY_MEMORY } from "./proxy";

const script = readFileSync(join(__dirname, "../scripts/deploy-testing.sh"), "utf8");
const lines = script.split("\n");

describe("deploy-testing.sh (C6 audit round 1)", () => {
  it("[C6.8] LOW-3: the proxy gets FETCH_PROXY_DATABASE_URL (the alembic_fetch_proxy role) or the script refuses; never the full-privilege address", () => {
    const guards = lines.filter((l) => /^\[\[ .*FETCH_PROXY_DATABASE_URL/.test(l));
    expect(guards.length).toBeGreaterThanOrEqual(3);
    const run = (env: Record<string, string>) => {
      try {
        execFileSync("zsh", ["-c", `set -euo pipefail\n${guards.join("\n")}\necho passed`], { env: { PATH: process.env["PATH"] ?? "", ...env }, encoding: "utf8", stdio: "pipe" });
        return "passed";
      } catch (e) {
        return String((e as { stdout?: string }).stdout ?? "");
      }
    };
    const FULL = "postgresql://postgres.ref:pw@pooler.example:6543/postgres";
    expect(run({ DATABASE_URL_POOLER: FULL })).toMatch(/not set.*refusing/);
    expect(run({ DATABASE_URL_POOLER: FULL, FETCH_PROXY_DATABASE_URL: FULL })).toMatch(/refusing/);
    expect(run({ DATABASE_URL_POOLER: FULL, FETCH_PROXY_DATABASE_URL: "postgresql://service_role.ref:pw@pooler.example:6543/postgres" })).toMatch(/refusing/);
    expect(run({ DATABASE_URL_POOLER: FULL, FETCH_PROXY_DATABASE_URL: "postgresql://alembic_fetch_proxy.ref:pw@pooler.example:6543/postgres" })).toContain("passed");
    const envLine = lines.find((l) => l.includes("> $OUT/fetch-proxy.env"))!;
    expect(envLine).toContain('"$FETCH_PROXY_DATABASE_URL"');
    expect(envLine).not.toMatch(/\$DATABASE_URL(_POOLER)?\b/);
  });

  it("[C6.8] LOW-4: the compose comment says what is true: Docker's DNS still answers the service names; the checks refuse them", () => {
    expect(script).not.toMatch(/never resolve here/);
    expect(script).toMatch(/Docker.*DNS still answers the compose service names/);
  });

  it("[C6.8] LOW-5: web.env gets a newline first when its last line has none, so the added line stays whole", () => {
    const guard = lines.find((l) => l.includes("tail -c 1 web.env"))!.replace(/^\s*umask 077;\s*/, "").replace(/\s*#.*$/, "");
    const append = lines.find((l) => l.includes(`printf "FETCH_PROXY_URL=`))!.trim();
    for (const [before, after] of <[string, string][]>[["A=1", "A=1\nFETCH_PROXY_URL=http://fetch-proxy:4200\n"], ["A=1\n", "A=1\nFETCH_PROXY_URL=http://fetch-proxy:4200\n"], ["", "FETCH_PROXY_URL=http://fetch-proxy:4200\n"]]) {
      const dir = mkdtempSync(join(tmpdir(), "c6-webenv-"));
      writeFileSync(join(dir, "web.env"), before);
      execFileSync("sh", ["-c", `set -e; ${guard}\n${append}`], { cwd: dir });
      expect(readFileSync(join(dir, "web.env"), "utf8"), JSON.stringify(before)).toBe(after);
    }
  });

  it("[C6.8] LOW-6: the container's memory and the proxy's budget agree (256 MB; 120 MB for reads, at most four at once; Node's heap below the rest)", () => {
    expect(script).toMatch(/mem_limit: 256m/);
    expect(script).toContain(`FETCH_PROXY_MEMORY_MB=${PROXY_MEMORY.budgetBytes / 1024 / 1024}`);
    expect(script).toContain(`FETCH_PROXY_MAX_READS=${PROXY_MEMORY.maxConcurrent}`);
    expect(script).toMatch(/--max-old-space-size=160/);
  });
});

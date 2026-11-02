/**
 * JSON goes to Postgres as `$n::text::jsonb`, never `$n::jsonb` (K1.54): the server's driver (postgres.js) encodes a
 * jsonb parameter itself, so a JSON string cast straight to jsonb is stored as a string. PGlite (the tests' database)
 * doesn't show it, so this scan guards it. Found live 2026-11-02 (a digest answer stored double-encoded).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../../..");
const DIRS = ["apps/web/src", "apps/worker/src", "packages/package-ops/src"];
const PGLITE_ONLY = new Set(["apps/web/src/lib/pglite-registry.ts"]);

function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n.startsWith(".")) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(n) && !/\.test\.tsx?$/.test(n)) out.push(p);
  }
  return out;
}

describe("JSON parameters (K1.54)", () => {
  it("[K1.54] no server code casts a parameter straight to jsonb", () => {
    const hits = DIRS.flatMap((d) => files(join(ROOT, d))).map((f) => relative(ROOT, f)).filter((f) => !PGLITE_ONLY.has(f))
      .filter((f) => /\$\d+::jsonb/.test(readFileSync(join(ROOT, f), "utf8")));
    expect(hits).toEqual([]);
  });
});

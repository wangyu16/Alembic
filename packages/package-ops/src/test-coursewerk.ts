/**
 * Tests only: the family's Coursewerk checkout, wherever this repository is (the family root, a worktree, a copy):
 * `COURSEWERK_DIR`, else a `coursewerk/` beside any folder above this one, else /tmp/coursewerk. Null when none.
 */
import { existsSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export function coursewerkCheckout(): string | null {
  const ok = (d: string) => existsSync(join(d, "scripts", "records_check.mjs"));
  const env = process.env["COURSEWERK_DIR"];
  if (env && ok(env)) return env;
  for (let d = dirname(fileURLToPath(import.meta.url)); ; d = dirname(d)) {
    if (ok(join(d, "coursewerk"))) return join(d, "coursewerk");
    if (dirname(d) === d) break;
  }
  return ok("/tmp/coursewerk") ? "/tmp/coursewerk" : null;
}

/**
 * A real release carries its dependencies (vendored node_modules); a test release made of the checkout's scripts only
 * borrows the checkout's (a link from the unpacked release, the checkout itself untouched).
 */
export function linkCheckoutDeps(releaseDir: string, checkout: string): void {
  const from = join(checkout, "node_modules"), to = join(releaseDir, "node_modules");
  if (existsSync(from) && !existsSync(to)) symlinkSync(from, to, "dir");
}

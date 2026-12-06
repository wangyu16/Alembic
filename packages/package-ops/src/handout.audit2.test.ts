/**
 * Closed-loop round 2 audit probes for Door E (b) (commits 375dd19, ca8539b), pure logic and the Coursewerk runner.
 * A failing test is a finding (see the audit report for rank and fix).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { HANDOUT_MARKER, handoutMarker, planBundle, planHandBack } from "./handout";
import { ensureRelease, runChainCheck } from "./coursewerk-release";

const enc = (t: string) => new TextEncoder().encode(t);
const UNITS = [{ slug: "gases", title: "Gases" }];
const scratch = mkdtempSync(join(tmpdir(), "audit2-po-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("audit2: what a return hands to Coursewerk's check", () => {
  it("[LOW] the public records a normal return changes (provenance/coursewerk/) go to the check with the private ones", () => {
    const base = new Map<string, Uint8Array>([
      ["alembic.json", enc(JSON.stringify({ schemaVersion: 3, title: "Chem", units: UNITS }))],
      ["study-guide/gases.md", enc("# Gases\n")],
      ["private/coursewerk/LOG.jsonl", enc('{"seq":1}\n')],
      ["provenance/coursewerk/attribution.json", enc('{"a":1}\n')],
    ]);
    const b = planBundle([...base].map(([path, bytes]) => ({ path, bytes })));
    const back = new Map(b.files);
    back.set(HANDOUT_MARKER, handoutMarker({ packageId: "pkg-chem-abc123", handoutId: "h1", title: "Chem", at: "x" }));
    back.set("provenance/coursewerk/attribution.json", enc('{"a":"rewritten on the computer"}\n'));
    const r = planHandBack({ files: back, packageId: "pkg-chem-abc123", units: UNITS, title: "Chem", tags: b.tags, late: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // It lands (records come from the computer) ...
    expect(r.plan.changes.map((c) => c.path)).toContain("provenance/coursewerk/attribution.json");
    // ... but Coursewerk's check never sees it: only private/coursewerk/ is handed over.
    expect([...r.plan.returnedRecords.keys()]).toContain("provenance/coursewerk/attribution.json");
  });
});

describe("audit2: the Coursewerk child process", () => {
  it("[LOW] runs in its own work folder, not the server's (the server's folder holds its .env files)", async () => {
    const rel = join(scratch, "rel");
    mkdirSync(join(rel, "scripts"), { recursive: true });
    writeFileSync(join(rel, "scripts", "records_check.mjs"), `process.stdout.write(JSON.stringify({ ok: true, problems: [], log: { records: 0, head: process.cwd() } }));\n`);
    const r = await runChainCheck(rel, new Map(), "");
    expect(r.ok).toBe(true);
    expect(r.head).not.toBe(process.cwd());
  });

  it("[LOW] a cache folder that can't be trusted doesn't leave a new unpacked copy in the temp folder on every check", async () => {
    const src = join(scratch, "src");
    mkdirSync(join(src, "scripts"), { recursive: true });
    writeFileSync(join(src, "scripts", "records_check.mjs"), "1;\n");
    const tgz = join(scratch, "rel.tar.gz");
    execFileSync("tar", ["-czf", tgz, "-C", src, "scripts"]);
    const bytes = new Uint8Array(readFileSync(tgz));
    const release = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
    const tmp = join(scratch, "tmp");
    mkdirSync(tmp);
    const cache = join(tmp, "cache");
    mkdirSync(cache);
    chmodSync(cache, 0o777); // taken by someone else on a shared /tmp
    const old = process.env["TMPDIR"];
    process.env["TMPDIR"] = tmp;
    try {
      for (let i = 0; i < 3; i++) await ensureRelease(release, async () => bytes, cache);
    } finally {
      process.env["TMPDIR"] = old;
    }
    expect(readdirSync(tmp).filter((f) => f.startsWith(".unpack-")).length).toBeLessThanOrEqual(1);
  });
});

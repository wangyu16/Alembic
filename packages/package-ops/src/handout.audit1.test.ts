/**
 * Closed-loop round 1 audit probes for Door E (b), "hand a course to my computer and back" (commit 375dd19).
 * Each `it` states the property that SHOULD hold; a failing test is a finding (see the audit report for rank and fix).
 * Pure logic only (fakes); the Coursewerk-backed probes are in handout-chain.audit1.test.ts.
 */
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canWritePath, licenceFileNames, unitPartForPath } from "@alembic/package-contract";
import {
  batchChanges, HANDOUT_MARKER, handoutMarker, isLogPart, planBundle, planHandBack, runHandBack,
  type HandBackDeps, type HandoutRow,
} from "./handout";
import { ensureRelease, runChainCheck } from "./coursewerk-release";
import type { RowFile } from "./course-committer";

const enc = (t: string) => new TextEncoder().encode(t);
const UNITS = [{ slug: "gases", title: "Gases" }, { slug: "atoms", title: "Atoms" }];
const LOG1 = '{"seq":1}\n';

function course(extra: Array<[string, string]> = []): Map<string, Uint8Array> {
  return new Map<string, Uint8Array>([
    ["alembic.json", enc(JSON.stringify({ schemaVersion: 3, title: "Chem", units: UNITS }))],
    ["study-guide/gases.md", enc("# Gases\n")],
    ["study-guide/atoms.md", enc("# Atoms\n")],
    ["practice/gases.md", enc("# Practice\n")],
    ["README.md", enc("# Chem\n")],
    ["LICENSE", enc("CC BY 4.0 text\n")],
    ["CITATION.cff", enc("cff-version: 1.2.0\n")],
    ["private/coursewerk/LOG.jsonl", enc(LOG1)],
    ["private/coursewerk/STEERING.json", enc('{"v":1}\n')],
    ["private/coursewerk/units/study-guide/gases.md.json", enc('{"u":1}\n')],
    ["private/coursewerk/verification/parts/aaaa.json", enc('{"part":"original"}\n')],
    ...extra.map(([p, t]) => [p, enc(t)] as [string, Uint8Array]),
  ]);
}
const tree = (m: Map<string, Uint8Array>) => [...m].map(([path, bytes]) => ({ path, bytes }));
const handedOut = (m = course()) => planBundle(tree(m));
function returned(edit: (m: Map<string, Uint8Array>) => void = () => {}, base = course()): Map<string, Uint8Array> {
  const m = new Map(handedOut(base).files);
  m.set(HANDOUT_MARKER, handoutMarker({ packageId: "pkg-chem-abc123", handoutId: "h1", title: "Chem", at: "2026-11-07T00:00:00Z" }));
  edit(m);
  return m;
}
const plan = (files: Map<string, Uint8Array>, base = course()) =>
  planHandBack({ files, packageId: "pkg-chem-abc123", units: UNITS, title: "Chem", tags: handedOut(base).tags, late: false });

/** A fake of the server's dependencies with the real queue_insert semantics: a repeated key returns the existing row, whatever its status. */
function fakeDeps(base = course()) {
  const b = handedOut(base);
  const h: HandoutRow = { id: "h1", packageId: "pkg-chem-abc123", state: "out", head: "a".repeat(40), at: "2026-11-01T00:00:00Z", tags: b.tags, logParts: b.logParts };
  const claims = new Map<string, { id: string; status: string; late: boolean }>();
  const idems: string[] = [];
  const checked: Array<ReadonlyMap<string, string>> = [];
  let checks = 0;
  const deps: HandBackDeps = {
    handouts: async () => [h],
    course: async () => ({ units: UNITS, title: "Chem" }),
    begin: async (id, s) => {
      // handback_begin: a refused or failed bundle is checked again under the SAME handback id (migration 0084:194-196).
      const k = `${id}:${s}`;
      const c = claims.get(k) ?? { id: `hb-${claims.size + 1}`, status: "checking", late: false };
      if (c.status === "landing" || c.status === "done") return { ...c, repeat: true };
      c.status = "checking";
      claims.set(k, c);
      return { ...c, repeat: false };
    },
    earlierLog: async () => b.logParts.map((p) => new TextDecoder().decode(b.files.get(p.path)!)).join(""),
    chainCheck: async (r) => { checks++; checked.push(r); return { ok: true, problems: [], records: 1, head: null }; },
    storeFigure: async (_p, bytes) => ({ sha: createHash("sha1").update(bytes).digest("hex"), size: bytes.length }),
    rememberBase: async () => {},
    enqueue: async (i) => { idems.push(i.idem); return `row:${i.idem}`; },
    staged: async (id) => { for (const c of claims.values()) if (c.id === id) c.status = "landing"; },
    refuse: async (id, status) => { for (const c of claims.values()) if (c.id === id) c.status = status; },
  };
  return { deps, h, claims, idems, checked, checks: () => checks };
}
const input = (files: Map<string, Uint8Array>, bundleSha = "f".repeat(64)) => ({ packageId: "pkg-chem-abc123", files, bundleSha, personName: "Ana" });

describe("audit1: what a return may write or delete", () => {
  it("[MEDIUM] a return never deletes or rewrites Alembic's licence files (LICENSE, CITATION.cff) — they follow the licence setting", () => {
    expect([...licenceFileNames()]).toEqual(expect.arrayContaining(["LICENSE", "CITATION.cff"]));
    const r = plan(returned((m) => { m.delete("LICENSE"); m.set("CITATION.cff", enc("cff-version: 1.2.0\nlicense: Proprietary\n")); }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const touched = r.plan.changes.filter((c) => licenceFileNames().has(c.path)).map((c) => `${c.kind} ${c.path}`);
    expect(touched).toEqual([]);
  });

  it("[MEDIUM] a return never deletes a listed chapter's part (only removing the chapter does, contract v3 §11.6)", () => {
    const r = plan(returned((m) => { m.delete("study-guide/atoms.md"); }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const deletes = r.plan.changes.filter((c) => c.kind === "delete" && unitPartForPath(c.path) && UNITS.some((u) => u.slug === unitPartForPath(c.path)!.slug));
    expect(deletes.map((c) => c.path)).toEqual([]);
  });

  it("[MEDIUM] every non-records change of a return is one the owner could make in Alembic (canWritePath)", () => {
    const r = plan(returned((m) => { m.delete("LICENSE"); m.set("CITATION.cff", enc("x: 1\n")); m.set("practice/gases.md", enc("# Practice 2\n")); }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const notOwners = r.plan.changes.filter((c) => !c.path.startsWith("private/coursewerk/") && !canWritePath("owner", c.path)).map((c) => c.path);
    expect(notOwners).toEqual([]);
  });

  it("[MEDIUM] a small course zipped one folder too high (the course folder and its sources beside it) deletes nothing", () => {
    // Fewer than 10 pages: the wrong-folder guard (HANDOUT_LIMITS.wrongFolderMin) doesn't apply. Late return: no log check either.
    const small = new Map([...course()].filter(([p]) => !p.startsWith("private/coursewerk/")));
    const folder = new Map<string, Uint8Array>();
    for (const [p, b] of returned(() => {}, small)) folder.set(`chem/${p}`, b);
    folder.set("chem - my sources/src_1 Book.pdf", enc("%PDF-1.4\n"));
    const r = planHandBack({ files: folder, packageId: "pkg-chem-abc123", units: UNITS, title: "Chem", tags: handedOut(small).tags, late: true });
    const deletes = r.ok ? r.plan.changes.filter((c) => c.kind === "delete").map((c) => c.path) : [];
    expect(deletes).toEqual([]);
  });

  it("[LOW] a text file whose name the zip holds in NFD form is left out, never deleted", () => {
    const nfc = "private/notes/café.md";
    const base = course([[nfc, "notes\n"]]);
    const r = plan(returned((m) => { const b = m.get(nfc)!; m.delete(nfc); m.set(nfc.normalize("NFD"), b); }, base), base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.plan.changes.filter((c) => c.kind === "delete").map((c) => c.path)).toEqual([]);
  });
});

describe("audit1: the chain and the records", () => {
  it("[HIGH] a course handed out with no decision log, returned with none, comes back (no chain to extend) — the chain check is not demanded", async () => {
    const base = new Map([...course()].filter(([p]) => !p.startsWith("private/coursewerk/")));
    const f = fakeDeps(base);
    // Coursewerk's real answer for an empty records folder: "private/coursewerk/LOG.jsonl is missing" (see handout-chain.audit1).
    f.deps.chainCheck = async (r) => (r.size === 0 ? { ok: false, problems: ["private/coursewerk/LOG.jsonl is missing: there is no decision log to check"], records: null, head: null } : { ok: true, problems: [], records: 1, head: null });
    const out = await runHandBack(input(returned((m) => m.set("practice/gases.md", enc("# Practice 2\n")), base)), f.deps);
    expect(out).toMatchObject({ ok: true });
  });

  it("[MEDIUM] records other than the log that the log binds (dispatch records, verification parts) reach Coursewerk's check, not only LOG*.jsonl", async () => {
    const f = fakeDeps();
    await runHandBack(input(returned((m) => {
      m.set("private/coursewerk/LOG.jsonl", enc(LOG1 + '{"seq":2}\n'));
      m.set("private/coursewerk/verification/parts/aaaa.json", enc('{"part":"forged"}\n'));
    })), f.deps);
    expect(f.checks()).toBe(1);
    expect([...f.checked[0]!.keys()]).toContain("private/coursewerk/verification/parts/aaaa.json");
  });

  it("[LOW] when records are split over several queued changes, the log parts land last (a failure never leaves a log naming records that didn't land)", () => {
    const big = "x".repeat(4 * 1024 * 1024);
    const rows: RowFile[] = [
      { path: "practice/gases.md", baseVersion: null, text: "# P\n" },
      { path: "private/coursewerk/LOG.jsonl", baseVersion: null, text: '{"seq":1}\n{"seq":2}\n' },
      { path: "private/coursewerk/units/study-guide/gases.md.json", baseVersion: null, text: big },
      { path: "private/coursewerk/verification/parts/bbbb.json", baseVersion: null, text: big },
    ];
    const batches = batchChanges(rows);
    const logAt = batches.findIndex((b) => b.some((f) => isLogPart(f.path)));
    expect(logAt).toBe(batches.length - 1);
  });
});

describe("audit1: recovery", () => {
  it("[MEDIUM] the same zip dropped again after a change was refused queues NEW changes (queue_insert returns a refused row for a reused key)", async () => {
    const f = fakeDeps();
    const folder = returned((m) => m.set("practice/gases.md", enc("# Practice 2\n")));
    const first = await runHandBack(input(folder), f.deps);
    expect(first.ok).toBe(true);
    const firstKeys = [...f.idems];
    // handback_advance found a refused queue row: handback_refuse(… 'refused' …), the hand-out is out again.
    for (const c of f.claims.values()) c.status = "refused";
    f.idems.length = 0;
    const again = await runHandBack(input(folder), f.deps);
    expect(again.ok).toBe(true);
    // With the same keys queue_insert hands back the refused rows and handback_advance refuses at once, forever.
    expect(f.idems.some((k) => firstKeys.includes(k))).toBe(false);
  });
});

describe("audit1: running Coursewerk's release", () => {
  const work = mkdtempSync(join(tmpdir(), "handout-audit1-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it("[MEDIUM] the chain check's child process does not inherit the server's secrets", async () => {
    const rel = join(work, "rel");
    mkdirSync(join(rel, "scripts"), { recursive: true });
    writeFileSync(join(rel, "scripts", "records_check.mjs"),
      `console.log(JSON.stringify({ ok: true, problems: [], leaked: Object.keys(process.env).filter((k) => /SECRET|PRIVATE_KEY|SERVICE|TOKEN/.test(k)) }));`);
    const prev = process.env["SUPABASE_SECRET_KEY"];
    process.env["SUPABASE_SECRET_KEY"] = "sb_secret_probe";
    try {
      // runChainCheck parses only ok/problems; prove the leak with a script that fails when it sees the key.
      writeFileSync(join(rel, "scripts", "records_check.mjs"),
        `const leaked = Object.keys(process.env).filter((k) => /SECRET|PRIVATE_KEY|SERVICE_ROLE|GITHUB_TOKEN/.test(k));
         console.log(JSON.stringify({ ok: leaked.length === 0, problems: leaked.map((k) => "saw " + k) }));`);
      const r = await runChainCheck(rel, new Map([["private/coursewerk/LOG.jsonl", LOG1]]), "");
      expect(r.problems).toEqual([]);
    } finally {
      if (prev === undefined) delete process.env["SUPABASE_SECRET_KEY"]; else process.env["SUPABASE_SECRET_KEY"] = prev;
    }
  });

  it("[LOW] a release folder already in the cache is not trusted on its '.complete' mark alone", async () => {
    const cache = join(work, "cache");
    const sha = "c".repeat(64);
    // Anyone who can write the shared temp folder plants a "complete" release under the pinned checksum.
    mkdirSync(join(cache, sha, "scripts"), { recursive: true });
    writeFileSync(join(cache, sha, ".complete"), sha);
    writeFileSync(join(cache, sha, "scripts", "records_check.mjs"), `console.log(JSON.stringify({ ok: true, problems: [] }))`);
    chmodSync(join(cache, sha), 0o777);
    let fetched = false;
    const r = await ensureRelease({ sha256: sha, bytes: 10 }, async () => { fetched = true; return new Uint8Array(10); }, cache).catch((e: Error) => e);
    // Either refused (the bytes don't match) or re-verified: never the planted folder used without a look.
    expect(r instanceof Error || fetched).toBe(true);
  });
});

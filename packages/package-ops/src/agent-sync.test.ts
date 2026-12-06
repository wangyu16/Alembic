/**
 * `alembic pull` / `alembic push` on the real substrate: the sandbox script itself, run with node and the system's
 * tar, against a local stand-in for Alembic's agent endpoints (pull from an in-memory course; hand-ins applied to it).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, unlinkSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { readTarGz } from "../../github-bridge/src/tar";
import { pullArchive, SYNC_SCRIPT, type PullFile } from "./agent-sync";
import { writeTarGz } from "./tar-write";

const blobSha = (b: Uint8Array) => createHash("sha1").update(`blob ${b.length}\0`).update(b).digest("hex");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let server: Server;
let base: string;
let home: string;
const course = new Map<string, string | Uint8Array>();
const handins: Array<Record<string, unknown>> = [];
const seenHeaders: string[] = [];
let refuseNext: string | null = null;
const privateFetches: string[] = [];
let brokenPrivate: string | null = null;
let head = 0;

function reset(): void {
  course.clear();
  course.set("study-guide/gases.md", "# Gases\n\nPV = nRT\n");
  course.set("study-guide/atoms.md", "# Atoms\n");
  course.set("private/coursewerk/LOG.jsonl", '{"n":1}\n');
  course.set("private/coursewerk/state.json", '{"a":1}\n');
  course.set("assets/gases/fig.png", PNG);
  handins.length = 0;
}

function apply(body: Record<string, unknown>): void {
  for (const f of (body.files ?? []) as Array<Record<string, unknown>>) {
    if (f.encoding === "base64") course.set(f.path as string, new Uint8Array(Buffer.from(f.content as string, "base64")));
    else if (f.text === null) course.delete(f.path as string);
    else course.set(f.path as string, f.text as string);
  }
  for (const a of (body.appends ?? []) as Array<Record<string, unknown>>) course.set(a.path as string, `${course.get(a.path as string) as string}${a.append as string}`);
  head++;
}

const run = (args: string[]) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
  execFile(process.execPath, [join(home, "sync.mjs"), ...args], { env: { HOME: home, TMPDIR: join(home, "tmp"), PATH: process.env.PATH ?? "" }, timeout: 60_000 }, (e, out, err) => {
    resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) });
  });
});

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "alembic-sync-"));
  mkdirSync(join(home, "tmp"));
  writeFileSync(join(home, "sync.mjs"), SYNC_SCRIPT);
  server = createServer((req, res) => {
    seenHeaders.push(`${req.headers["x-alembic-sandbox"]}|${req.headers["x-alembic-job"]}|${req.headers["x-alembic-job-secret"]}`);
    if (req.method === "GET" && req.url === "/api/agent/pull") {
      const files: PullFile[] = [...course].map(([path, v]) => (typeof v === "string" ? { path, kind: "text", text: v }
        : path.startsWith("private/files/") ? { path, kind: "later", blob: blobSha(v), size: v.length } : { path, kind: "blob", bytes: v, blob: blobSha(v) }));
      const a = pullArchive(String(head).padStart(40, "0"), files, { records: ["private/coursewerk", "provenance/coursewerk"], media: ["png", "jpg", "svg"] });
      res.writeHead(200, { "content-type": "application/gzip" });
      res.end(Buffer.from(a.gz));
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/api/agent/private-file?path=")) {
      const path = decodeURIComponent(req.url.slice("/api/agent/private-file?path=".length));
      privateFetches.push(path);
      const v = course.get(path);
      if (!(v instanceof Uint8Array) || path === brokenPrivate) { res.writeHead(v ? 200 : 404); res.end(v ? Buffer.from("not the file") : undefined); return; }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(Buffer.from(v));
      return;
    }
    if (req.method === "POST" && req.url === "/api/agent/changesets") {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        const body = JSON.parse(data) as Record<string, unknown>;
        handins.push(body);
        if (refuseNext) { res.writeHead(409, { "content-type": "application/json" }); res.end(JSON.stringify({ status: "refused", reason: refuseNext })); refuseNext = null; return; }
        apply(body);
        res.writeHead(202, { "content-type": "application/json" });
        res.end(JSON.stringify({ changesetId: body.changesetId, status: "queued" }));
      });
      return;
    }
    if (req.method === "GET" && req.url?.startsWith("/api/agent/changesets/")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "done" }));
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  writeFileSync(join(home, ".alembic-env"), `export ALEMBIC_SANDBOX=sbx-key\nexport ALEMBIC_JOB=aj-abcdefghijkl\nexport ALEMBIC_JOB_SECRET=job-secret\nexport ALEMBIC_HOST=${base}\n`);
});
afterAll(() => { server?.close(); rmSync(home, { recursive: true, force: true }); });

describe("alembic pull / push (agent-runtime §21)", () => {
  it("[K1.51] the archive carries every file and a manifest with each text file's version and each picture's blob id", () => {
    const a = pullArchive("h".repeat(40), [{ path: "a.md", kind: "text", text: "é\n" }, { path: "p.png", kind: "blob", bytes: PNG, blob: blobSha(PNG) }, { path: ".alembic/x", kind: "text", text: "no" }], { records: [], media: ["png"] });
    const files = readTarGz(a.gz, 1e6);
    const meta = JSON.parse(new TextDecoder().decode(files.get(".alembic/pull.json")!));
    expect(meta.files["a.md"]).toEqual({ kind: "text", version: createHash("sha256").update("é\n", "utf8").digest("hex"), length: 2 });
    expect(meta.files["p.png"]).toEqual({ kind: "blob", blob: blobSha(PNG) });
    expect(files.has(".alembic/x")).toBe(false);
    expect(a.versions.map((v) => v.path)).toEqual(["a.md"]);
    // A long path survives (pax header).
    const long = `${"d/".repeat(70)}f.md`;
    expect([...readTarGz(writeTarGz([[long, new Uint8Array([65])]]), 1e6).get(long)!]).toEqual([65]);
  });

  it("[K1.51] pull writes the course and its manifest; push hands in changes, new files, deletions, pictures and records that grew as appends, each based on what was pulled; then it pulls again", async () => {
    reset();
    const dir = join(home, "work");
    const p = await run(["pull", dir]);
    expect(p.code, p.err).toBe(0);
    expect(readFileSync(join(dir, "study-guide/gases.md"), "utf8")).toBe("# Gases\n\nPV = nRT\n");
    expect(readFileSync(join(dir, "assets/gases/fig.png"))).toEqual(Buffer.from(PNG));
    const meta = JSON.parse(readFileSync(join(dir, ".alembic/pull.json"), "utf8"));
    expect(seenHeaders.at(-1)).toBe("sbx-key|aj-abcdefghijkl|job-secret");

    writeFileSync(join(dir, "study-guide/gases.md"), "# Gases\n\n$PV = nRT$\n");
    writeFileSync(join(dir, "study-guide/new.md"), "# New\n");
    unlinkSync(join(dir, "study-guide/atoms.md"));
    writeFileSync(join(dir, "private/coursewerk/LOG.jsonl"), '{"n":1}\n{"n":2}\n');
    writeFileSync(join(dir, "private/coursewerk/state.json"), '{"a":2}\n');
    writeFileSync(join(dir, "assets/gases/fig.png"), Buffer.from([...PNG, 9]));
    writeFileSync(join(dir, ".scratch"), "hidden files never go");

    const dry = await run(["push", dir, "--dry-run"]);
    expect(dry.code, dry.err).toBe(0);
    expect(handins).toEqual([]);
    const r = await run(["push", dir]);
    expect(r.code, r.err).toBe(0);
    expect(handins).toHaveLength(1);
    const h = handins[0]! as { changesetId: string; files: Array<Record<string, unknown>>; appends: Array<Record<string, unknown>>; dependsOn?: string };
    expect(h.dependsOn).toBeUndefined();
    const byPath = new Map(h.files.map((f) => [f.path as string, f]));
    expect(byPath.get("study-guide/gases.md")).toEqual({ path: "study-guide/gases.md", baseVersion: meta.files["study-guide/gases.md"].version, text: "# Gases\n\n$PV = nRT$\n" });
    expect(byPath.get("study-guide/new.md")).toEqual({ path: "study-guide/new.md", baseVersion: null, text: "# New\n" });
    expect(byPath.get("study-guide/atoms.md")).toEqual({ path: "study-guide/atoms.md", baseVersion: meta.files["study-guide/atoms.md"].version, text: null });
    expect(byPath.get("private/coursewerk/state.json")).toMatchObject({ baseVersion: meta.files["private/coursewerk/state.json"].version, text: '{"a":2}\n' });
    expect(byPath.get("assets/gases/fig.png")).toEqual({ path: "assets/gases/fig.png", encoding: "base64", content: Buffer.from([...PNG, 9]).toString("base64"), baseBlob: blobSha(PNG) });
    expect(byPath.has(".scratch")).toBe(false);
    expect(h.appends).toEqual([{ path: "private/coursewerk/LOG.jsonl", baseVersion: meta.files["private/coursewerk/LOG.jsonl"].version, append: '{"n":2}\n' }]);
    // Pulled again: the folder is the course as it now is, and there is nothing left to hand in.
    expect(existsSync(join(dir, "study-guide/atoms.md"))).toBe(false);
    expect((await run(["push", dir])).out).toMatch(/Nothing to hand in/);
  }, 60_000);

  it("[K1.51] a dry run lists every problem a push would hit (a file over 4 MB); a push then hands in nothing and says why", async () => {
    reset();
    const dir = join(home, "work-big");
    expect((await run(["pull", dir])).code).toBe(0);
    writeFileSync(join(dir, "private/coursewerk/LOG.jsonl"), "x".repeat(4 * 1024 * 1024 + 10));
    writeFileSync(join(dir, "study-guide/gases.md"), "# Gases changed\n");
    const dry = await run(["push", dir, "--dry-run"]);
    expect(dry.code, dry.err).toBe(0);
    expect(dry.out).toMatch(/would be refused[\s\S]*LOG\.jsonl is over 4 MB/);
    const r = await run(["push", dir]);
    expect(r.code).toBe(4);
    expect(r.err).toMatch(/Nothing was handed in[\s\S]*LOG\.jsonl is over 4 MB/);
    expect(handins).toEqual([]);
  }, 60_000);

  it("[K1.51] pull never overwrites changes not handed in", async () => {
    reset();
    const dir = join(home, "work2");
    expect((await run(["pull", dir])).code).toBe(0);
    writeFileSync(join(dir, "study-guide/gases.md"), "mine\n");
    const r = await run(["pull", dir]);
    expect(r.code).toBe(3);
    expect(r.err).toMatch(/not handed in yet .*study-guide\/gases\.md/);
    expect(readFileSync(join(dir, "study-guide/gases.md"), "utf8")).toBe("mine\n");
  });

  it("[K1.51] a large push is split within the hand-in limits and chained in order; a refusal stops it and says how far it got", async () => {
    reset();
    const dir = join(home, "work3");
    expect((await run(["pull", dir])).code).toBe(0);
    for (let k = 0; k < 120; k++) writeFileSync(join(dir, `study-guide/p${String(k).padStart(3, "0")}.md`), `# ${k}\n`);
    const r = await run(["push", dir]);
    expect(r.code, r.err).toBe(0);
    expect(handins.map((h) => (h.files as unknown[]).length)).toEqual([50, 50, 20]);
    expect(handins[1]!.dependsOn).toBe(handins[0]!.changesetId);
    expect(handins[2]!.dependsOn).toBe(handins[1]!.changesetId);

    handins.length = 0;
    for (let k = 0; k < 60; k++) writeFileSync(join(dir, `study-guide/q${String(k).padStart(3, "0")}.md`), `# ${k}\n`);
    const r2p = run(["push", dir]);
    // Refuse after the first lands: set the flag once the first hand-in has arrived.
    for (let t = 0; t < 200 && handins.length < 1; t++) await new Promise((x) => setTimeout(x, 25));
    refuseNext = "a stale record";
    const r2 = await r2p;
    expect(r2.code).toBe(4);
    expect(r2.err).toMatch(/hand-in 2 of 2 was refused: a stale record \(the first 1 landed\)/);
  }, 90_000);
});

describe("[PF-2] the teacher's private files come in the pull, each fetched on its own (owner 2026-12-05)", () => {
  it("[PF-2a] a private file named in the archive is fetched and written; a second pull keeps it without fetching; a push sends nothing back", async () => {
    reset();
    const book = new Uint8Array(Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(200_000, 7)]));
    course.set("private/files/Textbooks/book.pdf", book);
    privateFetches.length = 0;
    const dir = join(home, "pf");
    expect((await run(["pull", dir])).code).toBe(0);
    expect(new Uint8Array(readFileSync(join(dir, "private/files/Textbooks/book.pdf")))).toEqual(book);
    expect(privateFetches).toEqual(["private/files/Textbooks/book.pdf"]);
    expect((await run(["pull", dir])).code).toBe(0);
    expect(privateFetches).toHaveLength(1); // already here at the same blob: not fetched again
    const before = handins.length;
    const p = await run(["push", dir]);
    expect(p.code).toBe(0);
    expect(p.out).toContain("Nothing to hand in");
    expect(handins.length).toBe(before);
  });
  it("[PF-2b] a file whose bytes don't match its blob id is left out of the pull (said so), and a push doesn't count it as removed", async () => {
    reset();
    course.set("private/files/broken.pdf", new Uint8Array(Buffer.from("%PDF real bytes")));
    brokenPrivate = "private/files/broken.pdf";
    try {
      const dir = join(home, "pf2");
      const r = await run(["pull", dir]);
      expect(r.code).toBe(0);
      expect(r.out).toContain("Not fetched now");
      expect(() => readFileSync(join(dir, "private/files/broken.pdf"))).toThrow();
      const p = await run(["push", dir]);
      expect(p.code).toBe(0);
      expect(p.out).toContain("Nothing to hand in");
    } finally { brokenPrivate = null; }
  });
});

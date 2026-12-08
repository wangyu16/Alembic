/**
 * The conversation's working copy (assistant-sessions-v3 §3, §6; phase 2): `alembic sync` (the merge rule), the relay's
 * `draft` and `revert`, and `push` inside a conversation. The sandbox script itself, run with node and the system's tar,
 * against a local stand-in for Alembic's agent endpoints (agent-sandbox.test-support.ts). No box, no key.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SYNC_MERGE_RULE, SYNC_SCRIPT } from "./agent-sync";
import { blobSha, fakeAlembic, PNG, sha256, type FakeAlembic } from "./agent-sandbox.test-support";

let home: string;
let A: FakeAlembic;
let dir: string;
let n = 0;

const INITIAL = {
  "study-guide/gases.md": "# Gases\n\nPV = nRT\n",
  "study-guide/atoms.md": "# Atoms\n",
  "slides/gases.slides.md": "# Slides\n",
  "assets/gases/fig.png": PNG,
  "private/files/book.pdf": new Uint8Array([37, 80, 68, 70, 1, 2]),
};

const run = (args: string[]) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
  execFile(process.execPath, [join(home, "sync.mjs"), ...args], { env: { HOME: home, TMPDIR: join(home, "tmp"), PATH: process.env.PATH ?? "" }, timeout: 60_000 }, (e, out, err) => {
    resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) });
  });
});
const meta = () => JSON.parse(readFileSync(join(dir, ".alembic/pull.json"), "utf8"));
const read = (p: string) => readFileSync(join(dir, p), "utf8");
const jsonLines = (s: string) => s.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), "alembic-convsync-"));
  mkdirSync(join(home, "tmp"));
  writeFileSync(join(home, "sync.mjs"), SYNC_SCRIPT);
  A = await fakeAlembic({});
  writeFileSync(join(home, ".alembic-env"), `export ALEMBIC_SANDBOX=sbx-key\nexport ALEMBIC_JOB=aj-abcdefghijkl\nexport ALEMBIC_JOB_SECRET=job-secret\nexport ALEMBIC_HOST=${A.base}\n`);
});
afterAll(async () => { await A?.close(); rmSync(home, { recursive: true, force: true }); });

beforeEach(async () => {
  A.course.clear();
  for (const [k, v] of Object.entries(INITIAL)) A.course.set(k, v);
  A.commit(() => {});
  A.drafts.length = 0;
  A.handins.length = 0;
  A.refuseDraft = null;
  A.conversation = true;
  A.unreadable.clear();
  dir = join(home, `conv-${++n}`, "course");
  const p = await run(["pull", dir, "--base"]);
  expect(p.code, p.err).toBe(0);
});

describe("alembic sync: the merge rule (assistant-sessions-v3 §3)", () => {
  it("[AS.20] pull --base keeps each text file as pulled; sync with nothing new changes nothing", async () => {
    expect(meta().base).toBe(true);
    expect(readFileSync(join(dir, ".alembic/base/study-guide/gases.md"), "utf8")).toBe(INITIAL["study-guide/gases.md"]);
    expect(existsSync(join(dir, ".alembic/base/assets/gases/fig.png"))).toBe(false);
    const r = await run(["sync", dir, "--json"]);
    expect(r.code, r.err).toBe(0);
    expect(jsonLines(r.out).at(-1)).toMatchObject({ head: A.head(), updated: 0, kept: 0 });
    expect(SYNC_MERGE_RULE).toMatch(/kept/);
  });

  it("[AS.20] brings unchanged files up to the head, keeps the assistant's unsaved changes, adopts equal ones, removes and adds", async () => {
    writeFileSync(join(dir, "study-guide/gases.md"), "# Gases\n\nthe assistant's draft\n");
    writeFileSync(join(dir, "slides/gases.slides.md"), "# Slides (kept by the person)\n");
    writeFileSync(join(dir, "notes.md"), "# A new page of the assistant\n");
    const before = meta();
    const head = A.commit((c) => {
      c.set("study-guide/gases.md", "# Gases\n\nAna's edit\n");
      c.set("study-guide/atoms.md", "# Atoms\n\nAna again\n");
      c.set("slides/gases.slides.md", "# Slides (kept by the person)\n");
      c.set("study-guide/new.md", "# New\n");
      c.set("assets/gases/fig.png", new Uint8Array([...PNG, 7]));
      c.delete("private/files/book.pdf");
    });
    const r = await run(["sync", dir, "--json"]);
    expect(r.code, r.err).toBe(0);
    const out = jsonLines(r.out);
    expect(out.filter((o) => typeof o["kept"] === "string").map((o) => o["kept"])).toEqual(["study-guide/gases.md"]);
    expect(out.at(-1)).toMatchObject({ head: A.head(), kept: 1 });
    // The draft is untouched, its base is still the version the assistant read.
    expect(read("study-guide/gases.md")).toBe("# Gases\n\nthe assistant's draft\n");
    expect(meta().files["study-guide/gases.md"]).toEqual(before.files["study-guide/gases.md"]);
    // Unchanged here → the course's version, with its new base.
    expect(read("study-guide/atoms.md")).toBe("# Atoms\n\nAna again\n");
    expect(meta().files["study-guide/atoms.md"].version).toBe(sha256("# Atoms\n\nAna again\n"));
    expect(readFileSync(join(dir, ".alembic/base/study-guide/atoms.md"), "utf8")).toBe("# Atoms\n\nAna again\n");
    // Equal → adopted (no longer a draft).
    expect(meta().files["slides/gases.slides.md"].version).toBe(sha256("# Slides (kept by the person)\n"));
    expect(read("study-guide/new.md")).toBe("# New\n");
    expect(readFileSync(join(dir, "assets/gases/fig.png"))).toEqual(Buffer.from([...PNG, 7]));
    expect(meta().files["assets/gases/fig.png"]).toEqual({ kind: "blob", blob: blobSha(new Uint8Array([...PNG, 7])) });
    expect(existsSync(join(dir, "private/files/book.pdf"))).toBe(false);
    expect(meta().files["private/files/book.pdf"]).toBeUndefined();
    // The assistant's new file stays.
    expect(read("notes.md")).toBe("# A new page of the assistant\n");
    expect(meta().head).toBe(head);
  });

  it("[AS.20] a removal here stays a removal; a removal in both is forgotten", async () => {
    unlinkSync(join(dir, "study-guide/atoms.md"));
    unlinkSync(join(dir, "slides/gases.slides.md"));
    A.commit((c) => { c.set("study-guide/atoms.md", "# Atoms changed\n"); c.delete("slides/gases.slides.md"); });
    const r = await run(["sync", dir, "--json"]);
    expect(r.code, r.err).toBe(0);
    expect(existsSync(join(dir, "study-guide/atoms.md"))).toBe(false);
    expect(meta().files["study-guide/atoms.md"]).toBeDefined();
    expect(meta().files["slides/gases.slides.md"]).toBeUndefined();
  });

  it("[AS.20] with no usable commit (history rewritten), the whole archive, merged by the same rule", async () => {
    writeFileSync(join(dir, "study-guide/gases.md"), "draft\n");
    const m = meta();
    m.head = "f".repeat(40);
    writeFileSync(join(dir, ".alembic/pull.json"), JSON.stringify(m));
    A.commit((c) => { c.set("study-guide/gases.md", "theirs\n"); c.set("study-guide/atoms.md", "# Atoms 2\n"); });
    const pulls = A.pulls;
    const r = await run(["sync", dir, "--json"]);
    expect(r.code, r.err).toBe(0);
    expect(A.pulls).toBe(pulls + 1);
    expect(read("study-guide/gases.md")).toBe("draft\n");
    expect(read("study-guide/atoms.md")).toBe("# Atoms 2\n");
    expect(meta().head).toBe(A.head());
  });

  it("[AS.21] never writes through a link the assistant planted, and never reads outside the folder", async () => {
    const outside = join(home, `outside-${n}.txt`);
    writeFileSync(outside, "outside\n");
    rmSync(join(dir, "study-guide"), { recursive: true });
    symlinkSync(join(home), join(dir, "study-guide"));
    A.commit((c) => c.set("study-guide/atoms.md", "# overwritten?\n"));
    const r = await run(["sync", dir, "--json"]);
    expect(r.code, r.err).toBe(0);
    expect(readFileSync(outside, "utf8")).toBe("outside\n");
    expect(existsSync(join(home, "atoms.md"))).toBe(false);
    // The draft never follows the link either: nothing of the home is sent.
    const d = await run(["draft", dir]);
    expect(d.code, d.err).toBe(0);
    expect(JSON.stringify(A.drafts)).not.toContain("job-secret");
    expect(JSON.stringify(A.drafts)).not.toContain("outside");
  });
});

describe("the relay's draft and revert (assistant-sessions-v3 §6)", () => {
  it("[AS.22] sets each changed file aside once, with line counts and never its text on stdout; again only when it changed again", async () => {
    writeFileSync(join(dir, "study-guide/gases.md"), "# Gases\n\nPV = nRT\nmore\nand more\n");
    writeFileSync(join(dir, "notes.md"), "a\nb\n");
    unlinkSync(join(dir, "study-guide/atoms.md"));
    const r = await run(["draft", dir]);
    expect(r.code, r.err).toBe(0);
    const lines = jsonLines(r.out);
    expect(lines).toEqual(expect.arrayContaining([
      { file: "study-guide/gases.md", added: 2, removed: 0 },
      { file: "notes.md", added: 2, removed: 0 },
      { file: "study-guide/atoms.md", added: 0, removed: 1 },
    ]));
    expect(r.out).not.toContain("and more");
    expect(A.drafts).toHaveLength(1);
    const files = A.drafts[0]!["files"] as Array<Record<string, unknown>>;
    expect(files.find((x) => x["path"] === "study-guide/gases.md")).toEqual({ path: "study-guide/gases.md", baseVersion: sha256(INITIAL["study-guide/gases.md"]), text: "# Gases\n\nPV = nRT\nmore\nand more\n" });
    expect(files.find((x) => x["path"] === "study-guide/atoms.md")).toMatchObject({ text: null });
    expect(String(A.drafts[0]!["changesetId"])).toMatch(/^rd-[0-9a-f]{12}-0$/);
    // Nothing new: nothing sent.
    expect((await run(["draft", dir])).out).toBe("");
    expect(A.drafts).toHaveLength(1);
    writeFileSync(join(dir, "notes.md"), "a\nb\nc\n");
    expect(jsonLines((await run(["draft", dir])).out)).toEqual([{ file: "notes.md", added: 3, removed: 0 }]);
    // Back as pulled: the draft gets the pulled text again.
    writeFileSync(join(dir, "study-guide/gases.md"), INITIAL["study-guide/gases.md"]);
    await run(["draft", dir]);
    expect((A.drafts.at(-1)!["files"] as Array<Record<string, unknown>>)[0]).toEqual({ path: "study-guide/gases.md", baseVersion: sha256(INITIAL["study-guide/gases.md"]), text: INITIAL["study-guide/gases.md"] });
  });

  it("[AS.22] a refusal is a line with the reason, and the file is tried again next time", async () => {
    writeFileSync(join(dir, "notes.md"), "x\n");
    A.refuseDraft = "the assistant can't change this file";
    const r = await run(["draft", dir]);
    expect(jsonLines(r.out)).toEqual([{ refused: ["notes.md"], reason: "the assistant can't change this file" }]);
    A.refuseDraft = null;
    expect(jsonLines((await run(["draft", dir])).out)).toEqual([{ file: "notes.md", added: 1, removed: 0 }]);
  });

  it("[AS.23] revert puts files back: a changed one to its pulled text, a new one removed, a figure from the course; --all every one", async () => {
    writeFileSync(join(dir, "study-guide/gases.md"), "changed\n");
    writeFileSync(join(dir, "notes.md"), "new\n");
    writeFileSync(join(dir, "assets/gases/fig.png"), Buffer.from([1, 2, 3]));
    writeFileSync(join(dir, "study-guide/atoms.md"), "changed too\n");
    await run(["draft", dir]);
    let r = await run(["revert", dir, "--", "study-guide/gases.md", "notes.md", "assets/gases/fig.png", "../../.alembic-env", ".alembic/pull.json"]);
    expect(r.code, r.err).toBe(0);
    expect(jsonLines(r.out)).toEqual([{ reverted: 3 }]);
    expect(read("study-guide/gases.md")).toBe(INITIAL["study-guide/gases.md"]);
    expect(existsSync(join(dir, "notes.md"))).toBe(false);
    expect(readFileSync(join(dir, "assets/gases/fig.png"))).toEqual(Buffer.from(PNG));
    expect(read("study-guide/atoms.md")).toBe("changed too\n");
    // The reverted ones are forgotten by the draft's memory; the other is still remembered.
    expect(Object.keys(JSON.parse(readFileSync(join(dir, ".alembic/sent.json"), "utf8")))).toEqual(["study-guide/atoms.md"]);
    r = await run(["revert", dir, "--all"]);
    expect(r.code, r.err).toBe(0);
    expect(read("study-guide/atoms.md")).toBe(INITIAL["study-guide/atoms.md"]);
    expect((await run(["draft", dir])).out).toBe("");
  });

  it("[AS.24] push inside a conversation sets the change aside: no wait, no pull again, the folder keeps it", async () => {
    writeFileSync(join(dir, "study-guide/gases.md"), "pushed\n");
    const pulls = A.pulls;
    const r = await run(["push", dir]);
    expect(r.code, r.err).toBe(0);
    expect(r.out).toContain("Set aside 1 change for the teacher to keep");
    expect(A.pulls).toBe(pulls);
    expect(read("study-guide/gases.md")).toBe("pushed\n");
    expect(A.handins).toHaveLength(1);
    // The relay's draft after the step doesn't send it again.
    expect((await run(["draft", dir])).out).toBe("");
    // Outside a conversation push still waits and pulls again.
    A.conversation = false;
    writeFileSync(join(dir, "study-guide/atoms.md"), "queued\n");
    const q = await run(["push", dir]);
    expect(q.code, q.err).toBe(0);
    expect(q.out).toContain("Handed in 1 of 1");
    expect(A.pulls).toBe(pulls + 1);
  });
});

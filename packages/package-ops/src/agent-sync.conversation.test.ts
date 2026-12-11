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
import { emptyDraft, mergeIntoDraft, type DraftPayload, type KeptFile, type KeptItem, type KeptRebase } from "./agent-drafts";
import type { RowFile } from "./course-committer";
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

/**
 * A Keep landing (assistant-sessions-v3 §20; found live on testing, §19.3 #4): the working copy takes the kept versions
 * as its base (`sync.mjs kept`), so an Undo or a co-author's edit on top of a kept file reaches it through sync and the
 * kept text never comes back as a draft. The server's side is modelled here with the real draft fold (mergeIntoDraft
 * with the kept rebases) and a strict version rule for Keep (an entry lands only over the course's current version,
 * else both are kept): the real committer combines more, but never lands an entry over a base the course has left.
 */
// Each test runs sync.mjs a dozen times (a process each): more than the default 5 s on a busy machine.
describe("a Keep landing reaches the working copy (assistant-sessions-v3 §20)", { timeout: 30_000 }, () => {
  const G = "study-guide/gases.md";
  const B0 = INITIAL[G];
  let draft: DraftPayload;
  let seen: number;
  let rebases: KeptRebase[];
  let n = 0;
  beforeEach(() => { draft = emptyDraft(); seen = A.drafts.length; rebases = []; });

  const runIn = (args: string[], input: string) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const p = execFile(process.execPath, [join(home, "sync.mjs"), ...args], { env: { HOME: home, TMPDIR: join(home, "tmp"), PATH: process.env.PATH ?? "" }, timeout: 60_000 }, (e, out, err) => {
      resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out: String(out), err: String(err) });
    });
    p.stdin!.end(input);
  });
  /** The relay's draft step, then the server's fold of what it sent (with the Keeps not yet applied). */
  const drafted = async () => {
    const r = await run(["draft", dir]);
    expect(r.code, r.err).toBe(0);
    for (const b of A.drafts.slice(seen)) draft = mergeIntoDraft(draft, { files: (b["files"] as RowFile[]) ?? [], appends: [], courseOps: [] }, rebases);
    seen = A.drafts.length;
    return draft;
  };
  /** Keep: each entry lands over the course's current version (else both kept), one commit; the item the relay gets. */
  const keep = (): KeptItem => {
    const files: KeptFile[] = [];
    A.commit((c) => {
      for (const f of draft.files) {
        const cur = c.get(f.path);
        const curV = typeof cur === "string" ? sha256(cur) : null;
        if (curV !== f.baseVersion) { files.push({ path: f.path, outcome: "both-changed", kind: "text", from: f.baseVersion, ...(f.text !== null ? { version: sha256(f.text) } : {}) }); continue; }
        if (f.text === null) { c.delete(f.path); files.push({ path: f.path, outcome: "landed", kind: "deleted", from: f.baseVersion }); }
        else { c.set(f.path, f.text); files.push({ path: f.path, outcome: "landed", kind: "text", from: f.baseVersion, version: sha256(f.text) }); }
      }
    });
    draft = emptyDraft();
    const id = `draft-keep${String(++n).padStart(8, "0")}`;
    const item: KeptItem = { changesetId: id, key: `${id}:0`, part: 0, status: "done", commit: A.head(), files };
    // Until the relay applies it, the server moves draft entries made over a kept file's old version.
    for (const f of files) if (f.outcome === "landed") rebases.push({ path: f.path, from: f.from, to: f.kind === "text" ? f.version! : null });
    return item;
  };
  const applied = async (items: KeptItem[]) => {
    const r = await runIn(["kept", dir], JSON.stringify(items.map((x, i) => ({ ...x, id: i + 1 }))));
    expect(r.code, r.err).toBe(0);
    rebases = []; // the relay said so: its own base now
    return jsonLines(r.out);
  };
  const sync = async () => { const r = await run(["sync", dir, "--json"]); expect(r.code, r.err).toBe(0); return jsonLines(r.out); };

  it("[AS.34a] [AS.34] Keep → Undo → the next edit never brings the kept text back (and without the kept step it would)", async () => {
    writeFileSync(join(dir, G), `${B0}Sentence A.\n`);
    await drafted();
    const item = keep();
    expect(A.course.get(G)).toBe(`${B0}Sentence A.\n`);
    expect(await applied([item])).toEqual([{ applied: item.key }]);
    expect(meta().files[G].version).toBe(sha256(`${B0}Sentence A.\n`));
    expect((await drafted()).files).toEqual([]); // the kept file is no longer a draft
    A.commit((c) => c.set(G, B0)); // History: Undo this assistant change
    await sync();
    expect(read(G)).toBe(B0); // the Undo reached the working copy
    writeFileSync(join(dir, G), `${read(G)}Sentence B.\n`);
    const d = await drafted();
    expect(d.files).toEqual([{ path: G, baseVersion: sha256(B0), text: `${B0}Sentence B.\n` }]);
    keep();
    expect(A.course.get(G)).toBe(`${B0}Sentence B.\n`);
    expect(String(A.course.get(G))).not.toContain("Sentence A");

    // The control (the bug as found live): the same steps without the working copy taking the Keep.
    const ctl = join(home, `conv-ctl-${n}`, "course");
    A.commit((c) => c.set(G, B0));
    expect((await run(["pull", ctl, "--base"])).code).toBe(0);
    writeFileSync(join(ctl, G), `${B0}Sentence A.\n`);
    A.commit((c) => c.set(G, `${B0}Sentence A.\n`)); // kept
    A.commit((c) => c.set(G, B0)); // undone
    expect((await run(["sync", ctl, "--json"])).code).toBe(0);
    expect(readFileSync(join(ctl, G), "utf8")).toContain("Sentence A"); // kept as the assistant's "unsaved" change
  });

  it("[AS.34b] [AS.34] Keep → a co-author's edit → the assistant edits another file → Keep leaves the co-author's edit alone", async () => {
    writeFileSync(join(dir, G), `${B0}Sentence A.\n`);
    await drafted();
    await applied([keep()]);
    const theirs = `${B0}Sentence A.\nAna's line.\n`;
    A.commit((c) => c.set(G, theirs));
    await sync();
    expect(read(G)).toBe(theirs); // the assistant now reads the co-author's edit
    writeFileSync(join(dir, "study-guide/atoms.md"), "# Atoms\n\nmore\n");
    const d = await drafted();
    expect(d.files.map((f) => f.path)).toEqual(["study-guide/atoms.md"]);
    keep();
    expect(A.course.get(G)).toBe(theirs);
    // An edit to the kept file now is made over the co-author's version.
    writeFileSync(join(dir, G), `${theirs}Sentence C.\n`);
    expect((await drafted()).files).toEqual([{ path: G, baseVersion: sha256(theirs), text: `${theirs}Sentence C.\n` }]);
  });

  it("[AS.34c] [AS.34] a Keep landing while the turn changes the file again: the draft is made over the kept version (server and working copy), and a later Undo isn't reversed", async () => {
    writeFileSync(join(dir, G), `${B0}Sentence A.\n`);
    await drafted();
    const item = keep();
    // The turn goes on (the relay applies the Keep after it): the file changes again, set aside over the old base.
    writeFileSync(join(dir, G), `${B0}Sentence A.\nSentence E.\n`);
    let d = await drafted();
    expect(d.files).toEqual([{ path: G, baseVersion: sha256(`${B0}Sentence A.\n`), text: `${B0}Sentence A.\nSentence E.\n` }]); // moved by the server
    await applied([item]);
    expect(readFileSync(join(dir, ".alembic/base", G), "utf8")).toBe(`${B0}Sentence A.\n`);
    d = await drafted(); // sent again over its new base: the same entry
    expect(d.files).toEqual([{ path: G, baseVersion: sha256(`${B0}Sentence A.\n`), text: `${B0}Sentence A.\nSentence E.\n` }]);
    // Undo, then Keep: the entry is over the kept version, which the course left: never landed silently.
    A.commit((c) => c.set(G, B0));
    await sync();
    keep();
    expect(A.course.get(G)).toBe(B0);
  });

  it("[AS.34d] [AS.34] applying the same Keep again (a relay restart, a replay) changes nothing, also after a sync took an Undo", async () => {
    writeFileSync(join(dir, G), `${B0}Sentence A.\n`);
    await drafted();
    const item = keep();
    expect(await applied([item])).toEqual([{ applied: item.key }]);
    expect(await applied([item])).toEqual([{ applied: item.key, again: true }]);
    A.commit((c) => c.set(G, B0));
    await sync();
    const before = JSON.stringify(meta());
    expect(await applied([item, item])).toEqual([{ applied: item.key, again: true }, { applied: item.key, again: true }]);
    expect(JSON.stringify(meta())).toBe(before);
    expect(read(G)).toBe(B0);
    expect((await drafted()).files).toEqual([]);
  });

  it("[AS.34e] [AS.34] a refused Keep moves no base: its files go back to the draft as they are", async () => {
    writeFileSync(join(dir, G), `${B0}Sentence A.\n`);
    await drafted();
    const id = "draft-refused0001";
    draft = emptyDraft(); // taken by the Keep, which the committer refused
    expect(await applied([{ changesetId: id, key: `${id}:0`, part: 0, status: "refused", commit: null, files: [{ path: G, outcome: "refused", kind: "text", from: sha256(B0) }] }])).toEqual([{ applied: `${id}:0` }]);
    expect(meta().files[G].version).toBe(sha256(B0));
    expect((await drafted()).files).toEqual([{ path: G, baseVersion: sha256(B0), text: `${B0}Sentence A.\n` }]);
  });

  it("[AS.34f] [AS.34] kept together with someone's edit (combined): a file still as kept takes the course's copy; both-changed is left as it is", async () => {
    writeFileSync(join(dir, G), `${B0}Sentence A.\n`);
    writeFileSync(join(dir, "slides/gases.slides.md"), "# Slides by the assistant\n");
    await drafted();
    const merged = `Ana's top.\n${B0}Sentence A.\n`;
    A.commit((c) => { c.set(G, merged); c.set("slides/gases.slides.md", "# Slides by Ana\n"); });
    const id = "draft-combined001";
    await applied([{ changesetId: id, key: `${id}:0`, part: 0, status: "done", commit: A.head(), files: [
      { path: G, outcome: "combined", kind: "text", from: sha256(B0), version: sha256(`${B0}Sentence A.\n`) },
      { path: "slides/gases.slides.md", outcome: "both-changed", kind: "text", from: sha256(INITIAL["slides/gases.slides.md"]), version: sha256("# Slides by the assistant\n") },
    ] }]);
    expect(read(G)).toBe(merged);
    expect(meta().files[G].version).toBe(sha256(merged));
    expect(read("slides/gases.slides.md")).toBe("# Slides by the assistant\n");
    expect(meta().files["slides/gases.slides.md"].version).toBe(sha256(INITIAL["slides/gases.slides.md"]));
  });

  it("[AS.34g] [AS.34] a kept removal and a kept picture: the base follows; a path outside the copy is never touched", async () => {
    rmSync(join(dir, "study-guide/atoms.md"));
    const pic = Buffer.from([...PNG, 9]);
    writeFileSync(join(dir, "assets/gases/fig.png"), pic);
    const id = "draft-removal0001";
    A.commit((c) => { c.delete("study-guide/atoms.md"); c.set("assets/gases/fig.png", new Uint8Array(pic)); });
    await applied([{ changesetId: id, key: `${id}:0`, part: 0, status: "done", commit: A.head(), files: [
      { path: "study-guide/atoms.md", outcome: "landed", kind: "deleted", from: sha256(INITIAL["study-guide/atoms.md"]) },
      { path: "assets/gases/fig.png", outcome: "landed", kind: "blob", from: null, blob: blobSha(pic) },
      { path: "../../.alembic-env", outcome: "landed", kind: "deleted", from: null },
      { path: ".alembic/pull.json", outcome: "landed", kind: "deleted", from: null },
    ] }]);
    expect(meta().files["study-guide/atoms.md"]).toBeUndefined();
    expect(meta().files["assets/gases/fig.png"]).toEqual({ kind: "blob", blob: blobSha(pic) });
    expect(existsSync(join(home, ".alembic-env"))).toBe(true);
    expect((await drafted()).files).toEqual([]);
    expect(jsonLines((await run(["draft", dir])).out)).toEqual([]);
  });
});

/**
 * The Publish job (publisher-v3 §3 with queue-and-jobs §5): authorise, pin,
 * read the manifest AT the pinned version, refuse unsafe trees, detect public
 * drift (recognising Alembic's own crashed run), check units, decide,
 * assemble with the link check, record the run as pending, commit the public
 * repo with a compare-and-swap (retried), and record it committed. Every rule
 * that decides what reaches students lives in publisher.ts; this is the
 * orchestration over seams. G3 round 1 fixes are marked.
 */

import {
  assertRegularTree,
  can,
  isProjectable,
  isPublishGenerated,
  sha256Hex,
  WorkingManifestV3Schema,
  type Role,
  type WorkingManifestV3,
  checkSvg,
  fileKind,
  forPublish,
  termFigureCandidates,
  definitionOf,
  UnknownCourseType,
  type SiteType,
  isPage,
  isSvgPath,
  statusOf,
  svgProblems,
  isRecordsPath,
  isOnWebsite,
  derivedDetails,
  detailSourceOf,
} from "@alembic/package-contract";
import type { CleanText } from "./raw-html";
import { assembleByFile, privateLinkTargets, prunePublicManifest, publishCandidate, termFigures, unitOf, type Finding, type TreeFile } from "./publisher";

/* -------------------------------------------------------------------------- *
 * Seams
 * -------------------------------------------------------------------------- */

export interface TreeEntry { path: string; mode: string; type?: string; blobSha: string }

/**
 * A file's content, classified by CONTENT (NUL byte or invalid UTF-8 = binary), never by name (G3 r2 M5).
 * A binary file still carries a best-effort decoding for the checks (UTF-16 by BOM or NUL pattern,
 * otherwise windows-1252), so text in another encoding can't skip them (G3 r3 M-a).
 */
export type FileContent = { text: string } | { binary: true; decoded: string };

export interface WorkingSide {
  head(): Promise<string>;
  listTree(sha: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  /** null = the file couldn't be read at all. */
  readFile(sha: string, path: string): Promise<FileContent | null>;
}

/** Classify bytes as text or binary by content (for adapters). */
export function classifyBytes(bytes: Uint8Array): FileContent {
  if (!bytes.includes(0)) {
    try {
      return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      /* not UTF-8: binary, decoded best-effort below */
    }
  }
  return { binary: true, decoded: bestEffortDecode(bytes) };
}

/** Known media and archive formats, by their first bytes. */
const MAGIC: ReadonlyArray<readonly number[]> = [
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38], // GIF
  [0x52, 0x49, 0x46, 0x46], // RIFF (WebP, WAV, AVI)
  [0x25, 0x50, 0x44, 0x46], // PDF
  [0x50, 0x4b, 0x03, 0x04], // ZIP (docx, pptx, xlsx)
];
const isMedia = (b: Uint8Array) => MAGIC.some((m) => m.every((x, i) => b[i] === x));

function bestEffortDecode(b: Uint8Array): string {
  // A real image, PDF or archive: only its printable text runs (where hidden text would sit), not its
  // bytes as words, which made the checks slow on real courses (RC.6) and found nothing.
  if (isMedia(b)) return (new TextDecoder("windows-1252").decode(b).match(/[\x20-\x7e]{12,}/g) ?? []).join("\n");
  const le = b[0] === 0xff && b[1] === 0xfe;
  const be = b[0] === 0xfe && b[1] === 0xff;
  if (le || be) return new TextDecoder(le ? "utf-16le" : "utf-16be").decode(b.subarray(2));
  // Every other byte NUL: UTF-16 without a BOM.
  let oddNul = 0;
  let evenNul = 0;
  for (let i = 0; i < Math.min(b.length, 4096); i++) if (b[i] === 0) i % 2 ? oddNul++ : evenNul++;
  const half = Math.min(b.length, 4096) / 2;
  if (oddNul > half * 0.8) return new TextDecoder("utf-16le").decode(b);
  if (evenNul > half * 0.8) return new TextDecoder("utf-16be").decode(b);
  return new TextDecoder("windows-1252").decode(b);
}

export interface PublicSide {
  /** null when the public repo doesn't exist yet. */
  head(): Promise<string | null>;
  create(): Promise<string>; // returns the initial head
  listTree(sha: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  readText(sha: string, path: string): Promise<string | null>;
  recentCommits(limit: number): Promise<Array<{ sha: string; message: string }>>;
  changedPaths(from: string, to: string): Promise<string[]>;
  /** One commit on `expectedHead`; throws an error named "HeadMovedError" if the head moved. */
  commit(input: { expectedHead: string; message: string; files: Array<{ path: string; text?: string; blobSha?: string; delete?: true }> }): Promise<string>;
}

export interface PublishStore {
  acknowledged(packageId: string): Promise<string | null>;
  acknowledge(packageId: string, publicSha: string): Promise<void>;
  anyCommittedRun(packageId: string): Promise<boolean>;
  pendingRun(packageId: string, runId: string): Promise<{ id: string; intendedFiles: PublishedRecord[] } | null>;
  /** `publicManifest`: the public alembic.json this run commits (what Discover lists; discover-v3 DV.3). */
  insertPendingRun(run: { id: string; packageId: string; by: string; workingSha: string; publicParent: string | null; choices: unknown; intendedFiles: PublishedRecord[]; publicManifest?: unknown }): Promise<void>;
  markCommitted(runId: string, publicSha: string, files: PublishedRecord[], results: unknown): Promise<void>;
  publishedFiles(packageId: string): Promise<PublishedRecord[]>;
  /** Bring public drift into the working repo (a system queue row); resolves when it ended. */
  bringInDrift(packageId: string, publicSha: string, paths: string[]): Promise<"done" | "not-done">;
  /** A run that stopped after being recorded pending (e.g. the public copy kept changing). */
  markStopped?(runId: string, reason: string): Promise<void>;
  /** The run is recorded committed AS this exact commit (its own, even if it wasn't acknowledged; an amended copy isn't). */
  isCommitted?(packageId: string, runId: string, publicSha: string): Promise<boolean>;
  /** The results of the latest committed run (a removal-only Publish carries its front page forward). */
  lastCommittedResults?(packageId: string): Promise<unknown>;
}

/** One public file: always identified by its git blob id in the public repo (G3 H2). */
export interface PublishedRecord {
  path: string; unit: string; blobSha: string; version: string | null;
  /** The working-copy blob it was published from (the public copy may be a clean copy: SVGs, raw HTML). */
  sourceBlob?: string | null;
}

export interface UnitCheck {
  id: string;
  run(unit: string, files: Array<{ path: string; text: string | null }>): Promise<Finding[]>;
}

export interface PublishInput {
  runId: string;
  packageId: string;
  by: string;
  /** The publisher's role, resolved by the server at execution. */
  role: Role;
  choices?: unknown; // retired (family SITE-TYPE-CONTRACT §7: no approvals or "publish anyway"); recorded as given
  /** Set on the second pass after public changes were brought in (internal). */
  broughtIn?: string[];
  /**
   * The clean copy of a Markdown text (raw HTML outside the safe list turned into text; foundations round 5 H1).
   * The worker passes `cleanRawHtml` with the orz-markdown version the site renders with.
   */
  cleanMarkdown?: (path: string, text: string) => CleanText;
  /**
   * Files Publish writes itself (`.github/`, `.alembic/`, `.gitignore`): the
   * site build. Each path must be on the generated list (spec §2); without
   * them a Publish removes the build files the public repo started with.
   */
  generated?: Readonly<Record<string, string>>;
  /** Whether this run still holds its request (re-checked before each commit attempt; review r2 L-B). */
  stillHeld?: () => Promise<boolean>;
  /** First-time files the person held back in the Publish dialog (course-map-v3 V5); a file public now is never affected. */
  hold?: readonly string[];
  /**
   * The first-time files the Publish dialog showed. With `visibility: 2`, a first-time file not among them is held too
   * (it became publishable after the dialog was drawn): nothing becomes public without the person seeing it.
   */
  shown?: readonly string[];
  /**
   * The request came from the Publish dialog under the visibility rule (course-map-v3 §1, §6.1): planning pages
   * (`website: false`) publish when completed, and the committed run records `visibility: 2`. Without it (an older
   * client, a script), first-time planning pages are held: the rule before draft 19.
   */
  visibility?: 2;
  /**
   * A removal-only Publish (V5 "take it off now"): deletes only these paths from the public copy, and only those public
   * now; adds and changes nothing; never records `visibility: 2`. Owner or deputy only.
   */
  removeOnly?: readonly string[];
}

export type PublishOutcome =
  | { status: "committed"; runId: string; publicSha: string; published: string[]; kept: string[]; unchanged?: true; leftOut?: string[]; htmlAsText?: string[]; broughtIn?: string[]; held?: string[]; linksPrivate?: string[]; removed?: string[] }
  | { status: "stopped"; reason: string; drift?: string[] };

const TRAILER = "Alembic-Publish-Run";

/** File reads in flight at once (GitHub's guidance: modest parallelism, no bursts). */
export const READ_CONCURRENCY = 8;

/** `fn` over `items`, at most `limit` at a time; results in input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false; // after one failure, no lane starts another item (the run is over anyway)
  const lane = async () => {
    for (let k = next++; k < items.length && !failed; k = next++) {
      try { out[k] = await fn(items[k]!); } catch (e) { failed = true; throw e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
}

/** Workflow files are the repo owner's: Publish never writes or deletes them (review M3; the App has no Workflows permission). */
const ownersFolder = (p: string) => p.startsWith(".github/");

/** Git's blob id of a text: sha1("blob <bytes>\0" + utf8) (G3 H2). */
export async function gitBlobSha(text: string): Promise<string> {
  const body = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  const d = await globalThis.crypto.subtle.digest("SHA-1", all);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Would writing `files` leave the tree as it is (every file already there, at the same blob)? */
async function sameAsTree(entries: TreeEntry[], files: Array<{ path: string; text?: string; blobSha?: string }>): Promise<boolean> {
  const at = new Map(entries.map((e) => [e.path, e.blobSha]));
  for (const f of files) {
    const sha = f.text !== undefined ? await gitBlobSha(f.text) : f.blobSha;
    if (!sha || at.get(f.path) !== sha) return false;
  }
  return true;
}

/**
 * Does the public tree at `sha` hold exactly the intended files at their intended blobs, and nothing
 * else besides the owner's `.github/` and Publish's own site build (review r3 M1: an amended commit
 * that adds a file is not ours)?
 */
async function holds(pub: PublicSide, sha: string, intended: PublishedRecord[]): Promise<boolean> {
  const t = await pub.listTree(sha);
  if (t.truncated) return false;
  const files = t.entries.filter((e) => e.type !== "tree" && e.mode !== "040000" && !ownersFolder(e.path)
    && !(isPublishGenerated(e.path) && e.path !== "alembic.json"));
  if (files.length !== intended.length) return false;
  const at = new Map(files.map((e) => [e.path, e.blobSha]));
  return intended.every((f) => at.get(f.path) === f.blobSha);
}

// Not brought in from the public copy: Publish's own files, and the type package's records (only its tools write them).
const generatedOrSecret = (p: string) =>
  p === "alembic.json" || p === ".gitignore" || p.startsWith(".alembic/") || p.startsWith(".github/") || isRecordsPath(p);

/* -------------------------------------------------------------------------- *
 * The job
 * -------------------------------------------------------------------------- */

export async function runPublish(i: PublishInput, w: WorkingSide, pub: PublicSide, store: PublishStore, _checks: UnitCheck[] = []): Promise<PublishOutcome> {
  if (i.removeOnly) return runRemoval(i, w, pub, store);
  // 1. Authorise (P.8, Q.9). "First" = no Publish has ever been committed, even if the repo exists (G3 r2 M3).
  const firstPublish = (await pub.head()) === null || !(await store.anyCommittedRun(i.packageId));
  if (!can(i.role, firstPublish ? "publish.first" : "publish.later")) {
    return { status: "stopped", reason: firstPublish ? "Only the owner makes the first Publish" : "Only the owner or deputy publishes" };
  }

  // 3. Pin; refuse unsafe trees; read the manifest AT W (G3 H1).
  const W = await w.head();
  const tree = await w.listTree(W);
  if (tree.truncated) return { status: "stopped", reason: "This course is too large to publish safely in one run" };
  try {
    assertRegularTree(tree.entries);
  } catch (e) {
    return { status: "stopped", reason: `The course contains a link or submodule that must be removed first (${(e as Error).message})` };
  }
  let manifest: WorkingManifestV3;
  try {
    const m = await w.readFile(W, "alembic.json");
    manifest = WorkingManifestV3Schema.parse(JSON.parse(m && "text" in m ? m.text : "null"));
  } catch {
    return { status: "stopped", reason: "The course manifest can't be read at this version" };
  }
  // The course's own type (extension-seams-v3 §6): a type this Alembic doesn't carry stops Publish, never the default's rules.
  let def: SiteType;
  try {
    def = definitionOf(manifest);
  } catch (e) {
    if (e instanceof UnknownCourseType) return { status: "stopped", reason: e.plain };
    throw e;
  }
  const chapters = new Set(manifest.units.map((c) => c.slug));
  const previously = await store.publishedFiles(i.packageId);
  // This semester (course-map-v3 §5): decided with every term's items written out (an older term's read from its
  // folder, its pages public now starting on) and term pages' statuses as their items say (on = published). In memory
  // only; the same rule as the Publish page's (`publishPlan`).
  manifest = forPublish(manifest, tree.entries.filter((e) => e.type !== "tree" && e.mode !== "040000").map((e) => e.path), new Set(previously.map((f) => f.path)));
  const everPublished = new Set(previously.filter((f) => f.unit.startsWith("chapter:")).map((f) => f.unit.slice(8)));

  // 4. Public drift.
  let P = await pub.head();
  if (P !== null) {
    const ack = await store.acknowledged(i.packageId);
    if (ack !== P) {
      const recent = await pub.recentCommits(50);
      let ownSha: string | null = null;
      for (const c of recent) {
        const m = new RegExp(`^${TRAILER}: ([0-9a-f-]{36})$`, "m").exec(c.message);
        if (m) {
          const pending = await store.pendingRun(i.packageId, m[1]!);
          // Our own commit only if it holds exactly what the run meant to write (review r2 M-A: an amended
          // or cherry-picked copy keeps the trailer but not the content, and is drift).
          const intact = pending ? await holds(pub, c.sha, pending.intendedFiles) : false;
          if (pending && intact) {
            await store.markCommitted(pending.id, c.sha, pending.intendedFiles, { recovered: true });
            await store.acknowledge(i.packageId, c.sha);
            ownSha = c.sha;
          } else if (pending) {
            await store.markStopped?.(pending.id, "its commit was changed on GitHub before it was recorded");
          } else if (await store.isCommitted?.(i.packageId, m[1]!, c.sha)) {
            // Recorded but not acknowledged (a crash in between): still our own commit, never drift (review M1).
            await store.acknowledge(i.packageId, c.sha);
            ownSha = c.sha;
          }
          break;
        }
        if (c.sha === ack) break;
      }
      let base = ownSha ?? ack;
      if (base === null && !(await store.anyCommittedRun(i.packageId))) {
        // A first Publish that crashed right after creating the repo (and before its commit): the head is the baseline (G3 L3).
        await store.acknowledge(i.packageId, P);
        base = P;
      }
      if (base !== P) {
        const changed = base === null ? [] : await pub.changedPaths(base, P);
        // Bring in every changed projectable unit file, new ones included (G3 M3).
        const bringable = changed.filter((p) => {
          if (generatedOrSecret(p) || !isProjectable(p)) return false;
          const u = unitOf(p, chapters, everPublished, def);
          return u.kind !== "none" && u.kind !== "orphan";
        });
        // Files added on GitHub under a chapter the course doesn't have are brought in too: they are unplaced
        // (kept in the course, not published) rather than a reason to stop (SITE-TYPE-CONTRACT §5, §8).
        const unplaced = changed.filter((p) => !generatedOrSecret(p) && isProjectable(p) && unitOf(p, chapters, everPublished, def).kind === "orphan");
        const toBring = [...bringable, ...unplaced];
        const landed = toBring.length ? await store.bringInDrift(i.packageId, P, toBring) : "done";
        if (landed !== "done") return { status: "stopped", reason: "The public copy was changed on GitHub and those changes couldn't be brought in yet; try again in a moment", drift: toBring };
        await store.acknowledge(i.packageId, P);
        // Then publish in the same run, from the working copy that now holds them (once).
        if (i.broughtIn) return { status: "stopped", reason: "The public copy keeps changing on GitHub; try again in a moment", drift: toBring };
        return runPublish({ ...i, broughtIn: toBring }, w, pub, store);
      }
    }
  }

  // 6. Read the placed files at W; a text file that can't be read stops the run (fail closed, G3 M2).
  // A file of a kind the website can't serve safely (.html, .js …), an SVG that fails the check, or a text with raw
  // HTML that can't be cleaned is left out (named in the result as a plain fact); the rest is published.
  const leftOut = tree.entries.filter((e) => e.type !== "tree" && e.mode !== "040000" && isProjectable(e.path) && fileKind(e.path) === null).map((e) => e.path);
  const htmlAsText: string[] = [];
  // Placed files only (a chapter file whose chapter isn't listed is unplaced: kept in the course, not published), and the
  // add-ons' rules (the course website's files only while it is on, term files only for the current term; K1.30): the
  // same test the Publish page uses (`publishCandidate`).
  // Loose pictures in a term's folder (an older term's figures) go out only when an on item's page that goes out shows
  // them (closed-loop round 2, M2): those pages are read here (only when a term has such a picture).
  const allPaths = tree.entries.filter((e) => e.type !== "tree" && e.mode !== "040000").map((e) => e.path);
  const publishedPaths = new Set(previously.map((f) => f.path));
  const figureCands = termFigureCandidates(manifest, allPaths, publishedPaths);
  const figureTexts = new Map<string, string>();
  if (figureCands.pictures.length) {
    const read = await mapLimit(figureCands.pages, READ_CONCURRENCY, (pg) => w.readFile(W, pg.path));
    for (const [k, pg] of figureCands.pages.entries()) {
      const c = read[k];
      if (c) figureTexts.set(pg.path, "text" in c ? c.text : c.decoded);
    }
  }
  const figures = termFigures(figureCands, figureTexts, publishedPaths);
  const toRead = tree.entries.filter((e) => e.type !== "tree" && e.mode !== "040000")
    .map((e) => ({ e, unit: publishCandidate(e.path, manifest, chapters, everPublished, def, figures) }))
    .filter((x): x is { e: TreeEntry; unit: string } => x.unit !== null);
  // Held back in this Publish (V5): what the person unticked; with the dialog, anything first-time it didn't show;
  // without it, first-time planning pages (the rule before draft 19). Only a first-time file can be held (fileFate).
  const held = new Set((i.hold ?? []).filter((p) => typeof p === "string"));
  const shown = i.shown ? new Set(i.shown) : null;
  for (const { e } of toRead) {
    if (i.visibility === 2 ? shown !== null && !shown.has(e.path) : !isOnWebsite(e.path, def)) held.add(e.path);
  }
  const linksPrivate = new Set<string>();
  // Only what goes out as it is now is read and checked: completed pages and other public files. A draft or
  // withdrawn file's current text never reaches the website (its last published version, or nothing, does).
  const goesOut = (path: string) => { const st = statusOf(manifest.status, path); return isPage(path) ? st === "completed" : st !== "withdrawn"; };
  const working = new Map<string, TreeFile & { unit: string }>();
  // A term item's uploaded file (a PDF, a sheet …) goes out as its blob, never read (course-map-v3 §5).
  for (const { e, unit } of toRead) if (!goesOut(e.path) || fileKind(e.path) === "file") working.set(e.path, { blobSha: e.blobSha, unit, sourceBlob: e.blobSha });
  const reading = toRead.filter(({ e }) => goesOut(e.path) && fileKind(e.path) !== "file");
  const contents = await mapLimit(reading, READ_CONCURRENCY, ({ e }) => w.readFile(W, e.path));
  // A completed page that can't be made safe keeps its last published version (as a draft does), rather than vanishing.
  const fallback = new Set<string>();
  for (const [k, { e, unit }] of reading.entries()) {
    const content = contents[k]!;
    if (content === null) return { status: "stopped", reason: `Couldn't read ${e.path}` };
    let text = "text" in content ? content.text : null;
    // A page that links to a path under private/ isn't published as it is now (V6: path detection only; no private
    // name or path is ever published). Read from the text as written, before any cleaning.
    if (isPage(e.path) && privateLinkTargets(e.path, "text" in content ? content.text : content.decoded).length) linksPrivate.add(e.path);
    // Raw HTML in a Markdown text: the clean copy, read with the renderer's own parser (round 5 H1).
    if (text !== null && i.cleanMarkdown && /\.md$/i.test(e.path)) {
      const r = i.cleanMarkdown(e.path, text);
      if (!r.ok) { leftOut.push(e.path); if (isPage(e.path)) { fallback.add(e.path); working.set(e.path, { blobSha: e.blobSha, unit, sourceBlob: e.blobSha }); } continue; }
      if (r.escaped) htmlAsText.push(e.path);
      text = r.text;
    }
    // Every SVG goes out as the clean copy rebuilt from what the check read (contract v3 §11.4).
    if (isSvgPath(e.path)) {
      await new Promise((r) => setTimeout(r, 0)); // let other courses' work run between figures (audit r4 LOW-A)
      const r = checkSvg(text ?? ("decoded" in content ? content.decoded : "") ?? "");
      if (r.problems.length || r.svg === null) { leftOut.push(e.path); continue; }
      text = r.svg;
    }
    working.set(e.path, text === null ? { blobSha: e.blobSha, unit, sourceBlob: e.blobSha } : { text, blobSha: await gitBlobSha(text), unit, sourceBlob: e.blobSha });
  }

  // 7. What was published before (minus anything the site can't serve safely: audit r4 MEDIUM-A).
  const publishedMap = new Map(previously.filter((f) => fileKind(f.path) !== null).map((f) => [f.path, { blobSha: f.blobSha, unit: f.unit, ...(f.sourceBlob ? { sourceBlob: f.sourceBlob } : {}) } as TreeFile & { unit: string }]));
  for (const f of previously) if (fileKind(f.path) === null && !leftOut.includes(f.path)) leftOut.push(f.path);
  // Pages kept at their published version for safety count as drafts for this Publish.
  const status = fallback.size ? Object.fromEntries(Object.entries(manifest.status ?? {}).filter(([p]) => !fallback.has(p))) : manifest.status;
  // The published texts of drafts that keep their last published version (to keep the figures they show), and of
  // kept SVGs (re-checked).
  const keptDrafts = [...working.keys()].filter((p) => isPage(p) && statusOf(status, p) === "draft" && publishedMap.has(p));
  const publishedTexts = new Map<string, string>();
  if (P !== null) {
    const texts = await mapLimit(keptDrafts, READ_CONCURRENCY, (p) => pub.readText(P!, p));
    for (const [k, p] of keptDrafts.entries()) {
      if (texts[k] == null) { publishedMap.delete(p); continue; }
      publishedTexts.set(p, texts[k]!);
      publishedMap.set(p, { ...publishedMap.get(p)!, text: texts[k]! });
    }
    const keptSvgs = previously.filter((f) => isSvgPath(f.path) && publishedMap.has(f.path) && !working.has(f.path));
    const svgTexts = await mapLimit(keptSvgs, READ_CONCURRENCY, (f) => pub.readText(P!, f.path));
    for (const [k, f] of keptSvgs.entries()) {
      const t = svgTexts[k];
      if (t == null || svgProblems(t).length) { publishedMap.delete(f.path); if (!leftOut.includes(f.path)) leftOut.push(f.path); }
    }
  }
  const generated = new Map<string, TreeFile>();
  for (const [path, text] of Object.entries(i.generated ?? {})) {
    if (path === "alembic.json" || ownersFolder(path) || !isPublishGenerated(path)) throw new Error(`"${path}" is not a file Publish generates`);
    generated.set(path, { text });
  }

  // The details the public copy holds now, when a detail is taken from a page (course-map-v3 §4.1): kept when the page
  // gives nothing new at this Publish (a draft, the heading gone). Read only then (one file).
  let publicDetails: Record<string, string> | undefined;
  if (P !== null && derivedDetails(def).some((d) => detailSourceOf(manifest, d.detail.id) === "from")) {
    try {
      const raw = JSON.parse((await pub.readText(P, "alembic.json")) ?? "null") as { details?: unknown } | null;
      const d = raw?.details;
      if (d && typeof d === "object" && !Array.isArray(d)) publicDetails = Object.fromEntries(Object.entries(d as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
    } catch {
      publicDetails = undefined; // unreadable: as if none (the typed value)
    }
  }

  // 8. Assemble: the person's statuses decide; nothing about content is checked (SITE-TYPE-CONTRACT §7).
  const workingTree = new Map(tree.entries.filter((e) => e.type !== "tree" && e.mode !== "040000").map((e) => [e.path, e.blobSha]));
  const assembled = assembleByFile({ working, published: publishedMap, publishedTexts, workingTree, status, manifest, generated, held, linksPrivate, ...(publicDetails ? { publicDetails } : {}) });

  // Records: every file carries its public blob id; a file with neither text nor blob is an error (G3 H2).
  const records: PublishedRecord[] = [];
  const files: Array<{ path: string; text?: string; blobSha?: string; delete?: true }> = [];
  for (const [path, f] of assembled.files) {
    // The site build is Publish's own output, not a unit: written every run, never recorded as published.
    if (f.origin === "generated" && path !== "alembic.json") {
      files.push({ path, text: f.text! });
      continue;
    }
    if (f.text !== undefined) {
      files.push({ path, text: f.text });
      records.push({ path, unit: f.unit, blobSha: await gitBlobSha(f.text), version: await sha256Hex(f.text), sourceBlob: f.sourceBlob ?? null });
    } else if (f.blobSha) {
      files.push({ path, blobSha: f.blobSha });
      records.push({ path, unit: f.unit, blobSha: f.blobSha, version: null, sourceBlob: f.sourceBlob ?? null });
    } else {
      throw new Error(`Publish has no content for ${path}`);
    }
  }

  // The public manifest exactly as committed: Discover lists a course from it and nothing else (discover-v3 DV.3).
  const publicManifestText = assembled.files.get("alembic.json")?.text;
  const publicManifest = publicManifestText !== undefined ? (JSON.parse(publicManifestText) as unknown) : null;

  // The website's front page as chosen now (owner 2026-11-28; alembic.json options are never public): recorded with the
  // run, so the website build uses it and the next Publish page can tell when only it changed. null: the simple list.
  const frontPage = manifest.options?.frontPage ?? null;

  const extras = {
    ...(leftOut.length ? { leftOut } : {}), ...(htmlAsText.length ? { htmlAsText } : {}), ...(i.broughtIn?.length ? { broughtIn: i.broughtIn } : {}),
    ...(assembled.held.length ? { held: assembled.held } : {}), ...(assembled.linksPrivate.length ? { linksPrivate: assembled.linksPrivate } : {}),
  };
  // Recorded with the committed run (never stored elsewhere): what was held back and why, and, for a Publish made from
  // the dialog, that the course is now under the visibility rule (course-map-v3 §6.1: `visibility: 2`).
  const ruled = {
    ...(assembled.held.length ? { held: assembled.held } : {}), ...(assembled.linksPrivate.length ? { linksPrivate: assembled.linksPrivate } : {}),
    ...(i.visibility === 2 ? { visibility: 2 } : {}),
    // How each detail taken from a page was filled (course-map-v3 §4.1): "page", "kept" or "typed".
    ...(Object.keys(assembled.derived).length ? { derived: assembled.derived } : {}),
  };

  // 10. Record pending, then one commit to the public repo (CAS on P, retried).
  // Every exit after the pending record either marks the run committed or stopped (G3 r3 L-c).
  if (P === null) P = await pub.create();
  let pendingInserted = false;
  let finished = false;
  try {
  for (let attempt = 0; ; attempt++) {
    const current = await pub.listTree(P);
    if (current.truncated) return { status: "stopped", reason: "The public copy is too large to update safely in one run" };
    const deletions = current.entries
      .filter((e) => e.type !== "tree" && e.mode !== "040000" && !assembled.files.has(e.path) && !ownersFolder(e.path))
      .map((e) => ({ path: e.path, delete: true as const }));
    if (i.stillHeld && !(await i.stillHeld())) {
      return { status: "stopped", reason: "This Publish was taken over by a newer run" };
    }
    // Nothing would change: record the run on the current head, with no commit (no empty commits).
    if (attempt === 0 && deletions.length === 0 && (await sameAsTree(current.entries, files))) {
      await store.insertPendingRun({ id: i.runId, packageId: i.packageId, by: i.by, workingSha: W, publicParent: P, choices: i.choices ?? {}, intendedFiles: records, publicManifest });
      pendingInserted = true;
      await store.markCommitted(i.runId, P, records, { unchanged: true, kept: assembled.kept, frontPage, ...ruled });
      finished = true;
      await store.acknowledge(i.packageId, P);
      return { status: "committed", runId: i.runId, publicSha: P, published: [...assembled.publishedChapters], kept: assembled.kept, unchanged: true, ...extras };
    }
    if (attempt === 0) {
      await store.insertPendingRun({ id: i.runId, packageId: i.packageId, by: i.by, workingSha: W, publicParent: P, choices: i.choices ?? {}, intendedFiles: records, publicManifest });
      pendingInserted = true;
    }
    try {
      const publicSha = await pub.commit({ expectedHead: P, message: `Publish\n\n${TRAILER}: ${i.runId}`, files: [...files, ...deletions] });
      // 11. Record committed immediately (before any site build).
      await store.markCommitted(i.runId, publicSha, records, { kept: assembled.kept, frontPage, ...ruled });
      finished = true;
      await store.acknowledge(i.packageId, publicSha);
      return { status: "committed", runId: i.runId, publicSha, published: [...assembled.publishedChapters], kept: assembled.kept, ...extras };
    } catch (e) {
      if (!(e instanceof Error && e.name === "HeadMovedError") || attempt >= 2) {
        if (e instanceof Error && e.name === "HeadMovedError") {
          return { status: "stopped", reason: "The public copy keeps changing; try again in a moment" };
        }
        throw e;
      }
      const now = await pub.head();
      const ack = await store.acknowledged(i.packageId);
      if (now === null || now !== ack) {
        return { status: "stopped", reason: "The public copy changed on GitHub during Publish; run Publish again" };
      }
      P = now;
    }
  }
  } finally {
    // A commit that landed but wasn't recorded (crash) is completed by the next run from its trailer;
    // anything else that ends here after the pending record is marked stopped.
    if (pendingInserted && !finished) {
      const landed = (await pub.recentCommits(1).catch(() => []))[0]?.message.includes(`${TRAILER}: ${i.runId}`);
      if (!landed) await store.markStopped?.(i.runId, "stopped before the public commit").catch(() => undefined);
    }
  }
}

/* -------------------------------------------------------------------------- *
 * Removal-only Publish (course-map-v3 V5 "Take it off the website now")
 * -------------------------------------------------------------------------- */

/**
 * Deletes only the named paths from the public copy, and only those public now (recorded and in the public tree);
 * adds and changes nothing (the public manifest, the front page and every other file stay as the last Publish left
 * them); never records `visibility: 2`. Owner or deputy only. A public copy changed on GitHub since the last Publish
 * stops it: a full Publish brings those changes in (and takes the page off too).
 */
async function runRemoval(i: PublishInput, w: WorkingSide, pub: PublicSide, store: PublishStore): Promise<PublishOutcome> {
  if (!can(i.role, "publish.later")) return { status: "stopped", reason: "Only the owner or deputy takes pages off the website" };
  const P = await pub.head();
  if (P === null || !(await store.anyCommittedRun(i.packageId))) return { status: "stopped", reason: "Nothing of this course is published yet" };
  if ((await store.acknowledged(i.packageId)) !== P) {
    return { status: "stopped", reason: "The public copy was changed on GitHub since the last Publish; publish the course instead (it takes the page off too)" };
  }
  const current = await pub.listTree(P);
  if (current.truncated) return { status: "stopped", reason: "The public copy is too large to update safely in one run" };
  const inTree = new Set(current.entries.filter((e) => e.type !== "tree" && e.mode !== "040000").map((e) => e.path));
  const previously = await store.publishedFiles(i.packageId);
  const recorded = new Set(previously.map((f) => f.path));
  const named = new Set((i.removeOnly ?? []).filter((p): p is string => typeof p === "string"));
  // Only course files public now: never Publish's own files, the owner's .github/, or anything not recorded.
  const remove = [...named].filter((p) => recorded.has(p) && inTree.has(p) && !isPublishGenerated(p) && !ownersFolder(p)).sort();
  if (!remove.length) return { status: "stopped", reason: "Nothing named is in the public copy now" };
  const gone = new Set(remove);
  const remaining = previously.filter((f) => !gone.has(f.path));
  // The public manifest as the last Publish committed it (Discover lists the course from it; unchanged here).
  let publicManifest: unknown = null;
  try { publicManifest = JSON.parse((await pub.readText(P, "alembic.json")) ?? "null"); } catch { publicManifest = null; }
  const last = (await store.lastCommittedResults?.(i.packageId)) as { frontPage?: unknown } | null | undefined;
  const frontPage = last && typeof last === "object" && "frontPage" in last ? last.frontPage ?? null : null;
  const units = publicManifest && typeof publicManifest === "object" && Array.isArray((publicManifest as { units?: unknown }).units)
    ? new Set(((publicManifest as { units: Array<{ slug?: unknown }> }).units).map((u) => u.slug).filter((x): x is string => typeof x === "string")) : new Set<string>();
  const published = [...new Set(remaining.filter((f) => f.unit.startsWith("chapter:") && isPage(f.path)).map((f) => f.unit.slice(8)))].filter((s) => units.has(s));
  // The public manifest names only what is left (P-L1): a removed page's or item's title leaves with it.
  const left = new Set(remaining.map((f) => f.path));
  const prunedManifest = prunePublicManifest(publicManifest, left, new Set(published));
  const manifestChanged = publicManifest !== null && JSON.stringify(prunedManifest) !== JSON.stringify(publicManifest);
  publicManifest = prunedManifest;
  const W = await w.head();
  await store.insertPendingRun({ id: i.runId, packageId: i.packageId, by: i.by, workingSha: W, publicParent: P, choices: { removeOnly: remove }, intendedFiles: remaining, publicManifest });
  let finished = false;
  try {
    if (i.stillHeld && !(await i.stillHeld())) return { status: "stopped", reason: "This Publish was taken over by a newer run" };
    let publicSha: string;
    try {
      publicSha = await pub.commit({ expectedHead: P, message: `Take off the website\n\n${TRAILER}: ${i.runId}`, files: [...remove.map((path) => ({ path, delete: true as const })), ...(manifestChanged ? [{ path: "alembic.json", text: JSON.stringify(publicManifest, null, 2) + "\n" }] : [])] });
    } catch (e) {
      if (e instanceof Error && e.name === "HeadMovedError") return { status: "stopped", reason: "The public copy changed on GitHub meanwhile; try again in a moment" };
      throw e;
    }
    await store.markCommitted(i.runId, publicSha, remaining, { removeOnly: remove, kept: [], frontPage });
    finished = true;
    await store.acknowledge(i.packageId, publicSha);
    return { status: "committed", runId: i.runId, publicSha, published, kept: [], removed: remove };
  } finally {
    if (!finished) {
      const landed = (await pub.recentCommits(1).catch(() => []))[0]?.message.includes(`${TRAILER}: ${i.runId}`);
      if (!landed) await store.markStopped?.(i.runId, "stopped before the public commit").catch(() => undefined);
    }
  }
}

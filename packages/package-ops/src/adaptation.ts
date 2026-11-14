/**
 * Adaptation operations (Phase 5, M26.2).
 *
 * Copy content from a source package into a target package with NEW block ids
 * (block identity is never reused — CLAUDE.md rule 7), gated by Creative-Commons
 * license compatibility (`canAdapt`), recording per-block lineage in a public
 * `provenance/` record so attribution + upstream links travel with the work.
 *
 * Block-level: `adaptBlocksInto` appends selected source blocks to a target
 * chapter via `saveStudyGuide` (the one validated write path) and records
 * lineage. Whole-package forks set `manifest.adaptedFrom` at creation time
 * (the manifest field added in M26.1); this module records the block lineage.
 */

import {
  canAdapt,
  assertPathAllowedInEitherContract,
  assertPathAllowedInRepo,
  hashContent,
  layerForPath,
  newBlockId,
  newPackageId,
  parseManifest,
  type AdaptationSource,
  type License,
  type PackageManifest,
} from "@alembic/package-contract";
import { parseStudyGuide } from "@alembic/package-contract/block-parse";
import { extractSource, getKindByExtension, hasCarrier } from "@alembic/carriers";
import { isForkText, remintForkIdentities } from "./fork-remint";
import type { PackageFile, PackageStore } from "./store";
import { loadStudyGuide, prepareStudyGuideSave } from "./study-guide";

/** Stable content hash of a source block (title + body) — drives M27 drift detection. */
export function hashAdaptedBlock(block: { title: string; body: string }): string {
  return hashContent(`${block.title}\n${block.body}`);
}

/** One adapted block's lineage (provenance/adaptations.json entry). */
export interface AdaptedBlockRef {
  targetBlockId: string;
  sourcePackageId: string;
  sourceBlockId: string;
  /** Source snapshot tag the adaptation was pinned to, if any. */
  snapshot?: string;
  /** Source chapter path the block came from (for pull-updates, M27). */
  sourcePath?: string;
  /** Hash of the source block at adaptation time — upstream drift = hash differs. */
  sourceContentHash?: string;
}

export const ADAPTATIONS_PROVENANCE_PATH = "provenance/adaptations.json";

export class AdaptationNotAllowedError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "AdaptationNotAllowedError";
  }
}

export interface AdaptBlocksInput {
  source: {
    packageId: string;
    /** Source chapter path (defaults to the package's default study guide). */
    path?: string;
    /** Which blocks to adapt; omit/empty = the whole chapter. */
    blockIds?: string[];
  };
  target: {
    packageId: string;
    /** Target chapter path the adapted blocks are appended to. */
    path: string;
    /** Target package license — gates compatibility. */
    license: License;
  };
  /** Lineage/attribution for the source (license gates `canAdapt`). */
  attribution: AdaptationSource;
}

export interface AdaptBlocksResult {
  newBlockIds: string[];
  lineage: AdaptedBlockRef[];
}

/**
 * The validate-only result of an adaptation: the exact files to write (the
 * target chapter, then the public provenance record) plus what the persisting
 * call reports. `files` is empty when there was nothing to adapt.
 */
export interface PreparedAdaptation extends AdaptBlocksResult {
  files: PackageFile[];
}

/** Load the public `provenance/adaptations.json` record, or [] if absent. */
export async function loadAdaptationProvenance(
  store: PackageStore,
  packageId: string,
): Promise<AdaptedBlockRef[]> {
  const files = await store.listFiles(packageId);
  const file = files.find(
    (f) => f.repo === "public" && f.path === ADAPTATIONS_PROVENANCE_PATH,
  );
  if (!file) return [];
  try {
    const parsed = JSON.parse(file.content) as unknown;
    return Array.isArray(parsed) ? (parsed as AdaptedBlockRef[]) : [];
  } catch {
    return [];
  }
}

/**
 * Adapt (copy) selected study-guide blocks from a source package into a target
 * chapter: license-gated, with fresh ids and recorded lineage.
 *
 *  1. `canAdapt(source.license, target.license)` — throw if incompatible.
 *  2. load the source chapter; select the requested blocks (or all).
 *  3. append copies as new blocks (id: null → minted) via `saveStudyGuide`.
 *  4. record per-block lineage in `provenance/adaptations.json` (public).
 */
export async function adaptBlocksInto(
  store: PackageStore,
  input: AdaptBlocksInput,
): Promise<AdaptBlocksResult> {
  const { files, ...result } = await prepareAdaptBlocksInto(store, input);
  if (files.length > 0) await store.putFiles(input.target.packageId, files);
  return result;
}

/**
 * Validation half of `adaptBlocksInto`: reads the source chapter and the target
 * (reads only — nothing is written) and returns the exact bytes the adaptation
 * would produce. See `prepareAdaptGivenBlocksInto`.
 */
export async function prepareAdaptBlocksInto(
  store: PackageStore,
  input: AdaptBlocksInput,
): Promise<PreparedAdaptation> {
  const sourceDoc = await loadStudyGuide(store, input.source.packageId, input.source.path);
  const wanted = input.source.blockIds;
  const selected =
    wanted && wanted.length
      ? sourceDoc.blocks.filter((b) => b.id && wanted.includes(b.id))
      : sourceDoc.blocks.filter((b) => b.id);

  return prepareAdaptGivenBlocksInto(store, {
    target: input.target,
    source: input.attribution,
    sourcePath: sourceDoc.path,
    blocks: selected.map((b) => ({ sourceBlockId: b.id!, title: b.title, body: b.body })),
  });
}

/** A pre-read source block to adapt (read by the caller — possibly cross-owner). */
export interface AdaptSourceBlock {
  sourceBlockId: string;
  title: string;
  body: string;
}

export interface AdaptGivenBlocksInput {
  target: { packageId: string; path: string; license: License };
  /** Lineage/attribution for the source (license gates `canAdapt`). */
  source: AdaptationSource;
  /** Source chapter path the blocks came from (recorded in lineage). */
  sourcePath: string;
  /** Pre-read source blocks (the caller reads them — same-owner or, for the
   *  cross-owner ecosystem (M31), via an elevated read of a public package). */
  blocks: AdaptSourceBlock[];
}

/**
 * Adapt pre-read source blocks into a target chapter — the shared primitive
 * behind same-owner adaptation and cross-owner (portal) adaptation. The caller
 * supplies the source blocks (read however is appropriate for the owner
 * relationship); this only ever WRITES the target through `saveStudyGuide` and
 * the public provenance record. License-gated; fresh ids; recorded lineage.
 */
export async function adaptGivenBlocksInto(
  store: PackageStore,
  input: AdaptGivenBlocksInput,
): Promise<AdaptBlocksResult> {
  const { files, ...result } = await prepareAdaptGivenBlocksInto(store, input);
  if (files.length > 0) await store.putFiles(input.target.packageId, files);
  return result;
}

/**
 * Validation half of `adaptGivenBlocksInto`: license gate, block append through
 * `prepareStudyGuideSave` (fresh ids, integrity, path + reference guards) and
 * the merged provenance record — returning the exact files to write. Reads the
 * target chapter and the existing lineage; writes nothing, so the caller can
 * commit before it projects (docs/specs/storage-and-write-paths.md §3).
 */
export async function prepareAdaptGivenBlocksInto(
  store: PackageStore,
  input: AdaptGivenBlocksInput,
): Promise<PreparedAdaptation> {
  const compat = canAdapt(input.source.license, input.target.license);
  if (!compat.ok) {
    throw new AdaptationNotAllowedError(compat.reason ?? "Licenses are not compatible.");
  }
  if (input.blocks.length === 0) {
    return { newBlockIds: [], lineage: [], files: [] };
  }

  const targetDoc = await loadStudyGuide(store, input.target.packageId, input.target.path);
  const before = targetDoc.blocks.length;
  const { file: chapterFile, blocks } = prepareStudyGuideSave({
    path: input.target.path,
    preamble: targetDoc.preamble,
    blocks: [
      ...targetDoc.blocks,
      ...input.blocks.map((b) => ({ id: null, title: b.title, body: b.body })),
    ],
  });

  // The appended blocks are the last N, in source order.
  const appended = blocks.slice(before);
  const lineage: AdaptedBlockRef[] = appended.map((b, i) => ({
    targetBlockId: b.id!,
    sourcePackageId: input.source.packageId,
    sourceBlockId: input.blocks[i]!.sourceBlockId,
    sourcePath: input.sourcePath,
    sourceContentHash: hashAdaptedBlock(input.blocks[i]!),
    ...(input.source.snapshot ? { snapshot: input.source.snapshot } : {}),
  }));

  const existing = await loadAdaptationProvenance(store, input.target.packageId);
  const next = [...existing, ...lineage];
  assertPathAllowedInRepo(ADAPTATIONS_PROVENANCE_PATH, "public");

  return {
    newBlockIds: appended.map((b) => b.id!),
    lineage,
    files: [
      chapterFile,
      {
        repo: "public",
        path: ADAPTATIONS_PROVENANCE_PATH,
        content: JSON.stringify(next, null, 2),
      },
    ],
  };
}

export interface ForkPackageInput {
  source: {
    packageId: string;
    manifest: PackageManifest;
    /** The source's PUBLIC files (private content never travels in a fork). */
    publicFiles: PackageFile[];
  };
  target: { ownerId: string; title?: string; license: License };
  /** Required attribution string for the lineage (e.g. "Title by Author, CC-BY"). */
  attribution: string;
  snapshot?: string;
  url?: string;
  /** Injected for deterministic tests. */
  now?: () => Date;
  newBlockId?: () => string;
  /** Injected for deterministic tests (embedded document uids). */
  newDocId?: () => string;
}

export interface ForkedPackage {
  packageId: string;
  manifest: PackageManifest;
  files: PackageFile[];
  lineage: AdaptedBlockRef[];
}

const STUDY_GUIDE_PREFIX = "study-guide/";

/** The readable markdown of a study guide: its carrier island, else the text. */
function readableSource(content: string): string {
  if (hasCarrier(content)) {
    try {
      return extractSource(content).source;
    } catch {
      /* fall through: no readable island */
    }
  }
  return content;
}

/**
 * Whole-package fork (guardrail G4): clone a source package's PUBLIC content
 * into a new package the educator can edit directly. Block ids are **re-minted**
 * (never reused — rule 7) per file, every embedded uid is re-minted, and
 * references follow the copy they point into — the rule is documented in
 * `fork-remint.ts` (loop r3, P5.B.1.z: an id two chapters share becomes one
 * fresh id per chapter; `/d/doc-…#blk-…` links into a copied chapter follow its
 * new uid and id; links to other courses' documents and pinned versions are
 * left alone; code is never rewritten; `slides/` and `practice/` markers are
 * contract ids too). `manifest.adaptedFrom` is set and per-block lineage is
 * recorded in `provenance/adaptations.json`. Private content does not travel
 * (the source author's `private-instructor/` stays theirs). License-gated. Pure
 * (no IO) — the caller reads the source files and persists the result via
 * `store.createPackage`.
 *
 * Files are copied byte-for-byte apart from the ids and uids (before r3 a
 * markdown study guide was re-serialized, and an HTML file the carrier reader
 * did not recognise was run through the markdown serializer).
 */
export function forkPackage(input: ForkPackageInput): ForkedPackage {
  const compat = canAdapt(input.source.manifest.license, input.target.license);
  if (!compat.ok) {
    throw new AdaptationNotAllowedError(compat.reason ?? "Licenses are not compatible.");
  }
  const createdAt = (input.now?.() ?? new Date()).toISOString();
  const title = input.target.title ?? input.source.manifest.title;
  const packageId = newPackageId(title);
  const mint = input.newBlockId ?? newBlockId;

  // 1–2. Copy the public files (the manifest and lineage are regenerated),
  // re-minting ids per file and following references (fork-remint.ts).
  const copied = input.source.publicFiles.filter(
    (f) =>
      f.repo === "public" && // public layers only
      f.path !== "alembic.json" &&
      f.path !== ADAPTATIONS_PROVENANCE_PATH,
  );
  const { files: reminted } = remintForkIdentities(copied, mint, input.newDocId);

  // Per-block lineage, one entry per (file, id). Study-guide H2 blocks carry
  // their content hash (pull-updates drift detection reads it); other
  // markers (slides, practice, sub-headings) are recorded without one.
  const lineage: AdaptedBlockRef[] = [];
  const originals = new Map(copied.map((f) => [f.path, f.content]));
  // In path order, so the record is the same whatever order the files came in.
  const byPathOrder = [...reminted].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of byPathOrder) {
    if (f.ids.size === 0) continue;
    const hashes = new Map<string, string>();
    if (f.path.startsWith(STUDY_GUIDE_PREFIX) && isForkText(f.path)) {
      for (const b of parseStudyGuide(readableSource(originals.get(f.path)!)).blocks) {
        if (b.id && !hashes.has(b.id)) hashes.set(b.id, hashAdaptedBlock(b));
      }
    }
    for (const [oldId, nid] of f.ids) {
      const hash = hashes.get(oldId);
      lineage.push({
        targetBlockId: nid,
        sourcePackageId: input.source.packageId,
        sourceBlockId: oldId,
        sourcePath: f.path,
        ...(hash ? { sourceContentHash: hash } : {}),
        ...(input.snapshot ? { snapshot: input.snapshot } : {}),
      });
    }
  }
  const finalCloned: PackageFile[] = reminted.map((f) => ({
    repo: f.repo,
    path: f.path,
    content: f.content,
  }));

  // 3. New manifest — drop the source's repo bindings; set lineage.
  const { publicRepo: _pub, privateRepo: _priv, ...base } = input.source.manifest;
  void _pub;
  void _priv;
  const manifest = parseManifest({
    ...base,
    packageId,
    title,
    license: input.target.license,
    adaptedFrom: {
      packageId: input.source.packageId,
      title: input.source.manifest.title,
      license: input.source.manifest.license,
      attribution: input.attribution,
      ...(input.snapshot ? { snapshot: input.snapshot } : {}),
      ...(input.url ? { url: input.url } : {}),
    },
    createdAt,
  });

  // 4. Assemble files: manifest + cloned public + fresh lineage.
  //
  // No private starter note. A fork used to seed one, but under "slots, not
  // placeholders" (docs/specs/storage-and-write-paths.md §4) a file exists only
  // once it holds real content — and `createSandboxPackage` stopped seeding the
  // same note, so seeding it here was an asymmetry that put boilerplate in one
  // kind of new course and not the other. The private space's purpose is
  // explained by the workspace's empty state, not by a committed file.
  const files: PackageFile[] = [
    { repo: "public", path: "alembic.json", content: JSON.stringify(manifest, null, 2) + "\n" },
    ...finalCloned,
    { repo: "public", path: ADAPTATIONS_PROVENANCE_PATH, content: JSON.stringify(lineage, null, 2) },
  ];
  // Dual-mode (loop r4, HIGH-1): a v2 course keeps its files in `assets/`
  // and `current/`, which only the v2 contract knows; a private path is still
  // refused by both contracts (and never reaches here: public files only).
  for (const f of files) assertPathAllowedInEitherContract(f.path, f.repo);

  return { packageId, manifest, files, lineage };
}

/* ── File-level object adaptation (P4) ──────────────────────────────────────
 * Copy ONE shared carrier object (structure/plot/figure — an insertable
 * `object`, never a final-view `document`) from another package into this one.
 * The docId-level `adaptedFrom` lineage is stamped by the caller at
 * registration; this owns the license gate + the validated verbatim write. */

/** Sub-directory adapted objects land in (public `materials/` layer). */
export const ADAPTED_ASSET_DIR = "materials/adapted";

export interface AdaptAssetInput {
  target: { packageId: string; license: License };
  source: {
    /** Source package license at adaptation time — gates `canAdapt`. */
    license: License;
    /** The full carrier file fetched from the source element. */
    carrier: string;
    /** Source repo-relative path — its basename + carrier extension carry over. */
    path: string;
  };
  /** Current target public paths, to dedupe a name collision. */
  existingPaths?: string[];
}

export interface AdaptAssetResult {
  path: string;
  kind: string;
  contentHash: string;
}

/**
 * Adapt (copy) one shared carrier OBJECT into a target package (P4). The copy
 * is BYTE-FOR-BYTE (same embedded source → same content identity in the
 * target), placed under `materials/adapted/`, license-gated by `canAdapt`.
 * Writes only the public target through `store.putFiles` — assets are public
 * and referenceable (two-repo invariant). The caller restricts this to
 * `object`s (documents are final views, never adapted this way) and stamps the
 * `adaptedFrom` lineage when it registers the new file.
 */
export async function adaptAssetInto(
  store: PackageStore,
  input: AdaptAssetInput,
): Promise<AdaptAssetResult> {
  const { file, result } = prepareAdaptAssetInto(input);
  await store.putFiles(input.target.packageId, [file]);
  return result;
}

export interface PreparedAssetAdaptation {
  /** The one file to write — validated, content byte-identical to the source. */
  file: PackageFile;
  result: AdaptAssetResult;
}

/**
 * Validation half of `adaptAssetInto`: license gate, kind/island check,
 * collision-free placement under `materials/adapted/`, and the verbatim bytes
 * to write. Pure — no store touched.
 */
export function prepareAdaptAssetInto(
  input: AdaptAssetInput,
): PreparedAssetAdaptation {
  const compat = canAdapt(input.source.license, input.target.license);
  if (!compat.ok) {
    throw new AdaptationNotAllowedError(compat.reason ?? "Licenses are not compatible.");
  }

  const kind = getKindByExtension(input.source.path);
  if (!kind) {
    throw new AdaptationNotAllowedError(
      "Only reusable objects (structures, plots, figures) can be adapted this way.",
    );
  }
  // If the bytes carry an embedded source island, sanity-check that its kind
  // matches the extension (fail closed on a mismatched/corrupt carrier). A
  // plain asset with no island copies verbatim.
  try {
    const extracted = extractSource(input.source.carrier);
    if (extracted.kind !== kind.id) {
      throw new AdaptationNotAllowedError(
        `The file's embedded type ("${extracted.kind}") doesn't match its extension ("${kind.id}").`,
      );
    }
  } catch (e) {
    if (e instanceof AdaptationNotAllowedError) throw e;
    /* no carrier island — a plain object; verbatim copy is correct */
  }

  const base = input.source.path.split("/").pop() ?? `object${kind.extension}`;
  const stem = base.toLowerCase().endsWith(kind.extension.toLowerCase())
    ? base.slice(0, base.length - kind.extension.length)
    : base;
  const taken = new Set(input.existingPaths ?? []);
  let path = `${ADAPTED_ASSET_DIR}/${stem}${kind.extension}`;
  for (let n = 2; taken.has(path); n++) {
    path = `${ADAPTED_ASSET_DIR}/${stem}-${n}${kind.extension}`;
  }

  // Placement guards mirror writeAsset (public `materials/`), but the copy is
  // verbatim rather than re-embedded, to preserve the object exactly.
  if (layerForPath(path) !== "materials") {
    throw new AdaptationNotAllowedError(
      `Adapted objects must live under "materials/" (got "${path}").`,
    );
  }
  assertPathAllowedInRepo(path, "public");

  return {
    file: { repo: "public", path, content: input.source.carrier },
    result: {
      path,
      kind: kind.id,
      contentHash: hashContent(input.source.carrier),
    },
  };
}

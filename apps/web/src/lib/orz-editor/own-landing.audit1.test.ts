/**
 * Audit 1 of 959f55f (ownLandedVersion). Probes that FAIL on the commit as written.
 *
 * MEDIUM-1 — embedded-editor.tsx:364. Once tab A's save lands, onOwnVersion rewrites the device record of this page
 * (`draftKey(packageId, path)`, ONE record per page per device) to the new version whenever it is unsent and was based
 * on `sentFrom`. Nothing says that record was typed in THIS tab after the save: a second tab of the same page (the lock
 * is waited for 1.5 s at most, then both edit) keeps its own text there, based on the version before, which does not
 * hold tab A's text. Its base now claims it does; when that record is sent later (resume after the tab closed or
 * crashed, or the drain of kept changes), Rule 1 ("started from the current version") lands it as is, and tab A's
 * change silently leaves the page: no Needs-you item, no combine.
 *
 * The predicate was copied verbatim from embedded-editor.tsx:364; it is now `rebasedKept` (own-landing.ts), which the
 * component calls, so the probe runs the component's own rule.
 */
import { describe, expect, it } from "vitest";
import { decideFile, kindForPath, ownLandedVersion } from "@alembic/package-ops";
import { sha256Hex } from "@alembic/package-contract";
import { MemoryDraftStore, type DeviceDraft } from "@/lib/device-save/store";
import { rebasedKept } from "./own-landing";

const PATH = "study-guide/introduction.md";
const T0 = "{{nyml\ntitle: Introduction\n}}\n\n# Introduction\n\n## Gases\nText.\n\n## Liquids\nText.\n\n## Summary\nKey point.\n";

async function land(current: string, versions: Map<string, string>, text: string, baseVersion: string | null) {
  const d = await decideFile({
    path: PATH, kind: kindForPath(PATH), baseVersion, baseText: baseVersion === null ? null : versions.get(baseVersion),
    currentText: current, incomingText: text, fromOpenEditor: false,
  });
  const next = d.outcome === "landed" || d.outcome === "combined" ? (d.write ?? current) : d.outcome === "both-changed" ? (d.top ?? current) : current;
  versions.set(await sha256Hex(next), next);
  return { outcome: d.outcome, text: next };
}

describe("MEDIUM-1: a landed save rewrites the base of another tab's kept text", () => {
  it("tab B's kept text, sent later, keeps tab A's landed change (combined, or both kept)", async () => {
    const versions = new Map<string, string>();
    const V0 = await sha256Hex(T0);
    versions.set(V0, T0);
    const key = `pkg:${PATH}`;
    const store = new MemoryDraftStore();

    // Tab B (same person, same page) typed in the Liquids section; kept on the device from V0, not sent yet.
    const TB = T0.replace("## Liquids\nText.", "## Liquids\nTab B's paragraph.");
    await store.put({ key, text: TB, baseVersion: V0, savedAt: 1, private: false, synced: false, userId: "u" });

    // Tab A typed in the Gases section and saved from V0: it lands.
    const TA = T0.replace("## Gases\nText.", "## Gases\nTab A's paragraph.");
    const a = await land(T0, versions, TA, V0);
    expect(a.outcome).toBe("landed");
    const own = await ownLandedVersion({ status: "done", payload: { files: [{ path: PATH, text: TA }] }, result: { head: "1".repeat(40), files: [{ path: PATH, outcome: "landed" }] } }, PATH);
    expect(own?.version).toBe(await sha256Hex(TA));

    // Tab A's onOwnVersion (embedded-editor.tsx, `rebasedKept`): sentFrom = V0, text = TA; tab A last kept TA.
    const sentFrom = V0, text = TA, landed = own!;
    await store.update(key, (cur) => rebasedKept(cur, { sentText: text, sentFrom, lastKeptHere: TA, userId: "u", version: landed.version }));

    // Tab B closed before its own sending finished; the kept record goes later (resume or drain) with its base.
    const kept = (await store.get(key)) as DeviceDraft;
    const b = await land(a.text, versions, kept.text, kept.baseVersion);

    expect(b.text).toContain("Tab B's paragraph.");
    expect(b.text).toContain("Tab A's paragraph."); // failed on 959f55f: Rule 1 landed tab B's text over tab A's change
  });
});

describe("sound (passes): a co-author landing between my save and my ownLanded call is never hidden", () => {
  it("the next save from my landed version combines with, never overwrites, the co-author's change", async () => {
    const versions = new Map<string, string>();
    const V0 = await sha256Hex(T0);
    versions.set(V0, T0);
    const TA = T0.replace("## Gases\nText.", "## Gases\nMine.");
    const a = await land(T0, versions, TA, V0);
    // The co-author's save (from V0, Liquids) lands right after mine, before my editor asks.
    const c = await land(a.text, versions, T0.replace("## Liquids\nText.", "## Liquids\nTheirs."), V0);
    expect(c.outcome).toBe("combined");
    const own = await ownLandedVersion({ status: "done", payload: { files: [{ path: PATH, text: TA }] }, result: { head: "1".repeat(40), files: [{ path: PATH, outcome: "landed" }] } }, PATH);
    expect(own?.version).toBe(await sha256Hex(TA)); // exactly my text, not the head's
    // Save now from it (the co-author's live update not yet in).
    const next = await land(c.text, versions, TA.replace("## Summary\nKey point.", "## Summary\nMine too."), own!.version);
    expect(next.text).toContain("Theirs.");
    expect(next.text).toContain("Mine too.");
  });
});

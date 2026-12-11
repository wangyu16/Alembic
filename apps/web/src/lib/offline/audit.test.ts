/**
 * Independent audit of Door F stage 2 (offline courses). Each block is a probe: a test that FAILS documents a finding,
 * a passing one documents something verified sound.
 */
import { describe, expect, it } from "vitest";
import { decideFile } from "@alembic/package-ops";
import { MemoryDraftStore, draftKey, resumeFrom } from "@/lib/device-save/store";
import { sendKeptChanges, type FlushDeps } from "./flush";
import { clearOfflineDevice } from "./browser";
import { ASK_AT, DEFAULT_ALLOWANCE, EXPIRY_MS, prune, roomOffer, type CourseSnapshot } from "./policy";

const MB = 1024 * 1024;
const DAY = 86_400_000;

function flushDeps(store: MemoryDraftStore, extra: Partial<FlushDeps> = {}) {
  const sent: Array<{ path: string; text: string; baseVersion: string | null; fromOpenEditor: boolean }> = [];
  let n = 0;
  const d: FlushDeps = {
    store, now: () => 5, newSyncId: () => `00000000-0000-0000-0000-00000000000${n++}`,
    send: async (a) => { sent.push({ path: a.path, text: a.text, baseVersion: a.baseVersion, fromOpenEditor: a.fromOpenEditor }); return { ok: true }; },
    ...extra,
  };
  return { d, sent };
}

describe("AUDIT priority 1: a person's text", () => {
  it("FINDING (HIGH): after A signs out, opening the course as B sends A's unsent changes under B's session", async () => {
    const store = new MemoryDraftStore();
    // A, offline, changed a page; it never reached the course. A signs out (drafts deliberately stay).
    await store.put({ key: draftKey("gc", "units/a.md"), text: "A's words", baseVersion: "v0", savedAt: 1, private: false, synced: false });
    await clearOfflineDevice(null, undefined, undefined);
    // B signs in on the same device and opens course gc (B is a co-author): OfflineKeeping runs sendKeptChanges.
    const { d, sent } = flushDeps(store, { userId: "B" }); // round 3: B IS the flush's person (not vacuous)
    await sendKeptChanges("gc", new Set(), d);
    // Nothing in the draft says whose it is, so it goes, and the sync route records B (session user) as its author.
    expect(sent, "A's change must not be sent as B").toEqual([]);
  });

  it("FINDING (MEDIUM): another tab still typing on a page: the flush sends an older keystroke and the person conflicts with themself", async () => {
    // Restated after the fix (round 1 M1 + M2): the scenario's cause was the flush sending a page another tab had
    // open. Now the open editor holds the page's lock, the flush leaves it alone, and the tab's own send lands.
    const store = new MemoryDraftStore();
    const base = "# Gases\n\nPressure is force.\n";
    // Tab A has units/a.md open (it holds the page's lock); its last stored keystroke so far:
    const tk = "# Gases\n\nPressure is force per area.\n";
    await store.put({ key: draftKey("gc", "units/a.md"), text: tk, baseVersion: "vbase", savedAt: 1, private: false, synced: false, userId: "u1" });
    await store.put({ key: draftKey("gc", "units/b.md"), text: "kept b", baseVersion: "vb", savedAt: 1, private: false, synced: false, userId: "u1" });
    const held = new Set(["alembic-draft:gc:units/a.md"]);
    // Tab B opens the course on another page.
    const { d, sent } = flushDeps(store, { userId: "u1", withLock: async (name, fn) => (held.has(name) ? false : (await fn(), true)) });
    await sendKeptChanges("gc", new Set(["gc:units/other.md"]), d);
    expect(sent.map((s) => s.path), "the page open in tab A is left to it").toEqual(["units/b.md"]);
    // What the flush sends is not typed now: never on top of someone else's change (M2).
    expect(sent.every((s) => s.fromOpenEditor === false)).toBe(true);
    // Tab A keeps typing and its scheduler sends tn from the original base: the course still has the base, so it lands.
    const tn = "# Gases\n\nPressure is force per unit area (N/m²).\n";
    const { createHash } = await import("node:crypto");
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    const out = await decideFile({ path: "units/a.md", kind: "sections", baseVersion: sha(base), baseText: base, currentText: base, incomingText: tn, fromOpenEditor: true });
    expect(out.outcome, "own keystrokes must not become Both changed").not.toBe("both-changed");
  });

  it("FINDING (MEDIUM), the original failure mode: if no editor holds the page (no Web Locks, or the tab hadn't taken it yet), the flush sends the older keystroke", async () => {
    // Restored after round 2 (the restatement above checks the mechanism; this keeps the original scenario covered).
    // Round 2 makes the open editor take the lock BEFORE it reads the kept text (waiting up to 1.5 s), so a flush under
    // way finishes first and the editor then starts from the course; what remains is a browser without Web Locks.
    const store = new MemoryDraftStore();
    const base = "# Gases\n\nPressure is force.\n";
    const tk = "# Gases\n\nPressure is force per area.\n";
    await store.put({ key: draftKey("gc", "units/a.md"), text: tk, baseVersion: "vbase", savedAt: 1, private: false, synced: false, userId: "u1" });
    const { d, sent } = flushDeps(store, { userId: "u1" }); // no lock support
    await sendKeptChanges("gc", new Set(["gc:units/other.md"]), d);
    expect(sent.map((s) => [s.text, s.fromOpenEditor])).toEqual([[tk, false]]);
    // Tab A then sends tn from the original base, typed now: the version rule keeps both, the person's newest on top
    // and the older keystroke kept beside it. Nothing is lost; the person sees their own text.
    const tn = "# Gases\n\nPressure is force per unit area (N/m²).\n";
    const { createHash } = await import("node:crypto");
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    const out = await decideFile({ path: "units/a.md", kind: "sections", baseVersion: sha(base), baseText: base, currentText: tk, incomingText: tn, fromOpenEditor: true });
    expect(out).toMatchObject({ outcome: "both-changed", top: tn, kept: tk });
  });

  it("FINDING (MEDIUM-LOW): offline page opens the snapshot, not the person's own later synced text, when the echo was missed", () => {
    // Snapshot of the page: older text; the person's draft: synced (the course has it) but newer than the snapshot.
    const snapshot = { text: "old", version: "v-old" };
    const kept = { key: draftKey("gc", "units/a.md"), text: "old + my later paragraph", baseVersion: "v-old", savedAt: 2, private: false, synced: true };
    // On the offline page (round 2: only there; online the course is read fresh).
    const r = resumeFrom(kept, snapshot, false, undefined, true);
    // Offline the person sees "old" and edits from it: their later paragraph is missing on screen.
    expect(r.text, "the offline page should show the person's own newest text").toBe(kept.text);
  });
});

const snap = (id: string, o: Partial<CourseSnapshot> & { bytes?: number } = {}): CourseSnapshot => ({
  packageId: id, userId: "u1", title: id, openedAt: o.openedAt ?? 0, savedAt: o.savedAt ?? o.openedAt ?? 0, head: "h", keep: o.keep ?? false,
  instructor: false, mayPrivate: true, outline: null,
  pages: { "a.md": { blob: "b", version: "v", text: "x".repeat(Math.floor((o.bytes ?? 0) / 2)), private: false } },
  pictures: { kept: false, paths: {}, bytes: 0 },
});

describe("AUDIT priority 4: limits (verified sound)", () => {
  const now = 100 * DAY;
  it("five automatic courses, the sixth oldest dropped; Keep courses never counted or dropped", () => {
    const all = [0, 1, 2, 3, 4, 5].map((k) => snap(`c${k}`, { openedAt: now - k * 1000 }));
    expect(prune(all, { now, allowance: DEFAULT_ALLOWANCE }).drop).toEqual(["c5"]);
    const withKeep = [...all, snap("k", { openedAt: 1, keep: true, savedAt: 1 })];
    expect(prune(withKeep, { now, allowance: DEFAULT_ALLOWANCE }).drop).toEqual(["c5"]);
  });
  it("over the allowance: oldest automatic dropped, never a Keep course, never the one being opened", () => {
    const all = [snap("keep", { keep: true, openedAt: 1, savedAt: now, bytes: 80 * MB }), snap("old", { openedAt: now - 10, bytes: 10 * MB }), snap("cur", { openedAt: now - 20, bytes: 30 * MB })];
    const r = prune(all, { now, allowance: DEFAULT_ALLOWANCE, current: "cur" });
    expect(r.drop).toEqual(["old"]);
  });
  it("30 days: exactly 30 kept, a moment more dropped; Keep never expires", () => {
    expect(prune([snap("a", { savedAt: now - EXPIRY_MS })], { now, allowance: DEFAULT_ALLOWANCE }).drop).toEqual([]);
    expect(prune([snap("a", { savedAt: now - EXPIRY_MS - 1 })], { now, allowance: DEFAULT_ALLOWANCE }).drop).toEqual(["a"]);
    expect(prune([snap("a", { savedAt: 0, keep: true })], { now, allowance: DEFAULT_ALLOWANCE }).drop).toEqual([]);
  });
  it("the 80% question: asked at 80%, not below, not again at a declined allowance", () => {
    expect(roomOffer({ used: ASK_AT * DEFAULT_ALLOWANCE - 1, allowance: DEFAULT_ALLOWANCE, declinedAt: null })).toBeNull();
    expect(roomOffer({ used: ASK_AT * DEFAULT_ALLOWANCE, allowance: DEFAULT_ALLOWANCE, declinedAt: null })).toEqual([250 * MB]);
    expect(roomOffer({ used: DEFAULT_ALLOWANCE, allowance: DEFAULT_ALLOWANCE, declinedAt: DEFAULT_ALLOWANCE })).toBeNull();
  });
});

import { OfflineKeeper } from "./keeper";
import { MemorySnapshotStore } from "./snapshot-store";
import { MemoryPictureStore } from "./pictures";

describe("AUDIT priority 2: private pages", () => {
  it("FINDING (MEDIUM-LOW): turning 'Also keep private pages' off while a refresh is under way is undone by that refresh", async () => {
    const store = new MemorySnapshotStore();
    let release: () => void = () => {};
    let slow = false;
    const reply = { ok: true, userId: "u1", head: "h", mayPrivate: true, pictures: [],
      pages: [{ path: "units/a.md", blob: "b1", version: "v1", text: "# A" }, { path: "private/key.md", blob: "b2", version: "v2", text: "# KEY" }] };
    const k = new OfflineKeeper({
      store, pictures: new MemoryPictureStore(), now: () => 10 * DAY, fetchBlob: async () => null,
      post: async (url) => {
        if (url === "/workspace/offline-access") return { status: 200, json: { ok: true, userId: "u1", allowed: ["gc"] } };
        if (slow) await new Promise<void>((r) => { release = r; });
        return { status: 200, json: reply };
      },
    });
    await k.refresh({ packageId: "gc", title: "GC", outline: null });
    await k.setInstructor("gc", true);
    await k.refresh({ packageId: "gc", title: "GC", outline: null });
    expect(Object.keys((await store.get("gc"))!.pages)).toContain("private/key.md");
    // The course opens again (a slow refresh: GitHub reads), and meanwhile the person turns private pages off.
    slow = true;
    const r = k.refresh({ packageId: "gc", title: "GC", outline: null });
    await new Promise((d) => setTimeout(d, 0));
    await k.setInstructor("gc", false);
    release();
    await r;
    const s = (await store.get("gc"))!;
    expect(s.instructor, "the switch must stay off").toBe(false);
    expect(Object.keys(s.pages), "private pages must not be back on the device").not.toContain("private/key.md");
  });
});

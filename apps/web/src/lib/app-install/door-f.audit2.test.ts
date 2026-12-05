/**
 * Door F (the installed app), adversarial audit round 2, after f280bc4. Each test states what SHOULD hold and fails today.
 * See the audit report for the ranking and the browser steps.
 */
import { describe, expect, it, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { MemoryDraftStore, draftKey, type DraftStore } from "@/lib/device-save/store";
import { signInFingerprint, signedOutMark, SIGNED_OUT_FLAG, keepingSessionUser } from "@/lib/offline/stored-session";

// confirmPerson() builds its keeper from ./keeper: the course answers "X is signed in" (the session the sign-out is ending).
vi.mock("@/lib/offline/keeper", () => ({ OfflineKeeper: class { async checkAccess() { return { userId: "X" }; } } }));
import { clearSentCopies, confirmPerson, unsentCount } from "@/lib/offline/browser";

afterEach(() => { vi.unstubAllGlobals(); });

/** The exact record writes the open editor makes for one text (embedded-editor.tsx keep(), send() `noted`, onSynced). */
async function editorKeeps(store: DraftStore, key: string, text: string) {
  await store.put({ key, text, baseVersion: "v1", savedAt: 1, private: false, synced: false, userId: "X" }); // keep()
}
async function editorSends(store: DraftStore, key: string, text: string, syncId: string) {
  // embedded-editor.tsx:342, verbatim: started with every send, whether or not the send then reaches the course.
  await store.update(key, (cur) => (cur && cur.text === text && cur.sentId !== syncId ? { ...cur, sentId: syncId } : undefined));
}
async function editorLanded(store: DraftStore, key: string, text: string) {
  // embedded-editor.tsx:391, verbatim (a public page).
  await store.update(key, (cur) => (cur && cur.text === text ? { ...cur, savedAt: Date.now(), synced: true } : undefined));
}

describe("R2-1 (MEDIUM, F2 not fixed in practice): a page copy saved through the editor survives sign-out", () => {
  it("clearSentCopies removes a text the editor sent and the course confirmed", async () => {
    const store = new MemoryDraftStore();
    const key = draftKey("gc", "chapter-1.md");
    await editorKeeps(store, key, "the whole page");
    await editorSends(store, key, "the whole page", "sync-1");
    await editorLanded(store, key, "the whole page");
    // Every real landed copy carries the sentId of the send that carried it (never removed anywhere), so
    // `d.synced !== true || d.sentId` skips it: the round-1 probe and e2e S4 seeded a record without sentId.
    expect((await store.get(key))).toMatchObject({ synced: true, sentId: "sync-1" });
    expect(await clearSentCopies(store)).toBe(1);
    expect(await store.get(key)).toBeNull();
  });
});

describe("R2-2 (MEDIUM): sign-out doesn't ask about a change whose send was tried but never reached the course", () => {
  it("unsentCount counts a change kept offline once its editor has tried to send it (SEND_NOW at sign-out, or the 30 s timer)", async () => {
    const store = new MemoryDraftStore();
    const key = draftKey("gc", "chapter-1.md");
    await editorKeeps(store, key, "typed on the train");
    // sign-out-form.tsx dispatches SEND_NOW first: the open editor's send() records sentId, then the request fails (offline).
    await editorSends(store, key, "typed on the train", "sync-offline");
    expect((await store.get(key))).toMatchObject({ synced: false, sentId: "sync-offline" });
    // So remaining = 0: no "1 change hasn't reached the course yet… Sign out?" (hands-on 4), it signs straight out.
    expect(await unsentCount("X", store)).toBe(1);
  });
});

describe("R2-3 (MEDIUM): the sign-out mark is lifted by the very sign-in it is ending", () => {
  it("confirmPerson() keeps the mark when the course still answers for the sign-in named in it (sign-out POST not done yet, or failed)", async () => {
    const cookie = `sb-ref-auth-token=base64-${Buffer.from(JSON.stringify({ user: { id: "X" } })).toString("base64url")}`;
    const ls = new Map<string, string>();
    vi.stubGlobal("window", {});
    vi.stubGlobal("indexedDB", {});
    vi.stubGlobal("location", { origin: "https://a.example" });
    vi.stubGlobal("document", { cookie });
    vi.stubGlobal("localStorage", { getItem: (k: string) => ls.get(k) ?? null, setItem: (k: string, v: string) => { ls.set(k, v); }, removeItem: (k: string) => { ls.delete(k); } });
    // Window A: X confirmed Sign out online; the mark names X's sign-in; the POST to /auth/signout is still on its way.
    ls.set(SIGNED_OUT_FLAG, signedOutMark(signInFingerprint(cookie)));
    expect(keepingSessionUser()).toBeNull();
    // Window B reloads 2.5 s later (app-helpers.tsx) into the studio; offline-line.tsx runs confirmPerson().
    await confirmPerson();
    // Today the mark is gone: B's editor keeps as X again, the offline page shows the courses B's keeper re-keeps.
    expect(keepingSessionUser()).toBeNull();
  });
});

describe("R2-4 (LOW): the helper's new build is never kept when the old and new builds don't both fit", () => {
  it("frees the previous build's files and tries again when writing the new one runs out of room", async () => {
    const SOURCE = readFileSync(resolve(__dirname, "../../../public/push-sw.js"), "utf8");
    const ORIGIN = "https://a.example";
    // Entries the browser lets this site keep: offline page, record, the editor scripts (one per pinned version), one build file.
    const ROOM = 3 + [...SOURCE.matchAll(/url: "https:\/\/cdn\.jsdelivr\.net\/npm\/orz-markdown@/g)].length;
    const m = new Map<string, Response>();
    const key = (k: string | Request) => { const u = new URL(typeof k === "string" ? k : k.url, ORIGIN); return u.origin === ORIGIN ? u.pathname + u.search : u.href; };
    const cache = {
      match: async (k: string | Request) => m.get(key(k))?.clone(),
      put: async (k: string | Request, r: Response) => {
        if (!m.has(key(k)) && m.size >= ROOM) throw Object.assign(new Error("quota"), { name: "QuotaExceededError" });
        m.set(key(k), r);
      },
      keys: async () => [...m.keys()].map((k) => new Request(new URL(k, ORIGIN))),
      delete: async (k: string | Request) => m.delete(key(k)),
    };
    let html = `<script src="/_next/static/chunks/main-OLD.js"></script>`;
    const fetch = async (req: Request | string) => {
      const url = typeof req === "string" ? req : req.url;
      return url === "/offline" ? new Response(html) : new Response(`file ${url}`);
    };
    const listeners = new Map<string, (e: unknown) => void>();
    const waits: Promise<unknown>[] = [];
    const self = { location: { origin: ORIGIN }, addEventListener: (t: string, fn: (e: unknown) => void) => listeners.set(t, fn), skipWaiting: () => undefined, clients: { claim: async () => undefined }, registration: {} };
    runInNewContext(SOURCE, { self, URL, URLSearchParams, Response, Request, fetch, caches: { open: async () => cache, delete: async () => true }, Date, JSON, Promise, Set, Error, TypeError });
    const keep = async () => {
      const replies: unknown[] = [];
      listeners.get("message")!({ data: { type: "offline-keep" }, ports: [{ postMessage: (x: unknown) => replies.push(x) }], waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
      return replies[0];
    };
    expect(await keep()).toMatchObject({ ok: true });
    html = `<script src="/_next/static/chunks/main-NEW.js"></script>`; // a new deploy
    // Before f280bc4 the old build was emptied first and the new one fit; now old + new must fit together, every time.
    expect(await keep()).toMatchObject({ ok: true, build: "/_next/static/chunks/main-NEW.js" });
  });
});

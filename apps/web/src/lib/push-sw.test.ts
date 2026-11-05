/** The notifications helper (public/push-sw.js): shows, opens on tap, caches nothing. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(resolve(__dirname, "../../public/push-sw.js"), "utf8");

function load() {
  const listeners = new Map<string, (e: unknown) => void>();
  const shown: Array<[string, Record<string, unknown>]> = [];
  const opened: string[] = [];
  const waits: Promise<unknown>[] = [];
  const self = {
    location: { origin: "https://alembic.example" },
    addEventListener: (t: string, fn: (e: unknown) => void) => listeners.set(t, fn),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined, openWindow: async (u: string) => { opened.push(u); return null; } },
    registration: { showNotification: async (t: string, o: Record<string, unknown>) => { shown.push([t, o]); } },
  };
  runInNewContext(SOURCE, { self, URL });
  const fire = (type: string, e: Record<string, unknown>) => listeners.get(type)!({ ...e, waitUntil: (p: Promise<unknown>) => waits.push(p) });
  return { listeners, shown, opened, fire, settle: () => Promise.all(waits) };
}

const push = (data: unknown) => ({ data: { json: () => (typeof data === "string" ? JSON.parse(data) : data) } });

describe("push-sw.js", () => {
  it("handles no page requests, so it caches nothing", () => {
    const { listeners } = load();
    expect([...listeners.keys()].sort()).toEqual(["activate", "install", "notificationclick", "push"]);
    expect(SOURCE).not.toMatch(/caches\.|addEventListener\("fetch"/);
  });

  it("shows the notification it is sent", async () => {
    const sw = load();
    sw.fire("push", push({ title: "General Chemistry", body: "a question from the assistant", url: "/workspace/gc/course#panel=needs-you", tag: "course:gc" }));
    await sw.settle();
    expect(sw.shown).toEqual([["General Chemistry", { body: "a question from the assistant", tag: "course:gc", renotify: true, data: { url: "/workspace/gc/course#panel=needs-you" } }]]);
  });

  it("opens its page on tap, and only pages of this site's workspace", async () => {
    for (const [given, want] of [
      ["/workspace/gc/course#panel=assistant", "/workspace/gc/course#panel=assistant"],
      ["https://evil.example/x", "/workspace"], ["//evil.example/x", "/workspace"], ["/workspace\\..\\x", "/workspace"],
      ["javascript:alert(1)", "/workspace"], [undefined, "/workspace"],
    ] as const) {
      const sw = load();
      sw.fire("push", push({ title: "T", body: "B", url: given }));
      await sw.settle();
      const closed: boolean[] = [];
      sw.fire("notificationclick", { notification: { data: sw.shown[0]![1]["data"], close: () => closed.push(true) } });
      await sw.settle();
      expect(sw.opened).toEqual([want]);
      expect(closed).toEqual([true]);
    }
  });

  it("an unreadable message still shows something plain", async () => {
    const sw = load();
    sw.fire("push", { data: { json: () => { throw new Error("not json"); } } });
    await sw.settle();
    expect(sw.shown[0]![0]).toBe("Alembic");
    expect(sw.shown[0]![1]["body"]).toBe("Something needs you");
  });
});

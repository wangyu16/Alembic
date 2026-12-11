/** Updating the installed app safely (Door F, offline-v3.md "Updating the app", claims U1–U3). */
import { describe, expect, it, vi } from "vitest";
import { CHECK_AT_MOST_MS, CHECK_EVERY_MS, KEEP_SETTLE_MS, QUIET_MS, SEND_BEFORE_RELOAD_MS, newVersionReady, noticeMayShow, reloadSafely, shouldCheck } from "./update";

describe("U1: knowing a new version is ready", () => {
  it("only when the site reports a build, this page knows its own, and they differ", () => {
    expect(newVersionReady("b1", "b2")).toBe(true);
    expect(newVersionReady("b1", "b1")).toBe(false);
    expect(newVersionReady("", "b2")).toBe(false); // a page without a stamp (dev) never nags
    expect(newVersionReady("b1", "")).toBe(false);
    expect(newVersionReady("b1", null)).toBe(false);
    expect(newVersionReady("b1", { build: "b2" })).toBe(false);
  });
  it("asks the site every ten minutes in view, on coming back into view or online, never hidden or offline", () => {
    const base = { lastCheckAt: 0, visible: true, online: true };
    expect(shouldCheck({ ...base, reason: "timer", now: CHECK_EVERY_MS - 1 })).toBe(false);
    expect(shouldCheck({ ...base, reason: "timer", now: CHECK_EVERY_MS })).toBe(true);
    expect(shouldCheck({ ...base, reason: "shown", now: CHECK_AT_MOST_MS })).toBe(true);
    expect(shouldCheck({ ...base, reason: "online", now: CHECK_AT_MOST_MS - 1 })).toBe(false);
    expect(shouldCheck({ ...base, reason: "shown", now: 10 * CHECK_EVERY_MS, visible: false })).toBe(false);
    expect(shouldCheck({ ...base, reason: "online", now: 10 * CHECK_EVERY_MS, online: false })).toBe(false);
  });
});

describe("U2: the notice never interrupts typing", () => {
  it("waits until no key was pressed for a few seconds", () => {
    expect(noticeMayShow({ ready: true, lastTypedAt: 1000, now: 1000 + QUIET_MS - 1 })).toBe(false);
    expect(noticeMayShow({ ready: true, lastTypedAt: 1000, now: 1000 + QUIET_MS })).toBe(true);
    expect(noticeMayShow({ ready: false, lastTypedAt: 0, now: 1e9 })).toBe(false);
  });
});

describe("U3: reloading loses nothing", () => {
  it("asks open editors to send, waits for them, then lets the editor skip 'Leave site?' and reloads", async () => {
    const order: string[] = [];
    let finish!: () => void;
    const sending = new Promise<void>((r) => { finish = r; });
    const run = reloadSafely({
      askEditorsToSend: (wait) => { order.push("ask"); wait(sending.then(() => { order.push("sent"); })); },
      markReloading: () => order.push("mark"),
      reload: () => order.push("reload"),
      sleep: () => new Promise(() => {}), // the limit never comes: only the sending ends the wait
    });
    await Promise.resolve();
    expect(order).toEqual(["ask"]);
    finish();
    await run;
    expect(order).toEqual(["ask", "sent", "mark", "reload"]);
  });
  it("reloads after the limit when an editor can't send (offline: its text stays kept on this device)", async () => {
    const sleep = vi.fn(async () => undefined);
    const reload = vi.fn();
    await reloadSafely({ askEditorsToSend: (wait) => wait(new Promise(() => {})), markReloading: () => {}, reload, sleep });
    expect(sleep).toHaveBeenCalledWith(SEND_BEFORE_RELOAD_MS);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("after typing just now, lets the last keystroke be kept before asking", async () => {
    const order: string[] = [];
    await reloadSafely({
      typedRecently: true,
      askEditorsToSend: () => order.push("ask"),
      markReloading: () => {},
      reload: () => order.push("reload"),
      sleep: async (ms) => { order.push(`sleep ${ms}`); },
    });
    expect(order[0]).toBe(`sleep ${KEEP_SETTLE_MS}`);
    expect(order.slice(1)).toEqual(["ask", `sleep ${SEND_BEFORE_RELOAD_MS}`, "reload"]);
  });
  it("a failing editor never blocks the reload", async () => {
    const reload = vi.fn();
    await reloadSafely({ askEditorsToSend: (wait) => { wait(Promise.reject(new Error("x"))); }, markReloading: () => {}, reload, sleep: () => new Promise(() => {}) });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("[audit 1 LOW] typing on after Reload was clicked", () => {
  it("lets a keystroke's keeping that began after the click finish, and asks the editors again", async () => {
    let t = 0;
    let typedAt = -10_000;
    const order: string[] = [];
    await reloadSafely({
      askEditorsToSend: () => { order.push("ask"); if (order.filter((x) => x === "ask").length === 1) typedAt = t; /* typed during the first wait */ },
      markReloading: () => {},
      reload: () => order.push("reload"),
      typedAt: () => typedAt,
      now: () => t,
      sleep: async (ms) => { t += ms === SEND_BEFORE_RELOAD_MS ? 100 : ms; order.push(`sleep ${ms}`); },
    });
    expect(order).toEqual(["ask", `sleep ${SEND_BEFORE_RELOAD_MS}`, `sleep ${KEEP_SETTLE_MS}`, "ask", `sleep ${SEND_BEFORE_RELOAD_MS}`, "reload"]);
  });
  it("someone typing on and on doesn't hold the reload for ever", async () => {
    let t = 0;
    const reload = vi.fn();
    await reloadSafely({ askEditorsToSend: () => {}, markReloading: () => {}, reload, typedAt: () => t, now: () => t, sleep: async (ms) => { t += ms; } });
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

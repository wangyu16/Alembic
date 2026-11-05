import { createECDH, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import webpush from "web-push";
import { PUSH_EVERY_MS, pushSchedule, runPush, vapidFromEnv, type Device } from "./push-job";

const NOW = new Date("2026-10-20T15:00:00Z"); // 10:00 in Chicago
const row = (over: Record<string, unknown> = {}) => ({
  user_id: "u1", time_zone: "America/Chicago", package_id: "gen-chem", course_title: "General Chemistry",
  last_push_at: null, since: "2026-10-20T14:00:00Z", source: "item", kind: "question", at: "2026-10-20T14:30:00.123456+00:00",
  addressed_to_me: false, can_decide: true, ...over,
});
const dev = (n: string): Device => ({ endpoint: `https://push.example.net/${n}`, p256dh: "k", auth: "a" });

function fakeDb(rows: unknown[], devices: Record<string, Device[]>, claimed = new Set<string>()) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const rpc = async (fn: string, a: Record<string, unknown> = {}) => {
    calls.push([fn, a]);
    if (fn === "push_pending") return rows;
    if (fn === "push_claim") { const k = `${a["p_user"]}:${a["p_package"]}`; if (claimed.has(k)) return false; claimed.add(k); return true; }
    if (fn === "push_devices") return devices[a["p_user"] as string] ?? [];
    if (fn === "push_device_ok" || fn === "push_device_drop") return null;
    throw new Error(fn);
  };
  return { rpc, calls };
}

describe("runPush", () => {
  it("sends one bundled notification per course to each device, recorded before it goes", async () => {
    const db = fakeDb([row(), row({ kind: "approve", at: "2026-10-20T14:40:00Z" }), row({ package_id: "bio", course_title: "Biology", source: "job", kind: "done" })],
      { u1: [dev("a"), dev("b")] });
    const sent: Array<[string, unknown]> = [];
    const n = await runPush(db.rpc, { now: NOW, send: async (d, p) => { sent.push([d.endpoint, JSON.parse(p)]); }, log: () => {} });
    expect(n).toBe(4);
    expect(sent.map(([e, p]) => [e, (p as { body: string }).body])).toEqual([
      ["https://push.example.net/a", "2 things need you"], ["https://push.example.net/b", "2 things need you"],
      ["https://push.example.net/a", "the assistant finished"], ["https://push.example.net/b", "the assistant finished"],
    ]);
    expect(sent[0]![1]).toEqual({ title: "General Chemistry", body: "2 things need you", url: "/workspace/gen-chem/course#panel=needs-you", tag: "course:gen-chem" });
    const claim = db.calls.find(([f]) => f === "push_claim")!;
    expect(claim[1]).toEqual({ p_user: "u1", p_package: "gen-chem", p_through: "2026-10-20T14:40:00Z" });
    // The claim comes before any device is sent to.
    expect(db.calls.findIndex(([f]) => f === "push_claim")).toBeLessThan(db.calls.findIndex(([f]) => f === "push_device_ok"));
  });

  it("a course claimed already this hour (another worker, a retry) is not sent again", async () => {
    const db = fakeDb([row()], { u1: [dev("a")] }, new Set(["u1:gen-chem"]));
    const sent: string[] = [];
    expect(await runPush(db.rpc, { now: NOW, send: async (d) => { sent.push(d.endpoint); }, log: () => {} })).toBe(0);
    expect(sent).toEqual([]);
  });

  it("a subscription the push service rejects (404/410) is deleted at once; other failures are kept and logged", async () => {
    const db = fakeDb([row(), row({ package_id: "bio", course_title: "Biology" })], { u1: [dev("gone"), dev("missing"), dev("busy"), dev("ok")] });
    const logs: string[] = [];
    const tried: string[] = [];
    const send = async (d: Device) => {
      tried.push(d.endpoint.split("/").pop()!);
      const status = { gone: 410, missing: 404, busy: 429 }[d.endpoint.split("/").pop()!];
      if (status) throw Object.assign(new Error("refused"), { statusCode: status });
    };
    expect(await runPush(db.rpc, { now: NOW, send, log: (m) => logs.push(m) })).toBe(2);
    expect(db.calls.filter(([f]) => f === "push_device_drop").map(([, a]) => a["p_endpoint"]))
      .toEqual(["https://push.example.net/gone", "https://push.example.net/missing"]);
    // The second course doesn't try the dropped devices again.
    expect(tried).toEqual(["gone", "missing", "busy", "ok", "busy", "ok"]);
    expect(logs).toEqual(["push to one device failed (429)", "push to one device failed (429)"]);
    expect(logs.join(" ")).not.toContain("push.example.net"); // a device's address is never logged
  });

  it("holds in quiet hours and within the hour, and skips what doesn't count", async () => {
    const night = new Date("2026-10-21T04:00:00Z"); // 23:00 in Chicago
    const send = async () => { throw new Error("should not send"); };
    const quiet = fakeDb([row({ at: "2026-10-21T03:50:00Z" })], { u1: [dev("a")] });
    expect(await runPush(quiet.rpc, { now: night, send, log: () => {} })).toBe(0);
    expect(quiet.calls.map(([f]) => f)).toEqual(["push_pending"]); // nothing recorded: it goes in the morning
    const hourly = fakeDb([row({ last_push_at: "2026-10-20T14:30:00Z" })], { u1: [dev("a")] });
    expect(await runPush(hourly.rpc, { now: NOW, send, log: () => {} })).toBe(0);
    const notMine = fakeDb([row({ kind: "approve", addressed_to_me: false, can_decide: false })], { u1: [dev("a")] });
    expect(await runPush(notMine.rpc, { now: NOW, send, log: () => {} })).toBe(0);
  });

  it("one person's failure doesn't stop the others", async () => {
    const db = fakeDb([row({ user_id: "bad" }), row({ user_id: "u2" })], { u2: [dev("a")] });
    const rpc = async (fn: string, a: Record<string, unknown> = {}) => {
      if (fn === "push_claim" && a["p_user"] === "bad") throw new Error("db down");
      return db.rpc(fn, a);
    };
    const logs: string[] = [];
    expect(await runPush(rpc, { now: NOW, send: async () => {}, log: (m) => logs.push(m) })).toBe(1);
    expect(logs).toEqual(["push for one person failed: db down"]);
  });
});

describe("the schedule", () => {
  it("does nothing without the VAPID keys", () => {
    expect(vapidFromEnv({})).toBeNull();
    expect(pushSchedule({})).toBeNull();
    expect(pushSchedule({ VAPID_PUBLIC_KEY: "x", VAPID_PRIVATE_KEY: " ", VAPID_SUBJECT: "mailto:a@example.org" })).toBeNull();
    expect(pushSchedule({ VAPID_PUBLIC_KEY: "short", VAPID_PRIVATE_KEY: "bad", VAPID_SUBJECT: "mailto:a@example.org" })).toBeNull(); // not valid keys
  });

  it("runs every 5 minutes with real keys", () => {
    const k = webpush.generateVAPIDKeys();
    const s = pushSchedule({ VAPID_PUBLIC_KEY: k.publicKey, VAPID_PRIVATE_KEY: k.privateKey, VAPID_SUBJECT: "mailto:a@example.org" });
    expect(s?.name).toBe("needs-you-push");
    expect(s?.everyMs).toBe(PUSH_EVERY_MS);
    expect(PUSH_EVERY_MS).toBe(300_000);
  });

  it("the payload is encrypted per the Web Push standard (aes128gcm), signed with the VAPID key", () => {
    const k = webpush.generateVAPIDKeys();
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const sub = { endpoint: "https://push.example.net/x", keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } };
    const payload = JSON.stringify({ title: "General Chemistry", body: "a question from the assistant", url: "/workspace/g/course#panel=needs-you", tag: "course:g" });
    const req = webpush.generateRequestDetails(sub, payload, { vapidDetails: { subject: "mailto:a@example.org", publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 60 });
    expect(req.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(String(req.headers["Authorization"])).toMatch(/^vapid t=.+, k=/);
    expect(Buffer.from(req.body as Buffer).toString("utf8")).not.toContain("General Chemistry");
  });
});

/** The web-push planner: every claim in web-push-v3.md's Verification section that is the planner's. */
import { describe, expect, it } from "vitest";
import {
  NEEDS_YOU_LABEL, PUSH_KIND_WORDS, PUSH_MIN_GAP_MS, cleanTitle, inQuietHours, localHour, planPush, quietHoursEnd,
  type NeedsYouKind, type PushCourse, type PushEvent,
} from "./index";

const KINDS = Object.keys(NEEDS_YOU_LABEL) as NeedsYouKind[];
const item = (at: string, kind: NeedsYouKind = "question", over: Partial<Extract<PushEvent, { source: "item" }>> = {}): PushEvent =>
  ({ source: "item", kind, at, addressedToMe: true, canDecide: true, ...over });
const job = (at: string, status: "done" | "failed" = "done"): PushEvent => ({ source: "job", status, at });
const course = (events: PushEvent[], over: Partial<PushCourse> = {}): PushCourse =>
  ({ packageId: "gen-chem", title: "General Chemistry", lastPushAt: null, since: null, events, ...over });
// 15:00 UTC is 10:00 in Chicago (CDT) in October; 03:00 UTC is 22:00 the day before.
const DAY = "2026-10-20T15:00:00Z";
const plan = (courses: PushCourse[], now = DAY, timeZone = "America/Chicago") =>
  planPush({ userId: "u1", timeZone, now: new Date(now), courses });

describe("what a notification says", () => {
  it("one question: '<course>: a question from the assistant', opening Needs you beside the course", () => {
    const { send } = plan([course([item("2026-10-20T14:50:00Z")])]);
    expect(send).toHaveLength(1);
    expect(send[0]!.payload).toEqual({
      title: "General Chemistry", body: "a question from the assistant",
      url: "/workspace/gen-chem/course#panel=needs-you", tag: "course:gen-chem",
    });
    expect(send[0]!.through).toBe("2026-10-20T14:50:00Z");
  });

  it("[ES-10b] a kind this build doesn't know says only 'something that needs you' (never undefined)", () => {
    const { send } = plan([course([{ source: "item", kind: "addon-check", at: "2026-10-20T14:50:00Z", addressedToMe: true, canDecide: true }])]);
    expect(send[0]!.payload.body).toBe("something that needs you");
  });

  it("several items are bundled: 'N things need you'", () => {
    const { send } = plan([course([item("2026-10-20T14:00:00Z", "approve"), item("2026-10-20T14:10:00Z", "problem"), item("2026-10-20T14:20:00Z")])]);
    expect(send.map((s) => s.payload.body)).toEqual(["3 things need you"]);
    expect(send[0]!.through).toBe("2026-10-20T14:20:00Z");
    // The database's own timestamp is kept as it is (microseconds), so the item doesn't count again.
    expect(plan([course([item("2026-10-20T14:20:00.123456+00:00"), item("2026-10-20T14:20:00.123+00:00")])]).send[0]!.through).toBe("2026-10-20T14:20:00.123456+00:00");
  });

  it("the assistant finished the person's request (same limits), opening the assistant", () => {
    const { send } = plan([course([job("2026-10-20T14:55:00Z")])]);
    expect(send[0]!.payload.body).toBe("the assistant finished");
    expect(send[0]!.payload.url).toBe("/workspace/gen-chem/course#panel=assistant");
    expect(plan([course([job("2026-10-20T14:55:00Z", "failed")])]).send[0]!.payload.body).toBe("the assistant couldn't finish");
    expect(plan([course([item("2026-10-20T14:00:00Z"), item("2026-10-20T14:01:00Z"), job("2026-10-20T14:55:00Z")])]).send[0]!.payload.body)
      .toBe("2 things need you · the assistant finished");
  });

  it("one notification per course, each with its own tag", () => {
    const { send } = plan([course([item("2026-10-20T14:00:00Z")]), course([job("2026-10-20T14:00:00Z")], { packageId: "bio 101", title: "Biology" })]);
    expect(send.map((s) => [s.payload.title, s.payload.tag, s.payload.url])).toEqual([
      ["General Chemistry", "course:gen-chem", "/workspace/gen-chem/course#panel=needs-you"],
      ["Biology", "course:bio 101", "/workspace/bio%20101/course#panel=assistant"],
    ]);
  });

  it("nothing new: nothing sent", () => {
    expect(plan([course([])])).toEqual({ send: [], held: [] });
    expect(plan([course([item("2026-10-20T14:00:00Z")], { since: "2026-10-20T14:00:00Z" })])).toEqual({ send: [], held: [] });
  });
});

describe("a payload never carries course text or paths", () => {
  it("only the kind words, the course title and an in-app address, whatever the items hold", () => {
    const secret = "Answer key: the molar mass is 18.015 g/mol";
    const path = "private-instructor/answers/ch1.md.html";
    // Rows as the database hands them (extra fields included); the planner must not pass any of them on.
    const leaky = KINDS.map((kind, i) => ({ ...item(`2026-10-20T14:${String(i + 10).padStart(2, "0")}:00Z`, kind), title: secret, chapter: secret, target_path: path, payload: { title: secret } }));
    for (const events of [leaky, [leaky[0]!], ...leaky.map((e) => [e])]) {
      const { send } = plan([course(events as PushEvent[])]);
      const json = JSON.stringify(send[0]!.payload);
      expect(json).not.toContain(secret);
      expect(json).not.toContain("molar");
      expect(json).not.toContain(path);
      expect(json).not.toMatch(/\.md|\.html|private-instructor|answers/);
      expect(Object.keys(send[0]!.payload).sort()).toEqual(["body", "tag", "title", "url"]);
      expect(send[0]!.payload.url).toMatch(/^\/workspace\/[^/?#]+\/course#panel=(needs-you|assistant)$/);
    }
  });

  it("every one-item body is a fixed kind phrase", () => {
    for (const kind of KINDS) {
      expect(plan([course([item("2026-10-20T14:00:00Z", kind)])]).send[0]!.payload.body).toBe(PUSH_KIND_WORDS[kind]);
    }
    expect(PUSH_KIND_WORDS.question).toBe("a question from the assistant");
  });

  it("the course title is one bounded line", () => {
    expect(cleanTitle("General\nChemistry\u0007  I")).toBe("General Chemistry I");
    expect(cleanTitle("   ")).toBe("Your course");
    expect(cleanTitle("x".repeat(300))).toHaveLength(80);
    const { send } = plan([course([item("2026-10-20T14:00:00Z")], { title: "Line one line two" })]);
    expect(send[0]!.payload.title).toBe("Line one line two");
  });
});

describe("only what is the person's counts", () => {
  it("items for everyone count only in kinds the person may decide; items addressed to them always", () => {
    const forAll = item("2026-10-20T14:00:00Z", "approve", { addressedToMe: false, canDecide: false }) as Extract<PushEvent, { source: "item" }>;
    expect(plan([course([forAll])]).send).toHaveLength(0);
    expect(plan([course([{ ...forAll, canDecide: true }])]).send).toHaveLength(1);
    expect(plan([course([{ ...forAll, addressedToMe: true }])]).send).toHaveLength(1);
  });

  it("only events after the cursor count (not ones an earlier push covered, nor from before push was on)", () => {
    const c = course([item("2026-10-20T13:00:00Z"), item("2026-10-20T14:30:00Z")], { since: "2026-10-20T13:00:00Z" });
    expect(plan([c]).send[0]!.payload.body).toBe("a question from the assistant");
  });
});

describe("at most one notification per course per hour", () => {
  it("held until an hour after the last push, then bundled", () => {
    const c = course([item("2026-10-20T14:40:00Z"), item("2026-10-20T14:45:00Z")], { lastPushAt: "2026-10-20T14:30:00Z", since: "2026-10-20T14:29:00Z" });
    expect(plan([c], "2026-10-20T15:00:00Z")).toEqual({ send: [], held: [{ packageId: "gen-chem", reason: "hourly-limit", until: "2026-10-20T15:30:00.000Z" }] });
    expect(plan([c], "2026-10-20T15:29:59Z").send).toHaveLength(0);
    expect(plan([c], "2026-10-20T15:30:00Z").send.map((s) => s.payload.body)).toEqual(["2 things need you"]);
  });

  it("the limit is per course: another course still goes", () => {
    const busy = course([item("2026-10-20T14:50:00Z")], { lastPushAt: "2026-10-20T14:30:00Z", since: "2026-10-20T14:29:00Z" });
    const other = course([item("2026-10-20T14:50:00Z")], { packageId: "bio", title: "Biology" });
    const p = plan([busy, other]);
    expect(p.send.map((s) => s.packageId)).toEqual(["bio"]);
    expect(p.held.map((h) => h.packageId)).toEqual(["gen-chem"]);
  });

  it("simulated over three days at a 5-minute pass: never two within an hour, none in quiet hours, nothing lost", () => {
    for (const timeZone of ["America/Chicago", "Asia/Kolkata", "Pacific/Chatham", "UTC", "Europe/London"]) {
      let seed = 7;
      const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const start = Date.parse("2026-10-24T00:00:00Z"); // spans the European clock change (Oct 25)
      const state = new Map<string, { lastPushAt: string | null; since: string | null; events: PushEvent[] }>();
      const ids = ["a", "b", "c"];
      for (const id of ids) state.set(id, { lastPushAt: null, since: null, events: [] });
      const sent: Array<{ id: string; at: number }> = [];
      const raised: Array<{ id: string; at: number }> = [];
      for (let t = start; t < start + 3 * 86_400_000; t += 5 * 60_000) {
        for (const id of ids) {
          if (rand() < 0.08) {
            const at = new Date(t - Math.floor(rand() * 4) * 60_000).toISOString();
            state.get(id)!.events.push(rand() < 0.3 ? job(at) : item(at, KINDS[Math.floor(rand() * KINDS.length)]!));
            raised.push({ id, at: Date.parse(at) });
          }
        }
        const now = new Date(t);
        const p = planPush({ userId: "u", timeZone, now, courses: ids.map((id) => ({ packageId: id, title: id, ...state.get(id)! })) });
        for (const s of p.send) {
          expect(inQuietHours(now, timeZone)).toBe(false);
          const st = state.get(s.packageId)!;
          if (st.lastPushAt) expect(t - Date.parse(st.lastPushAt)).toBeGreaterThanOrEqual(PUSH_MIN_GAP_MS);
          st.lastPushAt = now.toISOString();
          st.since = s.through;
          sent.push({ id: s.packageId, at: t });
        }
      }
      expect(sent.length).toBeGreaterThan(10);
      // Every event raised before the final 12 hours was covered by a push.
      const end = start + 3 * 86_400_000;
      for (const r of raised.filter((x) => x.at < end - 12 * 3_600_000)) {
        expect(Date.parse(state.get(r.id)!.since!)).toBeGreaterThanOrEqual(r.at);
      }
    }
  });
});

describe("quiet hours (21:00–07:00 in the person's time zone) are held, then sent after 07:00", () => {
  it("knows the local hour", () => {
    expect(localHour(new Date("2026-10-21T02:30:00Z"), "America/Chicago")).toBe(21);
    expect(localHour(new Date("2026-10-21T02:30:00Z"), "Asia/Tokyo")).toBe(11);
    expect(localHour(new Date("2026-10-21T02:30:00Z"), "Not/AZone")).toBe(2); // unknown: UTC
    expect(inQuietHours(new Date("2026-10-21T01:59:00Z"), "America/Chicago")).toBe(false); // 20:59
    expect(inQuietHours(new Date("2026-10-21T02:00:00Z"), "America/Chicago")).toBe(true); // 21:00
    expect(inQuietHours(new Date("2026-10-21T11:59:00Z"), "America/Chicago")).toBe(true); // 06:59
    expect(inQuietHours(new Date("2026-10-21T12:00:00Z"), "America/Chicago")).toBe(false); // 07:00
  });

  it("an item at 22:00 is held until 07:00, then everything since goes as one bundle", () => {
    const night = course([item("2026-10-21T03:00:00Z"), item("2026-10-21T06:00:00Z", "problem"), job("2026-10-21T09:00:00Z")]);
    const p = plan([night], "2026-10-21T09:05:00Z"); // 04:05 in Chicago
    expect(p.send).toHaveLength(0);
    expect(p.held).toEqual([{ packageId: "gen-chem", reason: "quiet-hours", until: "2026-10-21T12:00:00.000Z" }]);
    expect(plan([night], "2026-10-21T11:55:00Z").send).toHaveLength(0);
    const morning = plan([night], "2026-10-21T12:00:00Z");
    expect(morning.send.map((s) => s.payload.body)).toEqual(["2 things need you · the assistant finished"]);
  });

  it("uses the person's own time zone", () => {
    const c = course([item("2026-10-21T02:30:00Z")]);
    expect(plan([c], "2026-10-21T02:35:00Z", "America/Chicago").send).toHaveLength(0); // 21:35
    expect(plan([c], "2026-10-21T02:35:00Z", "Asia/Tokyo").send).toHaveLength(1); // 11:35
  });

  it("the morning time follows clock changes", () => {
    // Chicago leaves daylight time on 2026-11-01: 07:00 is 12:00 UTC before and 13:00 UTC after.
    expect(quietHoursEnd(new Date("2026-11-01T05:00:00Z"), "America/Chicago").toISOString()).toBe("2026-11-01T13:00:00.000Z");
    expect(quietHoursEnd(new Date("2026-10-31T05:00:00Z"), "America/Chicago").toISOString()).toBe("2026-10-31T12:00:00.000Z");
    expect(quietHoursEnd(new Date("2026-10-31T05:00:00Z"), "Asia/Kolkata").toISOString()).toBe("2026-10-31T05:00:00.000Z"); // 10:30 there
  });
});

/** Backup names and retention: 30 daily + 12 monthly, our own objects only, never the run that just finished. */
import { describe, expect, it } from "vitest";
import { dateOfStamp, dbKey, journalKey, newestDbKey, selectRetention, stampOf, stampOfKey } from "./retention";

/** One nightly backup (db + journal) per day for `days` days ending at `end`, at 03:17 UTC. */
function nightly(end: Date, days: number, journal = true): string[] {
  const keys: string[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - i, 3, 17, 0));
    keys.push(dbKey(stampOf(d)));
    if (journal) keys.push(journalKey(stampOf(d)));
  }
  return keys;
}

describe("[S6] backup names", () => {
  it("stamps are UTC, whole seconds, and read back; nonsense isn't a stamp", () => {
    const d = new Date("2026-11-21T03:17:09.456Z");
    expect(stampOf(d)).toBe("20261121T031709Z");
    expect(dateOfStamp("20261121T031709Z")!.toISOString()).toBe("2026-11-21T03:17:09.000Z");
    expect(dateOfStamp("20261340T031709Z")).toBeNull();
    expect(dateOfStamp("2026-11-21")).toBeNull();
  });

  it("only our own objects have a stamp", () => {
    expect(stampOfKey("db/20261121T031709Z.dump.age")).toBe("20261121T031709Z");
    expect(stampOfKey("journal/20261121T031709Z.jsonl.age")).toBe("20261121T031709Z");
    for (const k of ["keep/20261121T031709Z.dump.age", "db/20261121T031709Z.dump", "db/20261121T031709Z.jsonl.age",
      "journal/20261121T031709Z.dump.age", "db/old-production-final.dump.age", "db/20261121T031709Z.dump.age.tmp", "db/x/20261121T031709Z.dump.age"]) {
      expect(stampOfKey(k), k).toBeNull();
    }
  });

  it("newestDbKey picks the newest dump, ignoring journals and other names", () => {
    expect(newestDbKey(["db/20261120T031700Z.dump.age", "journal/20261122T031700Z.jsonl.age", "db/20261121T031700Z.dump.age", "keep/z.dump.age"]))
      .toBe("db/20261121T031700Z.dump.age");
    expect(newestDbKey(["keep/z.dump.age"])).toBeNull();
  });
});

describe("[S6] retention: 30 daily + 12 monthly", () => {
  it("keeps everything while there are fewer than 30 days", () => {
    const keys = nightly(new Date("2026-11-21"), 20);
    const r = selectRetention(keys);
    expect(r.remove).toEqual([]);
    expect(r.keep).toHaveLength(20);
  });

  it("after 400 nights: the newest 30 days plus the first of each of the 12 newest months, journals with their dumps", () => {
    const end = new Date("2026-11-21");
    const keys = nightly(end, 400);
    const r = selectRetention(keys);
    const dailies = nightly(end, 30, false).map((k) => stampOfKey(k)!);
    for (const s of dailies) expect(r.keep).toContain(s);
    // Months Dec 2025 … Nov 2026 (12 newest): the first night of each.
    const months = ["202512", "202601", "202602", "202603", "202604", "202605", "202606", "202607", "202608", "202609", "202610", "202611"];
    for (const m of months) expect(r.keep, m).toContain(`${m}01T031700Z`);
    expect(r.keep).not.toContain("20251101T031700Z"); // the 13th month back
    // 30 dailies (Oct 23 … Nov 21) already hold November 1, so 11 more monthlies.
    expect(r.keep).toHaveLength(30 + 11);
    expect(r.remove).toHaveLength((400 - 41) * 2);
    for (const k of r.remove) expect(r.keep).not.toContain(stampOfKey(k));
    // A kept stamp's journal is kept too.
    expect(r.remove).not.toContain(journalKey("20261121T031700Z"));
  });

  it("a month's first backup is its oldest, even when the first days were missed", () => {
    const keys = ["db/20260905T031700Z.dump.age", "db/20260917T031700Z.dump.age", ...nightly(new Date("2026-11-21"), 30, false)];
    const r = selectRetention(keys);
    expect(r.keep).toContain("20260905T031700Z");
    expect(r.remove).toEqual(["db/20260917T031700Z.dump.age"]);
  });

  it("two runs on one day (a manual run): the day keeps its newest; the month keeps its oldest", () => {
    const keys = ["db/20261121T031700Z.dump.age", "db/20261121T150000Z.dump.age", "db/20261101T031700Z.dump.age", "db/20261101T090000Z.dump.age"];
    const r = selectRetention(keys);
    expect(r.keep).toEqual(["20261121T150000Z", "20261101T090000Z", "20261101T031700Z"]);
    expect(r.remove).toEqual(["db/20261121T031700Z.dump.age"]);
  });

  it("gaps don't shorten what is kept: 30 days that have backups, not 30 calendar days", () => {
    const keys = [...nightly(new Date("2026-11-21"), 10, false), ...nightly(new Date("2026-09-30"), 25, false)];
    const r = selectRetention(keys);
    // The 30 newest nights: Nov 12–21 and Sep 11–30; plus September's first (Sep 6) as its monthly.
    expect(r.keep).toHaveLength(31);
    expect(r.keep).toContain("20260911T031700Z");
    expect(r.keep).toContain("20260906T031700Z");
    expect(r.remove).toEqual(["db/20260907T031700Z.dump.age", "db/20260908T031700Z.dump.age", "db/20260909T031700Z.dump.age", "db/20260910T031700Z.dump.age"]);
  });

  it("never touches objects outside the pattern (the cut-over's permanent record)", () => {
    const keys = [...nightly(new Date("2026-11-21"), 400), "keep/old-production-final.dump.age", "db/old-production-final.dump.age", "README.txt"];
    const r = selectRetention(keys);
    for (const k of ["keep/old-production-final.dump.age", "db/old-production-final.dump.age", "README.txt"]) expect(r.remove).not.toContain(k);
  });

  it("a journal without its dump (a run that failed half-way) is removed, and never counts as a day's backup", () => {
    const keys = [...nightly(new Date("2026-11-20"), 30, false), journalKey("20261121T031700Z")];
    const r = selectRetention(keys);
    expect(r.remove).toEqual([journalKey("20261121T031700Z")]);
    expect(r.keep).toHaveLength(30);
  });

  it("deletes nothing when the run that just finished would not be kept (a clock or naming fault)", () => {
    const keys = nightly(new Date("2026-11-21"), 400);
    const old = "20200101T000000Z";
    expect(selectRetention([...keys, dbKey(old)], { mustKeep: old }).remove).toEqual([]);
    expect(selectRetention(keys, { mustKeep: "20261121T031700Z" }).remove.length).toBeGreaterThan(0);
    expect(selectRetention(keys, { mustKeep: "not-a-stamp" }).remove).toEqual([]);
  });
});
